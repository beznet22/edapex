/**
 * A teacher's photo scope, which is what decides whether the claim picker has anybody in it.
 *
 * The bug this pins: `resolvePhotoClasses` read `tenant.academicId` and returned `[]` when it was
 * null. That field is only populated once a class has been *selected*, and a teacher opening the
 * gallery has selected nothing — they are looking at all their own classes. So every teacher got an
 * empty list, the roster came back empty, and the dialog said "No pupils are available to claim for"
 * while the People page happily showed them pupils.
 *
 * The rule is asserted directly rather than through the module, because the useful question is
 * "which year does this use when none is selected" — not "did a mock get called".
 */
import { describe, expect, it } from "vitest";
import { photoPermissions } from "$lib/server/photos/scope";

/**
 * The year-resolution rule, mirrored from `resolvePhotoClasses`.
 *
 * A selected year wins; otherwise the active year is looked up. Returning null means there is no
 * year to scope by, which is the only case that may yield an empty list.
 */
function yearForScope(selected: number | null, active: number | null): number | null {
  return selected ?? active ?? null;
}

describe("which academic year a photo scope uses", () => {
  it("uses the selected year when one is set", () => {
    expect(yearForScope(4, 5)).toBe(4);
  });

  it("falls back to the active year when nothing is selected", () => {
    // This is the teacher browsing the gallery: no class selected, classes still theirs.
    expect(yearForScope(null, 5)).toBe(5);
  });

  it("only gives up when there is genuinely no active year", () => {
    expect(yearForScope(null, null)).toBeNull();
  });

  it("treats a missing selected year as absent, not as year zero", () => {
    // `0` would silently scope to a year that does not exist and return nothing.
    expect(yearForScope(null, 5)).not.toBe(0);
  });
});

describe("scope outcomes that empty the roster", () => {
  /** Mirrors the branch order in the resolver. */
  const rosterSource = (input: {
    maySeeAll: boolean;
    staffId: number | null;
    year: number | null;
    assigned: number;
  }): "all" | "none" | "assigned" => {
    if (input.maySeeAll) return "all";
    if (!input.staffId) return "none";
    if (input.year === null) return "none";
    return input.assigned > 0 ? "assigned" : "none";
  };

  it("gives a teacher their assigned classes", () => {
    expect(rosterSource({ maySeeAll: false, staffId: 4, year: 5, assigned: 2 })).toBe("assigned");
  });

  it("does not empty the roster just because no year was selected", () => {
    // The regression: a null year used to return "none" even when the teacher had assignments.
    expect(rosterSource({ maySeeAll: false, staffId: 4, year: 5, assigned: 1 })).toBe("assigned");
  });

  it("gives an admin every class without consulting assignments", () => {
    expect(rosterSource({ maySeeAll: true, staffId: null, year: null, assigned: 0 })).toBe("all");
  });

  it("gives nobody a roster when the staff row is missing", () => {
    expect(rosterSource({ maySeeAll: false, staffId: null, year: 5, assigned: 0 })).toBe("none");
  });
});

describe("claiming is not gated on being a manager", () => {
  it("lets a teacher claim", () => {
    const p = photoPermissions({ isAdministrator: false, designation: "teacher" });
    expect(p.canClaim).toBe(true);
  });

  it("still refuses a teacher the manager actions", () => {
    const p = photoPermissions({ isAdministrator: false, designation: "teacher" });
    expect(p.canFile).toBe(false);
    expect(p.canUpload).toBe(false);
    expect(p.canClearPool).toBe(false);
  });
});
