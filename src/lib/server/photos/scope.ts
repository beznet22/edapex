import type { TenantContext } from "../mastra/tenant-context";
import { ResultsRepository } from "../repository/result.repo";
import type { MySQLDrizzleClient } from "../repository/base.repo";

/**
 * Which classes a viewer may see photos for.
 *
 * The gallery and the claim endpoint must answer this the same way, or the list becomes a hint at
 * what someone cannot actually claim. It is one function rather than two queries in two files for
 * exactly that reason.
 *
 * - **Admin / IT** — every class in the active year; they run the intake and drop photos into any
 *   room, so their gallery has a class/section selector.
 * - **Everyone else** — only the classes they teach, from their live subject assignments. A teacher
 *   with two classes sees both pools; a teacher with none sees nothing.
 *
 * Hiding a tab is presentation; this is the check that actually decides, and every pool read goes
 * through it.
 */

export type PhotoScope =
  | { kind: "all" }
  | { kind: "classes"; classes: { classId: number; sectionId: number }[] };

const isManager = (user: {
  isAdministrator?: boolean | null;
  designation?: string | null;
}): boolean =>
  user.isAdministrator === true ||
  user.designation === "admin" ||
  user.designation === "it" ||
  user.designation === "it_support";

/** What this viewer may do, independent of which rows they may see. */
export function photoPermissions(user: {
  isAdministrator?: boolean | null;
  designation?: string | null;
}): { canUpload: boolean; canClearPool: boolean; canSeeAllClasses: boolean } {
  const manager = isManager(user);
  return { canUpload: manager, canClearPool: manager, canSeeAllClasses: manager };
}

/**
 * The classes whose pools this viewer may list and claim from, or `null` for all.
 *
 * `null` rather than an empty array, so a caller cannot confuse "may see everything" with "may see
 * nothing" — the two have opposite meanings and an empty list is the failure mode that hides a
 * gallery from an admin.
 */
export async function resolvePhotoClasses(input: {
  db: MySQLDrizzleClient;
  user: {
    isAdministrator?: boolean | null;
    designation?: string | null;
    staffId?: number | null;
  };
  tenant: TenantContext;
}): Promise<{ classId: number; sectionId: number }[] | null> {
  if (photoPermissions(input.user).canSeeAllClasses) return null;

  const staffId = input.user.staffId;
  if (!staffId) return [];

  /**
   * Reuses the assignment query the rest of the app already trusts, so a teacher sees photos for
   * exactly the classes they can open in the Students tab. `academicId` is required by that query
   * and is the year the pool lives in.
   */
  const academicId = input.tenant.academicId;
  if (academicId === null) return [];

  const repo = new ResultsRepository(input.db, input.tenant);
  const classes = await repo.getAssignedClassSections({
    staffId,
    schoolId: input.tenant.schoolId,
    academicId,
  });

  const seen = new Set<string>();
  const unique: { classId: number; sectionId: number }[] = [];
  for (const option of classes) {
    const key = `${option.classId}:${option.sectionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ classId: option.classId, sectionId: option.sectionId });
  }
  return unique;
}
