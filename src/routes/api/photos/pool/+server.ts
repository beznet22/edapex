import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ResultsRepository } from "$lib/server/repository/result.repo";
import {
  listPoolPhotos,
  listPhotoPools,
  parsePoolKey,
  UNPLACED_POOL,
} from "$lib/server/photos/pool";
import { photoPermissions, resolvePhotoClasses } from "$lib/server/photos/scope";

/**
 * The photo claim pool, as this viewer is allowed to see it.
 *
 * Scoping happens here, not in the page, because the same list is the only thing standing between a
 * teacher and another class's photos — the tab being hidden is presentation. An admin gets every
 * pool with the class/section labels; a teacher gets only the classes they teach.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.user) return json({ ok: false, error: "Not signed in" }, { status: 401 });

  const schoolId = locals.user.schoolId ?? 1;
  const db = await getDatabase();
  const tenant = createTenantContext({
    schoolId,
    userId: locals.user.id,
    staffId: locals.user.staffId,
  });

  const permissions = photoPermissions(locals.user);
  const allowed = await resolvePhotoClasses({ db, user: locals.user, tenant });

  /** Admin may narrow to one pool; a teacher's list is already narrowed to their own. */
  const filterKey = url.searchParams.get("pool");

  /**
   * Names for the pools, so the gallery can label them. Resolved from the database rather than the
   * directory name — the path carries ids on purpose, because a rename must not orphan a pool.
   *
   * `academicId` is **not** on the tenant context unless a class is selected, which an admin
   * managing photos across the whole school usually has not done. Without resolving it here the
   * class list came back empty and there was nothing to upload into.
   */
  const provider = new ScopedRepositoryProvider(db, tenant);
  const academicId =
    tenant.academicId ?? (await provider.getRepo(ResultsRepository).getActiveAcademicYear())?.id ?? null;

  const classNames =
    academicId === null
      ? []
      : await new ClaimService(provider).listClassSections({ schoolId, academicId });

  /**
   * `unplaced` is visible to **everyone**.
   *
   * It was admin-only on the theory that a queue with no class cannot be matched to a roster. That
   * was wrong for how the school actually works: a teacher recognises their own pupils in those
   * photos, and hiding the queue made them unusable. A teacher still cannot claim an unplaced photo
   * to a pupil they do not teach — the claim is checked against the pupil's class — but they can see
   * the queue and pull their own pupils' photos out of it.
   */
  const pools = (await listPhotoPools({ schoolId })).filter((pool) => {
    if (pool.key === UNPLACED_POOL) return true;
    if (allowed === null) return true;
    if (pool.classId === null || pool.sectionId === null) return false;
    return allowed.some(
      (option) => option.classId === pool.classId && option.sectionId === pool.sectionId
    );
  });

  const visible = filterKey ? pools.filter((pool) => pool.key === filterKey) : pools;

  const withPhotos = await Promise.all(
    visible.map(async (pool) => {
      const parsed = parsePoolKey(pool.key);
      const label =
        parsed === null
          ? "Unplaced"
          : (() => {
              const option = classNames.find(
                (entry) => entry.classId === parsed.classId && entry.sectionId === parsed.sectionId
              );
              return option
                ? `${option.className ?? "Class"} ${option.sectionName ?? ""}`.trim()
                : `Class ${parsed.classId} / ${parsed.sectionId}`;
            })();

      return {
        key: pool.key,
        classId: pool.classId,
        sectionId: pool.sectionId,
        label,
        photos: await listPoolPhotos({ schoolId, key: pool.key }),
      };
    })
  );

  return json(
    {
      ok: true,
      canUpload: permissions.canUpload,
      canClearPool: permissions.canClearPool,
      canSeeAllClasses: permissions.canSeeAllClasses,
      /** Filing an unplaced photo into a class stays admin-only; claiming does not. */
      canFile: permissions.canFile,
      /** Claiming is the teacher's job, so it is offered to everyone. */
      canClaim: permissions.canClaim,
      /** Every class this viewer may file photos into; empty when they may see everything. */
      classes: classNames,
      pools: withPhotos,
      unplacedCount: (await listPoolPhotos({ schoolId, key: UNPLACED_POOL })).length,
    },
    { headers: { "cache-control": "no-store" } }
  );
};
