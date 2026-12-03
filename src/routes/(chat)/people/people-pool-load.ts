import { ClaimService } from "$lib/server/promotions/claim.service";
import { isAdminOrIt } from "$lib/server/people/people-access";
import { pickSourceYear, resolveTargetYear } from "$lib/promotions/year-target";
import type { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import type { AuthUser } from "$lib/types/auth-types";
import type {
  ClassOption,
  PeoplePageData,
  PoolFilters,
  PoolRow,
} from "$lib/server/people/people-types";

/**
 * Build the claim pool for the Students tab.
 *
 * The pool is a **query, not a table**: every active pupil who holds a live record in the previous year
 * and none in the target year. A claim removes them from the answer immediately because it writes the
 * target-year record, so no bookkeeping has to be kept in step.
 *
 * Year resolution is the same rule the promotions page used, and it is worth restating: **target = the
 * active year**, source = the most recent earlier year that still holds pupils. Deriving the target as
 * `source + 1` demanded a year two steps ahead the moment the new year was activated.
 *
 * When the years cannot be resolved the tab still renders, with `blocked` explaining what to do. A
 * blank screen would give the admin nothing to act on.
 */
export async function loadPool(
  provider: ScopedRepositoryProvider,
  input: {
    user: AuthUser;
    schoolId: number;
    staffId: number | null;
    filters: PoolFilters;
  }
): Promise<NonNullable<PeoplePageData["pool"]>> {
  const { user, schoolId, staffId, filters } = input;
  const service = new ClaimService(provider);
  const isAdmin = isAdminOrIt(user);

  const blockedBase = {
    rows: [] as PoolRow[],
    total: 0,
    page: filters.page,
    pageSize: filters.pageSize,
    fromClasses: [] as ClassOption[],
    fromSelected: null,
    teachable: [],
    years: null,
  };

  const [years, enrollment] = await Promise.all([
    service.listAcademicYears(schoolId),
    service.listYearEnrollmentCounts(schoolId),
  ]);

  const resolvedTarget = resolveTargetYear(years);
  if (!resolvedTarget.ok) {
    return {
      ...blockedBase,
      blocked:
        resolvedTarget.reason === "no-active"
          ? "No academic year is marked active. Run New year on the People page first."
          : resolvedTarget.reason === "multiple-active"
            ? "More than one year is marked active. Leave only the new year active."
            : "The active year has no classes yet. Finish running New year for it.",
    };
  }

  const target = resolvedTarget.year;
  const source = pickSourceYear(target, years, enrollment);
  if (!source) {
    return {
      ...blockedBase,
      blocked: "There is no earlier year holding pupils, so there is nothing to claim from.",
    };
  }

  const [teachable, fromClasses] = await Promise.all([
    service.teachableClasses({ staffId, schoolId, academicId: target.id, isAdmin }),
    service.listClassSections({ schoolId, academicId: source.id }),
  ]);

  // A teacher who teaches nothing cannot claim — say so rather than showing an empty list.
  if (!isAdmin && teachable.length === 0) {
    return {
      ...blockedBase,
      years: {
        source: { id: source.id, title: source.title },
        target: { id: target.id, title: target.title },
      },
      blocked:
        "You have no classes assigned for this year, so there is nothing to claim into. Ask an administrator to assign your subjects.",
    };
  }

  const page = await service.listPool({
    schoolId,
    targetAcademicId: target.id,
    sourceAcademicId: source.id,
    search: filters.q,
    fromClassId: filters.fromClassId,
    fromSectionId: filters.fromSectionId,
    page: filters.page,
    pageSize: filters.pageSize,
  });

  const fromSelected =
    filters.fromClassId !== null && filters.fromSectionId !== null
      ? (fromClasses.find(
          (option) =>
            option.classId === filters.fromClassId && option.sectionId === filters.fromSectionId
        ) ?? null)
      : null;

  return {
    rows: page.rows,
    total: page.total,
    page: filters.page,
    pageSize: filters.pageSize,
    fromClasses,
    fromSelected,
    teachable,
    years: {
      source: { id: source.id, title: source.title },
      target: { id: target.id, title: target.title },
    },
    blocked: null,
  };
}
