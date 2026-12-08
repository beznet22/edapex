import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { ResultsRepository } from "$lib/server/repository/result.repo";
import { clearPhotoPool } from "$lib/server/photos/pool";
import { photoPermissions } from "$lib/server/photos/scope";

/**
 * Empties one class's claim pool.
 *
 * Admin-only and manual. A folder of 200 photos where 40 get claimed leaves 160 behind, and nothing
 * in the data distinguishes "the rest were mistakes" from "the rest are for next week" — so this is
 * a decision, not a scheduled cleanup.
 *
 * Destructive, so the caller must name the class explicitly; there is no "clear everything" form of
 * this request.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user) return json({ ok: false, error: "Not signed in" }, { status: 401 });
  if (!photoPermissions(locals.user).canClearPool) {
    return json({ ok: false, error: "Only an administrator can clear a pool" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as {
    classId?: unknown;
    sectionId?: unknown;
  } | null;
  const classId = Number(body?.classId);
  const sectionId = Number(body?.sectionId);
  if (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(sectionId) || sectionId <= 0) {
    return json({ ok: false, error: "Choose a class and section first" }, { status: 400 });
  }

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId, userId: locals.user.id, staffId: locals.user.staffId })
  );

  // Same validity check as upload: clearing a pool for a class that does not exist would silently
  // report success while doing nothing useful.
  const academicYear = await provider.getRepo(ResultsRepository).getActiveAcademicYear();
  const academicId = academicYear?.id ?? 0;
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

  const result = await clearPhotoPool({ schoolId, key: `${classId}-${sectionId}` });
  console.log(
    `[photos:clear] user=${locals.user.id} class=${classId}/${sectionId} removed=${result.removed}`
  );

  return json(
    {
      ok: true,
      removed: result.removed,
      message:
        result.removed === 0
          ? "That pool was already empty"
          : `Removed ${result.removed} photo${result.removed === 1 ? "" : "s"}`,
    },
    { headers: { "cache-control": "no-store" } }
  );
};
