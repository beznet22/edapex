import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { isAdminOrIt } from "$lib/server/people/people-access";

/**
 * Parent records matching a guardian email, for the picker in Add student.
 *
 * Returns one entry per `sm_parents` row with the pupils already linked to it, so the admin can
 * tell the candidates apart by **who is already on them** rather than by an id. When an email has
 * several rows — which the live data does — the choice is theirs to make, never the database's.
 */
export const GET: RequestHandler = async ({ url, locals }) => {
  if (!locals.user) return json({ candidates: [] }, { status: 401 });
  if (!isAdminOrIt(locals.user)) {
    // Only admins can create pupils, so only they need the picker.
    return json({ candidates: [] }, { status: 403 });
  }

  const email = (url.searchParams.get("email") ?? "").trim();
  if (email === "") return json({ candidates: [] }, { headers: { "cache-control": "no-store" } });

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId, userId: locals.user.id, staffId: locals.user.staffId })
  );

  const candidates = await provider
    .getRepo(StudentRepository)
    .findParentCandidatesByEmail({ schoolId, email });

  return json({ candidates }, { headers: { "cache-control": "no-store" } });
};
