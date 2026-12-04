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

/** One entry per class, not per class/section pair. */
function dedupeClasses(
  rows: readonly { classId: number; className: string | null }[]
): { classId: number; className: string | null }[] {
  const seen = new Map<number, { classId: number; className: string | null }>();
  for (const row of rows) {
    if (!seen.has(row.classId)) seen.set(row.classId, { classId: row.classId, className: row.className });
  }
  return [...seen.values()].sort((a, b) => (a.className ?? "").localeCompare(b.className ?? ""));
}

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
    used: 0,
    claimed: [],
    claimedClasses: [],
    pageSize: filters.pageSize,
    fromClasses: [] as { classId: number; className: string | null }[],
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
    // Deduped to one entry per **class**. `listClassSections` returns a row per class/section pair,
    // and a picker listing "LOWER BASIC 2A" and "LOWER BASIC 2B" separately would imply the pool can
    // be narrowed by section, which it deliberately cannot.
    service
      .listClassSections({ schoolId, academicId: source.id })
      .then((rows) => dedupeClasses(rows)),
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

  /**
   * The **whole** pool, unpaged and unfiltered.
   *
   * Searching and paging happen in the browser. A live filter cannot round-trip: `goto` re-runs this
   * load, SvelteKit re-renders the tab, and the caret leaves the input mid-word. At ~630 rows the
   * payload is trivial (four short fields per row), and the server keeps its query cost constant
   * instead of one query per keystroke.
   *
   * `pageSize` is capped by `listPool` at 200, so ask for everything in one page.
   */
  const all = await service.listPool({
    schoolId,
    targetAcademicId: target.id,
    sourceAcademicId: source.id,
    page: 1,
    pageSize: 200,
  });

  // `listPool` caps a page at 200; read the remainder so a large pool is complete rather than
  // silently truncated at 200 while `total` claims more.
  const rows = [...all.rows];
  for (let pageNo = 2; rows.length < all.total; pageNo += 1) {
    const next = await service.listPool({
      schoolId,
      targetAcademicId: target.id,
      sourceAcademicId: source.id,
      page: pageNo,
      pageSize: 200,
    });
    if (next.rows.length === 0) break;
    rows.push(...next.rows);
  }

  /**
   * The Claimed view's rows.
   *
   * Loaded alongside the pool rather than on demand: it is one query on the same 630-ish rows, and a
   * second round trip when the teacher flips the switch would be felt. `promoted_by` is what makes a
   * dispute resolvable, so it is always fetched.
   */
  const claimedPage = await service.listClaimed({
    schoolId,
    targetAcademicId: target.id,
    page: 1,
    pageSize: 200,
  });
  const claimed = [...claimedPage.rows];
  for (let pageNo = 2; claimed.length < claimedPage.total; pageNo += 1) {
    const next = await service.listClaimed({
      schoolId,
      targetAcademicId: target.id,
      page: pageNo,
      pageSize: 200,
    });
    if (next.rows.length === 0) break;
    claimed.push(...next.rows);
  }

  /**
   * Class options for the **Claimed** view, from the target year.
   *
   * `fromClasses` describes the source year, and class ids are per-year: `CRECHE` is id 12 in
   * 2025/2026 and 757 in 2026/2027. Reusing the source list meant the claimed filter compared a
   * source id against a target id and matched nothing — the view was permanently empty.
   */
  const claimedClasses = dedupeClasses(
    await service.listClassSections({ schoolId, academicId: target.id })
  );

  const fromSelected =
    filters.fromClassId === null
      ? null
      : (fromClasses.find((option) => option.classId === filters.fromClassId) ??
        claimedClasses.find((option) => option.classId === filters.fromClassId) ??
        null);

  return {
    // Every claimable row. The tab filters and pages this locally.
    rows,
    used: rows.length,
    pageSize: filters.pageSize,
    claimed,
    claimedClasses,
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
