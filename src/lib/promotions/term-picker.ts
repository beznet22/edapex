/**
 * Which exam term (term) should be selected by default.
 *
 * Terms carry no dates in `sm_exam_types` — only a title like `FIRST TERM EXAMINATION - DEC/2026`.
 * The date therefore has to be read out of the title, and "current" derived from today.
 *
 * An earlier version defaulted to `examTypeOptions[examTypeOptions.length - 1]` — the last term by
 * id. For 2026/2027 that is `THIRD TERM … JULY/2027`, so in December a teacher was shown July's
 * term. Id order is insertion order, which happens to follow the school year but says nothing about
 * which term is running today.
 *
 * Free of `$lib/server` imports so it can be unit-tested without a database.
 */

export interface TermOption {
  id: number;
  title: string | null;
}

/** Month abbreviations the school uses in term titles, including `MCH` for March. */
const MONTHS: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  MCH: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  JULY: 7,
  AUG: 8,
  SEP: 9,
  SEPT: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

export interface TermPoint {
  /** `YYYY-MM-01` for the month the term sits in. */
  date: string;
  year: number;
  month: number;
  /** The leading ordinal word — `FIRST`, `SECOND`, `THIRD` — or `null` when absent. */
  ordinal: string | null;
}

/**
 * Read the month and year out of a term title.
 *
 * Titles look like `FIRST TERM EXAMINATION - DEC/2026`, `THIRD TERM EXAMINATION- JULY/2027`, and
 * `FIRST TERM EXAMINATION  - NOV/ 2024` (two spaces, stray space after the slash). Only the trailing
 * `<MONTH>/<YEAR>` is relied on; everything before it is free text.
 */
export function parseTermTitle(title: string | null | undefined): TermPoint | null {
  const raw = (title ?? "").toUpperCase();
  if (raw.trim() === "") return null;

  /*
   * Anchored at the END of the string: find the last `MONTH/YYYY`. Anchoring matters because a
   * title can mention a year earlier in the text, and because `\b` alone would let `MAR` match
   * inside a longer word.
   */
  const match = raw.match(/([A-Z]{3,4})\s*\/\s*(\d{4})\s*$/);
  if (!match) return null;

  const month = MONTHS[match[1]];
  const year = Number(match[2]);
  if (month === undefined || !Number.isFinite(year)) return null;

  const ordinal = raw.match(/\b(FIRST|SECOND|THIRD)\b/);

  return {
    // Day 1 so comparisons are month-granular.
    date: `${year}-${String(month).padStart(2, "0")}-01`,
    year,
    month,
    ordinal: ordinal ? ordinal[1] : null,
  };
}

/** The first term of the school year is the one starting in September–December. */
function isFirstTerm(point: TermPoint): boolean {
  return point.ordinal === "FIRST" || (point.month >= 9 && point.month <= 12);
}

export type TermChoice =
  | { ok: true; term: TermOption; point: TermPoint; reason: "in-range" | "upcoming" | "latest" }
  | { ok: false; term: TermOption | null; point: TermPoint | null; reason: "no-terms" | "no-title" };

/**
 * Pick the term that is running today.
 *
 * Order of preference:
 *
 * 1. **In range** — the latest term whose month has already started, when terms are ordered within
 *    one academic year. e.g. on 2026-12-01 with DEC split between terms, December's term wins.
 * 2. **Upcoming** — when today is before every term's month (a year created ahead of time), the
 *    soonest one. Sitting in December looking at a year whose first term is January should select
 *    January's term, not the last term of the year.
 * 3. **Latest** — all terms are in the past; show the most recent so the roster is not blank.
 *
 * `today` is injected so the behaviour is testable and so a caller can pass a fixed date.
 */
export function pickCurrentTerm(
  terms: readonly TermOption[],
  today: Date
): TermChoice {
  const parsed = terms
    .map((term) => ({ term, point: parseTermTitle(term.title) }))
    .filter((entry): entry is { term: TermOption; point: TermPoint } => entry.point !== null);

  if (terms.length === 0) {
    return { ok: false, term: null, point: null, reason: "no-terms" };
  }
  if (parsed.length === 0) {
    // Terms exist but none carry a readable `<MONTH>/<YYYY>` — fall back to the last by id.
    return { ok: false, term: terms[terms.length - 1], point: null, reason: "no-title" };
  }

  // Month-granular comparison: 2026-12-01 against 2026-12-01 counts as started.
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;

  const ordered = [...parsed].sort((a, b) => a.point.date.localeCompare(b.point.date));

  const started = ordered.filter((entry) => entry.point.date <= todayKey);
  if (started.length > 0) {
    return { ok: true, term: started[started.length - 1].term, point: started[started.length - 1].point, reason: "in-range" };
  }

  /**
   * Nothing has started. If the first term of the year is still ahead, that is the honest choice.
   * Guard against a stray older year that would otherwise be "upcoming" by accident: only use this
   * when the soonest term is within the next twelve months.
   */
  const soonest = ordered[0];
  const soonestTime = Date.parse(`${soonest.point.date}T00:00:00Z`);
  const todayTime = Date.parse(`${todayKey}T00:00:00Z`);
  const monthsAhead = (soonestTime - todayTime) / (1000 * 60 * 60 * 24 * 30.44);
  if (monthsAhead <= 12) {
    return { ok: true, term: soonest.term, point: soonest.point, reason: "upcoming" };
  }

  const latest = ordered[ordered.length - 1];
  return { ok: true, term: latest.term, point: latest.point, reason: "latest" };
}

/** Whether a term is the opening term of its academic year. Exposed for the UI to label it. */
export function isOpeningTerm(title: string | null | undefined): boolean {
  const point = parseTermTitle(title);
  return point !== null && isFirstTerm(point);
}
