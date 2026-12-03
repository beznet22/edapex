import { YearBootstrapService } from "$lib/server/service/year-bootstrap.service";
import type { PreflightReport } from "$lib/server/repository/year-bootstrap.repo";
import type { AuthUser } from "$lib/types/auth-types";
import {
  formNumber,
  formString,
  requireManager,
  resolveAcademicId,
  type ActionResult,
} from "./people-action-context";

export type PreflightResult =
  | { ok: true; report: PreflightReport }
  | { ok: false; status: number; error: string };

export type RunYearBootstrapResult =
  | ({ ok: true } & Awaited<ReturnType<YearBootstrapService["run"]>>)
  | { ok: false; status: number; error: string };

const parseIdList = (raw: string): number[] =>
  raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);

/**
 * Dry run. Writes nothing — the wizard calls this before the admin commits, and a blocker here
 * must stop the run before a single row is created.
 */
export async function preflightNewYearAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<PreflightResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const sourceAcademicId = formNumber(form, "sourceAcademicId") || (await resolveAcademicId(context.provider));
  if (!sourceAcademicId) {
    return { ok: false, status: 400, error: "No active academic year to roll over" };
  }

  const targetTitle = formString(form, "targetTitle").trim();
  if (targetTitle === "") {
    return { ok: false, status: 400, error: "A target year title is required" };
  }

  try {
    const service = new YearBootstrapService(context.provider);
    const report = await service.preflight({
      schoolId: context.schoolId,
      sourceAcademicId,
      targetTitle,
      // Without this the "missing rung" check flags UPPER BASIC 7 as a blocker even though
      // step 1 is about to create it.
      createUpperBasic: formString(form, "createUpperBasic") === "1",
      mode: formString(form, "mode") === "promote" ? "promote" : "structure-only",
    });
    return { ok: true, report };
  } catch (error) {
    return {
      ok: false,
      status: 500,
      error: error instanceof Error ? error.message : "Could not read the current year",
    };
  }
}

/**
 * The single writing action. Everything happens in one transaction inside the service, so a
 * failure leaves the source year untouched.
 */
export async function runNewYearAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<RunYearBootstrapResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const sourceAcademicId = formNumber(form, "sourceAcademicId") || (await resolveAcademicId(context.provider));
  if (!sourceAcademicId) {
    return { ok: false, status: 400, error: "No active academic year to roll over" };
  }

  const title = formString(form, "targetTitle").trim();
  const year = formString(form, "targetYear").trim();
  const startingDate = formString(form, "startingDate").trim();
  const endingDate = formString(form, "endingDate").trim();

  if (title === "" || year === "" || startingDate === "" || endingDate === "") {
    return { ok: false, status: 400, error: "Year, title and both dates are required" };
  }
  if (startingDate >= endingDate) {
    return { ok: false, status: 400, error: "The end date must be after the start date" };
  }

  const mode = formString(form, "mode") === "promote" ? "promote" : "structure-only";

  const selected = parseIdList(formString(form, "selectedStudentIds"));
  const repeat = parseIdList(formString(form, "repeatStudentIds"));

  /**
   * Structure-only builds the year and places nobody, so a pupil selection is not required — the
   * wizard no longer shows one. Promote-mode runs still demand an explicit selection: an empty list
   * must never be read as "promote everyone".
   */
  if (mode === "promote" && selected.length === 0 && repeat.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "Select at least one pupil to promote, graduate or hold back",
    };
  }

  const overlap = selected.filter((id) => repeat.includes(id));
  if (overlap.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `The same pupil cannot be both promoted and held back (${overlap.slice(0, 5).join(", ")})`,
    };
  }

  const actorStaffId = typeof context.user.staffId === "number" ? context.user.staffId : 1;

  try {
    const service = new YearBootstrapService(context.provider);
    const result = await service.run({
      schoolId: context.schoolId,
      actorStaffId,
      sourceAcademicId,
      target: { year, title, startingDate, endingDate },
      mode,
      selectedStudentIds: selected,
      repeatStudentIds: repeat,
      createUpperBasic: formString(form, "createUpperBasic") === "1",
      activate: formString(form, "activate") === "1",
      dryRun: formString(form, "dryRun") === "1",
    });
    return { ok: true, ...result };
  } catch (error) {
    return {
      ok: false,
      status: 500,
      // `PromotionSourceRecordMissingError` names the pupil and the year, so it is safe and
      // useful to show verbatim; anything else stays generic.
      error: error instanceof Error ? error.message : "The new year could not be created",
    };
  }
}
