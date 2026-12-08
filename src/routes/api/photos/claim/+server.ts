import { json, error, type RequestHandler } from "@sveltejs/kit";
import path from "node:path";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { readPoolPhoto, removePoolPhoto } from "$lib/server/photos/pool";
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

const POOL_URL_RE = /^\/api\/photos\/pool-file\/(\d+)-(\d+)\/([a-f0-9]{16,128})\.([a-z0-9]+)$/i;

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user) throw error(401, "Not signed in");

  const body = (await request.json().catch(() => ({}))) as ClaimBody;
  const url = typeof body.url === "string" ? body.url : "";
  const studentId = typeof body.studentId === "number" ? body.studentId : Number(body.studentId);

  const match = url.match(POOL_URL_RE);
  if (!match) throw error(400, "Pick a photo from the pool");
  if (!Number.isInteger(studentId) || studentId <= 0) throw error(400, "Pick a pupil");

  const [, classRaw, sectionRaw, contentHash, extRaw] = match;
  const poolKey = `${classRaw}-${sectionRaw}`;
  const classId = Number(classRaw);
  const sectionId = Number(sectionRaw);
  const ext = extRaw.toLowerCase();

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const tenant = createTenantContext({
    schoolId,
    userId: locals.user.id,
    staffId: locals.user.staffId,
  });

  // 1. May this viewer touch this class's pool at all?
  const allowed = await resolvePhotoClasses({ db, user: locals.user, tenant });
  if (
    allowed !== null &&
    !allowed.some((option) => option.classId === classId && option.sectionId === sectionId)
  ) {
    throw error(403, "That photo is not in one of your classes");
  }

  // 2. Is the pupil on *this* class's roster?
  const studentRepo = new StudentRepository(db, tenant);
  const roster = await studentRepo.getStudentsByClassSection({ classId, sectionId });
  const pupil = roster?.find((student) => student.id === studentId);
  if (!pupil) throw error(403, "That pupil is not in this class");

  // 3. Is the photo really there?
  const photo = await readPoolPhoto({ schoolId, key: poolKey, hash: contentHash, ext });
  if (!photo) throw error(404, "That photo is no longer in the pool");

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

  console.log(
    `[photos:claim] user=${locals.user.id} class=${classId}/${sectionId} student=${studentId}`
  );

  return json({ success: true, photoUrl });
};
