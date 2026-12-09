/**
 * Where a person lands after signing in.
 *
 * Staff go to `/people`; everyone else stays on the chat page. The rule is not cosmetic: `/people`
 * throws **403** for anyone without a staff record (`loadPeoplePrelude`), so sending a parent or a
 * student there replaces a working landing page with an error.
 *
 * The test asserts the predicate rather than the string, because the redirect must agree with what
 * the page itself enforces — two copies of "who is staff" would drift.
 */
import { describe, expect, it } from "vitest";
import { canAccessPeople } from "$lib/server/people/people-access";

/** Mirrors `auth.login`'s landing decision. */
const landingFor = (user: Parameters<typeof canAccessPeople>[0]): string =>
  canAccessPeople(user) ? "/people" : "/";

describe("post-login landing", () => {
  it("sends a teacher with a staff record to /people", () => {
    expect(landingFor({ staffId: 12, roleId: 4, isAdministrator: false })).toBe("/people");
  });

  it("sends an administrator to /people even without a staff record", () => {
    // Some admin logins have no `sm_staffs` row; the flag alone is enough for `/people`.
    expect(landingFor({ staffId: null, roleId: 5, isAdministrator: true })).toBe("/people");
  });

  it("sends an admin role to /people", () => {
    expect(landingFor({ staffId: 3, roleId: 5, isAdministrator: false })).toBe("/people");
  });

  it("keeps a parent on the chat page", () => {
    // Parents have no staff row; `/people` would 403 them.
    expect(landingFor({ staffId: null, roleId: 3, isAdministrator: false })).toBe("/");
  });

  it("keeps a student on the chat page", () => {
    expect(landingFor({ staffId: null, roleId: 2, isAdministrator: false })).toBe("/");
  });

  it("keeps an account with no staff record and no admin role on the chat page", () => {
    // The orphaned-login case: authenticates, but belongs to no directory.
    expect(landingFor({ staffId: 0, roleId: null, isAdministrator: false })).toBe("/");
  });
});
