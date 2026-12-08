import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { createHash } from "node:crypto";
import { filenameForMime } from "$lib/compression.utils";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { photoPermissions } from "$lib/server/photos/scope";
import { writePoolPhoto } from "$lib/server/photos/pool";
import { resolveActiveClassScope } from "$lib/server/helpers/class-scope";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ResultsRepository } from "$lib/server/repository/result.repo";

/**
 * Admin uploads photos into one class's claim pool.
 *
 * Deliberately small: validate, compress, hash, write. No OCR, no manifest, no worker, no
 * per-exam scoping — the old `/api/uploads` carries all of that for documents and it made a photo
 * drop feel like an import pipeline. This is the whole photo path in one file.
 *
 * Content-addressed, so re-uploading the same folder is harmless: identical bytes land on the same
 * name and the second write overwrites with the same content.
 *
 * Accepts several files in one request because an admin has a folder, not one picture.
 */

const MAX_FILES = 80;
const MAX_BYTES = 12 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export const POST: RequestHandler = async ({ request, locals, cookies }) => {
  if (!locals.user) return json({ ok: false, error: "Not signed in" }, { status: 401 });
  if (!photoPermissions(locals.user).canUpload) {
    return json({ ok: false, error: "Only an administrator can add photos" }, { status: 403 });
  }

  const form = await request.formData().catch(() => null);
  if (!form) return json({ ok: false, error: "Send photos as a form upload" }, { status: 400 });

  /**
   * A class, or `unplaced`.
   *
   * Admins routinely receive a folder of photos with no idea which class each belongs to — a batch
   * from a photographer, or a set handed over at the gate. Refusing those would mean they cannot be
   * uploaded at all, so `unplaced` is an accepted target and the photos wait in the sorting queue.
   */
  const wantsUnplaced = form.get("unplaced") === "1";
  const classId = Number(form.get("classId"));
  const sectionId = Number(form.get("sectionId"));
  if (
    !wantsUnplaced &&
    (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(sectionId) || sectionId <= 0)
  ) {
    return json({ ok: false, error: "Choose a class and section first" }, { status: 400 });
  }

  const files = form
    .getAll("files")
    .filter((entry): entry is File => entry instanceof File && entry.size > 0);
  if (files.length === 0) {
    return json({ ok: false, error: "Choose at least one photo" }, { status: 400 });
  }
  if (files.length > MAX_FILES) {
    return json(
      { ok: false, error: `That is ${files.length} photos — upload at most ${MAX_FILES} at a time` },
      { status: 413 }
    );
  }

  const schoolId = locals.user.schoolId ?? 1;
  const staffId = locals.user.staffId ?? 0;

  /**
   * The class must be real in the active year.
   *
   * Without this an admin could type any pair into the form and create a pool directory for a class
   * that does not exist, which nobody would ever see or be able to clear.
   */
  const scope = await resolveActiveClassScope({
    schoolId,
    staffId: locals.user.staffId,
    selectedClassCookie: cookies.get("selected-class"),
  });

  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId, userId: locals.user.id, staffId: locals.user.staffId })
  );

  const academicId =
    scope?.academicId ?? (await provider.getRepo(ResultsRepository).getActiveAcademicYear())?.id;
  if (!academicId) {
    return json({ ok: false, error: "No active academic year" }, { status: 400 });
  }

  // Only a class target needs validating; `unplaced` has nothing to check against.
  if (!wantsUnplaced) {
    const classes = await new ClaimService(provider).listClassSections({ schoolId, academicId });
    const valid = classes.some(
      (option) => option.classId === classId && option.sectionId === sectionId
    );
    if (!valid) {
      return json(
        { ok: false, error: "That class and section are not active this year" },
        { status: 400 }
      );
    }
  }

  const poolKey = wantsUnplaced ? "unplaced" : `${classId}-${sectionId}`;

  let stored = 0;
  const skipped: string[] = [];

  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) {
      skipped.push(file.name);
      continue;
    }
    if (file.size > MAX_BYTES) {
      skipped.push(file.name);
      continue;
    }

    /**
     * Stored as received.
     *
     * The browser compresses before sending — `compressImage` uses `OffscreenCanvas` and
     * `createImageBitmap`, which do not exist on the server, so calling it here threw on every
     * upload. Re-compressing server-side would also mean shipping an image pipeline into the
     * container for no gain: the client already produced a small file, and the hash has to be of the
     * bytes actually stored for content addressing to mean anything.
     */
    const bytes = Buffer.from(await file.arrayBuffer());
    const contentHash = createHash("sha256").update(bytes).digest("hex");
    const ext = (filenameForMime(file.name, file.type).split(".").pop() ?? "jpg").toLowerCase();

    await writePoolPhoto({
      schoolId,
      key: poolKey,
      contentHash,
      ext,
      bytes,
      originalName: file.name,
      uploadedBy: staffId,
    });
    stored += 1;
  }

  console.log(
    `[photos:upload] user=${locals.user.id} pool=${poolKey} stored=${stored} skipped=${skipped.length}`
  );

  return json(
    {
      ok: true,
      stored,
      skipped,
      message:
        stored === 0
          ? "No usable photos in that selection"
          : `${stored} photo${stored === 1 ? "" : "s"} added${wantsUnplaced ? " as unplaced" : " to the pool"}`,
    },
    { headers: { "cache-control": "no-store" } }
  );
};
