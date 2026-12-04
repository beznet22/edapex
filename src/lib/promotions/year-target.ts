/**
 * Which academic years a rollover connects.
 *
 * **Target = the year flagged active.** That is the year the admin created and switched on, and it is
 * the year learners are being placed into. It stays correct during a partial rollover, when some
 * learners have already moved: the active year does not change as they do.
 *
 * An earlier version derived the target as `source + 1`, which demanded `2027/2028` the moment
 * `2026/2027` was activated — the page was told to create a year two steps ahead.
 *
 * **Source = the most recent year before the target that still holds pupils.** That is where existing
 * learners are looked up, and it does not move while the rollover is in progress.
 *
 * Free of `$lib/server` imports so it can be unit-tested without a database.
 */

export interface YearOption {
  id: number;
  title: string;
  /** Whether the year already has class rows — required before anyone can be placed in it. */
  hasStructure: boolean;
  /** Whether this is the year flagged active. At most one should be. */
  isActive?: boolean;
}

/** The first four-digit number in a title — the year a session starts in. */
export function startYearOf(title: string | null | undefined): number | null {
  const match = (title ?? "").match(/(\d{4})/);
  if (!match) return null;
  const year = Number(match[1]);
  return Number.isFinite(year) && year > 1900 && year < 2200 ? year : null;
}

export type TargetResult =
  | { ok: true; year: YearOption }
  | { ok: false; reason: "no-active" | "multiple-active" | "no-structure" };

/**
 * The year learners are placed into: the active one.
 *
 * Requires class structure — a year with no classes cannot hold a pupil, and placing into it would
 * fail one row at a time.
 */
export function resolveTargetYear(years: readonly YearOption[]): TargetResult {
  const active = years.filter((year) => year.isActive === true);

  if (active.length === 0) return { ok: false, reason: "no-active" };
  if (active.length > 1) return { ok: false, reason: "multiple-active" };

  const target = active[0];
  if (!target.hasStructure) return { ok: false, reason: "no-structure" };
  return { ok: true, year: target };
}

/**
 * The year existing learners are read from: the most recent year **before** the target that still
 * holds current enrolments.
 *
 * Ordering is by title year, never by row id. A backfilled or re-created row with a high id but an
 * older title must never be chosen.
 */
export function pickSourceYear(
  target: YearOption,
  years: readonly YearOption[],
  enrollment: ReadonlyMap<number, number>
): YearOption | null {
  const targetStart = startYearOf(target.title);
  if (targetStart === null) return null;

  const earlier = years
    .filter((year) => {
      if (year.id === target.id) return false;
      const start = startYearOf(year.title);
      if (start === null) return false;
      return start < targetStart;
    })
    .sort((a, b) => (startYearOf(b.title) ?? 0) - (startYearOf(a.title) ?? 0));

  const occupied = earlier.find((year) => (enrollment.get(year.id) ?? 0) > 0);
  if (occupied) return occupied;

  // Nobody is enrolled anywhere before the target — fall back to the nearest earlier year so the
  // page can still explain what it needs.
  return earlier[0] ?? null;
}

/** Title the next year would carry, for the "create it first" message. */
export function expectedTargetTitle(sourceTitle: string | null | undefined): string | null {
  const start = startYearOf(sourceTitle);
  if (start === null) return null;
  return `${start + 1}/${start + 2}`;
}
