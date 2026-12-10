import { buildExtractionPrompt } from "./scan-prompt";
import {
  describeScanExtractionIssues,
  findPositionalErrors,
  parseScanExtraction,
  SCAN_EXTRACTION_NAME,
  scanExtractionJsonSchema,
  type ScanExtraction,
} from "./scan-extraction-schema";
import type { ScanAttempt } from "./scan-types";
import {
  extractStructured,
  ExtractionError,
  type ExtractionFailureCode,
  type ExtractionProvider,
} from "../extraction/provider-client";

/**
 * Marks-sheet extraction: a photographed log book in, a paper-shaped draft out.
 *
 * The transport — endpoint, model, retry policy, provider fallback — lives in
 * `../extraction/provider-client`, shared with the paste-to-JSON intake so the two flows cannot
 * drift apart. This module owns only what is specific to a capture: the prompt, the schema, and
 * the positional contract that every row carries exactly one mark per column.
 */

export {
  DEEPSEEK_ENDPOINT,
  DEEPSEEK_MODEL,
  EXTRACT_TIMEOUT_MS,
  GEMINI_ENDPOINT,
  GEMINI_MODEL,
  type ExtractionProvider as ScanProvider,
} from "../extraction/provider-client";

export interface ExtractionResult {
  extraction: ScanExtraction;
  provider: ExtractionProvider;
  model: string;
  attempt: ScanAttempt;
}

/** Kept as its own class so the `instanceof` check in the job keeps working unchanged. */
export class ScanExtractionError extends ExtractionError {
  constructor(message: string, code: ExtractionFailureCode, retryable: boolean, detail?: string) {
    super(message, code, retryable, detail);
    this.name = "ScanExtractionError";
  }
}

/**
 * DeepSeek first, Gemini only when DeepSeek is unreachable or rate-limited.
 *
 * The positional check runs after the schema check because the two catch different mistakes: the
 * schema rejects a malformed row, the positional check rejects a well-formed row that was read
 * against the wrong columns — e.g. 5 marks in a 4-column sheet.
 */
export async function extractMarksheet(input: {
  bytes: Buffer;
  staffId: number;
  /**
   * The class's own record, named in the prompt so the model cannot silently drop a row it did not
   * read confidently. Seeded from the database, the way `instructions.md` does it.
   */
  expectedSubjects?: readonly string[];
  category?: string;
  columns?: readonly { title: string; max: number | null }[];
  pupil?: { className?: string | null; admissionNo?: number | null };
}): Promise<ExtractionResult> {
  const prompt = buildExtractionPrompt({
    subjects: input.expectedSubjects,
    category: input.category,
    columns: input.columns,
    pupil: input.pupil,
  });
  let response: Awaited<ReturnType<typeof extractStructured<ScanExtraction>>>;
  try {
    response = await extractStructured({
      request: {
        prompt,
        schemaName: SCAN_EXTRACTION_NAME,
        jsonSchema: scanExtractionJsonSchema,
        imageBase64: input.bytes.toString("base64"),
        staffId: input.staffId,
      },
      schema: {
        safeParse: (value: unknown) => {
          const parsed = parseScanExtraction(value);
          return parsed === null
            ? {
                success: false as const,
                error: new Error(
                  `Provider output failed schema validation — ${describeScanExtractionIssues(value)}`
                ),
              }
            : { success: true as const, data: parsed };
        },
      } as Parameters<typeof extractStructured<ScanExtraction>>[0]["schema"],
    });
  } catch (cause) {
    if (cause instanceof ExtractionError) {
      throw new ScanExtractionError(cause.message, cause.code, cause.retryable, cause.detail);
    }
    throw cause;
  }

  const { data: extraction } = response;

  const positional = findPositionalErrors(extraction);
  if (positional.length > 0) {
    throw new ScanExtractionError(
      `Row/column mismatch: ${positional.join("; ")}`,
      "POSITIONAL_MISMATCH",
      false
    );
  }

  return {
    extraction,
    provider: response.provider,
    model: response.model,
    attempt: { durationMs: response.durationMs },
  };
}

/** Compares two attempts cell by cell; used to surface disagreements instead of picking one. */
export const collectCellDiffs = (a: ScanExtraction, b: ScanExtraction): string[] => {
  const diffs: string[] = [];
  const rows = new Map(a.records.map((record) => [record.subjectCode, record.marks]));
  for (const record of b.records) {
    const left = rows.get(record.subjectCode);
    if (!left) {
      diffs.push(`${record.subjectCode}: missing in first attempt`);
      continue;
    }
    const width = Math.max(left.length, record.marks.length);
    for (let index = 0; index < width; index += 1) {
      if (left[index] !== record.marks[index]) {
        diffs.push(`${record.subjectCode}[${index}]: ${left[index] ?? "—"} vs ${record.marks[index] ?? "—"}`);
      }
    }
  }
  return diffs;
};

/** True when a first pass needs a second opinion (plan §5: one automatic re-extract). */
export const needsSecondPass = (input: {
  extraction: ScanExtraction;
  validationErrors: string[];
  validationWarnings: string[];
}): boolean =>
  input.validationErrors.length > 0 ||
  input.validationWarnings.length > 0 ||
  input.extraction.pageConfidence === "low";
