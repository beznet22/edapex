import { describe, expect, it } from "vitest";
import {
  CLASS_LADDER,
  buildLadderEdges,
  isRepeatClass,
  isMarksLessCategory,
  ladderIndex,
  markRequirementMet,
  missingRungs,
  nextLadderClass,
  nextTermTitle,
  normalizeClassName,
  type LadderClassRow,
} from "$lib/server/people/class-ladder";

describe("normalizeClassName", () => {
  it("collapses the double spaces the live database actually stores", () => {
    expect(normalizeClassName("NURSERY  1")).toBe("NURSERY 1");
    expect(normalizeClassName("MIDDLE  BASIC 4")).toBe("MIDDLE BASIC 4");
    expect(normalizeClassName("  lower   basic  2 ")).toBe("LOWER BASIC 2");
  });

  it("handles null and empty without throwing", () => {
    expect(normalizeClassName(null)).toBe("");
    expect(normalizeClassName(undefined)).toBe("");
    expect(normalizeClassName("   ")).toBe("");
  });
});

describe("ladderIndex", () => {
  it("resolves every rung to its position", () => {
    for (const [index, rung] of CLASS_LADDER.entries()) {
      expect(ladderIndex(rung), rung).toBe(index);
    }
  });

  it("resolves the double-spaced database spellings", () => {
    expect(ladderIndex("NURSERY  1")).toBe(ladderIndex("NURSERY 1"));
    expect(ladderIndex("MIDDLE  BASIC 4")).toBe(ladderIndex("MIDDLE BASIC 4"));
  });

  it("returns -1 for the legacy 2024/2025 classes that are not on the ladder", () => {
    for (const legacy of ["GRADE 1", "GRADE 6", "PREPARATORY", "KINDERGARTEN 1"]) {
      expect(ladderIndex(legacy), legacy).toBe(-1);
    }
  });
});

describe("nextLadderClass", () => {
  it("walks the whole ladder in the order the live roster's pupil ages confirm", () => {
    const expected = [
      ["DAYCARE", "CRECHE"],
      ["CRECHE", "NURSERY 1"],
      ["NURSERY 1", "NURSERY 2"],
      ["NURSERY 2", "GRADE K"],
      ["GRADE K", "LOWER BASIC 1"],
      ["LOWER BASIC 1", "LOWER BASIC 2"],
      ["LOWER BASIC 2", "LOWER BASIC 3"],
      ["LOWER BASIC 3", "MIDDLE BASIC 4"],
      ["MIDDLE BASIC 4", "MIDDLE BASIC 5"],
      ["MIDDLE BASIC 5", "MIDDLE BASIC 6"],
      ["MIDDLE BASIC 6", "UPPER BASIC 7"],
    ] as const;
    for (const [from, to] of expected) {
      expect(nextLadderClass(from), from).toBe(to);
    }
  });

  it("treats UPPER BASIC 7 as terminal", () => {
    expect(nextLadderClass("UPPER BASIC 7")).toBeNull();
  });

  it("returns null for names that are not on the ladder", () => {
    expect(nextLadderClass("GRADE 1")).toBeNull();
    expect(nextLadderClass(null)).toBeNull();
    expect(nextLadderClass("")).toBeNull();
  });
});

describe("isRepeatClass", () => {
  it("flags DAYCARE only — it is the baby room, not a structural level", () => {
    expect(isRepeatClass("DAYCARE")).toBe(true);
    expect(isRepeatClass("daycare")).toBe(true);
    expect(isRepeatClass("CRECHE")).toBe(false);
    expect(isRepeatClass("NURSERY  1")).toBe(false);
  });
});

describe("markRequirementMet", () => {
  it("requires BOTH a result row and a mark row for marks-bearing categories", () => {
    expect(markRequirementMet("LOWERBASIC", { hasResults: true, hasMarks: true })).toBe(true);
    expect(markRequirementMet("LOWERBASIC", { hasResults: true, hasMarks: false })).toBe(false);
    expect(markRequirementMet("LOWERBASIC", { hasResults: false, hasMarks: true })).toBe(false);
    expect(markRequirementMet("LOWERBASIC", { hasResults: false, hasMarks: false })).toBe(false);
  });

  it("waives the marks half for marks-less categories, but still demands results", () => {
    // DAYCARE is assessed on learning outcomes; sm_mark_stores is empty by design.
    expect(markRequirementMet("DAYCARE", { hasResults: true, hasMarks: false })).toBe(true);
    // Still needs the result row — a baby with nothing at all does not qualify.
    expect(markRequirementMet("DAYCARE", { hasResults: false, hasMarks: false })).toBe(false);
  });

  it("treats a missing category as marks-bearing, the strict default", () => {
    // A null category must not accidentally get the exemption.
    expect(markRequirementMet(null, { hasResults: true, hasMarks: false })).toBe(false);
    expect(markRequirementMet("", { hasResults: true, hasMarks: false })).toBe(false);
  });
});

describe("isMarksLessCategory vs isRepeatClass", () => {
  it("are separate concerns that currently agree on DAYCARE only", () => {
    // Exempt from marks != allowed to auto-promote.
    expect(isMarksLessCategory("DAYCARE")).toBe(true);
    expect(isRepeatClass("DAYCARE")).toBe(true);

    expect(isMarksLessCategory("CRECHE")).toBe(false);
    expect(isMarksLessCategory("LOWERBASIC")).toBe(false);
  });
});

describe("buildLadderEdges", () => {
  const year4: LadderClassRow[] = [
    { id: 12, className: "CRECHE" },
    { id: 16, className: "DAYCARE" },
    { id: 15, className: "GRADE K" },
    { id: 17, className: "LOWER BASIC 1" },
    { id: 18, className: "LOWER BASIC 2" },
    { id: 19, className: "LOWER BASIC 3" },
    { id: 20, className: "MIDDLE  BASIC 4" },
    { id: 21, className: "MIDDLE BASIC 5" },
    { id: 22, className: "MIDDLE BASIC 6" },
    { id: 13, className: "NURSERY  1" },
    { id: 14, className: "NURSERY  2" },
  ];

  it("links each class to the next rung within the same year's rows", () => {
    const edges = buildLadderEdges(year4);
    expect(edges.get(16)?.toClassId).toBe(12);
    expect(edges.get(12)?.toClassId).toBe(13);
    expect(edges.get(13)?.toClassId).toBe(14);
    expect(edges.get(14)?.toClassId).toBe(15);
    expect(edges.get(15)?.toClassId).toBe(17);
    expect(edges.get(17)?.toClassId).toBe(18);
    expect(edges.get(18)?.toClassId).toBe(19);
    expect(edges.get(19)?.toClassId).toBe(20);
    expect(edges.get(20)?.toClassId).toBe(21);
    expect(edges.get(21)?.toClassId).toBe(22);
  });

  it("leaves the terminal class with no successor but a real rank", () => {
    const edge = buildLadderEdges(year4).get(22);
    expect(edge).toBeDefined();
    expect(edge?.toClassId).toBeNull();
    expect(edge?.toClassName).toBe("UPPER BASIC 7");
    expect(edge?.rank).toBe(ladderIndex("MIDDLE BASIC 6"));
  });

  it("does not invent a link when the successor class is absent from the year", () => {
    // Drop MIDDLE BASIC 5; MIDDLE BASIC 4 must not silently link to anything.
    const partial = year4.filter((row) => row.id !== 21);
    const edge = buildLadderEdges(partial).get(20);
    expect(edge?.toClassId).toBeNull();
    expect(edge?.toClassName).toBe("MIDDLE BASIC 5");
  });

  it("never points at a class outside the supplied rows — that is the cross-year corruption guard", () => {
    const ids = new Set(year4.map((row) => row.id));
    for (const edge of buildLadderEdges(year4).values()) {
      if (edge.toClassId !== null) expect(ids.has(edge.toClassId)).toBe(true);
    }
  });
});

describe("nextTermTitle", () => {
  it("rolls each of the school's real term titles forward by one year", () => {
    expect(nextTermTitle("FIRST TERM EXAMINATION - DEC/2025")).toBe(
      "FIRST TERM EXAMINATION - DEC/2026"
    );
    expect(nextTermTitle("THIRD TERM EXAMINATION- JULY/2026")).toBe(
      "THIRD TERM EXAMINATION- JULY/2027"
    );
  });

  it("respells MCH as MAR — the standard abbreviation its sibling terms already use", () => {
    expect(nextTermTitle("SECOND TERM EXAMINATION - MCH/2026")).toBe(
      "SECOND TERM EXAMINATION - MAR/2027"
    );
  });

  it("preserves the dash spacing but collapses a stray space after the slash", () => {
    // Live title: `FIRST TERM EXAMINATION  - NOV/ 2024` (two spaces before the dash, one after).
    expect(nextTermTitle("FIRST TERM EXAMINATION  - NOV/ 2024")).toBe(
      "FIRST TERM EXAMINATION  - NOV/2025"
    );
  });

  it("only respells the month immediately before the year", () => {
    expect(nextTermTitle("MCH COHORT EXAM - JULY/2026")).toBe("MCH COHORT EXAM - JULY/2027");
  });

  it("returns null when there is no trailing year, so the caller keeps the title as-is", () => {
    expect(nextTermTitle("ANNUAL EXAMINATION")).toBeNull();
    expect(nextTermTitle("")).toBeNull();
    expect(nextTermTitle(null)).toBeNull();
    expect(nextTermTitle(undefined)).toBeNull();
  });
});

describe("missingRungs", () => {
  it("reports UPPER BASIC 7 as missing until the new year creates it", () => {
    const year4: LadderClassRow[] = [
      { id: 16, className: "DAYCARE" },
      { id: 12, className: "CRECHE" },
      { id: 13, className: "NURSERY  1" },
      { id: 14, className: "NURSERY  2" },
      { id: 15, className: "GRADE K" },
      { id: 17, className: "LOWER BASIC 1" },
      { id: 18, className: "LOWER BASIC 2" },
      { id: 19, className: "LOWER BASIC 3" },
      { id: 20, className: "MIDDLE  BASIC 4" },
      { id: 21, className: "MIDDLE BASIC 5" },
      { id: 22, className: "MIDDLE BASIC 6" },
    ];
    expect(missingRungs(year4)).toEqual(["UPPER BASIC 7"]);
  });

  it("reports nothing missing once every rung exists", () => {
    const full = CLASS_LADDER.map((name, index) => ({ id: index + 1, className: name }));
    expect(missingRungs(full)).toEqual([]);
  });
});
