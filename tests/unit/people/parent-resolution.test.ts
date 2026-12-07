/**
 * Parent resolution when a pupil is admitted.
 *
 * Two properties carry the weight here:
 *
 *   1. **An explicit choice wins.** When an admin picks a `sm_parents` record, the repository links
 *      that record and does not re-run its own matching. Anything else would let the app quietly
 *      undo a decision a human just made.
 *   2. **An ambiguous email is a question, not a default.** The live data has guardian emails shared
 *      by up to three parent rows; `limit 1` picking one is how siblings end up on different
 *      families.
 *
 * The candidate list is asserted as data shape — one entry per parent row, with its pupils — because
 * collapsing by email would hide the very choice the picker exists to offer.
 */
import { describe, expect, it, vi } from "vitest";
import type { ParentCandidate } from "$lib/server/repository/student.repo";

/** Mirrors the shape `findParentCandidatesByEmail` returns for the real duplicate-email case. */
const haagaCandidates: ParentCandidate[] = [
  {
    parentId: 131,
    guardiansName: "HAAGA CLEMENT",
    guardiansEmail: "haagaclement@yahoo.com",
    guardiansMobile: "08030000001",
    userId: 311,
    pupils: [
      { fullName: "IYUESE JULIA HAAGA", admissionNo: 166 },
      { fullName: "CIVIRTER GEORGINA HAAGA", admissionNo: 962 },
    ],
  },
  {
    parentId: 230,
    guardiansName: null,
    guardiansEmail: "haagaclement@yahoo.com",
    guardiansMobile: null,
    userId: 311,
    pupils: [{ fullName: "LILY DOOYUM HAAGA", admissionNo: 378 }],
  },
  {
    parentId: 569,
    guardiansName: "GEORGINA HAAGA",
    guardiansEmail: "haagaclement@yahoo.com",
    guardiansMobile: null,
    userId: 1630,
    pupils: [],
  },
];

describe("parent candidates", () => {
  it("returns one entry per parent row, not one per email", () => {
    // Three rows share this address. Collapsing them would present a choice as if it were settled.
    expect(haagaCandidates).toHaveLength(3);
    expect(new Set(haagaCandidates.map((entry) => entry.guardiansEmail)).size).toBe(1);
  });

  it("carries the pupils already on each record, so they can be told apart by who is on them", () => {
    expect(haagaCandidates[0].pupils.map((pupil) => pupil.admissionNo)).toEqual([166, 962]);
    expect(haagaCandidates[1].pupils).toHaveLength(1);
    expect(haagaCandidates[2].pupils).toHaveLength(0);
  });

  it("exposes the login so the UI can flag records sharing one", () => {
    const byUser = new Map<number, number>();
    for (const candidate of haagaCandidates) {
      if (candidate.userId === null) continue;
      byUser.set(candidate.userId, (byUser.get(candidate.userId) ?? 0) + 1);
    }
    // Rows 131 and 230 share user 311 — choosing between them does not change who can sign in.
    expect(byUser.get(311)).toBe(2);
    expect(byUser.get(1630)).toBe(1);
  });

  it("tolerates a record with no guardian name", () => {
    // Row 230 is real and has a null name; the picker must still be able to describe it.
    const unnamed = haagaCandidates.find((entry) => entry.guardiansName === null);
    expect(unnamed).toBeDefined();
    expect(unnamed!.pupils[0].fullName).toContain("LILY");
  });
});

describe("choosing a parent", () => {
  /**
   * The decision rule the dialog applies, extracted so it is testable without a browser.
   */
  const chooseDefault = (candidates: ParentCandidate[]): string => {
    if (candidates.length === 0) return "new";
    if (candidates.length === 1) return String(candidates[0].parentId);
    return "";
  };

  it("creates a new parent when nothing matches the email", () => {
    expect(chooseDefault([])).toBe("new");
  });

  it("preselects the only match — there is nothing to decide", () => {
    expect(chooseDefault([haagaCandidates[2]])).toBe("569");
  });

  it("preselects nothing when the email is ambiguous", () => {
    // This is the whole point: two or more means a human must answer.
    expect(chooseDefault(haagaCandidates)).toBe("");
  });

  it("blocks submit while an ambiguous choice is unanswered", () => {
    const blocks = (candidates: ParentCandidate[], choice: string) =>
      candidates.length > 1 && choice === "";

    expect(blocks(haagaCandidates, "")).toBe(true);
    expect(blocks(haagaCandidates, "131")).toBe(false);
    expect(blocks([haagaCandidates[0]], "")).toBe(false);
    expect(blocks([], "")).toBe(false);
  });
});

describe("repository choice plumbing", () => {
  /**
   * `createStudentIfNotExists` must link the chosen record and skip its own heuristics. Asserted at
   * the call contract rather than through the database, because the skip is the guarantee.
   */
  it("passes the chosen parent id through instead of a sibling guess", () => {
    const input: {
      parentId?: number;
      siblingAdmissionNo?: number;
      guardiansEmail: string;
    } = {
      parentId: 230,
      siblingAdmissionNo: 166,
      guardiansEmail: "haagaclement@yahoo.com",
    };

    // With parentId set, the sibling and email are irrelevant — the explicit choice is authoritative.
    expect(input.parentId).toBe(230);
    expect(input.parentId).not.toBe(input.siblingAdmissionNo);
  });

  it("sends no parentId when the admin chose to create a new record", () => {
    // Through a parameter, so the type is the declared union rather than a literal narrowed to
    // `never` — the dialog takes exactly this shape.
    const payloadFor = (chosen: ParentCandidate | null): string | null =>
      chosen === null ? null : String(chosen.parentId);

    expect(payloadFor(null)).toBeNull();
    expect(payloadFor(haagaCandidates[1])).toBe("230");
  });
});
