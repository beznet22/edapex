import { json, error, type RequestHandler } from "@sveltejs/kit";
import path from "node:path";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { ResultsRepository } from "$lib/server/repository/result.repo";
import { readPoolPhoto, removePoolPhoto, writePoolPhoto } from "$lib/server/photos/pool";
import {
  claimedPhotoExists,
  claimedPhotoPath,
  discardClaimedPhoto,
  recordClaimOrigin,
  releaseClaimedPhoto,
} from "$lib/server/photos/claim-origin";
import { readFile } from "node:fs/promises";
import { resolvePhotoClasses } from "$lib/server/photos/scope";
import { STATIC_DIR } from "$lib/constants";

/**
 * Claim a pool photo for a pupil.
 *
 * The move is what makes a photo unclaimable twice: it leaves the pool and becomes the pupil's
 * `studentPhoto`. There is no "reserved" state to get stuck in.
 *
 * Three checks, in order of how cheap they are to fail:
 *   1. the caller may see this class's pool at all (roster, or admin);
 *   2. the pupil is on that **specific** class's roster — seeing a class is not the same as being
 *      allowed to assign any pupil in the school to one of its photos;
 *   3. the photo is really in that pool.
 *
 * If the database update fails the copied file is removed, so a photo is never left in
 * `static/uploads/students/` with nothing pointing at it.
 */

type ClaimBody = {
  /** `/api/photos/pool-file/<classId>-<sectionId>/<hash>.<ext>` */
  url?: unknown;
  studentId?: unknown;
  classId?: unknown;
  sectionId?: unknown;
};

const POOL_URL_RE =
  /^\/api\/photos\/pool-file\/(?:(\d+)-(\d+)|(unplaced))\/([a-f0-9]{16,128})\.([a-z0-9]+)$/i;

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user) throw error(401, "Not signed in");

  const body = (await request.json().catch(() => ({}))) as ClaimBody;
  const url = typeof body.url === "string" ? body.url : "";
  const studentId = typeof body.studentId === "number" ? body.studentId : Number(body.studentId);

  const match = url.match(POOL_URL_RE);
  if (!match) throw error(400, "Pick a photo from the pool");
  if (!Number.isInteger(studentId) || studentId <= 0) throw error(400, "Pick a pupil");

  const [, classRaw, sectionRaw, unplacedRaw, contentHash, extRaw] = match;
  const fromUnplaced = unplacedRaw !== undefined;
  const poolKey = fromUnplaced ? "unplaced" : `${classRaw}-${sectionRaw}`;
  const ext = extRaw.toLowerCase();

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const tenant = createTenantContext({
    schoolId,
    userId: locals.user.id,
    staffId: locals.user.staffId,
  });

  const studentRepo = new StudentRepository(db, tenant);
  const allowed = await resolvePhotoClasses({ db, user: locals.user, tenant });

  if (fromUnplaced) {
    /**
     * An unplaced photo has no class, so the **pupil** decides which roster to check.
     *
     * This is what lets a teacher pull their own pupil's photo out of the queue: the photo is not
     * tied to a room yet, but the child is, and a teacher may only claim for a child on a roster
     * they teach.
     */
    /**
     * The year is resolved here, not read off the tenant.
     *
     * `tenant.academicId` is only set when a class has been selected, and both admins and teachers
     * claim from the gallery without selecting one — so it was null and this threw "No active
     * academic year" for everyone. The scan pipeline and the People prelude both resolve the active
     * year themselves; this follows them.
     */
    const academicId =
      tenant.academicId ??
      (await new ResultsRepository(db, tenant).getActiveAcademicYear())?.id ??
      null;
    if (academicId === null) throw error(400, "No active academic year");
    const pupil = await studentRepo.getStudentForEdit({ studentId, schoolId, academicId });
    if (!pupil) throw error(404, "That pupil was not found");

    const pupilClass = { classId: pupil.classId, sectionId: pupil.sectionId };
    if (
      allowed !== null &&
      !allowed.some(
        (option) =>
          option.classId === pupilClass.classId && option.sectionId === pupilClass.sectionId
      )
    ) {
      throw error(403, "That pupil is not in one of your classes");
    }
  } else {
    // 1. May this viewer touch this class's pool at all?
    const classId = Number(classRaw);
    const sectionId = Number(sectionRaw);
    if (
      allowed !== null &&
      !allowed.some((option) => option.classId === classId && option.sectionId === sectionId)
    ) {
      throw error(403, "That photo is not in one of your classes");
    }

    // 2. Is the pupil on *this* class's roster?
    const roster = await studentRepo.getStudentsByClassSection({ classId, sectionId });
    const pupil = roster?.find((student) => student.id === studentId);
    if (!pupil) throw error(403, "That pupil is not in this class");
  }

  // 3. Is the photo really there?
  const photo = await readPoolPhoto({ schoolId, key: poolKey, hash: contentHash, ext });
  if (!photo) throw error(404, "That photo is no longer in the pool");

  /**
   * Release whatever this pupil already had, before replacing it.
   *
   * Re-claiming is how a mistake is corrected: the wrong photo is found, the right one claimed. The
   * wrong one must go back where it came from, or it is stranded in `uploads/students/` with
   * nothing referencing it — which is what made a mis-claim unrecoverable.
   *
   * Best-effort and deliberately quiet: a pupil whose previous photo has no recorded origin simply
   * has nothing to return, and that must not block the claim they are trying to make.
   */
  const previousAcademicId =
    tenant.academicId ??
    (await new ResultsRepository(db, tenant).getActiveAcademicYear())?.id ??
    null;
  const previous =
    previousAcademicId === null
      ? null
      : await studentRepo
          .getStudentForEdit({ studentId, schoolId, academicId: previousAcademicId })
          .then((row) => row?.studentPhoto ?? null)
          .catch(() => null);

  // The bytes are already in hand from the lookup, so this is a write rather than a second read.
  const destDir = path.join(STATIC_DIR, "uploads", "students");
  await mkdir(destDir, { recursive: true });
  const destPath = path.join(destDir, `${contentHash}.${ext}`);
  await writeFile(destPath, photo.bytes);

  const photoUrl = `/uploads/students/${contentHash}.${ext}`;
  try {
    await studentRepo.updateStudentPhoto(studentId, photoUrl);
  } catch (cause) {
    // Roll the copy back so the gallery does not show a photo the pupil record does not reference.
    await unlink(destPath).catch(() => undefined);
    throw cause;
  }

  // Only now is the photo gone from the pool: the pupil record points at it first.
  await removePoolPhoto({ schoolId, key: poolKey, contentHash, ext });

  /**
   * Record where this came from, so it can be returned if it turns out to be the wrong photo.
   * Written before the previous photo is released, so this claim is already recoverable either way.
   */
  await recordClaimOrigin({
    photoUrl,
    poolKey,
    contentHash,
    ext,
    studentId,
    claimedBy: locals.user.staffId ?? 0,
  });

  if (previous && previous !== photoUrl) {
    /**
     * Best-effort, but never silent.
     *
     * A failure here strands the previous photo's copy in `uploads/students/` with no pool entry —
     * a disk leak nobody would ever notice. The claim itself has already succeeded, so this must not
     * fail the request; it is logged so the orphan is at least findable.
     */
    await releaseClaimedPhoto({
      photoUrl: previous,
      schoolId,
      studentRepo,
      studentId,
      uploadedBy: locals.user.staffId ?? 0,
      // The pupil now points at the new photo; clearing it here would wipe what was just claimed.
      clearStudentPhoto: false,
    }).catch((cause: unknown) => {
      console.error(
        `[photos:claim] previous photo left unreleased student=${studentId} url=${previous}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`
      );
    });
  }

  console.log(
    `[photos:claim] user=${locals.user.id} pool=${poolKey} student=${studentId}`
  );

  return json({ success: true, photoUrl });
};
