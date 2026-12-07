/**
 * `H/W` and `HW` are the same column.
 *
 * `sm_exam_setups` holds both spellings for the same column — accumulated across years by
 * different admins — and the model reads whichever the page prints. A raw string comparison
 * silently dropped the column when the spellings differed, which surfaced as
 * "expected column not found" plus a mark of 0 for a cell that had a real value.
 *
 * These assertions pin the interchangeable behaviour in both directions, and that the mark is
 * carried across rather than omitted.
 */
import { describe, expect, it } from "vitest";
import { composeRecords } from "$lib/server/people/scan/scan-mapper";
import type { ScanExtraction } from "$lib/server/people/scan/scan-extraction-schema";
import type { ScannerSubject } from "$lib/server/people/scan/scan-subject-match";

/**
 * NURSERY is the category that actually has a homework column (`EXAM_MARK_MAXIMUMS.NURSERY.HW`).
 * LOWERBASIC's scheme is MTA/CA/REPORT/EXAM — no H/W at all — so using it here would assert
 * against a column that legitimately does not exist.
 */
const subjects: ScannerSubject[] = [{ subjectId: 11, subjectCode: "MATH", subjectName: "Mathematics" }];

const extractionWith = (title: string, mark: number): ScanExtraction =>
  ({
    student: { fullName: "Test Pupil", admissionNo: 1, className: "NURSERY 1A" },
    columnTitles: [{ title, maxMark: 10 }],
    records: [{ subjectCode: "MATH", marks: [mark], subjectRemark: null }],
    ratings: [],
    daysOpened: null,
    daysPresent: null,
    daysAbsent: null,
    teacherRemark: null,
    pageConfidence: "high",
  }) as ScanExtraction;

const compose = (title: string, mark: number) =>
  composeRecords({
    extraction: extractionWith(title, mark),
    category: "NURSERY",
    assignedSubjects: subjects,
    studentId: 1,
    examTypeId: 1,
    examTitles: ["HW"],
  });

describe("column title normalisation", () => {
  it("matches a page printed H/W against the schema's HW", () => {
    const out = compose("H/W", 7);
    expect(out.errors).toEqual([]);
    // The mark survives — the column is not dropped.
    expect(out.records[0].titles).toEqual(["HW"]);
    expect(out.records[0].marks).toEqual([7]);
  });

  it("matches a page printed HW against the schema's HW", () => {
    const out = compose("HW", 7);
    expect(out.errors).toEqual([]);
    expect(out.records[0].titles).toEqual(["HW"]);
    expect(out.records[0].marks).toEqual([7]);
  });

  it("does not warn that the column is missing when only the spelling differs", () => {
    // The bug's visible symptom: "Expected column HW was not found on the page".
    const out = compose("H/W", 7);
    expect(out.warnings.filter((w) => w.includes("was not found"))).toEqual([]);
    expect(out.errors).toEqual([]);
  });
});
