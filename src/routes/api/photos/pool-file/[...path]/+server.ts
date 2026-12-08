import { error } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { readPoolPhoto, UNPLACED_POOL } from "$lib/server/photos/pool";
import { resolvePhotoClasses } from "$lib/server/photos/scope";

/**
 * Serves one photo from a claim pool.
 *
 * The gallery's `<img>` tags point here, so this is a **second** place the scope check has to run —
 * hiding a tab does nothing if the bytes are reachable by URL. A teacher requesting another class's
 * photo gets a 404, which also avoids confirming the photo exists.
 *
 * Two pool shapes are served:
 *   - `<classId>-<sectionId>` — a class pool, gated on the viewer teaching that class;
 *   - `unplaced` — the sorting queue, readable by every signed-in staff member because seeing the
 *     queue is how a teacher recognises their own pupils in it. Claiming is still gated: the claim
 *     route checks the **pupil's** class, since an unplaced photo has none of its own.
 */
export const GET: RequestHandler = async ({ params, locals }) => {
  if (!locals.user) throw error(401, "Not signed in");

  const [poolSegment, fileSegment] = (params.path ?? "").split("/");
  const fileMatch = /^([a-f0-9]{16,128})\.([a-z0-9]+)$/i.exec(fileSegment ?? "");
  if (!fileMatch) throw error(404, "Not found");

  const isUnplaced = poolSegment === UNPLACED_POOL;
  const classMatch = /^(\d+)-(\d+)$/.exec(poolSegment ?? "");
  if (!isUnplaced && !classMatch) throw error(404, "Not found");

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const tenant = createTenantContext({
    schoolId,
    userId: locals.user.id,
    staffId: locals.user.staffId,
  });

  // The unplaced queue has no class to check against a roster, and hiding it is what made it
  // unusable, so it is readable by any signed-in staff member.
  if (!isUnplaced && classMatch) {
    const classId = Number(classMatch[1]);
    const sectionId = Number(classMatch[2]);
    const allowed = await resolvePhotoClasses({ db, user: locals.user, tenant });
    if (
      allowed !== null &&
      !allowed.some((option) => option.classId === classId && option.sectionId === sectionId)
    ) {
      throw error(404, "Not found");
    }
  }

  const photo = await readPoolPhoto({
    schoolId,
    key: isUnplaced ? UNPLACED_POOL : `${classMatch![1]}-${classMatch![2]}`,
    hash: fileMatch[1],
    ext: fileMatch[2],
  });
  if (!photo) throw error(404, "Not found");

  const mime =
    photo.ext === "png" ? "image/png" : photo.ext === "webp" ? "image/webp" : "image/jpeg";

  /**
   * Caching.
   *
   * The filename is the SHA-256 of the bytes, so a URL can never point at different content — that
   * is what makes `immutable` safe rather than merely optimistic. `private` because the scope check
   * above is per-viewer: a shared cache must not hand a teacher's photo to anyone else.
   *
   * `stale-while-revalidate` lets the browser paint the cached copy immediately and refresh in the
   * background, so a gallery of 81 photos does not re-validate in lockstep on every visit.
   */
  return new Response(new Uint8Array(photo.bytes), {
    headers: {
      "content-type": mime,
      "content-length": String(photo.bytes.length),
      "cache-control": "private, max-age=31536000, immutable, stale-while-revalidate=86400",
      // Belt and braces for a content-addressed asset.
      etag: `"${fileMatch[1]}"`,
    },
  });
};
