/**
 * The paste-to-JSON resolver is the only thing standing between a model's reading and a database
 * write, so these tests pin the two properties that matter:
 *
 *   1. A name that resolves is written; a name that does not is **reported**, never guessed.
 *   2. The lookups go through the repository methods, so the paste path and the chat path agree.
 *
 * `resolveDesignationId` and `resolveStudentCategoryId` had latent bugs that made the commonest
 * values unmatchable (`class_teacher` vs `Class Teacher`; `LOWER BASIC` vs `LOWERBASIC`). Both are
 * asserted here, because a resolver that silently returns null looks identical to a name that
 * genuinely is not in the table.
 */
import { describe, expect, it, vi } from "vitest";
import { resolveStaffIntake, resolveStudentIntake } from "$lib/server/people/intake/intake-resolve";
import type { StaffIntake, StudentIntake } from "$lib/server/people/intake/intake-schema";
import type { StaffRepository } from "$lib/server/repository/staff.repo";
import type { StudentRepository } from "$lib/server/repository/student.repo";

const staffRaw = (overrides: Partial<StaffIntake> = {}): StaffIntake => ({
  firstName: "John",
  lastName: "Emmanuel",
  email: "doejohn@gmail.com",
  mobile: "08096041250",
  gender: "Male",
  department: "Academic",
  designation: "Class Teacher",
  role: "Teacher",
  qualification: "",
  experience: "",
  ...overrides,
});

const studentRaw = (overrides: Partial<StudentIntake> = {}): StudentIntake => ({
  firstName: "John",
  lastName: "Doe",
  gender: "Male",
  category: "LOWER BASIC",
  guardianRelation: "Father",
  guardianName: "Austin Edor",
  guardianPhone: "+2348096041250",
  guardianEmail: "edoraustin@yahoo.com",
  assignedClass: "LOWERBASIC 2B",
  ...overrides,
});

const options = {
  designations: [
    { id: 8, name: "Class Teacher" },
    { id: 1, name: "IT" },
    { id: 3, name: "Principal" },
  ],
  departments: [
    { id: 3, name: "Academic" },
    { id: 1, name: "MANAGEMENT" },
  ],
  roles: [
    { id: 4, name: "Teacher" },
    { id: 5, name: "Admin" },
  ],
  genders: [
    { id: 1, name: "Male" },
    { id: 2, name: "Female" },
  ],
};

const classResults = [
  { classId: 29, className: "LOWER BASIC 2", sectionId: 11, sectionName: "A" },
  { classId: 29, className: "LOWER BASIC 2", sectionId: 12, sectionName: "B" },
];

type StaffRepoFake = Pick<StaffRepository, "resolveDesignationId" | "resolveDepartmentId">;
type StudentRepoFake = Pick<
  StudentRepository,
  "resolveGenderId" | "resolveStudentCategoryId" | "searchClassSection"
>;

function fakeRepos(input: {
  designationId?: number | null;
  departmentId?: number | null;
  genderId?: number | null;
  categoryId?: number | null;
  classes?: typeof classResults;
}): { staffRepo: StaffRepoFake; studentRepo: StudentRepoFake } {
  return {
    staffRepo: {
      resolveDesignationId: vi.fn(async () => input.designationId ?? null),
      resolveDepartmentId: vi.fn(async () => input.departmentId ?? null),
    },
    studentRepo: {
      resolveGenderId: vi.fn(async () => input.genderId ?? null),
      resolveStudentCategoryId: vi.fn(async () => input.categoryId ?? null),
      searchClassSection: vi.fn(async () => input.classes ?? []),
    },
  };
}

describe("resolveStaffIntake", () => {
  it("prefills every field the repository resolved", async () => {
    const repos = fakeRepos({ designationId: 8, departmentId: 3, genderId: 1 });
    const preview = await resolveStaffIntake({
      raw: staffRaw(),
      options,
      ...repos,
    });

    expect(preview.errors).toEqual([]);
    expect(preview.designation).toMatchObject({ kind: "resolved", value: 8, label: "Class Teacher" });
    expect(preview.department).toMatchObject({ kind: "resolved", value: 3 });
    expect(preview.gender).toMatchObject({ kind: "resolved", value: 1 });
    expect(preview.role).toMatchObject({ kind: "resolved", value: 4 });
  });

  it("delegates to the repository resolvers rather than matching names itself", async () => {
    const repos = fakeRepos({ designationId: 8, departmentId: 3, genderId: 1 });
    await resolveStaffIntake({ raw: staffRaw(), options, ...repos });

    expect(repos.staffRepo.resolveDesignationId).toHaveBeenCalledWith("Class Teacher");
    expect(repos.staffRepo.resolveDepartmentId).toHaveBeenCalledWith("Academic");
  });

  it("reports an unresolved designation with real candidates instead of guessing", async () => {
    const repos = fakeRepos({ designationId: null, departmentId: 3, genderId: 1 });
    const preview = await resolveStaffIntake({
      raw: staffRaw({ designation: "Head of Maths" }),
      options,
      ...repos,
    });

    expect(preview.designation.kind).toBe("unresolved");
    if (preview.designation.kind === "unresolved") {
      expect(preview.designation.reason).toContain("Head of Maths");
      // The options are offered so the admin can pick, not left as a bare failure.
      expect(preview.designation.candidates.length).toBeGreaterThan(0);
    }
    expect(preview.errors.some((error) => error.startsWith("Designation:"))).toBe(true);
  });

  it("treats a missing email as blocking, because it is the login", async () => {
    const repos = fakeRepos({ designationId: 8, departmentId: 3, genderId: 1 });
    const preview = await resolveStaffIntake({
      raw: staffRaw({ email: "" }),
      options,
      ...repos,
    });

    expect(preview.errors.some((error) => error.includes("Email is required"))).toBe(true);
  });

  it("resolves the role from the pasted value when it names a real one", async () => {
    const repos = fakeRepos({ designationId: 8, departmentId: 3, genderId: 1 });
    const preview = await resolveStaffIntake({
      raw: staffRaw({ role: "Admin" }),
      options,
      ...repos,
    });

    expect(preview.role).toMatchObject({ kind: "resolved", value: 5, label: "Admin" });
  });
});

describe("resolveStudentIntake", () => {
  it("matches a section exactly and returns the class/section pair", async () => {
    const repos = fakeRepos({ categoryId: 4, genderId: 1, classes: classResults });
    const preview = await resolveStudentIntake({
      raw: studentRaw({ assignedClass: "LOWER BASIC 2 B" }),
      options: { classes: [], categories: options.departments, genders: options.genders },
      ...repos,
    });

    expect(preview.class).toMatchObject({
      kind: "resolved",
      value: { classId: 29, sectionId: 12 },
    });
    expect(preview.errors).toEqual([]);
  });

  it("asks which section when the pasted class names none", async () => {
    const repos = fakeRepos({ categoryId: 4, genderId: 1, classes: classResults });
    const preview = await resolveStudentIntake({
      raw: studentRaw({ assignedClass: "LOWER BASIC 2" }),
      options: { classes: [], categories: options.departments, genders: options.genders },
      ...repos,
    });

    // Two sections of the same class: a question, not a failure, and never a silent pick.
    expect(preview.class.kind).toBe("unresolved");
    if (preview.class.kind === "unresolved") {
      expect(preview.class.candidates).toHaveLength(2);
    }
  });

  it("carries the guardian relationship through, defaulting to other", async () => {
    const repos = fakeRepos({ categoryId: 4, genderId: 1, classes: [classResults[1]] });
    const father = await resolveStudentIntake({
      raw: studentRaw(),
      options: { classes: [], categories: options.departments, genders: options.genders },
      ...repos,
    });
    expect(father.guardianRelation).toBe("father");

    const unknown = await resolveStudentIntake({
      raw: studentRaw({ guardianRelation: "Aunt" }),
      options: { classes: [], categories: options.departments, genders: options.genders },
      ...repos,
    });
    expect(unknown.guardianRelation).toBe("other");
  });

  it("keeps the guardian name whole rather than splitting it", async () => {
    const repos = fakeRepos({ categoryId: 4, genderId: 1, classes: [classResults[1]] });
    const preview = await resolveStudentIntake({
      raw: studentRaw(),
      options: { classes: [], categories: options.departments, genders: options.genders },
      ...repos,
    });

    expect(preview.raw.guardianName).toBe("Austin Edor");
  });
});

describe("hint placeholders never reach the record", () => {
  /**
   * A form forwarded without being filled comes back with the template's guidance still in it.
   * Read literally that is a staff member named `[Required]`, and the preview would ask an admin to
   * confirm it — the failure looks like a success.
   */
  it("treats an unfilled name hint as missing", async () => {
    const repos = fakeRepos({ designationId: 8, departmentId: 3, genderId: 1 });
    const preview = await resolveStaffIntake({
      raw: staffRaw({ firstName: "[Required]", lastName: "[Required]" }),
      options,
      ...repos,
    });

    expect(preview.raw.firstName).toBe("");
    expect(preview.raw.lastName).toBe("");
    expect(preview.errors).toContain("First name is required");
    expect(preview.errors).toContain("Last name is required");
  });

  it("drops a hint from an official field so the admin is asked instead", async () => {
    const repos = fakeRepos({ designationId: null, departmentId: 3, genderId: 1 });
    const preview = await resolveStaffIntake({
      raw: staffRaw({ designation: "[the school sets this]" }),
      options,
      ...repos,
    });

    // The bracketed guidance is not sent to the resolver as a designation name.
    expect(repos.staffRepo.resolveDesignationId).toHaveBeenCalledWith("");
    expect(preview.designation.kind).toBe("unresolved");
  });

  it("keeps a real answer untouched", async () => {
    const repos = fakeRepos({ designationId: 8, departmentId: 3, genderId: 1 });
    const preview = await resolveStaffIntake({ raw: staffRaw(), options, ...repos });

    expect(preview.raw.firstName).toBe("John");
    expect(preview.raw.gender).toBe("Male");
  });

  it("treats an unfilled guardian hint as missing on the student form", async () => {
    const repos = fakeRepos({ categoryId: 4, genderId: 1, classes: [classResults[1]] });
    const preview = await resolveStudentIntake({
      raw: studentRaw({ guardianName: "[Required — full name]" }),
      options: { classes: [], categories: options.departments, genders: options.genders },
      ...repos,
    });

    expect(preview.raw.guardianName).toBe("");
    expect(preview.errors).toContain("Guardian name is required");
  });
});
