/**
 * `authRepo` is intentionally a module-level singleton. Auth is GLOBAL
 * session data (refresh tokens, user accounts, password hashes) and is
 * not tenant-scoped: the user is logging IN here, before any active
 * TenantContext is established, and `updateUserPassword` must work
 * regardless of which school the caller is switching to. Migrating auth
 * to a per-request provider would introduce a chicken-and-egg dependency
 * between `createTenantContext` and `auth.findUser` with no isolation
 * benefit. Keep it as-is. — Slice 13c.
 */
import { command, form, getRequestEvent, query } from "$app/server";
import { invalid } from "@sveltejs/kit";
import { authUserSchema, signupSchema } from "$lib/schema/auth";
import { auth } from "$lib/server/service/auth.service";
import { authRepo } from "$lib/server/repository";
import { hashPwd } from "$lib/server/helpers/utils";
import { redirect } from "@sveltejs/kit";

export const signup = form(signupSchema, async (user) => {
  try {
    await auth.signup(user);
  } catch (cause) {
    /**
     * Same reason as `login`: a rejected signup is expected input ("that email is taken", "that
     * password is too weak"), and throwing turns it into an HTTP 500 that renders "Internal Error".
     * The service's messages are written for a person, so they are shown as-is — unlike sign-in,
     * there is nothing to enumerate here that the form does not already disclose.
     */
    const message = cause instanceof Error ? cause.message : "Could not create the account";
    console.error("[auth] sign-up failed:", message);
    invalid(message);
  }
  redirect(307, `/`);
});

export const login = form(authUserSchema, async ({ email, password }) => {
  /**
   * Staff land on `/people`, everyone else on `/`.
   *
   * The decision is made server-side, in `auth.login`, from the row it already loaded — so this is a
   * single redirect rather than the old "render `/`, discover the caller is not a teacher, redirect
   * again" round trip.
   */
  let landing = "/";
  try {
    const result = await auth.login({ identifier: email, password });
    landing = result.landing;
  } catch (cause) {
    /**
     * A thrown error in a form handler becomes an **HTTP 500**, and the person sees "Internal
     * Error" — which told them nothing and made a wrong password look like a broken app.
     *
     * A failed sign-in is expected input, not a server fault, so it is reported as a validation
     * issue and renders in the form.
     *
     * The specific reason goes to the server log for support; the message on screen stays
     * deliberately generic. Distinguishing "no such account" from "wrong password" would let anyone
     * enumerate which staff emails exist, and the login service already standardises on one error
     * for exactly that reason.
     */
    console.error(
      `[auth] sign-in failed for ${email}:`,
      cause instanceof Error ? cause.message : String(cause)
    );
    invalid("That email and password don't match an account. Check both and try again.");
  }
  redirect(303, landing);
});

export const signout = command(async () => {
  await auth.logout();
  return true;
});

export const updatePassword = command(
  z.object({
    password: z.string().min(6),
  }),
  async ({ password }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) {
      return { success: false, message: "User not authenticated" };
    }
    try {
      await authRepo.updateUserPassword(locals.user.id, hashPwd(password));
      return { success: true, message: "Password updated successfully" };
    } catch (error) {
      return { success: false, message: "Failed to update password" };
    }
  }
);

export const getUser = query(async () => {
  const { locals } = getRequestEvent();
  if (!locals.user) {
    redirect(307, "/signin");
  }
  return locals.user;
});

import { z } from "zod";
export const requestReset = form(z.object({ email: z.string().email() }), async ({ email }) => {
  return await auth.requestReset(email);
});
