import type {
  ParentSort,
  ParentStatus,
  PeopleTab,
  SortDir,
  StaffSort,
  StaffStatus,
} from "$lib/server/people/people-types";

export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

const RESET_KEYS = [
  "tab",
  "q",
  "status",
  "sort",
  "dir",
  "includeInactive",
  "allYears",
  "pageSize",
  "classId",
  "sectionId",
  // Changing which class a pupil came from re-pages the pool from the start, exactly like a roster
  // class change re-pages the roster.
  "fromClassId",
  "exam",
] as const;

export type PeopleUrlPatch = Partial<{
  tab: PeopleTab;
  q: string;
  status: StaffStatus | ParentStatus;
  sort: StaffSort | ParentSort | "name";
  dir: SortDir;
  page: number;
  pageSize: PageSize;
  includeInactive: boolean;
  allYears: boolean;
  classId: number | null;
  sectionId: number | null;
  /** The claim pool's origin class — where a pupil is now, not where they are going. */
  fromClassId: number | null;
  exam: number | null;
  onboarding: boolean;
}>;

export function buildPeopleUrl(current: URL, patch: PeopleUrlPatch): string {
  const params = new URLSearchParams(current.searchParams);
  const apply = (key: string, value: string | null): void => {
    if (value === null || value === "") params.delete(key);
    else params.set(key, value);
  };

  const touchesReset = RESET_KEYS.some((key) => patch[key] !== undefined);

  if (patch.tab !== undefined) apply("tab", patch.tab);
  if (patch.q !== undefined) {
    // One character is kept. A live filter has to narrow on the first keystroke; dropping it meant
    // `goto` wrote no `q` at all, the server returned an empty query, and the box was cleared under
    // the typist — which reads as the page reloading.
    const query = patch.q.trim().slice(0, 100);
    apply("q", query.length >= 1 ? query : null);
  }
  if (patch.status !== undefined) apply("status", patch.status === "all" ? null : patch.status);
  if (patch.sort !== undefined) apply("sort", patch.sort === "name" ? null : patch.sort);
  if (patch.dir !== undefined) apply("dir", patch.dir === "asc" ? null : patch.dir);
  if (patch.includeInactive !== undefined) {
    apply("includeInactive", patch.includeInactive ? "true" : null);
  }
  if (patch.allYears !== undefined) apply("allYears", patch.allYears ? "true" : null);
  if (patch.pageSize !== undefined) {
    apply("pageSize", patch.pageSize === 25 ? null : String(patch.pageSize));
  }
  if (patch.classId !== undefined) {
    apply("classId", patch.classId === null ? null : String(patch.classId));
  }
  if (patch.sectionId !== undefined) {
    apply("sectionId", patch.sectionId === null ? null : String(patch.sectionId));
  }
  if (patch.fromClassId !== undefined) {
    apply("fromClassId", patch.fromClassId === null ? null : String(patch.fromClassId));
  }
  if (patch.exam !== undefined) apply("exam", patch.exam === null ? null : String(patch.exam));
  if (patch.onboarding !== undefined) apply("onboarding", patch.onboarding ? "1" : null);

  const nextPage = patch.page !== undefined ? patch.page : touchesReset ? 1 : null;
  if (nextPage !== null) apply("page", nextPage <= 1 ? null : String(nextPage));

  const query = params.toString();
  return query ? `${current.pathname}?${query}` : current.pathname;
}
