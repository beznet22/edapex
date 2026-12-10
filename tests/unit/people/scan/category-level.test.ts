/**
 * A category name may carry the class's level number; the category family never does.
 *
 * `LOWER BASIC 1`, `2` and `3` are all `LOWERBASIC`; `UPPER BASIC 7` is `UPPERBASIC`. The number
 * belongs to the class row, not to the category — but the catalogue and the model both print it
 * (`LOWERBASIC1`, `UPPER BASIC 7`), and a strict parse rejected a value that is obviously right.
 * The scan then died at commit with "no recognised category", which is a whole sheet lost to a
 * suffix.
 */
import { describe, expect, it } from "vitest";
import { categoryEnum, categoryNameKey } from "$lib/schema/marksheet";

describe("categoryNameKey", () => {
  it("drops the level number the class carries", () => {
    expect(categoryNameKey("LOWERBASIC1")).toBe("LOWERBASIC");
    expect(categoryNameKey("LOWERBASIC2")).toBe("LOWERBASIC");
    expect(categoryNameKey("LOWERBASIC3")).toBe("LOWERBASIC");
    expect(categoryNameKey("MIDDLEBASIC4")).toBe("MIDDLEBASIC");
    expect(categoryNameKey("UPPERBASIC7")).toBe("UPPERBASIC");
  });

  it("drops it from a spaced, mixed-case name too", () => {
    // `UPPER BASIC 7` is how the catalogue spells it.
    expect(categoryNameKey("UPPER BASIC 7")).toBe("UPPERBASIC");
    expect(categoryNameKey("lower basic 2")).toBe("LOWERBASIC");
  });

  it("leaves the names that have no level alone", () => {
    for (const name of ["DAYCARE", "NURSERY", "GRADEK", "LOWERBASIC", "MIDDLEBASIC", "UPPERBASIC"]) {
      expect(categoryNameKey(name)).toBe(name);
    }
  });

  it("produces a value the enum accepts", () => {
    // This is the whole point: the stripped value must be a member.
    for (const raw of ["LOWERBASIC1", "LOWER BASIC 3", "UPPERBASIC7", "NURSERY", "GRADE K"]) {
      expect(categoryEnum.safeParse(categoryNameKey(raw)).success).toBe(true);
    }
  });

  it("maps CRECHE, which is NURSERY", () => {
    // The class is CRECHE; the category is NURSERY — same scheme, same subjects.
    expect(categoryNameKey("CRECHE")).toBe("NURSERY");
    expect(categoryNameKey("creche")).toBe("NURSERY");
    expect(categoryEnum.safeParse(categoryNameKey("CRECHE")).success).toBe(true);
  });

  it("handles nothing gracefully", () => {
    expect(categoryNameKey(null)).toBe("");
    expect(categoryNameKey(undefined)).toBe("");
  });
});
