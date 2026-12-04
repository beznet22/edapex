import { error } from "@sveltejs/kit";
import { getDatabase } from "$lib/server/db";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { AssignmentRepository } from "$lib/server/repository/assignment.repo";
import { ResultsRepository } from "$lib/server/repository/result.repo";
import type { ClassSection } from "$lib/types/result-types";
import { canAccessPeople, isAdminOrIt } from "$lib/server/people/people-access";
import type { AuthUser } from "$lib/types/auth-types";
import type { ClassOption, PeopleViewer } from "$lib/server/people/people-types";

/**
 * The part of the people page that does **not** depend on which tab is open.
 *
 * This lived inside `loadPeoplePage`, so every tab click re-ran it: 7 queries per load, identical
 * for staff, parents and students. Measured against the dev database, all three tabs issued the
 * same 7 statements — the roster query was the only difference. On localhost that is ~7 ms; on a
 * real connection it is 4–5 extra sequential round trips before the tab's own data even starts.
 *
 * It now runs from `+layout.server.ts`, which SvelteKit re-runs only when the route changes — not
 * when a search param changes. Tab switching is `goto` on the same route with `replaceState`, so
 * the prelude is computed once per visit and each tab click pays only for its own query.
 *
 * Everything returned here is serializable; repositories are rebuilt in the page load, since they
 * cannot cross the layout boundary and constructing them costs no queries.
 */
export interface PeoplePrelude {
  canManage: boolean;
  staffId: number | null;
  schoolId: number;
  academicId: number | null;
  viewer: PeopleViewer;
}

export interface PeoplePreludeResult {
  prelude: PeoplePrelude;
  /** Class options the viewer may see, including `resolveSelectedClass`'s fallback. */
  allowedClasses: ClassOption[];
}

export function toClassOptions(rows: ClassSection[]): ClassOption[] {
  const options: ClassOption[] = [];
  for (const row of rows) {
    if (row.classId === null || row.sectionId === null) continue;
    options.push({
      classId: row.classId,
      className: row.className,
      sectionId: row.sectionId,
      sectionName: row.sectionName,
    });
  }
  return options;
}

/**
 * Builds the request-scoped provider. The layout stashes this on `locals` so the page load reuses
 * it — otherwise the provider's configuration cache (settings, academic years, exam types) is
 * discarded and every one of those queries runs a second time.
 */
export async function createPeopleProvider(input: {
  user: AuthUser;
  schoolId: number;
  staffId: number | null;
}): Promise<ScopedRepositoryProvider> {
  const db = await getDatabase();
  const tenant = createTenantContext({
    schoolId: input.schoolId,
    userId: input.user.id,
    staffId: input.staffId ?? undefined,
  });
  return new ScopedRepositoryProvider(db, tenant);
}

export async function loadPeoplePrelude(
  user: AuthUser,
  provider: ScopedRepositoryProvider
): Promise<PeoplePreludeResult> {
  if (!canAccessPeople(user)) {
    throw error(403, "You do not have access to the people directory");
  }

  const canManage = isAdminOrIt(user);
  const staffId = typeof user.staffId === "number" && user.staffId > 0 ? user.staffId : null;
  const schoolId = user.schoolId ?? 1;

  const results = provider.getRepo(ResultsRepository);
  const assignments = provider.getRepo(AssignmentRepository);

  const activeYear = await results.getActiveAcademicYear();
  const academicId = activeYear?.id ?? null;

  let allowedClasses: ClassOption[] = [];
  if (academicId !== null) {
    if (canManage) {
      allowedClasses = toClassOptions(await results.getClassSections({ schoolId, academicId }));
    } else if (staffId !== null) {
      allowedClasses = await results.getAssignedClassSections({ staffId, schoolId, academicId });
    }
  }

  /**
   * Whether this teacher has any live assignment. Only meaningful for non-admins; admins always
   * pass. `allowedClasses` already proves it when non-empty, so the eligibility query is only
   * needed for the empty case — which is exactly when the self-assign panel may have to appear.
   */
  let hasActiveAssignments = true;
  if (!canManage && academicId !== null) {
    if (allowedClasses.length > 0) {
      hasActiveAssignments = true;
    } else if (staffId !== null) {
      const eligibility = await assignments.getEligibility({ staffId, schoolId, academicId });
      hasActiveAssignments = eligibility.activeAssignments > 0;
    } else {
      hasActiveAssignments = false;
    }
  }

  const noClassAssigned =
    !canManage && staffId !== null && academicId !== null && !hasActiveAssignments;

  return {
    prelude: {
      canManage,
      staffId,
      schoolId,
      academicId,
      viewer: { staffId, allowedClasses, hasActiveAssignments, noClassAssigned },
    },
    allowedClasses,
  };
}

/**
 * Rebuilds the request-scoped repositories. Cheap — no queries — so the page load can construct
 * its own and still share the prelude's conclusions.
 */
export function repositoriesFor(provider: ScopedRepositoryProvider): {
  provider: ScopedRepositoryProvider;
  results: ResultsRepository;
  assignments: AssignmentRepository;
} {
  return {
    provider,
    results: provider.getRepo(ResultsRepository),
    assignments: provider.getRepo(AssignmentRepository),
  };
}
