import { sql, type SQL } from "drizzle-orm";

/**
 * One ordering rule for every search box in the app.
 *
 * The header's search is shared across four tabs, each with its own query — staff, parents, roster and
 * the claim pool. Four hand-written `LIKE` clauses drifted into four different behaviours behind one
 * input, so typing `chi` ranked differently depending on which tab happened to be open.
 *
 * The rule is **prefix first, substring after**. Nothing is filtered out:
 *
 *   `chi`  →  CHIAMAKA, CHINONSO  (rank 0, a token starts with it)
 *             OCHIENG, ACHILLES   (rank 1, it appears inside)
 *
 * Prefix-first is what "type-ahead" means — the case the typist almost always wants — while keeping
 * substring means someone typing the tail of a name is not met with an empty list.
 *
 * Ranking rather than filtering, because a filter would have to pick one behaviour and lose the other.
 */

/** Where a row's match sits, lower is better. */
export const MATCH_PREFIX = 0;
export const MATCH_SUBSTRING = 1;
export const MATCH_NONE = 2;

/** Escape a user string for use inside a LIKE pattern. `%` and `_` are wildcards otherwise. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export interface SearchColumns {
  /** The column whose *tokens* are prefix-matched — usually the display name. */
  name: SQL<string> | unknown;
  /** Extra columns that only ever rank as substring (email, phone, admission number). */
  alsoMatch?: readonly unknown[];
}

/**
 * A `CASE` expression that ranks a row by where the query matched.
 *
 * Rank 0 when any **word** in `name` starts with the query, which is why it checks both `q%` (the
 * first word) and `% q%` (a later word) — `chi` must find `OYARE CHIAMAKA` as well as `CHIAMAKA
 * OYARE`, because the register lists names in both orders.
 *
 * Rank 1 when the query appears anywhere at all, in the name or in any `alsoMatch` column.
 */
export function searchRank(query: string, columns: SearchColumns): SQL<number> {
  const needle = escapeLike(query.trim());
  if (needle === "") return sql<number>`0`;

  const prefix = `${needle}%`;
  const insideWord = `% ${needle}%`;
  const substring = `%${needle}%`;

  const substrings = [columns.name, ...(columns.alsoMatch ?? [])].map(
    (column) => sql`CAST(${column} AS CHAR) LIKE ${substring}`
  );

  return sql<number>`CASE
    WHEN ${columns.name} LIKE ${prefix} THEN ${MATCH_PREFIX}
    WHEN ${columns.name} LIKE ${insideWord} THEN ${MATCH_PREFIX}
    WHEN ${sql.join(substrings, sql` OR `)} THEN ${MATCH_SUBSTRING}
    ELSE ${MATCH_NONE}
  END`;
}

/**
 * Ordering for a search result: best match first, then the caller's own sort.
 *
 * The caller's direction is deliberately **not** applied to the rank — a descending name sort should
 * not bury the exact prefix match at the bottom of the list. Rank always ascending, then the requested
 * order within a rank.
 */
export function searchOrder(
  query: string,
  columns: SearchColumns,
  thenBy: SQL<unknown>,
  direction: "asc" | "desc"
): SQL<unknown>[] {
  const rank = searchRank(query, columns);
  return [sql`${rank} ASC`, direction === "desc" ? sql`${thenBy} DESC` : sql`${thenBy} ASC`];
}

/**
 * The pool's ranking, in JavaScript.
 *
 * The claim pool is filtered in the browser (a live search cannot round-trip without stealing focus),
 * so it cannot reuse the SQL above. Same rule, expressed twice — deliberately, with a test pinning
 * that they agree on the cases that matter.
 */
export function javascriptRank(haystackTokens: readonly string[], query: string): number {
  const needle = query.trim().toUpperCase();
  if (needle === "") return MATCH_PREFIX;
  if (haystackTokens.some((token) => token.startsWith(needle))) return MATCH_PREFIX;
  if (haystackTokens.some((token) => token.includes(needle))) return MATCH_SUBSTRING;
  return MATCH_NONE;
}
