import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import RecordsTable from "$lib/components/template/RecordsTable.svelte";
import ScoreSummary from "$lib/components/template/ScoreSummary.svelte";
import type { Marksheet, Student } from "$lib/schema/marksheet";

const student = {
  category: "UPPERBASIC",
  fullName: "Andrew Usiayo Ogaga-Oghene",
} as Student;

const record = {
  studentId: 1073,
  resultId: 0,
  subjectId: 45,
  subject: "MATHEMATICS",
  subjectCode: "MATH",
  objectives: null,
  titleIds: [],
  titles: ["MTA", "CA", "REPORT", "EXAM"],
  markIds: [],
  marks: [18, 10, 6, 50],
  fullMarks: [20, 10, 10, 60],
  totalScore: 84,
  grade: "C",
  color: "bg-yellow-200",
  category: "UPPERBASIC",
} as Marksheet["records"][number];

describe("records table for UPPER BASIC", () => {
  const { body } = render(RecordsTable, { props: { records: [record], student } });

  it("renders the mark columns the sheet prints", () => {
    for (const title of ["MTA", "CA", "REPORT", "EXAM", "Score", "Grade"]) {
      expect(body).toContain(`>${title}<`);
    }
  });

  it("prints each mark and the row total", () => {
    for (const value of ["18", "10", "6", "50", "84"]) {
      expect(body).toContain(`>${value}<`);
    }
  });

  it("shows the subject name", () => {
    expect(body).toContain("MATHEMATICS");
  });
});

describe("score summary for UPPER BASIC", () => {
  it("prints the A-E grading system, not the EYFS legend", () => {
    const { body } = render(ScoreSummary, {
      props: {
        score: {
          total: 947,
          average: 78,
          maxScores: 1200,
          classAverage: {
            min: { studentId: 1, value: "71" },
            max: { studentId: 2, value: "94" },
          },
        } as Marksheet["score"],
        student,
      },
    });
    expect(body).toContain("A(94-100)");
    expect(body).not.toContain("Emerging(0-80)");
  });
});
