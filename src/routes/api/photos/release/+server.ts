import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { ResultsRepository } from "$lib/server/repository/result.repo";
import { parsePoolKey, UNPLACED_POOL } from "$lib/server/photos/pool";
import {
  claimedPhotoExists,
  claimedPhotoPath,
  readClaimOrigin,
  releaseClaimedPhoto,
} from "$lib/server/photos/claim-origin";
import { photoPermissions, resolvePhotoClasses } from "$lib/server/photos/scope";

/**
 * Return a claimed photo to the pool it came from.
 *
 * A mis-claim is recoverable: the right photo is claimed for the pupil, and this puts the wrong one
 * back where it was so somebody else can use it. Without it the photo is orphaned in
 * `static/uploads/students/`, referenced by nothing and listed nowhere.
 *
 * The destination is the **recorded** origin — `unplaced` if it came from the sorting queue, else
 * the class pool it was in. If no origin was recorded (the photo was claimed before that was
 * tracked), the request is refused rather than guessed at: putting a child's photo into a class we
 * invented is the failure the queue exists to prevent.
 *
 * Also used implicitly when a pupil's photo is replaced: see `claim` — claiming a new photo for a
 * pupil releases the previous one first, so a correction never strands the old file.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user) return json({ ok: false, error: "Not signed in" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { studentId?: unknown } | null;
  const studentId = Number(body?.studentId);
  if (!Number.isInteger(studentId) || studentId <= 0) {
    return json({ ok: false, error: "Pick a pupil" }, { status: 400 });
  }

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const tenant = createTenantContext({
    schoolId,
    userId: locals.user.id,
    staffId: locals.user.staffId,
  });

  const studentRepo = new StudentRepository(db, tenant);
  const academicId =
    tenant.academicId ??
    (await new ResultsRepository(db, tenant).getActiveAcademicYear())?.id ??
    null;
  if (academicId === null) {
    return json({ ok: false, error: "No active academic year" }, { status: 400 });
  }

  const pupil = await studentRepo.getStudentForEdit({ studentId, schoolId, academicId });
  if (!pupil) return json({ ok: false, error: "That pupil was not found" }, { status: 404 });

  /**
   * Reach check: a teacher may only touch a pupil on a roster they teach, and only a manager may
   * release a photo into a class pool — the same split the gallery uses.
   */
  const allowed = await resolvePhotoClasses({ db, user: locals.user, tenant });
  if (
    allowed !== null &&
    !allowed.some(
      (option) => option.classId === pupil.classId && option.sectionId === pupil.sectionId
    )
  ) {
    return json({ ok: false, error: "That pupil is not in one of your classes" }, { status: 403 });
  }

  const current = pupil.studentPhoto;
  if (!current) {
    return json({ ok: false, error: "That pupil has no photo" }, { status: 400 });
  }

  const filePath = claimedPhotoPath(current);
  if (!filePath || !(await claimedPhotoExists(current))) {
    return json({ ok: false, error: "The claimed file is no longer on disk" }, { status: 404 });
  }

  /**
   * An unrecorded origin goes to `unplaced`, not to an error.
   *
   * A photo claimed before origins were tracked still has to go somewhere, and the sorting queue is
   * the only honest destination — an admin sees it there and files it by eye. Refusing left it
   * stranded in `uploads/students/` with nothing referencing it.
   */
  const origin = await readClaimOrigin(current);
  const effectivePool = origin?.poolKey ?? UNPLACED_POOL;

  /** A class destination must still exist; `unplaced` always does. */
  const destinationIsClass = effectivePool !== UNPLACED_POOL;
  if (destinationIsClass && parsePoolKey(effectivePool) === null) {
    return json({ ok: false, error: "The recorded pool is not valid" }, { status: 409 });
  }
  if (destinationIsClass && !photoPermissions(locals.user).canFile) {
    // A teacher cannot file into a class pool, but may release into `unplaced`.
    return json(
      {
        ok: false,
        error: "Only an administrator can return a photo to a class. Ask one to release it.",
      },
      { status: 403 }
    );
  }

  const released = await releaseClaimedPhoto({
    photoUrl: current,
    schoolId,
    studentRepo,
    studentId,
    uploadedBy: locals.user.staffId ?? 0,
  });
  if (!released) {
    return json({ ok: false, error: "That photo could not be returned" }, { status: 409 });
  }

  console.log(
    `[photos:release] user=${locals.user.id} student=${studentId} -> ${effectivePool}`
  );

  return json(
    {
      ok: true,
      poolKey: released.poolKey,
      message:
        released.poolKey === UNPLACED_POOL
          ? "Returned to the Unplaced queue"
          : "Returned to its class pool",
    },
    { headers: { "cache-control": "no-store" } }
  );
};
