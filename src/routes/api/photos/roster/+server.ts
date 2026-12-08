import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { resolvePhotoClasses } from "$lib/server/photos/scope";

/**
 * The pupils in one class, for the photo claim picker.
 *
 * Scoped by the same roster rule as the photos themselves: a teacher may only ask about a class they
 * teach, so the picker cannot become a way to enumerate another class's pupils. Names and admission
 * numbers only — the picker needs nothing else from the record.
 */
export const GET: RequestHandler = async ({ url, locals }) => {
  if (!locals.user) return json({ students: [] }, { status: 401 });

  const classId = Number(url.searchParams.get("classId"));
  const sectionId = Number(url.searchParams.get("sectionId"));
  if (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(sectionId) || sectionId <= 0) {
    return json({ students: [] }, { status: 400 });
  }

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const tenant = createTenantContext({
    schoolId,
    userId: locals.user.id,
    staffId: locals.user.staffId,
  });

  const allowed = await resolvePhotoClasses({ db, user: locals.user, tenant });
  if (
    allowed !== null &&
    !allowed.some((option) => option.classId === classId && option.sectionId === sectionId)
  ) {
    // Not an error the caller needs to distinguish: an unauthorised class looks like an empty one.
    return json({ students: [] }, { status: 403 });
  }

  const roster = await new StudentRepository(db, tenant).getStudentsByClassSection({
    classId,
    sectionId,
  });

  // The repository returns `name`; the picker calls it `fullName` so it reads as a person.
  const students = (roster ?? [])
    .map((student) => ({
      id: student.id,
      fullName: student.name ?? null,
      admissionNo: student.admissionNo ?? null,
    }))
    .sort((a, b) => (a.fullName ?? "").localeCompare(b.fullName ?? ""));

  return json({ students }, { headers: { "cache-control": "no-store" } });
};
