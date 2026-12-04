import { normaliseName } from "./name";

/**
 * Client-side filtering for the claim pool.
 *
 * The pool is ~630 rows — small enough to send to the browser once and filter there, which is the
 * only way a live search can work without losing focus. A server round trip per keystroke re-renders
 * the page and takes the caret with it.
 *
 * Kept free of `$lib/server` imports so it can run in both places: the server uses it to validate the
 * shape of its own filtering, the browser to do the actual work.
 */

const MATCH_PREFIX = 0;
const MATCH_SUBSTRING = 1;

export interface FilterablePoolRow {
  studentId: number;
  fullName: string;
  admissionNo: number | null;
  fromClassName: string | null;
  fromSectionName: string | null;
  fromClassId: number | null;
}

/** Split a query into terms. Five is plenty; more only ever narrows to nothing. */
export function searchTerms(query: string): string[] {
  return normaliseName(query).split(" ").filter(Boolean).slice(0, 5);
}

/**
 * Every term must match somewhere in the row.
 *
 * Token AND, not substring: `ED AAR` finds `EDOKA AARON`, and `OYARE EDOKA` finds the same child as
 * `EDOKA OYARE` because the register lists names in varying order.
 *
 * **The class name is deliberately excluded.** It used to be in the haystack, which meant typing `b`
 * matched every `BASIC` class — hundreds of rows for one keystroke, burying the pupils whose names
 * actually start with B. Narrowing by class is the dropdown's job; the search box finds people.
 */
export function poolTokens(row: FilterablePoolRow): string[] {
  return [
    ...normaliseName(row.fullName).split(" ").filter(Boolean),
    ...(row.admissionNo === null ? [] : [String(row.admissionNo)]),
  ];
}

export function matchesPoolRow(
  row: FilterablePoolRow,
  terms: readonly string[],
  fromClassId: number | null
): boolean {
  if (fromClassId !== null && row.fromClassId !== fromClassId) return false;
  if (terms.length === 0) return true;

  const tokens = poolTokens(row);
  const haystack = tokens.join(" ");

  // Every term must appear somewhere; the *ranking* below decides what comes first.
  return terms.every((term) => haystack.includes(term));
}

/**
 * Where this row sits relative to the query — 0 prefix, 1 substring.
 *
 * Mirrors `searchRank` in `$lib/server/people/search-rank.ts`, which does the same thing in SQL for
 * the other tabs. The pool ranks in the browser because a live search cannot round-trip, so the rule
 * exists twice; `pool-filter.test.ts` pins that both agree.
 */
export function poolRank(row: FilterablePoolRow, terms: readonly string[]): number {
  if (terms.length === 0) return MATCH_PREFIX;
  const tokens = poolTokens(row);

  // A row ranks as a prefix hit only when **every** term starts some token. Matching one term by
  // prefix and another only by substring is a partial match, and belongs in the lower band.
  return terms.every((term) => tokens.some((token) => token.startsWith(term)))
    ? MATCH_PREFIX
    : MATCH_SUBSTRING;
}

/** Filter then paginate, in one pass so the caller cannot show a page from the wrong set. */
export function slicePool<T>(
  rows: readonly T[],
  terms: readonly string[],
  fromClassId: number | null,
  page: number,
  pageSize: number
): { rows: T[]; total: number; page: number } {
  const matched = rows.filter((row) =>
    matchesPoolRow(row as unknown as FilterablePoolRow, terms, fromClassId)
  );

  // Prefix hits first, then substring hits, then alphabetical within each band. Stable sort, so the
  // caller's ordering survives inside a band.
  if (terms.length > 0) {
    matched.sort(
      (a, b) =>
        poolRank(a as unknown as FilterablePoolRow, terms) -
        poolRank(b as unknown as FilterablePoolRow, terms)
    );
  }
  const totalPages = Math.max(1, Math.ceil(matched.length / pageSize));
  // Clamping rather than trusting the caller: deleting a filter can leave `page` past the end, and an
  // empty list on a page that no longer exists looks like a bug.
  const current = Math.min(Math.max(1, page), totalPages);
  const start = (current - 1) * pageSize;

  return {
    rows: matched.slice(start, start + pageSize),
    total: matched.length,
    page: current,
  };
}
