import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { resolvePhotoClasses } from "$lib/server/photos/scope";
import { ResultsRepository } from "$lib/server/repository/result.repo";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";

/**
 * The pupils in one class, for the photo claim picker.
 *
 * Scoped by the same roster rule as the photos themselves: a teacher may only ask about a class they
 * teach, so the picker cannot become a way to enumerate another class's pupils. Names and admission
 * numbers only — the picker needs nothing else from the record.
 */
export const GET: RequestHandler = async ({ url, locals }) => {
  if (!locals.user) return json({ students: [] }, { status: 401 });

  const schoolIdForMine = locals.user.schoolId ?? 1;
  const mine = url.searchParams.get("mine") === "1";

  /**
   * `mine=1` resolves the caller's own class instead of taking one.
   *
   * This is what lets a teacher claim an unplaced photo: the photo has no class, but the teacher
   * does, and asking them to re-select it would be asking for something the system already knows.
   */
  if (mine) {
    const db0 = await getDatabase();
    const tenant0 = createTenantContext({
      schoolId: schoolIdForMine,
      userId: locals.user.id,
      staffId: locals.user.staffId,
    });
    const allowedNow = await resolvePhotoClasses({ db: db0, user: locals.user, tenant: tenant0 });

    /**
     * `null` means "may see everything" — an admin, who has no class of their own. They must pick
     * one, so this reports the class list rather than guessing.
     */
    if (allowedNow === null) {
      const academicYear = await new ResultsRepository(db0, tenant0).getActiveAcademicYear();
      const classes =
        academicYear === null
          ? []
          : await new ClaimService(new ScopedRepositoryProvider(db0, tenant0)).listClassSections({
              schoolId: schoolIdForMine,
              academicId: academicYear.id,
            });
      return json(
        { students: [], classes, needsClass: true },
        { headers: { "cache-control": "no-store" } }
      );
    }

    if (allowedNow.length === 0) {
      return json(
        { students: [], classes: [], needsClass: false },
        { headers: { "cache-control": "no-store" } }
      );
    }

    /** One class is the common case: return its pupils and let the UI state it for confirmation. */
    const only = allowedNow[0];
    const roster = await new StudentRepository(db0, tenant0).getStudentsByClassSection({
      classId: only.classId,
      sectionId: only.sectionId,
    });
    return json(
      {
        students: (roster ?? [])
          .map((student) => ({
            id: student.id,
            fullName: student.name ?? null,
            admissionNo: student.admissionNo ?? null,
          }))
          .sort((a, b) => (a.fullName ?? "").localeCompare(b.fullName ?? "")),
        classes: allowedNow,
        needsClass: allowedNow.length > 1,
        resolvedClass: allowedNow.length === 1 ? only : null,
      },
      { headers: { "cache-control": "no-store" } }
    );
  }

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
