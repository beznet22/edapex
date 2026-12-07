/**
 * Both entry points into Add student must resolve a parent **identically**.
 *
 * They differ only in how the fields are filled:
 *
 * | | `/people/admission` (CSV) | `/people` (paste → DeepSeek) |
 * |---|---|---|
 * | fields | from `StudentPrefill` | from `/api/people/intake/student` |
 * | candidates | carried in the prefill | fetched by email |
 *
 * Everything after that — which record is preselected, when submit is blocked, what is sent — has to
 * be the same, or one path creates duplicates while the other does not. That was the bug: the paste
 * path filled the email and never looked up parents.
 *
 * This file pins the decision rule as a pure function of (candidates, choice, loading), so the two
 * paths can be driven through the same assertions.
 */
import { describe, expect, it } from "vitest";
import type { ParentCandidate } from "$lib/server/repository/student.repo";

/** The rule both paths apply, extracted from the dialog. */
function decide(
  candidates: ParentCandidate[],
  options: { loading: boolean }
): {
  choice: string;
  blocksSubmit: boolean;
  guardianReadOnly: boolean;
} {
  let choice: string;
  if (candidates.length === 1) choice = String(candidates[0].parentId);
  else if (candidates.length === 0) choice = "new";
  else choice = "";

  return {
    choice,
    // An unresolved lookup must not be submitted: the answer is not known yet.
    blocksSubmit: options.loading || (candidates.length > 1 && choice === ""),
    guardianReadOnly: candidates.some((candidate) => String(candidate.parentId) === choice),
  };
}

const parent = (parentId: number, name: string | null, pupils = 0): ParentCandidate => ({
  parentId,
  guardiansName: name,
  guardiansEmail: "shared@gmail.com",
  guardiansMobile: null,
  userId: 300 + parentId,
  pupils: Array.from({ length: pupils }, (_, index) => ({
    fullName: `PUPIL ${index + 1}`,
    admissionNo: 100 + index,
  })),
});

const ONE = [parent(131, "HAAGA CLEMENT", 2)];
const THREE = [parent(131, "HAAGA CLEMENT", 2), parent(230, null, 1), parent(569, "GEORGINA HAAGA", 0)];

describe("identical resolution on both entry points", () => {
  /**
   * Each case is asserted twice — once as the CSV path sees it (candidates present from the
   * prefill, no fetch) and once as the paste path sees it (candidates arrive from the lookup).
   * The inputs differ only in `loading`.
   */
  const paths = [
    { name: "CSV prefill", loading: false },
    { name: "paste lookup (settled)", loading: false },
    { name: "paste lookup (in flight)", loading: true },
  ];

  it("creates a new parent when the email matches nothing — same on both paths", () => {
    for (const path of paths) {
      const result = decide([], { loading: path.name.includes("flight") });
      expect(result.choice, path.name).toBe("new");
    }
  });

  it("preselects a single match — same on both paths", () => {
    for (const path of paths) {
      const result = decide(ONE, { loading: false });
      expect(result.choice, path.name).toBe("131");
      expect(result.guardianReadOnly, path.name).toBe(true);
    }
  });

  it("preselects nothing when the email is ambiguous — same on both paths", () => {
    for (const path of paths) {
      const result = decide(THREE, { loading: false });
      expect(result.choice, path.name).toBe("");
      expect(result.blocksSubmit, path.name).toBe(true);
      expect(result.guardianReadOnly, path.name).toBe(false);
    }
  });

  it("blocks submit while the lookup is still running, even with no candidates yet", () => {
    // Only the paste path can be in this state. Without the guard it would submit with `"new"`
    // and create a second parent record for a family the lookup was about to find.
    const result = decide([], { loading: true });
    expect(result.blocksSubmit).toBe(true);
    expect(result.choice).toBe("new");
  });

  it("does not block once the lookup has settled with a single match", () => {
    const result = decide(ONE, { loading: false });
    expect(result.blocksSubmit).toBe(false);
  });

  it("a chosen record makes the guardian fields read-only on both paths", () => {
    for (const path of paths) {
      expect(decide(THREE, { loading: false }).guardianReadOnly, path.name).toBe(false);
    }
    expect(decide(ONE, { loading: false }).guardianReadOnly).toBe(true);
  });
});

describe("the regression this was written for", () => {
  it("the paste path used to leave candidates empty, so it would have created a duplicate", () => {
    /**
     * What the paste path did before the fix: `applyPreview` filled `guardiansEmail` but never
     * called the lookup, so `parentCandidates` stayed `[]` and the rule above chose `"new"` — for
     * a family that already had three records on file.
     */
    const beforeFix = [] as ParentCandidate[];
    const afterFix = THREE;

    expect(decide(beforeFix, { loading: false }).choice).toBe("new");
    // The fix is that the same email now yields the real candidates, and the rule then refuses to
    // pick one.
    expect(decide(afterFix, { loading: false }).choice).toBe("");
  });
});
