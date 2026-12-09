/**
 * Who may run the photo pool.
 *
 * Uploading, filing and clearing a pool are administrator actions. The check used to be a local copy
 * that looked only at `isAdministrator` and `designation`, ignoring `users.role_id` — so a genuine
 * administrator whose account is admin *by role* (role 5, flag unset, designation `coordinator`) was
 * refused with "Only an administrator can add photos" while every other screen treated them as one.
 *
 * These cases are copied from the real account that hit it, so the narrower rule cannot come back.
 */
import { describe, expect, it } from "vitest";
import { photoPermissions } from "$lib/server/photos/scope";

describe("photo permissions", () => {
  it("lets a role-5 administrator upload", () => {
    // The reported failure: admin by `role_id`, flag unset, designation `coordinator`.
    const perms = photoPermissions({
      isAdministrator: false,
      roleId: 5,
      designation: "coordinator",
      staffId: 48,
    });
    expect(perms.canUpload).toBe(true);
    expect(perms.canFile).toBe(true);
    expect(perms.canClearPool).toBe(true);
    expect(perms.canSeeAllClasses).toBe(true);
  });

  it("lets a super-admin (role 1) upload", () => {
    expect(photoPermissions({ isAdministrator: false, roleId: 1 }).canUpload).toBe(true);
  });

  it("lets the administrator flag through", () => {
    expect(photoPermissions({ isAdministrator: true }).canUpload).toBe(true);
  });

  it("lets an admin designation through", () => {
    expect(photoPermissions({ designation: "admin" }).canUpload).toBe(true);
    expect(photoPermissions({ designation: "it" }).canUpload).toBe(true);
  });

  it("keeps a plain teacher out of the admin actions", () => {
    const perms = photoPermissions({
      isAdministrator: false,
      roleId: 4,
      designation: "class_teacher",
      staffId: 3,
    });
    expect(perms.canUpload).toBe(false);
    expect(perms.canFile).toBe(false);
    expect(perms.canClearPool).toBe(false);
    expect(perms.canSeeAllClasses).toBe(false);
  });

  it("still lets every staff member claim", () => {
    // Claiming is the teacher's job; the route separately checks the pupil's class.
    expect(photoPermissions({ roleId: 4, designation: "class_teacher" }).canClaim).toBe(true);
    expect(photoPermissions({ roleId: 5 }).canClaim).toBe(true);
  });
});
