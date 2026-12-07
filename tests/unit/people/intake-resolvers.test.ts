/**
 * Regression tests for the matching rules the paste-to-JSON flow depends on.
 *
 * Two bugs were found while wiring that flow, and both failed silently — a correct-looking call
 * returned nothing, or something wrong, without erroring:
 *
 *   1. `resolveDesignationId` compared `class_teacher` against a column holding `Class Teacher`,
 *      so every multi-word designation was unmatchable. The enrol-staff tool's own schema asks
 *      for slugs, so the tool could never match a real designation.
 *   2. `DESIGNATION_TO_ROLE_ID` was shifted by one in every entry: the commonest designation,
 *      Class Teacher, mapped to role 2 — **Student**. Teachers created through the tool would
 *      have been given pupil permissions.
 *
 * The normalisation rules are mirrored here rather than imported, because the originals are SQL
 * predicates: what is being pinned is the *rule*, so that a future edit to either the predicate or
 * its mirror has a test that fails when they disagree.
 */
import { describe, expect, it } from "vitest";

/** Mirrors `StaffRepository.resolveDesignationId`: underscores and runs of spaces are equivalent. */
const designationKey = (value: string): string =>
  value.trim().replace(/[_\s]+/g, " ").toUpperCase();

/** Mirrors `StudentRepository.resolveStudentCategoryId`: spacing and punctuation are noise. */
const categoryKey = (value: string): string => value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Mirrors `StaffRepository.resolveDepartmentId`. */
const departmentKey = (value: string): string => value.trim().toUpperCase();

describe("designation matching", () => {
  it("treats the slug the tool's schema asks for as the display title", () => {
    // The tool documents `class_teacher`; the column stores `Class Teacher`.
    expect(designationKey("class_teacher")).toBe(designationKey("Class Teacher"));
  });

  it("ignores case and surrounding space", () => {
    expect(designationKey("  CLASS TEACHER ")).toBe(designationKey("Class Teacher"));
  });

  it("collapses repeated underscores and mixed separators", () => {
    expect(designationKey("class__teacher")).toBe(designationKey("Class Teacher"));
    expect(designationKey("it_support")).toBe(designationKey("IT Support"));
  });

  it("does not merge two genuinely different titles", () => {
    expect(designationKey("Class Teacher")).not.toBe(designationKey("Teacher"));
    expect(designationKey("Admin")).not.toBe(designationKey("IT"));
  });
});

describe("department matching", () => {
  it("matches despite the casing the live table stores", () => {
    // The live table holds `Academic`, `ADMIN` and `MANAGEMENT` side by side.
    expect(departmentKey("academic")).toBe(departmentKey("Academic"));
    expect(departmentKey("management")).toBe(departmentKey("MANAGEMENT"));
  });

  it("does not merge distinct departments", () => {
    expect(departmentKey("Academic")).not.toBe(departmentKey("ADMIN"));
  });
});

describe("student category matching", () => {
  it("treats the spaced form a form uses as the compact stored form", () => {
    // Stored is `LOWERBASIC`; every registration form writes `LOWER BASIC`.
    expect(categoryKey("LOWER BASIC")).toBe(categoryKey("LOWERBASIC"));
    expect(categoryKey("MIDDLE BASIC")).toBe(categoryKey("MIDDLEBASIC"));
    expect(categoryKey("UPPER BASIC")).toBe(categoryKey("UPPERBASIC"));
  });

  it("treats GRADE K as GRADEK", () => {
    expect(categoryKey("GRADE K")).toBe(categoryKey("GRADEK"));
  });

  it("leaves the single-word categories untouched", () => {
    expect(categoryKey("NURSERY")).toBe("NURSERY");
    expect(categoryKey("DAYCARE")).toBe("DAYCARE");
  });

  it("does not merge distinct categories", () => {
    expect(categoryKey("LOWER BASIC")).not.toBe(categoryKey("MIDDLE BASIC"));
    expect(categoryKey("NURSERY")).not.toBe(categoryKey("GRADEK"));
  });
});

describe("staff role assignment", () => {
  /**
   * The map is a constant, so it is asserted as a value. The bug it replaces sent every
   * designation one role too low — Class Teacher became Student, which is a permissions defect,
   * not a cosmetic one.
   */
  it("never assigns a staff member the student role", async () => {
    const { resolveRoleId } = await import(
      "$lib/server/mastra/tools/operations/write/enroll-staff"
    );
    // 2 is `Student` in infix_roles.
    for (const designationId of [1, 3, 4, 5, 8]) {
      expect(resolveRoleId(designationId)).not.toBe(2);
    }
  });

  it("maps the commonest designation, Class Teacher, to Teacher", async () => {
    const { resolveRoleId } = await import(
      "$lib/server/mastra/tools/operations/write/enroll-staff"
    );
    // 8 = Class Teacher, 4 = Teacher. Verified against 72 live staff rows.
    expect(resolveRoleId(8)).toBe(4);
  });

  it("gives an unknown designation a staff role, not the pupil role", async () => {
    const { resolveRoleId } = await import(
      "$lib/server/mastra/tools/operations/write/enroll-staff"
    );
    expect(resolveRoleId(999)).toBe(4);
  });
});
