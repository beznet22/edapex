import {
  AssignmentRepository,
  AssignmentConflictError,
  AssignmentReplaceRequiredError,
  MAX_SECTIONS,
} from "$lib/server/repository/assignment.repo";
import { normalizeIds } from "$lib/server/repository/assignment-legacy.repo";
import { SubjectRepository } from "$lib/server/repository/subject.repo";
import { canSelfAssign, isAdminOrIt } from "$lib/server/people/people-access";
import { parseIdList } from "$lib/server/people/people-params";
import {
  formNumber,
  formString,
  isActiveClass,
  ownsActiveTeacher,
  requireManager,
  resolveAcademicId,
  staffProvider,
  type ActionResult,
} from "./people-action-context";
import type { AuthUser } from "$lib/types/auth-types";

/**
 * Create a class for the active year, with one to four sections.
 *
 * Admin-only: this changes the shape of the year for everyone, and the class list is what every
 * roster, offering and claim is built on.
 *
 * The sections are named `A`, `B`, `C`, `D` in order — the admin chooses *how many*, not what they
 * are called, so the names stay consistent with the rest of the year's data.
 */
export async function createClassAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<
  ActionResult & {
    classId?: number;
    className?: string;
    created?: boolean;
    /** Sections this call added to an existing class. */
    added?: string[];
    sections?: { sectionId: number; sectionName: string }[];
  }
> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const className = (formString(form, "className") ?? "").trim();
  if (className.length < 2) {
    return { ok: false, status: 400, error: "Enter a class name" };
  }

  const sectionCount = Number(formString(form, "sectionCount") ?? "1");
  if (!Number.isInteger(sectionCount) || sectionCount < 1 || sectionCount > MAX_SECTIONS) {
    return { ok: false, status: 400, error: `Choose between 1 and ${MAX_SECTIONS} sections` };
  }

  const academicId = await resolveAcademicId(context.provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  try {
    const result = await context.provider.getRepo(AssignmentRepository).createClass({
      schoolId: context.schoolId,
      academicId,
      className,
      sectionCount,
      actorId: context.user.id,
    });
    return {
      ok: true,
      classId: result.classId,
      className: result.className,
      created: result.created,
      added: result.added,
      sections: result.sections,
    };
  } catch {
    return { ok: false, status: 500, error: "Could not create the class" };
  }
}

export async function createOfferingsAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { created?: number; reactivated?: number; skipped?: number }> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const classId = formNumber(form, "classId");
  const sectionId = formNumber(form, "sectionId");
  if (classId <= 0 || sectionId <= 0) {
    return { ok: false, status: 400, error: "Select a class and section" };
  }

  const subjectIds = parseIdList(formString(form, "subjectIds"));
  if (subjectIds.length === 0) {
    return { ok: false, status: 400, error: "Select at least one subject" };
  }

  const academicId = await resolveAcademicId(context.provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }
  if (!(await isActiveClass(context.provider, context.schoolId, academicId, classId, sectionId))) {
    return { ok: false, status: 400, error: "That class is not active this year" };
  }

  try {
    const result = await context.provider.getRepo(AssignmentRepository).createOfferings({
      schoolId: context.schoolId,
      academicId,
      classId,
      sectionId,
      subjectIds,
      actorId: context.user.id,
    });
    return {
      ok: true,
      created: result.created,
      reactivated: result.reactivated,
      skipped: result.skipped,
    };
  } catch {
    return { ok: false, status: 500, error: "Could not create the class subjects" };
  }
}

/**
 * A subject that already belongs to a different teacher.
 *
 * Returned instead of a generic "confirm the replacement" so the dialog can name the teacher and
 * the subject, and let the admin decide per row — which is the actual question, and a checkbox
 * cannot express it.
 */
export interface AssignmentConflictDetail {
  offeringId: number;
  subjectName: string | null;
  teacherId: number | null;
  teacherName: string | null;
}

export async function assignTeacherAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<
  ActionResult & {
    updated?: number;
    skipped?: number;
    conflicts?: AssignmentConflictDetail[];
  }
> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const teacherId = formNumber(form, "teacherId");
  if (teacherId <= 0) return { ok: false, status: 400, error: "Select a teacher" };
  if (!(await ownsActiveTeacher(context.schoolId, teacherId))) {
    return { ok: false, status: 400, error: "That teacher is not active in your school" };
  }

  const offeringIds = parseIdList(formString(form, "offeringIds"));
  if (offeringIds.length === 0) {
    return { ok: false, status: 400, error: "Select at least one class subject" };
  }

  const academicId = await resolveAcademicId(context.provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  const replace = formString(form, "replace") === "true";
  try {
    const result = await context.provider.getRepo(AssignmentRepository).assignOfferingTeacher({
      schoolId: context.schoolId,
      academicId,
      offeringIds,
      teacherId,
      replace,
      actorId: context.user.id,
    });
    return { ok: true, updated: result.updated, skipped: result.skipped };
  } catch (error) {
    if (error instanceof AssignmentReplaceRequiredError) {
      /**
       * Name what is being taken over. The error carries the offering ids; resolving them here keeps
       * the dialog from needing a second request just to tell the admin whose subjects these are.
       */
      const conflicts = await context.provider
        .getRepo(AssignmentRepository)
        .describeOfferings({
          schoolId: context.schoolId,
          academicId,
          offeringIds: error.offeringIds,
        });

      return {
        ok: false,
        status: 409,
        error:
          conflicts.length === 0
            ? "One of these subjects already has a different teacher."
            : `${conflicts.length} subject${conflicts.length === 1 ? " already belongs" : "s already belong"} to another teacher.`,
        conflicts,
      };
    }
    if (error instanceof AssignmentConflictError) {
      return {
        ok: false,
        status: 400,
        error: "Duplicate active rows exist for one of these subjects. Resolve the conflict first.",
      };
    }
    return { ok: false, status: 500, error: "Could not assign the teacher" };
  }
}

export async function resolveConflictAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { deactivated?: number }> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const classId = formNumber(form, "classId");
  const sectionId = formNumber(form, "sectionId");
  const subjectId = formNumber(form, "subjectId");
  const keepRowId = formNumber(form, "keepRowId");
  if (classId <= 0 || sectionId <= 0 || subjectId <= 0 || keepRowId <= 0) {
    return { ok: false, status: 400, error: "Select the row to keep" };
  }

  const academicId = await resolveAcademicId(context.provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  try {
    const result = await context.provider.getRepo(AssignmentRepository).resolveConflict({
      schoolId: context.schoolId,
      academicId,
      classId,
      sectionId,
      subjectId,
      keepRowId,
      actorId: context.user.id,
    });
    return { ok: true, deactivated: result.deactivated };
  } catch {
    return { ok: false, status: 500, error: "Could not resolve the conflict" };
  }
}

/**
 * Clear the teacher from a class subject, keeping the subject.
 *
 * **Not** `deactivateAssignment`, which sets `active_status = 0` and therefore removes the subject
 * from the class entirely. "Unassign" means the offering goes back to having no teacher.
 */
export async function unassignTeacherAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const offeringId = formNumber(form, "offeringId");
  if (offeringId <= 0) return { ok: false, status: 400, error: "Select a class subject" };

  const academicId = await resolveAcademicId(context.provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  try {
    const result = await context.provider.getRepo(AssignmentRepository).clearOfferingTeacher({
      offeringId,
      schoolId: context.schoolId,
      academicId,
      actorId: context.user.id,
    });
    if (!result.cleared) {
      return { ok: false, status: 400, error: "That class subject has no teacher to remove" };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 500, error: "Could not unassign the teacher" };
  }
}

export async function deactivateAssignmentAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const offeringId = formNumber(form, "offeringId");
  if (offeringId <= 0) return { ok: false, status: 400, error: "Select an assignment" };

  const academicId = await resolveAcademicId(context.provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  try {
    const result = await context.provider.getRepo(AssignmentRepository).deactivateAssignment({
      offeringId,
      schoolId: context.schoolId,
      academicId,
      actorId: context.user.id,
    });
    if (!result.deactivated) {
      return { ok: false, status: 400, error: "That assignment is no longer active" };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 500, error: "Could not remove the assignment" };
  }
}

export async function selfAssignAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { assigned?: number }> {
  if (!user || !user.staffId) {
    return { ok: false, status: 403, error: "Not permitted" };
  }

  const schoolId = user.schoolId ?? 1;
  const provider = await staffProvider(user, schoolId);
  const academicId = await resolveAcademicId(provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  const eligibility = await provider
    .getRepo(AssignmentRepository)
    .getEligibility({ staffId: user.staffId, schoolId, academicId });

  if (
    !canSelfAssign({
      isAdminOrIt: isAdminOrIt(user),
      staffId: user.staffId,
      activeAssignments: eligibility.activeAssignments,
      staffActive: user.activeStatus !== 0,
    })
  ) {
    return {
      ok: false,
      status: 403,
      error: "Self-assignment is only available to staff with no active assignments",
    };
  }

  /**
   * Onboarding submits every class at once. A single `classId`/`subjectIds` pair is still accepted so
   * the one-class "Add class" path keeps working unchanged.
   */
  const classesJson = formString(form, "classes");
  const picks: { classId: number; sectionId: number; subjectIds: number[] }[] = [];

  if (classesJson !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(classesJson);
    } catch {
      return { ok: false, status: 400, error: "Could not read the selected classes" };
    }
    if (!Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "Could not read the selected classes" };
    }
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) {
        return { ok: false, status: 400, error: "Could not read the selected classes" };
      }
      const record = entry as Record<string, unknown>;
      const pickClassId = Number(record.classId);
      const pickSectionId = Number(record.sectionId);
      const rawSubjects = record.subjectIds;
      if (!Number.isInteger(pickClassId) || !Number.isInteger(pickSectionId)) {
        return { ok: false, status: 400, error: "Could not read the selected classes" };
      }
      if (!Array.isArray(rawSubjects)) {
        return { ok: false, status: 400, error: "Each class needs at least one subject" };
      }
      const pickSubjects = normalizeIds(rawSubjects.map((value) => Number(value)));
      if (pickSubjects.length === 0) {
        return { ok: false, status: 400, error: "Each class needs at least one subject" };
      }
      picks.push({ classId: pickClassId, sectionId: pickSectionId, subjectIds: pickSubjects });
    }
  } else {
    const classId = formNumber(form, "classId");
    const sectionId = formNumber(form, "sectionId");
    const subjectIds = parseIdList(formString(form, "subjectIds"));
    if (classId <= 0 || sectionId <= 0) {
      return { ok: false, status: 400, error: "Select a class and section" };
    }
    if (subjectIds.length === 0) {
      return { ok: false, status: 400, error: "Select at least one subject" };
    }
    picks.push({ classId, sectionId, subjectIds });
  }

  if (picks.length === 0) {
    return { ok: false, status: 400, error: "Select at least one class" };
  }

  for (const pick of picks) {
    if (!(await isActiveClass(provider, schoolId, academicId, pick.classId, pick.sectionId))) {
      return { ok: false, status: 400, error: "That class is not active this year" };
    }
  }

  try {
    const result = await provider.getRepo(AssignmentRepository).selfAssignMany({
      schoolId,
      academicId,
      staffId: user.staffId,
      picks,
      actorId: user.id,
    });
    return { ok: true, assigned: result.assigned };
  } catch (error) {
    if (error instanceof AssignmentConflictError) {
      return {
        ok: false,
        status: 409,
        error: "A subject here is already assigned. Ask an administrator to resolve the conflict.",
      };
    }
    return { ok: false, status: 500, error: "Could not complete the self-assignment" };
  }
}

/**
 * Add a subject to this year's catalogue.
 *
 * **Any signed-in staff member may do this**, not just a manager. A teacher setting up their classes
 * needs to name the subject they actually teach, and making them wait for an administrator is the
 * dead end that made a teacher's onboarding stop at "no subjects". The guard is not permission — it
 * is scope: the row is created in the caller's school and active year, and its code must be unused
 * *in that year*.
 *
 * A duplicate code is rejected rather than merged: two rows with the same code make the scanner
 * report "ambiguous" and block a whole subject's marks. Names are not unique-checked — the catalogue
 * already contains near-duplicates, and collapsing them is a decision a person should make.
 */
export async function createSubjectAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { subjectId?: number; subjectName?: string; subjectCode?: string }> {
  if (!user) return { ok: false, status: 403, error: "Not permitted" };

  const schoolId = user.schoolId ?? 1;
  const provider = await staffProvider(user, schoolId);
  const academicId = await resolveAcademicId(provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  const subjectName = formString(form, "subjectName").trim();
  const subjectCode = formString(form, "subjectCode").trim().toUpperCase();
  if (subjectName.length < 2) return { ok: false, status: 400, error: "Enter a subject name" };
  if (subjectCode.length === 0) return { ok: false, status: 400, error: "Enter a subject code" };

  const subjects = provider.getRepo(SubjectRepository);
  const conflict = await subjects.findCodeConflict({ schoolId, academicId, code: subjectCode });
  if (conflict) {
    return {
      ok: false,
      status: 409,
      error: `The code ${subjectCode} is already used by ${conflict.subjectName ?? "another subject"} this year`,
    };
  }

  const created = await subjects.createSubject({
    schoolId,
    academicId,
    subjectName,
    subjectCode,
    actorId: user.id,
  });
  return { ok: true, ...created };
}

/**
 * Rename a subject, or change its code, within the current year.
 *
 * Safe for a teacher to do because subjects are year-scoped and everything that consumes them —
 * marks, results, offerings, the scanner's prompt — resolves them by `subject_id`, reading the name
 * and code live from this row. There is no stored copy of the code to fall out of step.
 *
 * The one consequence worth stating: a subject is not owned by a class, so a rename is visible in
 * every class teaching it this year. `countSubjectOfferings` is reported back for the caller to show
 * before saving; it is a warning, not a block.
 */
export async function updateSubjectAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { affectedClasses?: number }> {
  if (!user) return { ok: false, status: 403, error: "Not permitted" };

  const schoolId = user.schoolId ?? 1;
  const provider = await staffProvider(user, schoolId);
  const academicId = await resolveAcademicId(provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  const subjectId = formNumber(form, "subjectId");
  if (subjectId <= 0) return { ok: false, status: 400, error: "Select a subject" };

  const subjectName = formString(form, "subjectName").trim();
  const subjectCode = formString(form, "subjectCode").trim().toUpperCase();
  if (subjectName.length < 2) return { ok: false, status: 400, error: "Enter a subject name" };
  if (subjectCode.length === 0) return { ok: false, status: 400, error: "Enter a subject code" };

  const subjects = provider.getRepo(SubjectRepository);
  // Ignore this row: an edit that leaves the code alone must not conflict with itself.
  const conflict = await subjects.findCodeConflict({
    schoolId,
    academicId,
    code: subjectCode,
    ignoreId: subjectId,
  });
  if (conflict) {
    return {
      ok: false,
      status: 409,
      error: `The code ${subjectCode} is already used by ${conflict.subjectName ?? "another subject"} this year`,
    };
  }

  const affectedClasses = await subjects.countOfferings({ subjectId, schoolId, academicId });
  const result = await subjects.updateSubject({
    subjectId,
    schoolId,
    academicId,
    subjectName,
    subjectCode,
    actorId: user.id,
  });
  if (!result.updated) {
    return { ok: false, status: 404, error: "That subject is not in this year's catalogue" };
  }
  return { ok: true, affectedClasses };
}

/**
 * Release a teacher from every class and subject they hold this year.
 *
 * Exists because onboarding is gated on `activeAssignments === 0`: a teacher who claimed the wrong
 * subjects cannot reach the wizard to fix it, and an admin had no way to reset them. Clearing only
 * some of their offerings would leave the gate shut, so this is all-or-nothing by design — the label
 * says so.
 *
 * The offerings themselves survive, with `teacher_id` back to NULL, so the classes keep their
 * subjects and any pupil attached to them is untouched. A different teacher can then pick them up, or
 * the teacher can re-claim through onboarding.
 */
export async function unassignStaffAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { cleared?: number }> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const staffId = formNumber(form, "staffId");
  if (staffId <= 0) return { ok: false, status: 400, error: "Select a staff member" };

  const academicId = await resolveAcademicId(context.provider);
  if (academicId === null) {
    return { ok: false, status: 400, error: "No active academic year" };
  }

  if (!(await ownsActiveTeacher(context.schoolId, staffId))) {
    return { ok: false, status: 400, error: "That staff member is not in your school" };
  }

  try {
    const result = await context.provider.getRepo(AssignmentRepository).clearTeacherOfferings({
      schoolId: context.schoolId,
      academicId,
      teacherId: staffId,
      actorId: context.user.id,
    });
    return { ok: true, cleared: result.cleared };
  } catch {
    return { ok: false, status: 500, error: "Could not unassign this teacher" };
  }
}
