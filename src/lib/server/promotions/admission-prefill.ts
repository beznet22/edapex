import type { ScopedRepositoryProvider } from "../mastra/scoped-repository";
import { StudentRepository } from "../repository/student.repo";
import { ClaimService } from "./claim.service";
import { nameKey } from "$lib/promotions/name";
import type { RegisterRow } from "./register-parse";
import type { ClassOption } from "../people/people-types";
import type { ParentCandidate } from "../repository/student.repo";

/**
 * Turns a register row into the prefill the Add student modal opens with.
 *
 * This is the bridge between the admission page (which holds a parsed CSV row) and the one modal
 * that writes a pupil. Everything the row already knows is carried across — including the sibling
 * the export resolved by guardian email, and the birth date — because dropping either would make
 * the modal quietly inferior to the path it replaces.
 *
 * Resolution happens here rather than in the modal: the names on the row ("LOWER BASIC", "CRECHE B")
 * have to become real ids against the active year, and the modal has no business doing SQL.
 */
export type StudentPrefill = {
  line: number;
  firstName: string;
  lastName: string;
  /** ISO date, or null when the register had none readable. */
  dateOfBirth: string | null;
  genderId: number | null;
  categoryId: number | null;
  /** `classId:sectionId`, or null when the row's class could not be placed. */
  classValue: string | null;
  guardianRelation: "father" | "mother" | "other";
  guardianName: string;
  guardianEmail: string;
  guardianPhone: string;
  /** The sibling the export matched on guardian email, so the parent record is reused exactly. */
  siblingAdmissionNo: number | null;
  siblingNames: string;
  /** The register's own words, shown as a hint when the class could not be placed. */
  registerClass: string;
  /** The export flagged this row as naming someone already enrolled. */
  existingPupil: boolean;
  /**
   * Parent records already on this guardian email.
   *
   * Carried so the picker is populated the moment the modal opens — the clerk should not have to
   * retype the email they just imported to discover there are three families on it.
   */
  parentCandidates: ParentCandidate[];
};

/** `LOWERBASIC 2B` and `LOWER BASIC 2 B` are the same class; punctuation is not significant. */
const classKey = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, "");

export async function buildStudentPrefill(input: {
  provider: ScopedRepositoryProvider;
  row: RegisterRow;
  schoolId: number;
  academicId: number;
  classes: ClassOption[];
}): Promise<StudentPrefill> {
  const students = input.provider.getRepo(StudentRepository);

  const [genderId, categoryId, parentCandidates] = await Promise.all([
    input.row.gender === null ? null : students.resolveGenderId(input.row.gender),
    // `CRECHE` is deliberately mapped to NURSERY in `register-parse`, and both classes carry an
    // identical subject set, so the category resolves to the same row either way.
    students.resolveStudentCategoryId(input.row.category),
    students.findParentCandidatesByEmail({
      schoolId: input.schoolId,
      email: input.row.guardianEmail,
    }),
  ]);

  const want = classKey(`${input.row.className}${input.row.sectionName ?? ""}`);
  const placed = input.classes.filter(
    (option) => classKey(`${option.className ?? ""}${option.sectionName ?? ""}`) === want
  );

  /**
   * A class with one section is safe to place automatically (`MIDDLE BASIC 6`); a class with
   * several is not, so a row naming only "LOWER BASIC 2" is left unplaced for the clerk to choose.
   */
  const classValue =
    placed.length === 1 ? `${placed[0].classId}:${placed[0].sectionId}` : null;

  return {
    line: input.row.line,
    firstName: input.row.firstName,
    lastName: input.row.lastName,
    dateOfBirth: input.row.dateOfBirth,
    genderId,
    categoryId,
    classValue,
    guardianRelation: input.row.guardianRelation,
    guardianName: input.row.guardianName,
    guardianEmail: input.row.guardianEmail,
    guardianPhone: input.row.guardianPhone,
    siblingAdmissionNo: input.row.siblingAdmissionNo,
    siblingNames: input.row.siblingNames,
    registerClass: input.row.rawAssignedClass,
    existingPupil: input.row.conflict === "existing-pupil",
    parentCandidates,
  };
}

/**
 * The live clash check, using the same identity rule as the export.
 *
 * Exposed here so the admission page can tell the modal about a clash it already knows about
 * without a second round trip, while the action still performs the authoritative check on submit.
 */
export async function findClash(input: {
  provider: ScopedRepositoryProvider;
  schoolId: number;
  firstName: string;
  lastName: string;
  dateOfBirth?: string | null;
}): Promise<{ fullName: string; admissionNo: number | null } | null> {
  const hit = await input.provider.getRepo(StudentRepository).findExistingPupil({
    schoolId: input.schoolId,
    firstName: input.firstName,
    lastName: input.lastName,
    dateOfBirth: input.dateOfBirth,
  });
  return hit === null ? null : { fullName: hit.fullName, admissionNo: hit.admissionNo };
}

/** Re-exported so callers compare names exactly the way the export and the action do. */
export { nameKey };
