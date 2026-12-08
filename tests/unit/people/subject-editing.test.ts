/**
 * Subject editing and inline offering creation.
 *
 * Two rules carry the risk here:
 *
 *   1. **A duplicate code is refused, per year.** Two subjects with the same code make the scanner's
 *      `matchSubjectCode` report "ambiguous" and block that subject's marks outright. The comparison
 *      must use the same normalisation the scanner does, or it admits a pair the scanner then cannot
 *      disambiguate.
 *   2. **A missing offering is created, not refused.** The class is already fixed by the caller, so
 *      "this subject, for this class, this year" is an offering. Refusing forced a teacher to find an
 *      administrator first.
 */
import { describe, expect, it } from "vitest";

/** Mirrors `SubjectRepository.normalise`, which mirrors the scanner's rule. */
const normalise = (code: string): string =>
  code
    .toUpperCase()
    .replace(/[^A-Z0-9/]/g, "")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .sort()
    .join("/");

type Row = { id: number; subjectCode: string | null; subjectName: string | null };

/** Mirrors `findCodeConflict`. */
const findConflict = (rows: Row[], code: string, ignoreId?: number): Row | null => {
  const target = normalise(code);
  return (
    rows.find(
      (row) =>
        row.id !== ignoreId && row.subjectCode !== null && normalise(row.subjectCode) === target
    ) ?? null
  );
};

const catalogue: Row[] = [
  { id: 1, subjectCode: "CCA", subjectName: "CULTURAL CREATIVE ART" },
  { id: 2, subjectCode: "H/W", subjectName: "HOME WORK" },
  { id: 3, subjectCode: "CLL/JP", subjectName: "COMPOUND" },
  { id: 4, subjectCode: null, subjectName: "NO CODE" },
];

describe("duplicate code detection", () => {
  it("refuses an exact duplicate", () => {
    expect(findConflict(catalogue, "CCA")?.id).toBe(1);
  });

  it("refuses a duplicate that differs only in case or surrounding space", () => {
    expect(findConflict(catalogue, " cca ")?.id).toBe(1);
    expect(findConflict(catalogue, " h / w ")?.id).toBe(2);
  });

  it("treats a slash as significant, because compound codes depend on it", () => {
    /**
     * `normaliseSubjectCode` keeps `/` and sorts its segments — `CLL/JP` and `JP/CLL` are one code,
     * but `CLLJP` is a different one. That is deliberate: the scanner needs the distinction to tell
     * `PSRN` from `PSRN/QR`.
     *
     * The consequence, stated rather than hidden: `H-W` is *not* caught as a duplicate of `H/W`,
     * because normalisation turns it into `HW`. That is the same rule the scanner applies, and
     * keeping the catalogue check consistent with it matters more than catching a hyphen spelling —
     * a check that refuses a pair the scanner would have matched cleanly is its own bug.
     */
    expect(normalise("H-W")).toBe("HW");
    expect(normalise("H/W")).toBe("H/W");
    expect(findConflict(catalogue, "H-W")).toBeNull();
  });

  it("refuses a duplicate whose slash segments are reversed", () => {
    // `JP/CLL` is printed on some papers where the catalogue holds `CLL/JP`.
    expect(findConflict(catalogue, "JP/CLL")?.id).toBe(3);
  });

  it("allows a genuinely new code", () => {
    expect(findConflict(catalogue, "MATH")).toBeNull();
  });

  it("ignores rows with no code", () => {
    // A null code must never match an empty target, or the first codeless subject blocks everything.
    expect(findConflict(catalogue, "")).toBeNull();
  });

  it("does not conflict with itself when the code is unchanged", () => {
    // Editing only the name must not be rejected by the row being edited.
    expect(findConflict(catalogue, "CCA", 1)).toBeNull();
  });

  it("still conflicts with a different row when editing", () => {
    expect(findConflict(catalogue, "H/W", 1)?.id).toBe(2);
  });
});

describe("inline offering creation", () => {
  type Offering = { classId: number; sectionId: number; subjectId: number; teacherId: number | null };

  /** Mirrors the branch added to `selfAssignMany`. */
  const claim = (
    offerings: Offering[],
    pick: { classId: number; sectionId: number; subjectId: number },
    staffId: number,
    subjectExists: boolean
  ): { offerings: Offering[]; outcome: "claimed" | "created" | "conflict" | "unknown-subject" } => {
    const existing = offerings.find(
      (o) =>
        o.classId === pick.classId &&
        o.sectionId === pick.sectionId &&
        o.subjectId === pick.subjectId
    );
    if (!existing) {
      // The subject itself must be in this year's catalogue — that is the surviving guard.
      if (!subjectExists) return { offerings, outcome: "unknown-subject" };
      return {
        offerings: [...offerings, { ...pick, teacherId: staffId }],
        outcome: "created",
      };
    }
    if (existing.teacherId === null) {
      return {
        offerings: offerings.map((o) =>
          o === existing ? { ...o, teacherId: staffId } : o
        ),
        outcome: "claimed",
      };
    }
    if (existing.teacherId === staffId) return { offerings, outcome: "claimed" };
    return { offerings, outcome: "conflict" };
  };

  it("claims an existing free offering", () => {
    const result = claim(
      [{ classId: 1, sectionId: 1, subjectId: 9, teacherId: null }],
      { classId: 1, sectionId: 1, subjectId: 9 },
      5,
      true
    );
    expect(result.outcome).toBe("claimed");
    expect(result.offerings[0].teacherId).toBe(5);
  });

  it("creates the offering when the class has never taught the subject", () => {
    const result = claim([], { classId: 1, sectionId: 1, subjectId: 9 }, 5, true);
    expect(result.outcome).toBe("created");
    expect(result.offerings).toHaveLength(1);
    expect(result.offerings[0].teacherId).toBe(5);
  });

  it("still refuses a subject another teacher holds", () => {
    const result = claim(
      [{ classId: 1, sectionId: 1, subjectId: 9, teacherId: 7 }],
      { classId: 1, sectionId: 1, subjectId: 9 },
      5,
      true
    );
    expect(result.outcome).toBe("conflict");
  });

  it("refuses a subject that is not in this year's catalogue", () => {
    // The guard that stops "create if missing" becoming "create anything".
    const result = claim([], { classId: 1, sectionId: 1, subjectId: 999 }, 5, false);
    expect(result.outcome).toBe("unknown-subject");
    expect(result.offerings).toHaveLength(0);
  });

  it("is idempotent for the same teacher", () => {
    const result = claim(
      [{ classId: 1, sectionId: 1, subjectId: 9, teacherId: 5 }],
      { classId: 1, sectionId: 1, subjectId: 9 },
      5,
      true
    );
    expect(result.outcome).toBe("claimed");
    expect(result.offerings).toHaveLength(1);
  });
});

describe("unassign reopens onboarding", () => {
  /**
   * `canSelfAssign` requires `activeAssignments === 0`. Clearing one subject leaves the teacher
   * unable to reach the wizard they were told to use, which is why the action is all-or-nothing.
   */
  const canSelfAssign = (activeAssignments: number): boolean => activeAssignments === 0;

  it("stays closed after a partial unassign", () => {
    expect(canSelfAssign(2)).toBe(false);
  });

  it("opens after every offering is released", () => {
    expect(canSelfAssign(0)).toBe(true);
  });
});
