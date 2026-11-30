import { error } from "@sveltejs/kit";
import type { LayoutServerLoad } from "./$types";
import { createPeopleProvider, loadPeoplePrelude } from "./people-prelude";

/**
 * Tab-independent prelude for `/people` — the academic year, the viewer's classes, their
 * assignment status, and the shared repository provider.
 *
 * It lives in the layout rather than the page so it runs **once per visit**. Tab switching is
 * `goto` with `replaceState` on the same route, which re-runs the *page* load but not this one;
 * previously all 7 queries ran again on every tab click.
 *
 * The provider is stashed on `locals` because it owns a configuration cache. Building a second
 * provider in the page load would discard that cache and re-issue the settings, academic-year and
 * exam-type queries a second time — which is exactly what happened on the first attempt at this
 * refactor.
 */
export const load: LayoutServerLoad = async ({ locals }) => {
  if (!locals.user) {
    throw error(401, "Sign in to view people");
  }

  const staffId =
    typeof locals.user.staffId === "number" && locals.user.staffId > 0 ? locals.user.staffId : null;
  const schoolId = locals.user.schoolId ?? 1;

  const provider = await createPeopleProvider({ user: locals.user, schoolId, staffId });
  locals.peopleProvider = provider;

  const { prelude, allowedClasses } = await loadPeoplePrelude(locals.user, provider);
  return { prelude, allowedClasses };
};
