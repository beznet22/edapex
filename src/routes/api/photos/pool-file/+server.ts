import { error } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { readPoolPhoto } from "$lib/server/photos/pool";
import { resolvePhotoClasses } from "$lib/server/photos/scope";

/**
 * Serves one photo from a class's claim pool.
 *
 * The gallery's `<img>` tags point here, so this is a **second** place the roster check has to run —
 * hiding a tab does nothing if the bytes are reachable by URL. A teacher requesting another class's
 * photo gets a 404, which also avoids confirming the photo exists.
 */
export const GET: RequestHandler = async ({ params, locals }) => {
  if (!locals.user) throw error(401, "Not signed in");

  const [classSegment, fileSegment] = (params.path ?? "").split("/");
  const classMatch = /^(\d+)-(\d+)$/.exec(classSegment ?? "");
  const fileMatch = /^([a-f0-9]{16,128})\.([a-z0-9]+)$/i.exec(fileSegment ?? "");
  if (!classMatch || !fileMatch) throw error(404, "Not found");

  const classId = Number(classMatch[1]);
  const sectionId = Number(classMatch[2]);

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
    throw error(404, "Not found");
  }

  const photo = await readPoolPhoto({
    schoolId,
    key: `${classId}-${sectionId}`,
    hash: fileMatch[1],
    ext: fileMatch[2],
  });
  if (!photo) throw error(404, "Not found");

  const mime =
    photo.ext === "png" ? "image/png" : photo.ext === "webp" ? "image/webp" : "image/jpeg";

  return new Response(new Uint8Array(photo.bytes), {
    headers: {
      "content-type": mime,
      // Pool files are content-addressed, so the same URL always returns the same bytes.
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
};
