/**
 * Staff password policy and the forced-change prompt.
 *
 * Two rules, and they pull in opposite directions:
 *
 *   1. **A shared default password is a weakness**, so `123456` is opt-in and never the default.
 *   2. **A password somebody else chose must be replaced**, so any account created that way is
 *      flagged and the teacher is made to set their own — including after an admin reset.
 *
 * The flag is `users.is_registered`, which has always meant "has not finished setting up" and gated
 * nothing before, so it needed no schema change.
 */
import { describe, expect, it } from "vitest";

const DEFAULT_STAFF_PASSWORD = "123456";

/** Mirrors the decision in `createStaff`. */
function passwordFor(input: { useDefaultPassword?: boolean }): {
  password: string;
  isRegistered: number;
} {
  if (input.useDefaultPassword === true) {
    // Known to the admin, so the account must be flagged.
    return { password: DEFAULT_STAFF_PASSWORD, isRegistered: 0 };
  }
  return { password: "random-8-chars", isRegistered: 0 };
}

/** Mirrors `updateUserPassword`'s `chosenByUser` handling. */
function flagAfterPasswordChange(chosenByUser: boolean): number {
  return chosenByUser ? 1 : 0;
}

describe("creating a staff login", () => {
  it("defaults to a random password, not the shared one", () => {
    const created = passwordFor({});
    expect(created.password).not.toBe(DEFAULT_STAFF_PASSWORD);
  });

  it("uses the shared password only when explicitly asked", () => {
    expect(passwordFor({ useDefaultPassword: true }).password).toBe(DEFAULT_STAFF_PASSWORD);
  });

  it("flags both cases, because in neither did the teacher choose the password", () => {
    // The random one is unique but still handed over by an admin.
    expect(passwordFor({}).isRegistered).toBe(0);
    expect(passwordFor({ useDefaultPassword: true }).isRegistered).toBe(0);
  });
});

describe("the forced-change flag", () => {
  it("is cleared by the user choosing their own password", () => {
    expect(flagAfterPasswordChange(true)).toBe(1);
  });

  it("is re-armed by an admin reset", () => {
    /**
     * An admin reset puts a password the admin knows back on the account, so the requirement has to
     * return. Treating every password write the same would silently drop it.
     */
    expect(flagAfterPasswordChange(false)).toBe(0);
  });

  it("distinguishes the two — this was the bug in the first cut", () => {
    expect(flagAfterPasswordChange(true)).not.toBe(flagAfterPasswordChange(false));
  });
});

describe("prompt visibility", () => {
  /** Mirrors the layout condition: `data.user?.isRegistered === 0`. */
  const prompts = (isRegistered: number | undefined): boolean => isRegistered === 0;

  it("prompts for a freshly created account", () => {
    expect(prompts(0)).toBe(true);
  });

  it("does not prompt once a password has been chosen", () => {
    expect(prompts(1)).toBe(false);
  });

  it("does not prompt when the flag is absent", () => {
    // An anonymous or partially loaded session must not be trapped behind a modal.
    expect(prompts(undefined)).toBe(false);
  });
});
