import type {
  ParentFilters,
  ParentSort,
  ParentStatus,
  PeopleFilters,
  PeopleTab,
  PoolFilters,
  SortDir,
  StaffFilters,
  StaffSort,
  StaffStatus,
  StudentFilters,
} from "./people-types";
import { PAGE_SIZES, type PageSize } from "$lib/people/people-url";

export * from "$lib/people/people-url";

export const STAFF_STATUSES: readonly StaffStatus[] = [
  "all",
  "active",
  "inactive",
  "no_email",
  "linked",
  "unlinked",
];

export const PARENT_STATUSES: readonly ParentStatus[] = [
  "all",
  "linked",
  "unlinked",
  "no_email",
  "non_gmail",
  "duplicate",
];

export const STAFF_SORTS: readonly StaffSort[] = ["name", "role", "status"];
export const PARENT_SORTS: readonly ParentSort[] = ["name", "status", "email"];

function oneOf<T extends string>(allowed: readonly T[], raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

function positiveInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function normalizePage(raw: string | null): number {
  const value = positiveInt(raw);
  return value ?? 1;
}

function normalizePageSize(raw: string | null): PageSize {
  const value = raw === null ? NaN : Number(raw);
  return (PAGE_SIZES as readonly number[]).includes(value) ? (value as PageSize) : 25;
}

/**
 * A one-character query is valid.
 *
 * This used to require two, matching a submit-based search where a stray letter was noise. With a
 * live filter the first keystroke has to count, and the server discarding it made the box clear
 * itself mid-typing.
 */
function normalizeQuery(raw: string | null): string {
  return (raw ?? "").trim().slice(0, 100);
}

const TABS = ["staff", "parents", "roster", "students"] as const;
/**
 * What a teacher may open. `parents` is included because a teacher needs the contact for the
 * children on their roster — the query, not the tab list, is what keeps it narrow.
 */
const STAFF_TABS = ["roster", "students", "parents"] as const;

/**
 * Resolve the requested tab.
 *
 * `roster` replaced the old `students` key when the claim pool took that name. An old
 * `?tab=students` link therefore lands on the pool — the intended meaning of the rename, not a
 * redirect to preserve.
 *
 * A teacher may use **both** `roster` and `students`: claiming is their job, so gating the pool behind
 * `canManage` would hide the one tab they need. `parents` is theirs too, scoped by their roster.
 * `staff` stays admin-only: there is no teacher-facing reason to browse colleagues.
 */
export function resolveTab(raw: string | null, canManage: boolean): PeopleTab {
  const allowed = canManage ? TABS : STAFF_TABS;
  if (raw !== null && (allowed as readonly string[]).includes(raw)) return raw as PeopleTab;
  // The landing tab: admins start on staff, teachers on their own roll.
  return canManage ? "staff" : "roster";
}

export function parsePeopleParams(input: {
  searchParams: URLSearchParams;
  canManage: boolean;
}): PeopleFilters {
  const { searchParams, canManage } = input;
  const tab = resolveTab(searchParams.get("tab"), canManage);
  const q = normalizeQuery(searchParams.get("q"));
  const page = normalizePage(searchParams.get("page"));
  const pageSize = normalizePageSize(searchParams.get("pageSize"));
  const dir: SortDir = searchParams.get("dir") === "desc" ? "desc" : "asc";
  const onboarding =
    searchParams.get("onboarding") === "1" || searchParams.get("onboarding") === "true";

  if (tab === "staff") {
    const filters: StaffFilters = {
      tab,
      q,
      status: oneOf(STAFF_STATUSES, searchParams.get("status"), "all"),
      sort: oneOf(STAFF_SORTS, searchParams.get("sort"), "name"),
      dir,
      page,
      pageSize,
      includeInactive: searchParams.get("includeInactive") === "true",
      allYears: false,
      classId: null,
      sectionId: null,
      onboarding,
    };
    return filters;
  }

  if (tab === "parents") {
    const filters: ParentFilters = {
      tab,
      q,
      status: oneOf(PARENT_STATUSES, searchParams.get("status"), "all"),
      sort: oneOf(PARENT_SORTS, searchParams.get("sort"), "name"),
      dir,
      page,
      pageSize,
      includeInactive: false,
      // The header's year selector is the only year control. A second, per-tab toggle let the list
      // silently span every year, which is how the wrong-year filter above went unnoticed.
      allYears: false,
      classId: null,
      sectionId: null,
      onboarding,
    };
    return filters;
  }

  if (tab === "students") {
    const poolFilters: PoolFilters = {
      tab: "students",
      q,
      sort: "name",
      dir,
      page,
      pageSize,
      // The pool filters by where a pupil comes *from*, so the keys are deliberately distinct from
      // the roster's `classId`, which means where they are.
      fromClassId: positiveInt(searchParams.get("fromClassId")),
      onboarding,
    };
    return poolFilters;
  }

  const filters: StudentFilters = {
    tab: "roster",
    q,
    status: "all",
    sort: "name",
    dir,
    page,
    pageSize,
    // Students follow the same opt-in as staff: a removed pupil is hidden unless asked for.
    includeInactive: searchParams.get("includeInactive") === "true",
    allYears: false,
    classId: positiveInt(searchParams.get("classId")),
    sectionId: positiveInt(searchParams.get("sectionId")),
    examTypeId: positiveInt(searchParams.get("exam")),
    onboarding,
  };
  return filters;
}

export function parseIdList(raw: string | null, max = 50): number[] {
  const ids = (raw ?? "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  return [...new Set(ids)].slice(0, Math.max(1, max));
}
