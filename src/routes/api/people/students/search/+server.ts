import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { StudentRepository } from "$lib/server/repository/student.repo";

/**
 * Find a learner by name or admission number, anywhere in the school.
 *
 * The two lists staff can reach are scoped in opposite directions and leave a gap between them: the
 * class roster wants a *current, default, active* enrolment, and the claim pool wants a *previous*
 * year record with **no** target-year one. A pupil whose target-year row was deactivated by a bad
 * promotion satisfies neither, so a search returned nothing and the team reported the child missing —
 * while she sat in the database with a class and an admission number.
 *
 * This answers the question they were actually asking: does this pupil exist, and where.
 */
export const GET: RequestHandler = async ({ url, locals }) => {
  const user = locals.user;
  if (!user) return json({ error: "Sign in to search" }, { status: 401 });

  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length < 2) return json({ hits: [] });

  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId: user.schoolId ?? 1, userId: user.id, staffId: user.staffId })
  );
  const students = provider.getRepo(StudentRepository);
  const hits = await students.searchStudentsEverywhere({ schoolId: user.schoolId ?? 1, q, limit: 20 });

  return json({ hits });
};
