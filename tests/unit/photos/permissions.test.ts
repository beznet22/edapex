/**
 * The photo permission matrix.
 *
 * The bug this pins: `canUpload`, `canClearPool`, `canSeeAllClasses` and claiming were all the same
 * manager flag, so a teacher opening an unplaced photo was shown only the "file into a class" button
 * — the one action they are forbidden — and got "Only an administrator can file photos" from the
 * endpoint behind it. Claiming is the teacher's job and needs its own flag.
 */
import { describe, expect, it } from "vitest";
import { photoPermissions } from "$lib/server/photos/scope";

const teacher = { isAdministrator: false, designation: "teacher" };
const admin = { isAdministrator: false, designation: "admin" };
const itStaff = { isAdministrator: false, designation: "it" };
const itSupport = { isAdministrator: false, designation: "it_support" };
const flagAdmin = { isAdministrator: true, designation: null };

describe("photo permissions", () => {
  it("lets any staff member claim — that is what the gallery is for", () => {
    for (const user of [teacher, admin, itStaff, itSupport, flagAdmin]) {
      expect(photoPermissions(user).canClaim, JSON.stringify(user)).toBe(true);
    }
  });

  it("does not let a teacher file an unplaced photo into a class", () => {
    // Filing decides where a photo lives for everyone; a claim only decides who it belongs to.
    expect(photoPermissions(teacher).canFile).toBe(false);
  });

  it("does not let a teacher upload or clear a pool", () => {
    const p = photoPermissions(teacher);
    expect(p.canUpload).toBe(false);
    expect(p.canClearPool).toBe(false);
    expect(p.canSeeAllClasses).toBe(false);
  });

  it("gives managers every capability", () => {
    for (const user of [admin, itStaff, itSupport, flagAdmin]) {
      const p = photoPermissions(user);
      expect(p.canFile, JSON.stringify(user)).toBe(true);
      expect(p.canUpload, JSON.stringify(user)).toBe(true);
      expect(p.canClearPool, JSON.stringify(user)).toBe(true);
      expect(p.canSeeAllClasses, JSON.stringify(user)).toBe(true);
      expect(p.canClaim, JSON.stringify(user)).toBe(true);
    }
  });

  it("keeps claim and file separable — the regression was them being one flag", () => {
    const p = photoPermissions(teacher);
    expect(p.canClaim).not.toBe(p.canFile);
  });
});
