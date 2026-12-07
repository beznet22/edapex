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

/**
 * Identity key for a full name: normalised, with the words **sorted**.
 *
 * Order is not identity. The register holds `OKONKWO CHIAMAKA` where `sm_students` holds
 * `CHIAMAKA OKONKWO`, and three pupils in the 2026 intake are the same child under a reordered
 * name — admitting one would create a duplicate learner with a fresh admission number.
 *
 * Shared rather than re-implemented: the admission page, the export script and the live clash check
 * must agree, or one would flag a pupil the others accept.
 */
export function nameKey(value: string | null | undefined): string {
  return normaliseName(value).split(" ").filter(Boolean).sort().join(" ");
}
