import { fail } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import { actionFailure, requireManager, type ActionContext } from "../people-action-context";
import { createStudentAction } from "../people-student-actions";
import { AdmissionService } from "$lib/server/promotions/admission.service";
import { buildStudentPrefill } from "$lib/server/promotions/admission-prefill";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { parseRegister, type RegisterRow } from "$lib/server/promotions/register-parse";
import { pickSourceYear, resolveTargetYear } from "$lib/promotions/year-target";
import type { AdmissionCandidate } from "$lib/server/promotions/admission.service";

/**
 * `/people/admission` — the new-pupil intake.
 *
 * Reads the new-students export, shows who is not yet on file, and admits one pupil at a time. There
 * is **no staging table**: progress is derived from whether a pupil exists, so a clerk who admits part
 * of the list and closes the tab returns to exactly the remainder.
 *
 * The file arrives through a form action, not an API route. `request.formData()` yields a `File`
 * directly, the response reuses the `ActionResult` envelope, and SvelteKit re-runs `load` afterwards so
 * the list rebuilds without an explicit invalidate.
 */

/** 5 MB. The export is ~20 KB; the global 25 MB body cap is far too loose for a CSV. */
const MAX_BYTES = 5 * 1024 * 1024;

/** Where the curated export lives in the repo, used when nothing has been uploaded this session. */
const SEED_FILE = "docs/people-page/assets/LLA_New_Students_2026.csv";

/**
 * The parsed rows, keyed by school.
 *
 * In-memory on purpose: the file is 116 rows and re-reading it per request from disk is not possible
 * in production, where `docs/` is not copied into the image. The clerk uploads it once per session,
 * and the admission state itself lives in `sm_students`.
 */
const uploaded = new Map<number, { rows: RegisterRow[]; filename: string; warnings: number }>();

export const load: PageServerLoad = async ({ locals, parent }) => {
  const { prelude } = await parent();
  const { schoolId } = prelude;
  const context = await requireManager(locals.user);
  if (!context) {
    return {
      allowed: false,
      blocked: null,
      filename: null,
      warnings: 0,
      target: null,
      candidates: [] as AdmissionCandidate[],
      totals: { total: 0, ready: 0, blocked: 0, admitted: 0 },
    };
  }

  const service = new AdmissionService(context.provider);
  const claim = new ClaimService(context.provider);

  const years = await claim.listAcademicYears(schoolId);
  const resolved = resolveTargetYear(years);
  const enrollment = await claim.listYearEnrollmentCounts(schoolId);
  const source = resolved.ok ? pickSourceYear(resolved.year, years, enrollment) : null;

  if (!resolved.ok || !source) {
    return {
      allowed: true,
      blocked:
        !resolved.ok
          ? resolved.reason === "no-active"
            ? "No academic year is active. Run New year first."
            : resolved.reason === "multiple-active"
              ? "More than one year is marked active. Leave only the new year active."
              : "The active year has no classes yet. Finish running New year for it."
          : "There is no earlier year to compare against.",
      filename: null,
      warnings: 0,
      target: null,
      candidates: [] as AdmissionCandidate[],
      totals: { total: 0, ready: 0, blocked: 0, admitted: 0 },
    };
  }

  const upload = uploaded.get(schoolId);
  const rows = upload?.rows ?? [];

  const candidates = await service.listCandidates({ schoolId, rows });
  const classes = await claim.listClassSections({
    schoolId,
    academicId: resolved.year.id,
  });

  return {
    allowed: true,
    blocked: null,
    filename: upload?.filename ?? null,
    warnings: upload?.warnings ?? 0,
    target: {
      id: resolved.year.id,
      title: resolved.year.title,
      sourceTitle: source.title,
      classes,
    },
    candidates,
    totals: {
      total: candidates.length,
      ready: candidates.filter((row) => row.blocker === null).length,
      blocked: candidates.filter((row) => row.blocker !== null).length,
      admitted: candidates.filter((row) => row.admitted).length,
    },
  };
};

/**
 * Parse an uploaded export against the **target year's** class names.
 *
 * The class list is required rather than optional: `MIDDLE BASIC 6` carries no section letter while
 * `MIDDLE BASIC 5A` does, and only the real list can tell them apart.
 */
async function readUpload(
  context: ActionContext,
  file: File
): Promise<{ ok: true; rows: RegisterRow[]; warnings: number } | { ok: false; error: string }> {
  if (file.size > MAX_BYTES) {
    return { ok: false, error: "That file is larger than 5 MB — is it the right export?" };
  }
  const name = file.name.toLowerCase();
  const type = file.type;
  const isCsv =
    name.endsWith(".csv") || type === "text/csv" || type === "application/vnd.ms-excel";
  if (!isCsv) return { ok: false, error: "Upload the register as a .csv file" };

  const claim = new ClaimService(context.provider);
  const years = await claim.listAcademicYears(context.schoolId);
  const resolved = resolveTargetYear(years);
  if (!resolved.ok) {
    return { ok: false, error: "The active year is not ready — run New year first" };
  }

  const classes = await claim.listClassSections({
    schoolId: context.schoolId,
    academicId: resolved.year.id,
  });
  const classNames = classes
    .map((row) => (row.className ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const parsed = parseRegister(await file.text(), classNames);
  if (parsed.error) return { ok: false, error: parsed.error };

  return { ok: true, rows: parsed.rows, warnings: parsed.warnings.length };
}

export const actions: Actions = {
  /**
   * The write itself, shared with `/people`.
   *
   * The Add student dialog posts to `?/createStudent` — a **relative** action URL, so it resolves
   * against whichever route hosts the dialog. That worked on `/people` and 404'd here, because this
   * route only declared `upload`, `useSeed` and `prefill`. The dialog is the same component in both
   * places, so the action has to be reachable from both.
   *
   * Delegates to `createStudentAction` rather than reimplementing: the parent resolution, the
   * name-clash check and the password handling must not drift between the two entry points.
   */
  createStudent: async ({ request, locals }) => {
    const result = await createStudentAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return {
      success: true,
      studentId: result.studentId,
      studentPassword: result.studentPassword,
      parentPassword: result.parentPassword,
    };
  },

  /** Replace the working set with a fresh export. */
  upload: async ({ request, locals }) => {
    const context = await requireManager(locals.user);
    if (!context) return fail(403, { error: "Not permitted" });

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return fail(400, { error: "Choose a CSV file first" });

    const parsed = await readUpload(context, file);
    if (!parsed.ok) return fail(400, { error: parsed.error });

    uploaded.set(context.schoolId, {
      rows: parsed.rows,
      filename: file.name,
      warnings: parsed.warnings,
    });
    return { success: true, imported: parsed.rows.length, warnings: parsed.warnings };
  },

  /** Place the bundled export, so the page is usable without a file to hand. */
  useSeed: async ({ locals }) => {
    const context = await requireManager(locals.user);
    if (!context) return fail(403, { error: "Not permitted" });

    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    let text: string;
    try {
      text = await readFile(join(process.cwd(), SEED_FILE), "utf8");
    } catch {
      return fail(404, {
        error: "The bundled export is not present on this server. Upload the CSV instead.",
      });
    }

    const claim = new ClaimService(context.provider);
    const years = await claim.listAcademicYears(context.schoolId);
    const resolved = resolveTargetYear(years);
    if (!resolved.ok) return fail(400, { error: "The active year is not ready — run New year first" });

    const classes = await claim.listClassSections({
      schoolId: context.schoolId,
      academicId: resolved.year.id,
    });
    const parsed = parseRegister(
      text,
      classes.map((row) => (row.className ?? "").replace(/\s+/g, " ").trim()).filter(Boolean)
    );
    if (parsed.error) return fail(400, { error: parsed.error });

    uploaded.set(context.schoolId, {
      rows: parsed.rows,
      filename: "LLA_New_Students_2026.csv",
      warnings: parsed.warnings.length,
    });
    return { success: true, imported: parsed.rows.length, warnings: parsed.warnings.length };
  },

  /**
   * The full register row, resolved for the Add student modal.
   *
   * The modal is the one place a pupil is written, so the admission page no longer admits anything
   * itself — it hands over the row and the clerk confirms in the same dialog they would use to add
   * a pupil by hand. That removes the second write path and means a clash, a sibling link and the
   * passwords-once panel behave identically however the pupil arrived.
   */
  prefill: async ({ request, locals }) => {
    const context = await requireManager(locals.user);
    if (!context) return fail(403, { error: "Not permitted" });

    const form = await request.formData();
    const line = Number(form.get("line"));
    if (!Number.isInteger(line) || line <= 0) return fail(400, { error: "Pick a pupil" });

    /*
     * The register lives in memory for the session. If the server restarted or the clerk's session
     * was replaced, the row is gone — saying so is better than opening a modal with blanks that
     * look like a parse failure.
     */
    const upload = uploaded.get(context.schoolId);
    const row = upload?.rows.find((candidate) => candidate.line === line);
    if (!row) {
      return fail(404, { error: "That row is no longer loaded — upload the file again" });
    }

    const claim = new ClaimService(context.provider);
    const years = await claim.listAcademicYears(context.schoolId);
    const resolved = resolveTargetYear(years);
    if (!resolved.ok) return fail(400, { error: "The active year is not ready" });

    const classes = await claim.listClassSections({
      schoolId: context.schoolId,
      academicId: resolved.year.id,
    });

    const prefill = await buildStudentPrefill({
      provider: context.provider,
      row,
      schoolId: context.schoolId,
      academicId: resolved.year.id,
      classes,
    });

    return { success: true, prefill };
  },
};
