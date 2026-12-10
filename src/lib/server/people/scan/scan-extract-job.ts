import { extractMarksheet, ScanExtractionError } from "./scan-extract";
import { ExtractionError } from "../extraction/provider-client";
import { collectCellDiffs, needsSecondPass } from "./scan-extract";
import { readScanFile, writeScanEnvelope } from "./scan-store";
import { advanceEnvelope, type ScanEnvelope } from "./scan-types";
import { composeMarksheet } from "./scan-mapper";
import { loadScanFacts } from "./scan-facts";
import { categoryColumns } from "./scan-mapper";

/**
 * Runs extraction **detached from the request**.
 *
 * ## Why
 *
 * Extraction takes 7–12 s. It used to run inside the `POST /api/people/marks/extract` request, so
 * the browser's network stack owned it for that whole window — and anything that ended the
 * connection (a proxy idle timeout, a phone sleeping, a tab backgrounded, a restart) surfaced as
 * `TypeError: Failed to fetch` and threw the work away. Measured against staging, the model itself
 * is fine: DeepSeek answers in ~684 ms and a full two-pass extraction takes ~12 s. It was the
 * transport that was fragile, not the pipeline.
 *
 * The client already polls `/api/people/marks/draft` for the result and already treats `failed` as
 * terminal, so the expensive half never needed to be in that request. The endpoint now returns 202
 * immediately and this runs behind it, writing the same envelope the poller reads. A dropped
 * connection no longer loses anything: the work continues, and the sheet fills when it lands.
 *
 * ## What this deliberately does not survive
 *
 * A container restart mid-extraction orphans the envelope in `extracting`. That is reported
 * honestly rather than hidden: `isStaleExtracting` turns a stuck state into a `failed` with a
 * reason the teacher can act on. A durable queue would survive it, and can be dropped in behind
 * this module without changing the endpoint.
 */

/**
 * Ceiling on one extraction, start to finish.
 *
 * The provider calls have their own 45 s timeouts, but a two-pass run plus composition can exceed
 * that, and a provider that never answers must not leave the envelope in `extracting` forever. This
 * is the outer bound that guarantees a terminal state is written.
 */
export const EXTRACTION_WATCHDOG_MS = 90_000;

/** In-flight extractions by envelope key, so a double tap cannot start two model runs. */
const inFlight = new Set<string>();

const keyOf = (parts: { studentId: number; examTypeId: number; academicId: number }): string =>
  `${parts.studentId}:${parts.examTypeId}:${parts.academicId}`;

export interface RunExtractionInput {
  studentId: number;
  examTypeId: number;
  academicId: number;
  schoolId: number;
  staffId: number;
  captureId: string;
  /** The envelope as it stood when the request marked it `extracting`. */
  extracting: ScanEnvelope;
  documentPath: string;
}

/**
 * Returns false when an extraction for this envelope is already running.
 *
 * The caller turns that into a 409 rather than starting a second model call: two runs writing the
 * same envelope race, and the loser can overwrite a good draft with a worse one.
 */
export function beginExtraction(input: RunExtractionInput): boolean {
  const key = keyOf(input);
  if (inFlight.has(key)) return false;
  inFlight.add(key);

  // Detached on purpose — the response is not waiting for this. `void` plus the try/finally inside
  // `run` is what keeps it from becoming an unhandled rejection.
  void run(input)
    .catch(() => {
      // `run` writes its own failure state; this only stops a rejection escaping.
    })
    .finally(() => inFlight.delete(key));

  return true;
}

const run = async (input: RunExtractionInput): Promise<void> => {
  const startedAt = Date.now();
  const key = {
    studentId: input.studentId,
    examTypeId: input.examTypeId,
    academicId: input.academicId,
  };

  console.info("[scan/extract] started", {
    studentId: input.studentId,
    examTypeId: input.examTypeId,
    captureId: input.captureId,
  });

  const fail = async (cause: unknown, code: string, message: string): Promise<void> => {
    const elapsedMs = Date.now() - startedAt;
    console.error("[scan/extract] failed", {
      studentId: input.studentId,
      examTypeId: input.examTypeId,
      captureId: input.captureId,
      code,
      message,
      elapsedMs,
      cause: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
      // Which fields the provider got wrong, when that is what failed.
      detail: cause instanceof ExtractionError ? cause.detail : undefined,
      stack: cause instanceof Error ? cause.stack : undefined,
    });
    const failed = advanceEnvelope(input.extracting, {
      status: "failed",
      failure: {
        // A teacher cannot act on "Provider output failed schema validation"; say what to do instead.
        message:
          code === "SCHEMA_REJECTED"
            ? "The scan was stopped before a draft was ready. Try again — if it happens twice, copy the details and send them on."
            : message,
        code,
        at: new Date().toISOString(),
      },
    });
    await writeScanEnvelope({ ...key, envelope: failed });
  };

  /** Resolves to `null` if the watchdog fired first. */
  const work = async (): Promise<void> => {
    const bytes = await readScanFile(input.documentPath);
    const facts = await loadScanFacts({
      studentId: input.studentId,
      examTypeId: input.examTypeId,
      schoolId: input.schoolId,
      academicId: input.academicId,
    });

    // Re-key + DB-fact injection + category resolution, then validate the composed result against
    // `marksheetSchema`. The model only ever emits the paper shape.
    const compose = (extraction: Parameters<typeof composeMarksheet>[0]) =>
      composeMarksheet(extraction, {
        school: facts.school,
        student: facts.student,
        category: facts.category,
        attendance: facts.attendance,
        assignedSubjects: facts.assignedSubjects,
        examTitles: facts.examTitles,
      });

    // Name the class's subjects: without them the model omits a row it is unsure of, and the draft
    // looks complete while a subject is missing.
    const expectedSubjects = facts.assignedSubjects
      .map((subject) => subject.subjectCode)
      .filter((code): code is string => typeof code === "string" && code !== "");

    const seed = {
      expectedSubjects,
      category: facts.category,
      columns: categoryColumns(facts.category),
      pupil: {
        className: [facts.student.className, facts.student.sectionName].filter((part) => part !== "").join(" "),
        admissionNo: facts.student.adminNo > 0 ? facts.student.adminNo : null,
      },
    };

    const first = await extractMarksheet({ bytes, staffId: input.staffId, ...seed });

    let extraction = first.extraction;
    let provider = first.provider;
    let model = first.model;
    let attempts = [first.attempt];
    let cellDiffs: string[] = [];

    const firstCheck = await compose(extraction);
    if (
      needsSecondPass({
        extraction,
        validationErrors: firstCheck.errors,
        validationWarnings: firstCheck.warnings,
      })
    ) {
      // Exactly one re-extract. DeepSeek is nondeterministic (§3c), so a second pass can recover a
      // misread — but both attempts are kept and any cell disagreement is surfaced.
      const second = await extractMarksheet({ bytes, staffId: input.staffId, ...seed });
      attempts = [...attempts, second.attempt];
      cellDiffs = collectCellDiffs(extraction, second.extraction);

      /**
       * Keep the attempt that names this pupil.
       *
       * A second read only helps when both looked at the same page. Given a photo where the sheet is
       * out of frame, one attempt echoes the seeded subjects with no marks and the other invents a
       * name, a subject list and numbers — and the retry used to win by arriving last, turning a page
       * that could have been retaken into nonsense the teacher had to read. If the retry cannot
       * match the pupil and the first attempt could, the retry is discarded.
       */
      const secondCheck = await compose(second.extraction);
      const keepFirst =
        firstCheck.identity.level !== "mismatch" && secondCheck.identity.level === "mismatch";
      if (!keepFirst) {
        extraction = second.extraction;
        provider = second.provider;
        model = second.model;
      } else {
        console.warn("[scan/extract] discarded the retry — it did not match this pupil", {
          studentId: input.studentId,
          captureId: input.captureId,
          first: firstCheck.identity.level,
          retry: secondCheck.identity.level,
          retryName: second.extraction.student?.fullName,
        });
      }
    }

    const finalCheck = await compose(extraction);
    const draft = advanceEnvelope(input.extracting, {
      status: "draft",
      // A real, DB-backed Marksheet — never the model's output. When composition fails the draft
      // still lands so the teacher can fix the rows, but `marksheet` stays null and errors show.
      marksheet: finalCheck.ok ? finalCheck.marksheet : null,
      extraction: { provider, model, reasoning: "none", attempts },
      validation: {
        errors: finalCheck.errors,
        warnings: [
          ...finalCheck.warnings,
          ...cellDiffs.map((diff) => `Attempts disagree: ${diff}`),
        ],
        lowConfidence: [
          ...finalCheck.lowConfidence,
          ...(extraction.pageConfidence === "low" ? ["page legibility was low"] : []),
        ],
      },
      paperIdentity: {
        ...finalCheck.paperIdentity,
        level: finalCheck.identity.level,
        similarity: finalCheck.identity.similarity,
      },
    });
    await writeScanEnvelope({ ...key, envelope: draft });

    console.info("[scan/extract] completed", {
      studentId: input.studentId,
      examTypeId: input.examTypeId,
      captureId: input.captureId,
      provider,
      model,
      attempts: attempts.length,
      records: extraction.records.length,
      validationErrors: finalCheck.errors.length,
      validationWarnings: finalCheck.warnings.length,
      elapsedMs: Date.now() - startedAt,
    });
  };

  let watchdog: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<"timeout">((resolve) => {
    watchdog = setTimeout(() => resolve("timeout"), EXTRACTION_WATCHDOG_MS);
  });

  try {
    const outcome = await Promise.race([work().then(() => "done" as const), timeout]);
    if (outcome === "timeout") {
      await fail(
        new Error(`Extraction exceeded ${EXTRACTION_WATCHDOG_MS} ms`),
        "EXTRACT_TIMEOUT",
        "Extraction took too long and was stopped. Try again."
      );
    }
  } catch (cause) {
    const isScanError = cause instanceof ScanExtractionError;
    await fail(
      cause,
      isScanError ? cause.code : "EXTRACT_FAILED",
      isScanError ? cause.message : "Extraction failed"
    );
  } finally {
    if (watchdog !== null) clearTimeout(watchdog);
  }
};
