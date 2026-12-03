import { and, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { smStaffs } from "$lib/server/db/sms-schema";
import { ParentRepository } from "$lib/server/repository/parent.repo";
import { StaffRepository } from "$lib/server/repository/staff.repo";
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
import { isAdminOrIt } from "$lib/server/people/people-access";
import { pickSourceYear, resolveTargetYear } from "$lib/promotions/year-target";

import type { AuthUser } from "$lib/types/auth-types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
): Promise<ActionResult & { password?: string }> {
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
    });
    return { ok: true, password: created.password };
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
  const context = await requireManager(user);
  if (!context) return { ok: false, status: 403, error: "Not permitted" };

  const parentId = formNumber(form, "parentId");
  if (parentId <= 0) return { ok: false, status: 400, error: "Select a parent" };

  const validation = validateParentContact({
    guardianEmail: formString(form, "guardianEmail"),
    guardianMobile: formString(form, "guardianMobile"),
  });
  if (!validation.ok) return { ok: false, status: 400, error: validation.error };

  try {
    const result = await context.provider.getRepo(ParentRepository).updateContact({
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
