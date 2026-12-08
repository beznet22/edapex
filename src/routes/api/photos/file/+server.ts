import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { movePoolPhoto, parsePoolKey, UNPLACED_POOL } from "$lib/server/photos/pool";
import { photoPermissions } from "$lib/server/photos/scope";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ResultsRepository } from "$lib/server/repository/result.repo";

/**
 * Files an `unplaced` photo into a class.
 *
 * The admin's way out of the legacy import: the sidecars had no class, so rather than guess one from
 * a filename — which would silently put a child's photo in the wrong room — the photos wait in
 * `unplaced` until a person recognises the face and says where it belongs.
 *
 * Admin-only and one photo at a time. Bulk filing would mean accepting the same guess this queue
 * exists to avoid.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user) return json({ ok: false, error: "Not signed in" }, { status: 401 });
  if (!photoPermissions(locals.user).canUpload) {
    return json({ ok: false, error: "Only an administrator can file photos" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as {
    fromPool?: unknown;
    toPool?: unknown;
    contentHash?: unknown;
    ext?: unknown;
  } | null;

  const fromPool = typeof body?.fromPool === "string" ? body.fromPool : "";
  const toPool = typeof body?.toPool === "string" ? body.toPool : "";
  const contentHash = typeof body?.contentHash === "string" ? body.contentHash : "";
  const ext = typeof body?.ext === "string" ? body.ext.toLowerCase() : "";

  if (fromPool !== UNPLACED_POOL) {
    return json(
      { ok: false, error: "Only photos in the unplaced queue can be filed here" },
      { status: 400 }
    );
  }

  const target = parsePoolKey(toPool);
  if (!target) return json({ ok: false, error: "Choose a class and section" }, { status: 400 });
  if (!/^[a-f0-9]{16,128}$/i.test(contentHash)) {
    return json({ ok: false, error: "Invalid photo" }, { status: 400 });
  }
  if (!/^(jpg|jpeg|png|webp)$/.test(ext)) {
    return json({ ok: false, error: "Invalid photo" }, { status: 400 });
  }

  const schoolId = locals.user.schoolId ?? 1;

  /**
   * The destination must be an active class. Filing into a class that does not exist would create a
   * pool nobody can see or clear — the photo would look filed and be unreachable.
   */
  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId, userId: locals.user.id, staffId: locals.user.staffId })
  );
  const academicYear = await provider.getRepo(ResultsRepository).getActiveAcademicYear();
  const classes = await new ClaimService(provider).listClassSections({
    schoolId,
    academicId: academicYear?.id ?? 0,
  });
  const valid = classes.some(
    (option) => option.classId === target.classId && option.sectionId === target.sectionId
  );
  if (!valid) {
    return json(
      { ok: false, error: "That class and section are not active this year" },
      { status: 400 }
    );
  }

  const result = await movePoolPhoto({
    schoolId,
    fromKey: fromPool,
    toKey: toPool,
    contentHash,
    ext,
  });

  console.log(
    `[photos:file] user=${locals.user.id} ${contentHash.slice(0, 8)} -> ${toPool} moved=${result.moved}`
  );

  return json(
    {
      ok: true,
      ...result,
      message: result.moved
        ? "Photo filed into that class"
        : result.deduplicated
          ? "That photo was already in the class"
          : "Nothing moved",
    },
    { headers: { "cache-control": "no-store" } }
  );
};
