import { and, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { smStaffs } from "$lib/server/db/sms-schema";
import { ParentRepository } from "$lib/server/repository/parent.repo";
import { DEFAULT_STAFF_PASSWORD, StaffRepository } from "$lib/server/repository/staff.repo";
import { AuthRepository } from "$lib/server/repository/auth.repo";
import { hashPwd } from "$lib/server/helpers/utils";
import { validateParentContact, validateStaffInput } from "$lib/server/people/people-format";
import {
  formNumber,
  formString,
  ownsStaffRow,
  requireManager,
  requireStaff,
  type ActionFailure,
  type ActionResult,
} from "./people-action-context";
import { ClaimService, AlreadyClaimedError } from "$lib/server/promotions/claim.service";
import { ResultsRepository } from "$lib/server/repository/result.repo";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { canScanStudent } from "$lib/server/people/scan/scan-access";
import { isAdminOrIt } from "$lib/server/people/people-access";
import { log } from "$lib/server/audit-log";
import { pickSourceYear, resolveTargetYear } from "$lib/promotions/year-target";

import type { AuthUser } from "$lib/types/auth-types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Who may change a parent's phone number.
 *
 * Managers only. Anyone on the roster may fix an email — that is the delivery channel — but the
 * phone is the number the school itself calls, so it is not a free-for-all.
 */
function canManageParentContact(user: AuthUser | null | undefined): boolean {
  if (!user) return false;
  if (user.isAdministrator === true) return true;
  return user.designation === "admin" || user.designation === "it" || user.designation === "it_support";
}

function validatePartialIdentity(fields: {
  firstName: string;
  lastName: string;
  email: string;
}): string | null {
  const firstName = fields.firstName.trim();
  const lastName = fields.lastName.trim();
  const email = fields.email.trim().toLowerCase();

  if (firstName && firstName.length > 100) return "First name is too long";
  if (lastName && lastName.length > 100) return "Last name is too long";
  if (email) {
    if (email.length > 50) return "Email must be 50 characters or fewer";
    if (!EMAIL_RE.test(email)) return "Enter a valid email address";
  }
  if (!firstName && !lastName && !email) return "Change at least one field";
  return null;
}

function mapError(error: unknown): ActionResult {
  const message = error instanceof Error ? error.message : "";
  if (message === "USER_EXISTS") {
    return { ok: false, status: 400, error: "A login with that email already exists" };
  }
  if (message === "STAFF_NOT_FOUND") {
    return { ok: false, status: 400, error: "That staff member no longer exists" };
  }
  if (message === "USER_NOT_FOUND") {
    return { ok: false, status: 400, error: "That staff member has no login to update" };
  }
  return { ok: false, status: 500, error: "Could not save the staff change" };
}

export async function createStaffAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { password?: string; usedDefaultPassword?: boolean }> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const input = validateStaffInput({
    firstName: formString(form, "firstName"),
    lastName: formString(form, "lastName"),
    email: formString(form, "email"),
    mobile: formString(form, "mobile"),
    designationId: formNumber(form, "designationId"),
    departmentId: formNumber(form, "departmentId"),
    roleId: formNumber(form, "roleId"),
    genderId: formNumber(form, "genderId"),
    qualification: formString(form, "qualification") || undefined,
    experience: formString(form, "experience") || undefined,
  });
  if (!input.ok) return { ok: false, status: 400, error: input.error };

  try {
    const created = await context.provider.getRepo(StaffRepository).createStaff({
      ...input.value,
      mobile: input.value.mobile ?? "",
      schoolId: context.schoolId,
      useDefaultPassword: form.get("useDefaultPassword") === "on",
    });
    return {
      ok: true,
      password: created.password,
      usedDefaultPassword: created.usedDefaultPassword,
    };
  } catch (error) {
    return mapError(error);
  }
}

export async function updateStaffAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const staffId = formNumber(form, "staffId");
  if (staffId <= 0) return { ok: false, status: 400, error: "Select a staff member" };
  if (!(await ownsStaffRow(context.schoolId, staffId))) {
    return { ok: false, status: 400, error: "That staff member is not in your school" };
  }

  const firstName = formString(form, "firstName");
  const lastName = formString(form, "lastName");
  const email = formString(form, "email");
  const invalid = validatePartialIdentity({ firstName, lastName, email });
  if (invalid) return { ok: false, status: 400, error: invalid };

  try {
    await context.provider.getRepo(StaffRepository).updateStaff({
      staffId,
      firstName: firstName.trim() || undefined,
      lastName: lastName.trim() || undefined,
      email: email.trim().toLowerCase() || undefined,
      mobile: formString(form, "mobile").trim() || undefined,
      qualification: formString(form, "qualification").trim() || undefined,
      experience: formString(form, "experience").trim() || undefined,
    });
    return { ok: true };
  } catch (error) {
    return mapError(error);
  }
}

/**
 * Resets a staff member's password to the shared default.
 *
 * The case this exists for: an admin tries to add someone, is told the email already exists, and has
 * no way forward — the account is real but the person cannot sign in. Before this, the only recovery
 * was editing the database.
 *
 * Resetting is a manager action, and it deliberately re-arms the forced-change prompt:
 * `chosenByUser: false` sets `is_registered = 0`, so the staff member must pick their own password at
 * next sign-in. Handing out a shared password without that would leave every reset account on the
 * known default.
 */
export async function resetStaffPasswordAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult & { password?: string }> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Only an administrator can reset a password" };

  const staffId = formNumber(form, "staffId");
  if (staffId <= 0) return { ok: false, status: 400, error: "Select a staff member" };
  if (!(await ownsStaffRow(context.schoolId, staffId))) {
    return { ok: false, status: 400, error: "That staff member is not in your school" };
  }

  const staff = await context.provider.getRepo(StaffRepository).getById(staffId);
  if (!staff?.userId) {
    return { ok: false, status: 400, error: "That staff member has no login to reset" };
  }

  try {
    await context.provider
      .getRepo(AuthRepository)
      .updateUserPassword(staff.userId, hashPwd(DEFAULT_STAFF_PASSWORD), { chosenByUser: false });
    return { ok: true, password: DEFAULT_STAFF_PASSWORD };
  } catch {
    return { ok: false, status: 500, error: "Could not reset that password" };
  }
}

export async function deactivateStaffAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const staffId = formNumber(form, "staffId");
  if (staffId <= 0) return { ok: false, status: 400, error: "Select a staff member" };
  if (!(await ownsStaffRow(context.schoolId, staffId))) {
    return { ok: false, status: 400, error: "That staff member is not in your school" };
  }

  try {
    await context.provider.getRepo(StaffRepository).updateStaffStatus({ teacherId: staffId, active: false });
    return { ok: true };
  } catch (error) {
    return mapError(error);
  }
}

export async function updateParentContactAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireStaff(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const parentId = formNumber(form, "parentId");
  if (parentId <= 0) return { ok: false, status: 400, error: "Select a parent" };

  const validation = validateParentContact({
    guardianEmail: formString(form, "guardianEmail"),
    guardianMobile: formString(form, "guardianMobile"),
  });
  if (!validation.ok) return { ok: false, status: 400, error: validation.error };

  /**
   * A changed address must be Gmail.
   *
   * Google SMTP is what delivers results, and it will not deliver to Yahoo — which is the entire
   * reason this page exists. Accepting another non-Gmail address would look like a fix and change
   * nothing, so the write is refused rather than silently ineffective. An *unchanged* address is
   * left alone: a parent copied from an older record may still be on Yahoo, and blocking the edit of
   * their phone number until they also change their email would be a trap.
   *
   * Enforced here, not only in the dialog — a browser check is a convenience, not a rule.
   */
  const parentRepo = context.provider.getRepo(ParentRepository);
  const existing = await parentRepo.getContact({ parentId, schoolId: context.schoolId });
  if (!existing) {
    return { ok: false, status: 404, error: "That parent is not in your school" };
  }

  const nextEmail = validation.value.guardianEmail;
  const emailChanged =
    (nextEmail ?? "").toLowerCase() !== (existing.email ?? "").toLowerCase();

  if (emailChanged && nextEmail !== null && !nextEmail.toLowerCase().endsWith("@gmail.com")) {
    return {
      ok: false,
      status: 400,
      error: "Results are delivered through Google SMTP, which cannot reach Yahoo. Enter a Gmail address.",
    };
  }

  /**
   * Teachers may correct an address for a parent they can already see; the phone number stays
   * manager-only, because it is the number the school itself calls.
   */
  if (!canManageParentContact(user)) {
    if ((validation.value.guardianMobile ?? "") !== (existing.mobile ?? "")) {
      return { ok: false, status: 403, error: "Only an administrator can change a phone number" };
    }
  }

  try {
    const result = await parentRepo.updateContact({
      parentId,
      schoolId: context.schoolId,
      guardianEmail: validation.value.guardianEmail,
      guardianMobile: validation.value.guardianMobile,
    });
    if (result.updated === 0) {
      return { ok: false, status: 400, error: "That parent is not in your school" };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 500, error: "Could not update the parent contact" };
  }
}


/**
 * Merge one duplicate parent record into another, moving its pupils across.
 *
 * Manager-only, unlike a contact edit: re-parenting a child changes who their guardian is, and it
 * is not obvious on the pupil's record afterwards. The source row is retired rather than deleted,
 * so this is reversible and no history is destroyed.
 *
 * Refuses to retire a record that still has pupils unless it is merging — the repository enforces
 * the same rule, and the check is repeated here so the error names the reason.
 */
export async function mergeParentRecordsAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Only an administrator can merge parents" };

  const keepParentId = formNumber(form, "keepParentId");
  const retireParentId = formNumber(form, "retireParentId");
  if (keepParentId <= 0 || retireParentId <= 0) {
    return { ok: false, status: 400, error: "Choose the record to keep and the one to retire" };
  }
  if (keepParentId === retireParentId) {
    return { ok: false, status: 400, error: "Choose two different records" };
  }

  try {
    const result = await context.provider.getRepo(ParentRepository).mergeAndRetire({
      schoolId: context.schoolId,
      keepParentId,
      retireParentId,
    });
    return { ok: true, movedPupils: result.movedPupils } as ActionResult & {
      movedPupils: number;
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "PARENT_NOT_FOUND") {
      return { ok: false, status: 404, error: "That parent is not in your school" };
    }
    return { ok: false, status: 500, error: "Could not merge those parent records" };
  }
}

/**
 * Retire a duplicate parent record that has no pupils.
 *
 * The safe half of the cleanup: nothing to re-parent, so nothing can be lost. Its login is retired
 * too, but only when no other active parent row shares it — several records here do, and
 * deactivating a shared account would lock out children unrelated to this cleanup.
 */
export async function retireParentRecordAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Only an administrator can retire a parent" };

  const parentId = formNumber(form, "parentId");
  if (parentId <= 0) return { ok: false, status: 400, error: "Select a parent" };

  try {
    const result = await context.provider.getRepo(ParentRepository).retireEmptyParent({
      schoolId: context.schoolId,
      parentId,
    });
    return { ok: true, userRetired: result.userRetired } as ActionResult & {
      userRetired: boolean;
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "PARENT_HAS_PUPILS") {
      return {
        ok: false,
        status: 400,
        error: "That record still has pupils. Merge it into another record instead.",
      };
    }
    if (message === "PARENT_NOT_FOUND") {
      return { ok: false, status: 404, error: "That parent is not in your school" };
    }
    return { ok: false, status: 500, error: "Could not retire that parent record" };
  }
}

/**
 * Claim one pupil into one class — the Students tab's only write.
 *
 * Two independent guarantees, and they are not interchangeable:
 *
 *   1. **The class must be one the teacher teaches.** Without this a teacher could post any class id
 *      and fill a colleague's register. Admin claims are allowed anywhere, which the leftovers audit
 *      needs.
 *   2. **The pupil must not already be enrolled.** A pre-check gives a readable message; the unique
 *      index (`uniq_default_per_year`) is what actually holds under two simultaneous claims, and its
 *      duplicate-key error is mapped to the same message a human can act on.
 */
export async function claimStudentAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireStaff(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const studentId = formNumber(form, "studentId");
  const classId = formNumber(form, "classId");
  const sectionId = formNumber(form, "sectionId");
  if (!studentId || !classId || !sectionId) {
    return { ok: false, status: 400, error: "Pick a pupil and a class" };
  }

  const service = new ClaimService(context.provider);
  const schoolId = context.schoolId;
  const staffId = user?.staffId ?? null;
  const isAdmin = isAdminOrIt(user);

  const years = await service.listAcademicYears(schoolId);
  const target = resolveTargetYear(years);
  if (!target.ok) {
    return { ok: false, status: 400, error: "The active year is not ready — run New year first" };
  }

  const enrollment = await service.listYearEnrollmentCounts(schoolId);
  const source = pickSourceYear(target.year, years, enrollment);
  if (!source) {
    return { ok: false, status: 400, error: "There is no previous year to claim pupils from" };
  }

  const teachable = await service.teachableClasses({
    staffId,
    schoolId,
    academicId: target.year.id,
    isAdmin,
  });
  const allowed = teachable.some(
    (option) => option.classId === classId && option.sectionId === sectionId
  );
  if (!allowed) {
    return { ok: false, status: 403, error: "You do not teach that class" };
  }

  try {
    await service.claim({
      studentId,
      classId,
      sectionId,
      targetAcademicId: target.year.id,
      sourceAcademicId: source.id,
    });
    return { ok: true };
  } catch (error: unknown) {
    if (error instanceof AlreadyClaimedError) {
      return { ok: false, status: 409, error: "That pupil has already been claimed" };
    }
    // The unique index firing means another teacher won the same race, which reads to the user as
    // exactly the same thing.
    const code = (error as { cause?: { code?: string } })?.cause?.code;
    if (code === "ER_DUP_ENTRY") {
      return { ok: false, status: 409, error: "That pupil has already been claimed" };
    }
    const message = error instanceof Error ? error.message : "";
    if (message.includes("no current enrollment record")) {
      return {
        ok: false,
        status: 409,
        error: "That pupil has no record in the previous year — register them instead",
      };
    }
    return { ok: false, status: 500, error: "Could not claim that pupil" };
  }
}

/**
 * Move a pupil who has already been claimed into a different class.
 *
 * **Deliberately permissive about ownership.** The system has no way to prove which teacher a pupil
 * belongs to — there is no assignment of pupils to staff, only of staff to subjects. Asking it to
 * guess would block the person who is right and let the system defend a mistake.
 *
 * So: any teacher may transfer **into a class they teach**, and an admin anywhere. A wrong transfer is
 * reversible by the same action; a teacher whose pupil was taken can simply take them back. What makes
 * that safe is `promoted_by`: every claim and transfer names its actor, so a disputed move can be
 * traced and settled by a person.
 *
 * What is *not* allowed is moving a pupil out into nothing — that is unassigning, which belongs to the
 * leftovers audit, not to a teacher.
 */
export async function transferStudentAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireStaff(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const studentId = formNumber(form, "studentId");
  const classId = formNumber(form, "classId");
  const sectionId = formNumber(form, "sectionId");
  if (!studentId || !classId || !sectionId) {
    return { ok: false, status: 400, error: "Pick a pupil and a class" };
  }

  const service = new ClaimService(context.provider);
  const staffId = user?.staffId ?? null;
  const isAdmin = isAdminOrIt(user);

  const years = await service.listAcademicYears(context.schoolId);
  const target = resolveTargetYear(years);
  if (!target.ok) {
    return { ok: false, status: 400, error: "The active year is not ready" };
  }

  // Same rule as claiming: only into a class you actually teach, unless you are an admin.
  const teachable = await service.teachableClasses({
    staffId,
    schoolId: context.schoolId,
    academicId: target.year.id,
    isAdmin,
  });
  const allowed = teachable.some(
    (option) => option.classId === classId && option.sectionId === sectionId
  );
  if (!allowed) {
    return { ok: false, status: 403, error: "You do not teach that class" };
  }

  try {
    await service.transfer({
      studentId,
      classId,
      sectionId,
      targetAcademicId: target.year.id,
      teacherId: staffId,
    });
    return { ok: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("no enrolment")) {
      return { ok: false, status: 409, error: "That pupil is not enrolled in the current year" };
    }
    return { ok: false, status: 500, error: "Could not move that pupil" };
  }
}

/**
 * Undo a claim, returning the pupil to the pool.
 *
 * The inverse of a claim: `ClaimService.release` deletes the target-year record, restores the source
 * record and drops the promotion row, so the pupil reappears in the pool for someone else to take.
 *
 * **Scope: the roster, not the claimant.** A roster can have several teachers assigned to it, and
 * any of them may demote a pupil on it — they already see that pupil in their own roster, so
 * demotion is the same power as every other row action. The check is therefore
 * "is this pupil in a class/section you teach this year", which `canScanStudent` already decides for
 * every other row action. Enforcing *ownership* instead would be a guess: the schema records
 * staff→subject assignments, never pupil→staff, so `promoted_by` is the only trace of who claimed
 * whom, and it is an audit trail rather than an authority.
 */
export async function demoteStudentAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireStaff(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const studentId = formNumber(form, "studentId");
  if (!studentId) return { ok: false, status: 400, error: "Pick a pupil" };

  /** Set only by an administrator who has been shown the marks a force-demote will destroy. */
  const force = formString(form, "force") === "true";

  const service = new ClaimService(context.provider);
  const years = await service.listAcademicYears(context.schoolId);
  const target = resolveTargetYear(years);
  if (!target.ok) {
    return { ok: false, status: 400, error: "The active year is not ready" };
  }

  /**
   * The pupil's placement **in the year being demoted out of** — that is where the claim record
   * lives, and the roster the teacher is looking at is that year's roster.
   *
   * `getStudentForEdit` rather than a hand-rolled join: it is the same scoped lookup the edit dialog
   * uses, so demotion and editing cannot disagree about which class a pupil is in.
   */
  const placement = await context.provider.getRepo(StudentRepository).getStudentForEdit({
    studentId,
    schoolId: context.schoolId,
    academicId: target.year.id,
  });

  if (!placement) {
    // No live record in this year means there is no claim to undo — reporting it as a permission
    // problem would send the caller hunting for an assignment they may well have.
    return {
      ok: false,
      status: 409,
      error: "That pupil is not enrolled in the active year, so there is nothing to undo",
    };
  }

  const staffId = user?.staffId ?? null;
  const allowedClassSections =
    staffId === null
      ? []
      : await context.provider
          .getRepo(ResultsRepository)
          .getAssignedClassSections({
            staffId,
            schoolId: context.schoolId,
            academicId: target.year.id,
          });

  const scope = canScanStudent({
    isManager: isAdminOrIt(user),
    student: {
      // `getStudentForEdit` is school-scoped in its WHERE, so a row that comes back is in this school.
      schoolId: context.schoolId,
      classId: placement.classId,
      sectionId: placement.sectionId,
    },
    schoolId: context.schoolId,
    allowedClassSections,
  });

  if (!scope.ok) {
    return {
      ok: false,
      status: 403,
      error: "That pupil is not in a class you teach this year",
    };
  }

  /**
   * A pupil with recorded work cannot simply be released.
   *
   * Demotion only soft-deactivates the enrolment, so the marks themselves survive — but they are
   * keyed by `academic_id` and `student_record_id`, and the record they point at stops being
   * anyone's default. The result is a term's work that no roster can reach. So: refuse by default,
   * and let only an administrator force it, knowing the work is deleted rather than stranded.
   *
   * The counts are returned to the caller so the dialog can name what is at stake instead of asking
   * "are you sure?" about an unnamed quantity.
   */
  const work = await context.provider.getRepo(ResultsRepository).countStudentYearWork({
    studentId,
    academicId: target.year.id,
  });
  const workTotal = work.marks + work.results + work.ratings + work.attendance + work.remarks;

  if (workTotal > 0) {
    if (!force) {
      return {
        ok: false,
        status: 409,
        error:
          "This pupil already has recorded marks for this year. Only an administrator can force a demotion, and doing so deletes that work.",
        work,
      };
    }
    if (!isAdminOrIt(user)) {
      return {
        ok: false,
        status: 403,
        error: "Only an administrator can demote a pupil who already has marks",
        work,
      };
    }
    // Force is an admin's decision to destroy the work rather than strand it.
    await context.provider.getRepo(ResultsRepository).purgeStudentYearWork({
      studentId,
      academicId: target.year.id,
    });
  }

  const result = await service.release({
    studentId,
    targetAcademicId: target.year.id,
  });

  if (!result.ok) {
    if (result.reason === "wrong-year") {
      return {
        ok: false,
        status: 409,
        error: "That pupil's latest move was not into this year, so it cannot be undone from here",
      };
    }
    return {
      ok: false,
      status: 409,
      error: "That pupil was not claimed into this year, so there is nothing to undo",
    };
  }

  // The audit trail is what settles a dispute; the claim wrote one, so the release must too.
  await log({
    schoolId: context.schoolId,
    actorStaffId: staffId ?? 0,
    action: "update",
    entityType: "student",
    entityId: studentId,
    after: { releasedFromAcademicId: target.year.id, force: force || undefined },
  });

  return { ok: true };
}

/**
 * Grant or revoke administrator rights for one staff member.
 *
 * Admin-only, and never on yourself: a lone admin who demotes themselves has no route back through the
 * UI, which is why `setAdministrator` also refuses to remove the last flag holder.
 */
export async function setStaffAdminAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<ActionResult> {
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Only an administrator can change this" };

  const staffId = formNumber(form, "staffId");
  const makeAdmin = formString(form, "isAdmin") === "true";
  if (!staffId) return { ok: false, status: 400, error: "Pick a staff member" };

  // Demoting yourself locks you out with no way back; ask another admin.
  if (!makeAdmin && user?.staffId === staffId) {
    return { ok: false, status: 400, error: "You cannot remove your own admin rights" };
  }

  const staffRepo = context.provider.getRepo(StaffRepository);
  const result = await staffRepo.setAdministrator({
    staffId,
    schoolId: context.schoolId,
    isAdmin: makeAdmin,
  });

  if (!result.ok) {
    if (result.reason === "last-admin") {
      return { ok: false, status: 409, error: "This is the last administrator — promote someone else first" };
    }
    return { ok: false, status: 404, error: "That staff member no longer exists" };
  }

  await log({
    schoolId: context.schoolId,
    actorStaffId: user?.staffId ?? 0,
    action: "update",
    entityType: "staff",
    entityId: staffId,
    before: { isAdministrator: !makeAdmin },
    after: { isAdministrator: makeAdmin },
  });

  return { ok: true };
}
