import { describe, expect, it } from "vitest";
import { isGradersCategory } from "$lib/constants/assessment";
import { gradeForCategory } from "$lib/server/service/assessment.service";
import type { Category } from "$lib/schema/marksheet";

describe("isGradersCategory", () => {
  it("covers every basic category, UPPER BASIC included", () => {
    expect(isGradersCategory("LOWERBASIC")).toBe(true);
    expect(isGradersCategory("MIDDLEBASIC")).toBe(true);
    expect(isGradersCategory("UPPERBASIC")).toBe(true);
  });

  it("leaves the early-years categories on their own scale", () => {
    expect(isGradersCategory("NURSERY")).toBe(false);
    expect(isGradersCategory("GRADEK")).toBe(false);
    expect(isGradersCategory("DAYCARE")).toBe(false);
  });
});

describe("gradeForCategory", () => {
  it("grades an Upper Basic score on the A-E bands, not EYFS", () => {
    // 84 is 77-85 → C for graders, but 81-90 → EXPECTED on the EYFS scale.
    expect(gradeForCategory(84, "UPPERBASIC").grade).toBe("C");
    expect(gradeForCategory(84, "MIDDLEBASIC").grade).toBe("C");
    expect(gradeForCategory(84, "GRADEK").grade).toBe("EXPECTED");
  });

  it("reads the printed UPPER BASIC 7 marks the same way the sheet's bands do", () => {
    const marks = [84, 77, 70, 89, 73, 94, 60];
    expect(marks.map((mark) => gradeForCategory(mark, "UPPERBASIC").grade)).toEqual([
      "C",
      "C",
      "D",
      "B",
      "D",
      "A",
      "E",
    ]);
  });

  it("answers N/A outside the table rather than guessing", () => {
    const outOfRange = gradeForCategory(140, "UPPERBASIC" as Category);
    expect(outOfRange.grade).toBe("N/A");
  });
});
