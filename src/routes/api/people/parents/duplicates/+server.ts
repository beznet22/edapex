import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ParentRepository } from "$lib/server/repository/parent.repo";
import { isAdminOrIt } from "$lib/server/people/people-access";

/**
 * Every parent record sharing an email, for the merge surface.
 *
 * Deliberately separate from the by-email lookup the pupil picker uses: that one returns **active**
 * records only, because offering a retired record to link a new child to would be wrong. This one
 * must include retired rows, or an admin could not see what a previous cleanup already did.
 */
export const GET: RequestHandler = async ({ url, locals }) => {
  if (!locals.user) return json({ records: [] }, { status: 401 });
  if (!isAdminOrIt(locals.user)) return json({ records: [] }, { status: 403 });

  const email = (url.searchParams.get("email") ?? "").trim();
  if (email === "") return json({ records: [] }, { headers: { "cache-control": "no-store" } });

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId, userId: locals.user.id, staffId: locals.user.staffId })
  );

  const records = await provider.getRepo(ParentRepository).listEmailDuplicates({ schoolId, email });

  return json({ records }, { headers: { "cache-control": "no-store" } });
};
