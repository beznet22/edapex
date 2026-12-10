import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { createAssessmentServiceForRequest } from "$lib/server/service/assessment.service";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { assertScanScope } from "$lib/server/people/scan/scan-access";
import { readScanEnvelope } from "$lib/server/people/scan/scan-store";
import { guard, requireNumber, resolveScanRequest } from "$lib/server/people/scan/scan-request";

/**
 * Reads a marksheet back for the review grid.
 *
 * **The envelope wins whenever it exists, in every state — including states with no marksheet.** That
 * is the whole rule. It used to apply only to envelopes that carried a marksheet, and everything else
 * fell through to the committed result, which produced two failures that looked unrelated:
 *
 * - an extraction that was still running was reported as `committed`, so a client waiting for its
 *   own capture saw "already saved" six seconds in and the draft never appeared;
 * - a draft that composition had rejected (marksheet intentionally null, reason in `validation`) was
 *   reported as "nothing here", so the teacher saw an empty grid instead of the error.
 *
 * Both are the same mistake: an envelope that exists was being described as an envelope that does
 * not. Any state this endpoint invents on the envelope's behalf will eventually contradict it again,
 * so it now reports `status`, `marksheet` and `validation` exactly as stored.
 *
 * The committed result is only read when there is **no envelope at all** — the ~648 students whose
 * marks predate the scanner and were never scanned, whose rows have `sm_result_stores` data but no
 * `teacher_remarks.metadata`.
 */
export const GET: RequestHandler = async ({ url, locals }) =>
  guard(async () => {
    const context = await resolveScanRequest({ user: locals.user, url });
    const studentId = requireNumber(url.searchParams.get("student"), "student");
    const examTypeId = requireNumber(url.searchParams.get("exam"), "exam");

    await assertScanScope({
      user: locals.user,
      studentId,
      examTypeId,
      schoolId: context.schoolId,
      academicId: context.academicId,
      allowedClassSections: context.allowedClassSections,
    });

    const envelope = await readScanEnvelope({
      studentId,
      examTypeId,
      academicId: context.academicId,
    });

    if (envelope) {
      return json(
        {
          status: envelope.status,
          marksheet: envelope.marksheet ?? null,
          warnings: envelope.validation.warnings,
          errors: envelope.validation.errors,
          lowConfidence: envelope.validation.lowConfidence,
          failure: envelope.failure,
          captureId: envelope.captureId,
          // `published` is read-only: changing a result a parent already received must go through
          // `Edit & Re-publish`, which re-sends the PDF.
          readOnly: envelope.status === "published",
          paperIdentity: envelope.paperIdentity ?? null,
          imageUrl:
            envelope.document && envelope.status !== "queued"
              ? `/api/people/marks/image/${envelope.captureId}?student=${studentId}&exam=${examTypeId}`
              : null,
        },
        { headers: { "cache-control": "no-store" } }
      );
    }

    // No envelope: a result saved before the scanner existed. `examId` here is the TERM id
    // (`sm_exam_types`), not `sm_exams.id` — see the note in scan-publish.ts.
    const assessment = await createAssessmentServiceForRequest(
      createTenantContext({
        schoolId: context.schoolId,
        userId: context.user.id,
        staffId: context.user.staffId,
        academicId: context.academicId,
        examTypeId,
        studentId,
      })
    );
    const committed = await assessment.getStudentResult({
      id: studentId,
      examId: examTypeId,
      withImages: true,
    });

    if (committed) {
      return json(
        {
          status: "committed",
          marksheet: committed,
          warnings: [],
          errors: [],
          lowConfidence: [],
          failure: null,
          // Not a capture: claiming an id here is what let a client mistake this row for its own.
          captureId: null,
          readOnly: false,
          // Legacy committed rows predate the envelope, so there is nothing the paper said.
          paperIdentity: null,
          imageUrl: null,
        },
        { headers: { "cache-control": "no-store" } }
      );
    }

    return json(
      {
        status: "not_uploaded",
        marksheet: null,
        warnings: [],
        errors: [],
        lowConfidence: [],
        failure: null,
        captureId: null,
        readOnly: false,
        paperIdentity: null,
        imageUrl: null,
      },
      { headers: { "cache-control": "no-store" } }
    );
  });
