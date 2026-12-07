/**
 * The admission prefill is the bridge between a CSV row and the one modal that writes a pupil.
 *
 * What matters is that nothing the register already knows is dropped on the way:
 *
 *   - the **sibling admission number**, because `createStudentIfNotExists` uses it to reuse the
 *     exact parent record (58 guardian emails in this school cover more than one parent, so an
 *     email alone can attach a child to the wrong family);
 *   - the **birth date**, which the export parsed from three different printed formats;
 *   - the **class**, resolved to a real pair or deliberately left blank for the clerk.
 */
import { describe, expect, it, vi } from "vitest";
import { buildStudentPrefill } from "$lib/server/promotions/admission-prefill";
import type { RegisterRow } from "$lib/server/promotions/register-parse";
import type { ClassOption } from "$lib/server/people/people-types";

const row = (overrides: Partial<RegisterRow> = {}): RegisterRow => ({
  line: 42,
  serial: "42",
  firstName: "Chiamaka",
  lastName: "Okonkwo",
  fullName: "OKONKWO CHIAMAKA",
  gender: "Female",
  dateOfBirth: "2021-05-15",
  rawDateOfBirth: "15/05/2021",
  category: "NURSERY",
  className: "NURSERY 1",
  sectionName: "B",
  rawAssignedClass: "NURSERY 1B",
  guardianRelation: "mother",
  guardianName: "Ngozi Okonkwo",
  guardianPhone: "+2348096041250",
  guardianEmail: "ngozi.okonkwo@gmail.com",
  status: "new",
  statusRaw: "New",
  parentMatch: "sibling",
  siblingAdmissionNo: 981,
  siblingNames: "OKONKWO ADAEZE",
  conflict: null,
  ...overrides,
});

const classes: ClassOption[] = [
  { classId: 10, className: "NURSERY 1", sectionId: 21, sectionName: "A" },
  { classId: 10, className: "NURSERY 1", sectionId: 22, sectionName: "B" },
  { classId: 11, className: "MIDDLE BASIC 6", sectionId: 31, sectionName: null },
];

function provider(ids: { gender?: number | null; category?: number | null }) {
  return {
    getRepo: () => ({
      resolveGenderId: vi.fn(async () => ids.gender ?? null),
      resolveStudentCategoryId: vi.fn(async () => ids.category ?? null),
      // Prefill carries the parent candidates so the picker opens populated.
      findParentCandidatesByEmail: vi.fn(async () => []),
    }),
  } as never;
}

const build = (
  overrides: Partial<RegisterRow> = {},
  ids: { gender?: number | null; category?: number | null } = { gender: 2, category: 2 }
) =>
  buildStudentPrefill({
    provider: provider(ids),
    row: row(overrides),
    schoolId: 1,
    academicId: 5,
    classes,
  });

describe("buildStudentPrefill", () => {
  it("carries the sibling link, which is what reuses the right parent record", async () => {
    const prefill = await build();
    expect(prefill.siblingAdmissionNo).toBe(981);
  });

  it("carries the birth date the export parsed", async () => {
    const prefill = await build();
    expect(prefill.dateOfBirth).toBe("2021-05-15");
  });

  it("places a fully specified class", async () => {
    const prefill = await build();
    // NURSERY 1B is section B — a row naming only "NURSERY 1" would be ambiguous.
    expect(prefill.classValue).toBe("10:22");
  });

  it("refuses to guess a section when the register names only the class", async () => {
    const prefill = await build({
      className: "NURSERY 1",
      sectionName: null,
      rawAssignedClass: "NURSERY 1",
    });
    // Two sections exist, so this is a question for the clerk, not a default.
    expect(prefill.classValue).toBeNull();
    expect(prefill.registerClass).toBe("NURSERY 1");
  });

  it("matches a class whose punctuation differs", async () => {
    const prefill = await build({
      className: "NURSERY1",
      sectionName: "b",
      rawAssignedClass: "NURSERY1b",
    });
    expect(prefill.classValue).toBe("10:22");
  });

  it("places a single-section class automatically", async () => {
    const prefill = await build({
      className: "MIDDLE BASIC 6",
      sectionName: null,
      rawAssignedClass: "MIDDLE BASIC 6",
    });
    expect(prefill.classValue).toBe("11:31");
  });

  it("resolves gender and category through the repository", async () => {
    const prefill = await build();
    expect(prefill.genderId).toBe(2);
    expect(prefill.categoryId).toBe(2);
  });

  it("leaves an unresolvable value null rather than inventing an id", async () => {
    const prefill = await build({ gender: "Female" }, { gender: null, category: null });
    expect(prefill.genderId).toBeNull();
    expect(prefill.categoryId).toBeNull();
  });

  it("passes a null gender straight through without a lookup", async () => {
    const prefill = await build({ gender: null });
    expect(prefill.genderId).toBeNull();
  });

  it("flags a row the export marked as an existing pupil", async () => {
    const prefill = await build({ conflict: "existing-pupil" });
    expect(prefill.existingPupil).toBe(true);

    const clean = await build({ conflict: null });
    expect(clean.existingPupil).toBe(false);
  });

  it("keeps the guardian contact the register supplied", async () => {
    const prefill = await build();
    expect(prefill.guardianEmail).toBe("ngozi.okonkwo@gmail.com");
    expect(prefill.guardianPhone).toBe("+2348096041250");
    expect(prefill.guardianRelation).toBe("mother");
  });
});
