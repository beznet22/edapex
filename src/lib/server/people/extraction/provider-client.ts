import { env } from "$env/dynamic/private";
import { z } from "zod";

/**
 * The one DeepSeek/Gemini transport.
 *
 * Both the marks scan and the paste-to-JSON intake need the same thing: send strict-schema JSON to
 * DeepSeek, retry it when the provider is unreachable or rate-limited, fall back to Gemini only for
 * those, and never retry a schema rejection (that just spends money to get the same wrong shape
 * twice). Keeping two copies of that policy meant two places to fix when it changed, and the scan
 * one had already been tuned three times against live failures.
 *
 * The difference between the callers is only the *content*: a capture sends an image alongside the
 * prompt, intake sends text. That is the one thing this module takes as a parameter.
 */

export const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/v1/responses";
export const DEEPSEEK_MODEL = "deepseek-flash";
export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
export const GEMINI_MODEL = "gemini-3.5-flash-lite";

export const EXTRACT_TIMEOUT_MS = 45_000;
const RETRY_DELAYS_MS = [1_000, 2_000];

export type ExtractionProvider = "deepseek" | "gemini";

export type ExtractionFailureCode =
  | "PROVIDER_UNCONFIGURED"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_REJECTED"
  | "PROVIDER_ERROR"
  | "SCHEMA_REJECTED"
  | "EMPTY_RESPONSE"
  /** Marks-sheet only: a row carried a different number of marks than there are columns. */
  | "POSITIONAL_MISMATCH";

export class ExtractionError extends Error {
  constructor(
    message: string,
    readonly code: ExtractionFailureCode,
    readonly retryable: boolean,
    /** Which fields the provider got wrong. Never shown to a teacher; logged when the scan fails. */
    readonly detail?: string
  ) {
    super(message);
    this.name = "ExtractionError";
  }
}

/** What the caller wants extracted. `imageBase64` is the only thing the two flows do differently. */
export type ExtractionRequest = {
  prompt: string;
  schemaName: string;
  jsonSchema: unknown;
  /** Present for a photographed page; absent for pasted text. */
  imageBase64?: string;
  /** Appended to the prompt for text input. */
  text?: string;
  maxOutputTokens?: number;
  /** Tagged onto the DeepSeek request so usage can be attributed to a staff member. */
  staffId?: number;
};

export type ExtractionResponse<T> = {
  data: T;
  provider: ExtractionProvider;
  model: string;
  durationMs: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Responses API: `output[].content[].text`. Walks the shape without trusting it. */
const readDeepSeekText = (payload: unknown): string | null => {
  if (!isRecord(payload) || !Array.isArray(payload.output)) return null;
  const parts: string[] = [];
  for (const item of payload.output) {
    if (!isRecord(item) || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (isRecord(content) && typeof content.text === "string") parts.push(content.text);
    }
  }
  return parts.length > 0 ? parts.join("") : null;
};

/** Gemini: `candidates[0].content.parts[].text`. */
const readGeminiText = (payload: unknown): string | null => {
  if (!isRecord(payload) || !Array.isArray(payload.candidates)) return null;
  const [first] = payload.candidates;
  if (!isRecord(first) || !isRecord(first.content) || !Array.isArray(first.content.parts)) {
    return null;
  }
  const parts = first.content.parts.filter(
    (part): part is { text: string } => isRecord(part) && typeof part.text === "string"
  );
  return parts.length > 0 ? parts.map((part) => part.text).join("") : null;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The user turn: prompt, then either the pasted text or the captured image. */
const userContent = (request: ExtractionRequest): Record<string, unknown>[] => {
  const text =
    request.text === undefined ? request.prompt : `${request.prompt}\n\n--- PASTED FORM ---\n${request.text}`;
  const content: Record<string, unknown>[] = [{ type: "input_text", text }];
  if (request.imageBase64 !== undefined) {
    content.push({
      type: "input_image",
      image_url: `data:image/jpeg;base64,${request.imageBase64}`,
    });
  }
  return content;
};

const callDeepSeek = async (request: ExtractionRequest): Promise<unknown> => {
  const apiKey = env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new ExtractionError("DEEPSEEK_API_KEY is not configured", "PROVIDER_UNCONFIGURED", false);
  }

  const body = {
    model: DEEPSEEK_MODEL,
    ...(request.staffId === undefined ? {} : { user_id: `staff-${request.staffId}` }),
    input: [{ role: "user", content: userContent(request) }],
    text: {
      format: {
        type: "json_schema",
        name: request.schemaName,
        schema: request.jsonSchema,
        strict: true,
      },
    },
    reasoning: { effort: "none" },
    max_output_tokens: request.maxOutputTokens ?? 1500,
  };

  let lastError: ExtractionError | null = null;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) await sleep(RETRY_DELAYS_MS[attempt - 1]);

    let response: Response;
    try {
      response = await fetch(DEEPSEEK_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(EXTRACT_TIMEOUT_MS),
      });
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === "TimeoutError";
      lastError = new ExtractionError(
        timedOut ? "DeepSeek timed out" : "DeepSeek request failed",
        timedOut ? "PROVIDER_TIMEOUT" : "PROVIDER_ERROR",
        true
      );
      continue;
    }

    if (response.ok) return response.json();

    const detail = await response.text().catch(() => "");
    const retryable = response.status === 429 || response.status >= 500;
    lastError = new ExtractionError(
      `DeepSeek returned ${response.status}: ${detail.slice(0, 300)}`,
      "PROVIDER_REJECTED",
      retryable
    );
    if (!retryable) throw lastError;
  }

  throw lastError ?? new ExtractionError("DeepSeek unavailable", "PROVIDER_ERROR", true);
};

const callGemini = async (request: ExtractionRequest): Promise<unknown> => {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new ExtractionError("GEMINI_API_KEY is not configured", "PROVIDER_UNCONFIGURED", false);
  }

  const text =
    request.text === undefined ? request.prompt : `${request.prompt}\n\n--- PASTED FORM ---\n${request.text}`;
  const parts: Record<string, unknown>[] = [{ text }];
  if (request.imageBase64 !== undefined) {
    parts.push({ inline_data: { mime_type: "image/jpeg", data: request.imageBase64 } });
  }

  const response = await fetch(
    `${GEMINI_ENDPOINT}/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: request.jsonSchema,
          thinkingConfig: { thinkingLevel: "MINIMAL" },
          maxOutputTokens: request.maxOutputTokens ?? 1500,
        },
      }),
      signal: AbortSignal.timeout(EXTRACT_TIMEOUT_MS),
    }
  );

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new ExtractionError(
      `Gemini returned ${response.status}: ${detail.slice(0, 300)}`,
      "PROVIDER_REJECTED",
      response.status === 429 || response.status >= 500
    );
  }
  return response.json();
};

/** Field paths from a Zod error, or the message when the checker is a custom adapter. */
const summariseSchemaError = (error: unknown): string => {
  if (typeof error !== "object" || error === null) return String(error);
  if ("issues" in error && Array.isArray(error.issues)) {
    return error.issues
      .slice(0, 6)
      .map((issue: unknown) => {
        if (typeof issue !== "object" || issue === null) return String(issue);
        const path = "path" in issue && Array.isArray(issue.path) ? issue.path.join(".") : "";
        const message = "message" in issue && typeof issue.message === "string" ? issue.message : "";
        return `${path || "(root)"}: ${message}`;
      })
      .join("; ");
  }
  return "message" in error && typeof error.message === "string" ? error.message : "shape rejected";
};

const decode = <T>(input: { text: string | null; schema: z.ZodType<T> }): T => {
  if (!input.text) throw new ExtractionError("Provider returned no text", "EMPTY_RESPONSE", false);

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.text);
  } catch {
    throw new ExtractionError("Provider returned invalid JSON", "SCHEMA_REJECTED", false);
  }

  const result = input.schema.safeParse(parsed);
  if (!result.success) {
    /**
     * Name the fields. "Provider output failed schema validation" alone cannot be investigated after
     * the fact — the raw reply is gone by the time anyone reads the log, and every shape mistake looks
     * identical. Six paths is enough to tell a missing `records` from a string where a number belongs.
     *
     * The `safeParse` result is not always a Zod error: the scan passes an adapter that checks
     * position and shape itself and reports a plain `Error`. Reading `.issues` off it threw a
     * TypeError, which escaped as `EXTRACT_FAILED` — so the diagnosis broke every rejection it was
     * meant to explain. Both shapes are handled.
     */
    throw new ExtractionError(
      "Provider output failed schema validation",
      "SCHEMA_REJECTED",
      false,
      summariseSchemaError(result.error)
    );
  }
  return result.data;
};

/**
 * Reads the reply, and re-asks once if the shape was wrong.
 *
 * A schema rejection is a formatting slip, not a wrong answer: the model is nondeterministic and the
 * page was readable. Losing the whole scan — and asking the teacher to photograph it again — costs
 * more than one more call to the same provider. A second rejection propagates.
 */
async function decodeWithOneRetry<T>(
  read: () => Promise<string | null>,
  schema: z.ZodType<T>
): Promise<T> {
  try {
    return decode({ text: await read(), schema });
  } catch (cause) {
    if (!(cause instanceof ExtractionError) || cause.code !== "SCHEMA_REJECTED") throw cause;
    return decode({ text: await read(), schema });
  }
}

/**
 * DeepSeek first, Gemini only when DeepSeek is unreachable or rate-limited.
 *
 * A schema rejection is never retried against the other provider — that would spend money on an
 * answer that was already wrong.
 */
export async function extractStructured<T>(input: {
  request: ExtractionRequest;
  schema: z.ZodType<T>;
}): Promise<ExtractionResponse<T>> {
  const startedDeepSeek = Date.now();
  try {
    return {
      data: await decodeWithOneRetry(() => callDeepSeek(input.request).then(readDeepSeekText), input.schema),
      provider: "deepseek",
      model: DEEPSEEK_MODEL,
      durationMs: Date.now() - startedDeepSeek,
    };
  } catch (cause) {
    const error = cause instanceof ExtractionError ? cause : null;
    if (!error || !error.retryable) throw cause;

    const startedGemini = Date.now();
    const payload = await callGemini(input.request);
    return {
      data: decode({ text: readGeminiText(payload), schema: input.schema }),
      provider: "gemini",
      model: GEMINI_MODEL,
      durationMs: Date.now() - startedGemini,
    };
  }
}
