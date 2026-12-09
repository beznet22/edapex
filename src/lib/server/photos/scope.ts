import { isAdminOrIt } from "$lib/server/people/people-access";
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

/**
 * Admin-or-IT, using the **same** rule the rest of the app uses.
 *
 * This used to be a local copy that checked only `isAdministrator` and `designation`, and ignored
 * `role_id`. That is a narrower rule than `isAdminOrIt`, so a genuine administrator whose account is
 * admin *by role* — `role_id = 5` with the flag unset and a designation of `coordinator` — was
 * refused with "Only an administrator can add photos" while every other screen treated them as one.
 *
 * Reusing `isAdminOrIt` is the point: two definitions of "admin" in one application drift, and the
 * one that drifted here blocked real users.
 */
const isManager = isAdminOrIt;

/**
 * What this viewer may do, independent of which rows they may see.
 *
 * **Claiming is open to every signed-in staff member; everything else is a manager action.** These
 * were one flag, which is why a teacher opening an unplaced photo was offered only the "file into a
 * class" button — the one thing they are not allowed to do — and got "Only an administrator can
 * file photos" from the endpoint behind it. Claiming is the teacher's job, so it gets its own flag.
 *
 * Filing an unplaced photo into a class stays a manager action: it decides where a photo lives for
 * everyone, where a claim only decides who a photo belongs to.
 */
export function photoPermissions(user: {
  /** Matches `PeopleUser`: the flag is a boolean, never null. */
  isAdministrator?: boolean;
  designation?: string | null;
  /** `users.role_id` — part of the admin rule, and the reason this bug existed. */
  roleId?: number | null;
  roleName?: string | null;
  staffId?: number | null;
}): {
  canUpload: boolean;
  canClearPool: boolean;
  canSeeAllClasses: boolean;
  canFile: boolean;
  canClaim: boolean;
} {
  const manager = isManager(user);
  return {
    canUpload: manager,
    canClearPool: manager,
    canSeeAllClasses: manager,
    canFile: manager,
    // Any staff member may claim a photo for a pupil. The claim route still checks the pupil's
    // class, so this grants the action, not the reach.
    canClaim: true,
  };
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
    isAdministrator?: boolean;
    designation?: string | null;
    roleId?: number | null;
    roleName?: string | null;
    staffId?: number | null;
  };
  tenant: TenantContext;
}): Promise<{ classId: number; sectionId: number }[] | null> {
  if (photoPermissions(input.user).canSeeAllClasses) return null;

  const staffId = input.user.staffId;
  if (!staffId) return [];

  /**
   * Reuses the assignment query the rest of the app already trusts, so a teacher sees photos for
   * exactly the classes they can open in the Students tab.
   *
   * The year is resolved here rather than read off the tenant. `tenant.academicId` is only populated
   * when a class has been *selected*, and a teacher opening the gallery has not selected anything —
   * they are looking at all their own classes. Returning `[]` in that state is what made every
   * teacher see "No pupils are available to claim for", even with pupils on their roster.
   */
  const repo = new ResultsRepository(input.db, input.tenant);
  const academicId =
    input.tenant.academicId ?? (await repo.getActiveAcademicYear())?.id ?? null;
  if (academicId === null) return [];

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
