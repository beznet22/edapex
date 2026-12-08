import path from "node:path";
import { readFile, writeFile, unlink, access, mkdir } from "node:fs/promises";
import { STATIC_DIR } from "$lib/constants";
import { writePoolPhoto, type PoolKey } from "./pool";

/**
 * Where a claimed photo came from, so it can be put back.
 *
 * A photo is claimed by **copying** it out of the pool into `static/uploads/students/` and pointing
 * `sm_students.student_photo` at the copy. The pool keeps no record of the claim, and the student
 * row only knows its current photo — so nothing could answer "this child's photo is wrong, put the
 * old one back where it came from".
 *
 * That matters because a mis-claim is a real and recoverable mistake: the right photo is then
 * claimed, and the first one should return to the class pool (or to `unplaced`) rather than being
 * silently orphaned in a directory nothing lists.
 *
 * The origin is recorded in a small sidecar beside the claimed file. A database column would be
 * cleaner if one existed, but `sm_students` has no spare field and adding one for this is a schema
 * change no other code needs.
 */

const claimedDir = (): string => path.join(STATIC_DIR, "uploads", "students");

/** `<students>/<hash>.<ext>` — matches what `updateStudentPhoto` stores, minus the leading slash. */
export function claimedPhotoPath(photoUrl: string): string | null {
  const match = /^\/uploads\/students\/([a-f0-9]{16,128})\.([a-z0-9]+)$/i.exec(photoUrl);
  if (!match) return null;
  return path.join(claimedDir(), `${match[1]}.${match[2].toLowerCase()}`);
}

export type ClaimOrigin = {
  /** The pool it was taken from: `"unplaced"` or `"<classId>-<sectionId>"`. */
  poolKey: PoolKey;
  contentHash: string;
  ext: string;
  studentId: number;
  claimedAt: string;
  claimedBy: number;
};

const originFor = (photoUrl: string): string | null => {
  const claimed = claimedPhotoPath(photoUrl);
  if (!claimed) return null;
  return claimed.replace(/\.[a-z0-9]+$/i, ".origin.json");
};

/** Records where a claimed photo came from. Best-effort: a missing record must not fail a claim. */
export async function recordClaimOrigin(input: {
  photoUrl: string;
  poolKey: PoolKey;
  contentHash: string;
  ext: string;
  studentId: number;
  claimedBy: number;
}): Promise<void> {
  const target = originFor(input.photoUrl);
  if (!target) return;
  await mkdir(path.dirname(target), { recursive: true });
  const payload: ClaimOrigin = {
    poolKey: input.poolKey,
    contentHash: input.contentHash,
    ext: input.ext,
    studentId: input.studentId,
    claimedAt: new Date().toISOString(),
    claimedBy: input.claimedBy,
  };
  await writeFile(target, JSON.stringify(payload, null, 2)).catch(() => undefined);
}

/**
 * Reads the origin of a claimed photo, if one was recorded.
 *
 * `null` covers both "no sidecar" and "sidecar is unreadable". Callers treat that as "cannot
 * restore", which is honest: a photo claimed before this existed has no recorded origin, and
 * guessing a class for it is exactly the mistake the unplaced queue exists to avoid.
 */
export async function readClaimOrigin(photoUrl: string): Promise<ClaimOrigin | null> {
  const target = originFor(photoUrl);
  if (!target) return null;
  try {
    const raw = await readFile(target, "utf8");
    const parsed = JSON.parse(raw) as Partial<ClaimOrigin>;
    if (typeof parsed.poolKey !== "string") return null;
    if (typeof parsed.contentHash !== "string") return null;
    if (typeof parsed.ext !== "string") return null;
    return {
      poolKey: parsed.poolKey,
      contentHash: parsed.contentHash,
      ext: parsed.ext,
      studentId: typeof parsed.studentId === "number" ? parsed.studentId : 0,
      claimedAt: typeof parsed.claimedAt === "string" ? parsed.claimedAt : "",
      claimedBy: typeof parsed.claimedBy === "number" ? parsed.claimedBy : 0,
    };
  } catch {
    return null;
  }
}

/** Removes the origin record and the claimed file, after a photo has been returned to its pool. */
export async function discardClaimedPhoto(photoUrl: string): Promise<void> {
  const claimed = claimedPhotoPath(photoUrl);
  if (claimed) await unlink(claimed).catch(() => undefined);
  const origin = originFor(photoUrl);
  if (origin) await unlink(origin).catch(() => undefined);
}

/** Whether a claimed file is still on disk — a pupil may point at one that was cleaned up. */
export async function claimedPhotoExists(photoUrl: string): Promise<boolean> {
  const claimed = claimedPhotoPath(photoUrl);
  if (!claimed) return false;
  try {
    await access(claimed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns a claimed photo to the pool it came from, and clears the pupil's reference.
 *
 * Shared because two paths need it and they must agree: the explicit release endpoint, and claiming
 * a replacement — a correction is just "release the old one and take the new one", and a
 * mis-claim that got stranded would be a silent data loss in both.
 *
 * Returns the pool it went back to, or `null` when the origin was never recorded (a photo claimed
 * before this existed) — never a guessed class.
 */
export async function releaseClaimedPhoto(input: {
  photoUrl: string;
  schoolId: number;
  studentRepo: { updateStudentPhoto(studentId: number, path: string): Promise<boolean> };
  studentId: number;
  uploadedBy: number;
  /**
   * Whether to clear `sm_students.student_photo`.
   *
   * `true` for a standalone release — the pupil no longer has a photo.
   * **`false` when releasing the *previous* photo during a replacement**, because by then the pupil
   * already points at the newly claimed one and clearing it would wipe the photo just saved.
   */
  clearStudentPhoto?: boolean;
}): Promise<{ poolKey: PoolKey } | null> {
  const filePath = claimedPhotoPath(input.photoUrl);
  if (!filePath) return null;
  if (!(await claimedPhotoExists(input.photoUrl))) return null;

  /**
   * Where it goes.
   *
   * The recorded pool when there is one. Otherwise `unplaced` — a photo claimed before origins were
   * tracked still has to go *somewhere*, and the sorting queue is the only honest destination: an
   * admin sees it there and files it by eye, which is exactly what that queue is for.
   */
  const origin = await readClaimOrigin(input.photoUrl);
  const hashMatch = /([a-f0-9]{16,128})\.([a-z0-9]+)$/i.exec(input.photoUrl);
  const fallback = hashMatch
    ? { poolKey: "unplaced" as PoolKey, contentHash: hashMatch[1], ext: hashMatch[2].toLowerCase() }
    : null;
  const target = origin ?? fallback;
  if (!target) return null;

  const bytes = await readFile(filePath);

  await writePoolPhoto({
    schoolId: input.schoolId,
    key: target.poolKey,
    contentHash: target.contentHash,
    ext: target.ext,
    bytes,
    originalName: `returned-${target.contentHash.slice(0, 8)}.${target.ext}`,
    uploadedBy: input.uploadedBy,
  });

  /**
   * Clear the pupil reference before dropping the file — a pupil pointing at a missing file is worse
   * than a file nobody points at.
   *
   * Skipped during a replacement: the pupil has already been pointed at the new photo, and clearing
   * here would delete the claim that was just made.
   */
  if (input.clearStudentPhoto !== false) {
    await input.studentRepo.updateStudentPhoto(input.studentId, "");
  }
  await discardClaimedPhoto(input.photoUrl);

  return { poolKey: target.poolKey };
}
