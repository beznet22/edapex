import { describe, it, expect } from "vitest";
import { render } from "svelte/server";
import ResultTemplate from "$lib/components/template/ResultTemplate.svelte";

/**
 * The general teacher remark is printed for every category.
 *
 * It used to be gated on `category !== "DAYCARE"`, so a daycare report came out without the one
 * piece of prose a teacher had written for that child. Nothing errored — the report was simply
 * missing its most useful section — which is exactly the kind of regression a render assertion
 * catches and a type-check does not.
 */
const marksheet = (category: "DAYCARE" | "MIDDLEBASIC", remark: string | null) =>
  ({
    school: {
      id: 1,
      name: "Lighthouse",
      phone: "",
      city: "",
      state: "",
      title: "First Term",
    },
    student: {
      id: 1,
      examTypeId: 1,
      fullName: "Test Pupil",
      gender: "F",
      parentEmail: "",
      parentName: "",
      term: "First Term",
      title: "Result",
      category,
      className: category,
      sectionName: "A",
      adminNo: 1,
      sessionYear: "2026-[2026/2027]",
      daysOpened: 10,
      daysAbsent: 1,
      daysPresent: 9,
      token: "t",
    },
    records: [],
    subjects: [],
    // `ScoreSummary` reads `.max`/`.min` off this object, and only MIDDLEBASIC reaches it —
    // DAYCARE stops at the `category !== "DAYCARE"` guard above it.
    score: {
      total: 0,
      average: 0,
      classAverage: {
        max: { studentId: 1, value: 0 },
        min: { studentId: 1, value: 0 },
      },
      maxScores: 0,
    },
    ratings: [],
    remark: remark === null ? null : { remark },
    examType: { id: 1, title: "First Term" },
    recordId: 1,
  }) as never;

describe("ResultTemplate teacher remark", () => {
  it("renders the remark for DAYCARE", () => {
    const { body } = render(ResultTemplate, {
      props: { data: marksheet("DAYCARE", "SHE IS CALM AND SETTLES WELL AT CIRCLE TIME.") },
    });
    expect(body).toContain("SHE IS CALM AND SETTLES WELL AT CIRCLE TIME.");
  });

  it("renders the remark for MIDDLEBASIC", () => {
    const { body } = render(ResultTemplate, {
      props: { data: marksheet("MIDDLEBASIC", "A STEADY TERM.") },
    });
    expect(body).toContain("A STEADY TERM.");
  });
});
