import type { ClassOption } from "../people-types";
import { stripHintPlaceholder } from "$lib/people/intake/intake-templates";
import type {
  IntakeResolution,
  StaffIntake,
  StaffIntakePreview,
  StudentIntake,
  StudentIntakePreview,
} from "./intake-schema";

/**
 * Turns the names on a pasted form into the ids the database needs.
 *
 * **The model never sees an id and never returns one.** It reads "Class Teacher" and "Academics";
 * this layer is the only thing that knows which row those are. A name that matches nothing becomes
 * an actionable error with the real options attached, which the admin fixes in the preview.
 *
 * Every lookup delegates to the repository method that already exists for it —
 * `resolveDesignationId`, `resolveDepartmentId`, `resolveGenderId`, `resolveStudentCategoryId`,
 * `searchClassSection`. Those are the same calls the Mastra enrol-staff and admit-student tools
 * make, so the paste path and the chat path cannot drift apart. The candidate lists come from
 * `getStaffRegistrationOptions` / `getStudentRegistrationOptions`, the same source the dialogs use
 * to build their dropdowns, rather than a second set of queries.
 */

type Labelled = { id: number; name: string | null };

/**
 * Only the repository methods these resolvers actually call.
 *
 * Narrower than the repository classes on purpose: a concrete class type cannot be satisfied by a
 * test double, and taking the whole repository just to call one method hides what the resolver
 * depends on.
 */
export type StaffLookup = {
  resolveDesignationId(name: string): Promise<number | null>;
  resolveDepartmentId(name: string): Promise<number | null>;
};

export type StudentLookup = {
  resolveGenderId(name: string): Promise<number | null>;
  resolveStudentCategoryId(name: string): Promise<number | null>;
  searchClassSection(query?: string): Promise<ClassOption[]>;
};

export type StaffIntakeOptions = {
  designations: Labelled[];
  departments: Labelled[];
  roles: Labelled[];
  genders: Labelled[];
};

export type StudentIntakeOptions = {
  classes: ClassOption[];
  categories: Labelled[];
  genders: Labelled[];
};

const labels = (rows: Labelled[]): string[] =>
  rows
    .map((row) => row.name)
    .filter((name): name is string => typeof name === "string" && name !== "");

const labelFor = (rows: Labelled[], id: number): string =>
  rows.find((row) => row.id === id)?.name ?? "";

/**
 * Closest real values for a name that did not resolve — advisory only. Ranked prefix-first so
 * "class" surfaces `Class Teacher` before `E-Learning`, matching the People search ranking.
 *
 * Falls back to the head of the full list when nothing resembles the typed value. An unresolved
 * field that offers no options is a dead end — the admin can see the reason but has nothing to
 * pick — so the fallback always hands back something actionable.
 */
const suggest = (typed: string, candidates: string[], limit = 6): string[] => {
  const needle = typed.trim().toUpperCase();
  if (needle === "") return candidates.slice(0, limit);

  const starts = candidates.filter((candidate) => candidate.toUpperCase().startsWith(needle));
  const contains = candidates.filter(
    (candidate) => !starts.includes(candidate) && candidate.toUpperCase().includes(needle)
  );
  const ranked = [...starts, ...contains];
  return (ranked.length > 0 ? ranked : candidates).slice(0, limit);
};

const resolved = (id: number, label: string): IntakeResolution<number> => ({
  kind: "resolved",
  value: id,
  label,
});

const unresolved = (
  typed: string,
  label: string,
  candidates: string[]
): IntakeResolution<number> => ({
  kind: "unresolved",
  reason:
    typed.trim() === ""
      ? `${label} is missing from the form`
      : `"${typed.trim()}" is not one of the school's ${label.toLowerCase()} records`,
  candidates: suggest(typed, candidates),
});

const ROLE_TO_RELATION: Record<string, "father" | "mother" | "other"> = {
  father: "father",
  mother: "mother",
  guardian: "other",
  other: "other",
};

const toRelation = (raw: string): "father" | "mother" | "other" =>
  ROLE_TO_RELATION[raw.trim().toLowerCase()] ?? "other";

/**
 * Drops any value the filler never replaced.
 *
 * The template's guidance lives in square brackets (`Gender: [Male|Female]`), and a form forwarded
 * without edits comes back carrying them verbatim. Taken at face value that becomes a staff member
 * named `[Required]`, which the preview would cheerfully ask an admin to confirm. An unanswered
 * field must read as unanswered.
 */
const sanitise = <T extends Record<string, string>>(raw: T): T =>
  Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [key, stripHintPlaceholder(value)])
  ) as T;

export async function resolveStaffIntake(input: {
  raw: StaffIntake;
  studentRepo: Pick<StudentLookup, "resolveGenderId">;
  staffRepo: StaffLookup;
  options: StaffIntakeOptions;
}): Promise<StaffIntakePreview> {
  const { options } = input;
  const raw = sanitise(input.raw);

  const [designationId, departmentId, genderId] = await Promise.all([
    input.staffRepo.resolveDesignationId(raw.designation),
    input.staffRepo.resolveDepartmentId(raw.department),
    input.studentRepo.resolveGenderId(raw.gender),
  ]);

  const designation =
    designationId === null
      ? unresolved(raw.designation, "Designation", labels(options.designations))
      : resolved(designationId, labelFor(options.designations, designationId));

  const department =
    departmentId === null
      ? unresolved(raw.department, "Department", labels(options.departments))
      : resolved(departmentId, labelFor(options.departments, departmentId));

  const gender =
    genderId === null
      ? unresolved(raw.gender, "Gender", labels(options.genders))
      : resolved(genderId, labelFor(options.genders, genderId));

  /**
   * Role has no repository resolver because the chat path never looks one up from free text —
   * `enroll-staff` derives it from the designation via `DESIGNATION_TO_ROLE_ID`. When a pasted
   * form states a role explicitly and it matches a row, that is honoured; otherwise it stays
   * unresolved and the preview asks, rather than silently applying the tool's default.
   */
  const roleMatch = options.roles.find(
    (row) => row.name !== null && row.name.trim().toUpperCase() === raw.role.trim().toUpperCase()
  );
  const role = roleMatch
    ? resolved(roleMatch.id, roleMatch.name ?? "")
    : unresolved(raw.role, "Role", labels(options.roles));

  const errors: string[] = [];
  if (raw.firstName.trim() === "") errors.push("First name is required");
  if (raw.lastName.trim() === "") errors.push("Last name is required");
  if (raw.email.trim() === "") {
    errors.push("Email is required — add one before creating this staff member");
  }
  for (const [label, resolution] of [
    ["Designation", designation],
    ["Department", department],
    ["Gender", gender],
  ] as const) {
    if (resolution.kind === "unresolved") errors.push(`${label}: ${resolution.reason}`);
  }

  return { raw, designation, department, role, gender, errors };
}

/**
 * Class resolution.
 *
 * `searchClassSection` does the join and the loose matching; the result is narrowed here to an
 * exact comparison, so the fuzzy layer suggests rather than decides. Both sides drop
 * non-alphanumerics, which is what makes `LOWERBASIC 2B` and `LOWER BASIC 2 B` the same pair.
 */
const classKey = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, "");

export async function resolveStudentIntake(input: {
  raw: StudentIntake;
  studentRepo: StudentLookup;
  options: StudentIntakeOptions;
}): Promise<StudentIntakePreview> {
  const { options } = input;
  const raw = sanitise(input.raw);

  const [categoryId, genderId, classResults] = await Promise.all([
    input.studentRepo.resolveStudentCategoryId(raw.category),
    input.studentRepo.resolveGenderId(raw.gender),
    input.studentRepo.searchClassSection(raw.assignedClass),
  ]);

  const category =
    categoryId === null
      ? unresolved(raw.category, "Category", labels(options.categories))
      : resolved(categoryId, labelFor(options.categories, categoryId));

  const gender =
    genderId === null
      ? unresolved(raw.gender, "Gender", labels(options.genders))
      : resolved(genderId, labelFor(options.genders, genderId));

  const needle = classKey(raw.assignedClass);
  const matches = classResults.filter(
    (option) => classKey(`${option.className ?? ""}${option.sectionName ?? ""}`) === needle
  );

  /**
   * A pasted "LOWER BASIC 2" with no section legitimately matches every section of that class.
   * That is a question only the admin can answer, so it surfaces as unresolved with the real pairs
   * to choose from rather than silently taking the first.
   */
  const classResolution: IntakeResolution<{ classId: number; sectionId: number }> =
    matches.length === 1
      ? {
          kind: "resolved",
          value: { classId: matches[0].classId, sectionId: matches[0].sectionId },
          label: `${matches[0].className ?? "Class"} ${matches[0].sectionName ?? ""}`.trim(),
        }
      : {
          kind: "unresolved",
          reason:
            matches.length > 1
              ? `"${raw.assignedClass.trim()}" matches ${matches.length} sections — pick the right one`
              : matches.length === 0 && classResults.length > 0
                ? `"${raw.assignedClass.trim()}" names a class but no section — pick the section`
                : `"${raw.assignedClass.trim()}" is not a class in the active year`,
          /**
           * Fall back to the loose matches. A pasted `LOWER BASIC 2` with no section produces no
           * exact pair, but `searchClassSection` already returned both sections — those are exactly
           * what the admin needs to choose between.
           */
          candidates: (matches.length > 0 ? matches : classResults).map((option) =>
            `${option.className ?? "Class"} ${option.sectionName ?? ""}`.trim()
          ),
        };

  const errors: string[] = [];
  if (raw.firstName.trim() === "") errors.push("First name is required");
  if (raw.lastName.trim() === "") errors.push("Last name is required");
  if (raw.guardianName.trim() === "") errors.push("Guardian name is required");
  for (const [label, resolution] of [
    ["Class", classResolution],
    ["Category", category],
    ["Gender", gender],
  ] as const) {
    if (resolution.kind === "unresolved") errors.push(`${label}: ${resolution.reason}`);
  }

  return {
    raw,
    class: classResolution,
    category,
    gender,
    guardianRelation: toRelation(raw.guardianRelation),
    errors,
  };
}

/**
 * The option lists the preview offers, read from the same two methods the dialogs already use.
 *
 * `getStudentRegistrationOptions` returns classes and sections as two flat lists with no link
 * between them, so the class/section pairs come from `searchClassSection` — the existing query
 * that joins through `sm_class_sections` — instead of re-deriving that join here.
 */
export async function loadIntakeOptions(input: {
  staffRepo: StaffLookup & { getStaffRegistrationOptions(): Promise<StaffIntakeOptions> };
  studentRepo: StudentLookup & {
    getStudentRegistrationOptions(): Promise<{
      categories: Labelled[];
      genders: Labelled[];
    }>;
  };
}): Promise<{
  staff: StaffIntakeOptions;
  student: StudentIntakeOptions;
}> {
  const [staffOptions, registration, classes] = await Promise.all([
    input.staffRepo.getStaffRegistrationOptions(),
    input.studentRepo.getStudentRegistrationOptions(),
    input.studentRepo.searchClassSection(),
  ]);

  return {
    staff: {
      designations: staffOptions.designations,
      departments: staffOptions.departments,
      roles: staffOptions.roles,
      genders: staffOptions.genders,
    },
    student: {
      classes,
      categories: registration.categories,
      genders: registration.genders,
    },
  };
}
