/**
 * A pupil's category must follow the class they are in.
 *
 * `sm_students.student_category_id` is a stored copy of a fact the class already implies, and the
 * marks scanner reads its mark scheme from it. When they drift apart the scanner applies the wrong
 * columns: a GRADE K pupil left on `NURSERY` has `CA1`/`CA2`/`REPORT` stripped, because those exist
 * only in the GRADEK scheme — the exact production failure this fixed.
 *
 * Production's active roster had 45 such pupils, all exactly one rung behind, because promotion moved
 * class and section and never touched the category.
 */
import { describe, expect, it } from "vitest";
import { categoryForClass, normalizeClassName } from "$lib/server/people/class-ladder";

describe("class to category", () => {
  it("maps each class to the category the scanner's mark scheme is keyed on", () => {
    expect(categoryForClass("DAYCARE")).toBe("DAYCARE");
    expect(categoryForClass("GRADE K")).toBe("GRADEK");
    expect(categoryForClass("LOWER BASIC 1")).toBe("LOWERBASIC");
    expect(categoryForClass("MIDDLE BASIC 4")).toBe("MIDDLEBASIC");
    expect(categoryForClass("UPPER BASIC 7")).toBe("UPPERBASIC");
  });

  it("puts all three nursery classes on NURSERY", () => {
    // CRECHE shares its scheme and subject list with NURSERY — the printed log book says so.
    expect(categoryForClass("CRECHE")).toBe("NURSERY");
    expect(categoryForClass("NURSERY 1")).toBe("NURSERY");
    expect(categoryForClass("NURSERY 2")).toBe("NURSERY");
  });

  it("keeps the family name across a numbered band", () => {
    // LOWER BASIC 1–3 are three classes, one category. Same for MIDDLE BASIC 4–6.
    expect(categoryForClass("LOWER BASIC 2")).toBe("LOWERBASIC");
    expect(categoryForClass("LOWER BASIC 3")).toBe("LOWERBASIC");
    expect(categoryForClass("MIDDLE BASIC 5")).toBe("MIDDLEBASIC");
    expect(categoryForClass("MIDDLE BASIC 6")).toBe("MIDDLEBASIC");
  });

  it("survives the double spaces the live data actually contains", () => {
    // `MIDDLE  BASIC 4` and `NURSERY  1` are real class names in production.
    expect(categoryForClass("MIDDLE  BASIC 4")).toBe("MIDDLEBASIC");
    expect(categoryForClass("NURSERY  1")).toBe("NURSERY");
  });

  it("is case and whitespace insensitive", () => {
    expect(categoryForClass("  grade   k ")).toBe("GRADEK");
  });

  it("returns null for a class it does not recognise", () => {
    /**
     * The legacy year holds `GRADE 1`..`GRADE 6`, `KINDERGARTEN 1/2` and `PREPARATORY`. None maps to
     * a category, and a caller must leave the stored value alone rather than guess — a wrong guess
     * silently changes which columns a paper is allowed to have.
     */
    for (const legacy of ["GRADE 1", "GRADE 6", "KINDERGARTEN 2", "PREPARATORY", ""]) {
      expect(categoryForClass(legacy)).toBeNull();
    }
    expect(categoryForClass(null)).toBeNull();
  });
});

describe("the drift this fixes", () => {
  /** Mirrors the check the repair SQL performs. */
  const needsFix = (className: string, stored: string | null): boolean => {
    const want = categoryForClass(className);
    return want !== null && stored !== want;
  };

  it("flags the production cases", () => {
    // Taken from the live 2026/2027 roster.
    expect(needsFix("GRADE K", "NURSERY")).toBe(true);
    expect(needsFix("LOWER BASIC 1", "GRADEK")).toBe(true);
    expect(needsFix("CRECHE", "DAYCARE")).toBe(true);
    expect(needsFix("LOWER BASIC 1", "MIDDLEBASIC")).toBe(true);
  });

  it("leaves correct rows alone", () => {
    expect(needsFix("NURSERY  1", "NURSERY")).toBe(false);
    expect(needsFix("LOWER BASIC 3", "LOWERBASIC")).toBe(false);
    expect(needsFix("GRADE K", "GRADEK")).toBe(false);
  });

  it("sets a category that was never recorded", () => {
    // One production row had no category at all.
    expect(needsFix("CRECHE", null)).toBe(true);
  });

  it("ignores classes it cannot map, even when the category looks wrong", () => {
    // `GRADE 3` with a MIDDLEBASIC category is not something this rule may relabel.
    expect(needsFix("GRADE 3", "MIDDLEBASIC")).toBe(false);
  });

  it("normalises the same way the repair query does", () => {
    expect(normalizeClassName("MIDDLE  BASIC 4")).toBe("MIDDLE BASIC 4");
  });
});
