/**
 * Name normalisation shared by the server matcher and the browser filter.
 *
 * Deliberately **not** under `$lib/server`: the promotions page filters the learner list in the
 * browser, and importing anything from `$lib/server` into a component leaks server code into the
 * client bundle (SvelteKit rejects it outright). Both sides must normalise identically or a name
 * that ranks on the server would fail to match on screen.
 */

/** Upper-case, strip punctuation, collapse whitespace. Both sides of every comparison go through this. */
export function normaliseName(value: string | null | undefined): string {
  return (value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
