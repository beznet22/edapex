import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { assertScanBudget, ScanSpendCapError, SPEND_REACHED } from "$lib/server/people/scan/scan-budget";
import { beginExtraction } from "$lib/server/people/scan/scan-extract-job";
import { readScanEnvelope, writeScanEnvelope } from "$lib/server/people/scan/scan-store";
import { advanceEnvelope } from "$lib/server/people/scan/scan-types";
import { canReExtract } from "$lib/server/people/scan/scan-status";
import {
  assertSameOrigin,
  guard,
  resolveScanRequest,
  ScanRequestError,
} from "$lib/server/people/scan/scan-request";

interface ExtractBody {
  studentId?: unknown;
  examTypeId?: unknown;
  captureId?: unknown;
}

const readBody = (value: unknown): { studentId: number; examTypeId: number; captureId: string } => {
  if (typeof value !== "object" || value === null) {
    throw new ScanRequestError("Invalid request body", 400);
  }
  const body = value as ExtractBody;
  const studentId = Number(body.studentId);
  const examTypeId = Number(body.examTypeId);
  const captureId = body.captureId;
  if (!Number.isInteger(studentId) || studentId <= 0) {
    throw new ScanRequestError("Invalid studentId", 400);
  }
  if (!Number.isInteger(examTypeId) || examTypeId <= 0) {
    throw new ScanRequestError("Invalid examTypeId", 400);
  }
  if (typeof captureId !== "string" || captureId.trim() === "") {
    throw new ScanRequestError("Invalid captureId", 400);
  }
  return { studentId, examTypeId, captureId: captureId.trim() };
};

export const POST: RequestHandler = async ({ request, url, locals }) =>
  guard(async () => {
    assertSameOrigin(request, url.origin);
    const context = await resolveScanRequest({ user: locals.user, url });
    const { studentId, examTypeId, captureId } = readBody(await request.json());

    const key = { studentId, examTypeId, academicId: context.academicId };
    const current = await readScanEnvelope(key);
    if (!current || current.captureId !== captureId || !current.document) {
      throw new ScanRequestError("Capture not found", 404);
    }

    /**
     * Re-extraction is a *draft* operation. Once a teacher has committed (or published) the marks,
     * running the model again would overwrite `draft` over `committed` with output that has never
     * been reviewed — silently reverting a verified marksheet. `Re-scan` goes through `capture`
     * instead, which is the intended path for a redo.
     */
    if (!canReExtract(current.status)) {
      throw new ScanRequestError(
        `Marks are already ${current.status}; re-scan instead of re-extracting`,
        409
      );
    }

    try {
      await assertScanBudget({ schoolId: context.schoolId });
    } catch (cause) {
      if (cause instanceof ScanSpendCapError) {
        const failed = advanceEnvelope(current, {
          status: "failed",
          failure: { message: cause.message, code: SPEND_REACHED, at: new Date().toISOString() },
        });
        await writeScanEnvelope({ ...key, envelope: failed });
        return json(
          { status: "failed", failure: failed.failure, code: SPEND_REACHED },
          { status: 402 }
        );
      }
      throw cause;
    }

    /**
     * Start the work, then answer before it finishes.
     *
     * The response used to wait 7–12 s for the model, which put a long-lived request between the
     * browser and the result — and anything that ended that connection (proxy timeout, phone
     * sleeping, restart) surfaced as `Failed to fetch` and discarded the work. The client already
     * polls `/draft` for the outcome, so the request has no reason to carry it.
     */
    const extracting = advanceEnvelope(current, {
      status: "extracting",
      validation: { errors: [], warnings: [], lowConfidence: [] },
    });

    const started = beginExtraction({
      studentId,
      examTypeId,
      academicId: context.academicId,
      schoolId: context.schoolId,
      staffId: context.staffId,
      captureId,
      extracting,
      documentPath: current.document.path,
    });

    if (!started) {
      // Two runs writing one envelope race, and the loser can overwrite a good draft with a worse
      // one. The caller polls `/draft` either way, so this is not an error for them to fix.
      throw new ScanRequestError("Extraction is already running for this capture", 409);
    }

    await writeScanEnvelope({ ...key, envelope: extracting });

    return json(
      { status: "extracting", captureId },
      { status: 202, headers: { "cache-control": "no-store" } }
    );
  });
