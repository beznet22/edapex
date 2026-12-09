/**
 * The school's class ladder, as a single ordered list.
 *
 * Order was not guessed — it was derived from the live 2025/2026 roster by average pupil age:
 *
 *   DAYCARE 2.2 · CRECHE 3.3 · NURSERY 1 4.2 · NURSERY 2 5.2 · GRADE K 6.3
 *   LOWER BASIC 1 7.3 · 2 7.9 · 3 9.2 · MIDDLE BASIC 4 10.5 · 5 10.9 · 6 12.0
 *
 * The numbers are **absolute levels**, not per-category counters: LOWER BASIC runs 1–3 and
 * MIDDLE BASIC continues 4–6. UPPER BASIC therefore continues the same numbering at **7**, which
 * is also what the printed log book says ("UPPER BASIC 7", `Category: UPPERBASIC7`).
 *
 * The **category** stays `UPPERBASIC` — the family name — in the same way `LOWERBASIC` covers
 * LOWER BASIC 1–3 and `MIDDLEBASIC` covers MIDDLE BASIC 4–6. Only the class row carries the level.
 *
 * Class names in the database are not clean — `NURSERY  1` and `MIDDLE  BASIC 4` carry double
 * spaces — so every comparison goes through `normalizeClassName`.
 */

export const CLASS_LADDER = [
  "DAYCARE",
  "CRECHE",
  "NURSERY 1",
  "NURSERY 2",
  "GRADE K",
  "LOWER BASIC 1",
  "LOWER BASIC 2",
  "LOWER BASIC 3",
  "MIDDLE BASIC 4",
  "MIDDLE BASIC 5",
  "MIDDLE BASIC 6",
  "UPPER BASIC 7",
] as const;

export type LadderRung = (typeof CLASS_LADDER)[number];

/** Collapse whitespace and upper-case. `MIDDLE  BASIC 4` and `middle basic 4` both normalize. */
export const normalizeClassName = (name: string | null | undefined): string =>
  (name ?? "").toUpperCase().replace(/\s+/g, " ").trim();

/** Position on the ladder, or `-1` when the name is not part of it (e.g. the legacy `GRADE 1`). */
export const ladderIndex = (className: string | null | undefined): number =>
  (CLASS_LADDER as readonly string[]).indexOf(normalizeClassName(className));

/** The next rung's canonical name, or `null` for the terminal class and for unknown names. */
export const nextLadderClass = (className: string | null | undefined): LadderRung | null => {
  const index = ladderIndex(className);
  if (index < 0 || index >= CLASS_LADDER.length - 1) return null;
  return CLASS_LADDER[index + 1];
};

/**
 * A class whose pupils **repeat** the same class in the new year rather than moving up.
 *
 * DAYCARE is the baby room, not a structural level. Its pupils stay until a teacher decides they
 * are ready for CRECHE, so the pipeline carries every one of them into a fresh DAYCARE record and
 * promotes none. The teacher makes the exit call by unchecking the child in the wizard and moving
 * them by hand — there is deliberately no age threshold here.
 *
 * This is a *different* question from "is this pupil excluded from the rollover": DAYCARE pupils
 * are included, they simply do not change class.
 */
export const isRepeatClass = (className: string | null | undefined): boolean =>
  normalizeClassName(className) === "DAYCARE";

/**
 * Categories assessed on learning outcomes rather than numeric marks.
 *
 * `sm_mark_stores` is empty for these pupils **by design**, so they must not be judged on having
 * marks. This is a statement about the data, not permission to promote them — see `isRepeatClass`.
 */
export const isMarksLessCategory = (categoryName: string | null | undefined): boolean =>
  normalizeClassName(categoryName) === "DAYCARE";

/**
 * Does this pupil have the assessment evidence needed to be carried forward?
 *
 * Both halves of the pipeline must be present: `sm_result_stores` (the computed totals) **and**
 * `sm_mark_stores` (the marks a teacher entered). A result row alone can be a placeholder written
 * with `total_marks = 0`, or the survivor of a half-finished write, and promoting on that alone
 * would move a pupil forward who never sat the term.
 *
 * Marks-less categories skip the marks half only.
 */
export function markRequirementMet(
  categoryName: string | null | undefined,
  evidence: { hasResults: boolean; hasMarks: boolean }
): boolean {
  if (!evidence.hasResults) return false;
  if (isMarksLessCategory(categoryName)) return true;
  return evidence.hasMarks;
}

export interface LadderClassRow {
  id: number;
  className: string | null;
}

export interface LadderEdge {
  fromClassId: number;
  /** `null` when the class is terminal or absent from the ladder. */
  toClassId: number | null;
  /** `null` when the name is not on the ladder at all. */
  toClassName: LadderRung | null;
  rank: number;
  sortOrder: number;
}

/**
 * Map every class row to its successor **within the same set of rows**.
 *
 * The successor is looked up by name in the supplied rows, never by id, because every academic
 * year owns its own class rows — the 2026/2027 `LOWER BASIC 3` is a different id from the
 * 2025/2026 one. Resolving against the target year's own rows is what keeps `next_class_id`
 * from pointing across years.
 */
export function buildLadderEdges(rows: readonly LadderClassRow[]): Map<number, LadderEdge> {
  const byName = new Map<string, LadderClassRow>();
  for (const row of rows) {
    const key = normalizeClassName(row.className);
    if (key !== "" && !byName.has(key)) byName.set(key, row);
  }

  const edges = new Map<number, LadderEdge>();
  for (const row of rows) {
    const rank = ladderIndex(row.className);
    const successorName = nextLadderClass(row.className);
    const successor = successorName ? byName.get(successorName) ?? null : null;
    edges.set(row.id, {
      fromClassId: row.id,
      toClassId: successor?.id ?? null,
      toClassName: successorName,
      rank,
      sortOrder: rank + 1,
    });
  }
  return edges;
}

/** Rungs with no class row in this year — the wizard surfaces these as "missing structure". */
export function missingRungs(rows: readonly LadderClassRow[]): LadderRung[] {
  const present = new Set(rows.map((row) => normalizeClassName(row.className)));
  return CLASS_LADDER.filter((rung) => !present.has(rung));
}

/**
 * Month spellings the school has used that should not be reproduced in a new title.
 *
 * `MCH` was shorthand for March — neither the standard abbreviation (`MAR`) nor the full name.
 * It is corrected to **MAR**, which is what the sibling terms already use (`NOV/2024`,
 * `DEC/2025`). `THIRD TERM … JULY/2026` spells July out in full and is left alone; that
 * inconsistency predates this pipeline and is not ours to silently rewrite.
 */
const MONTH_SPELLING_FIXES: Record<string, string> = {
  MCH: "MAR",
};

/**
 * Roll a term title forward by one academic year.
 *
 * The school's convention is `<ORDINAL> TERM EXAMINATION - <MONTH>/<YEAR>`, e.g.
 * `FIRST TERM EXAMINATION - DEC/2025` → `FIRST TERM EXAMINATION - DEC/2026`.
 *
 * Only the trailing `/YYYY` is rolled, by exactly one. Each term's own year already encodes which
 * half of the academic year it falls in, so no month arithmetic is needed:
 *
 *   FIRST  - DEC/2025  → DEC/2026      (DEC sits in the start year)
 *   SECOND - MCH/2026  → MAR/2027      (MCH sits in the end year, and is respelled)
 *   THIRD  - JULY/2026 → JULY/2027     (JULY sits in the end year)
 *
 * Everything else is preserved verbatim — the live data mixes `EXAMINATION  -` (two spaces) with
 * `EXAMINATION-`, and that spacing is kept so the new titles read like the old ones. Two
 * typo-level cleanups are deliberate: the year rolls forward, and a stray space after the slash
 * (`NOV/ 2024`) is collapsed so the new title reads `NOV/2025`.
 *
 * Returns `null` when the title carries no trailing `/YYYY`, so the caller leaves it untouched
 * rather than mangling it.
 */
export function nextTermTitle(title: string | null | undefined): string | null {
  const raw = (title ?? "").trim();
  if (raw === "") return null;

  const slash = raw.lastIndexOf("/");
  if (slash === -1) return null;

  const year = Number(raw.slice(slash + 1).trim());
  if (!Number.isInteger(year)) return null;

  const head = raw
    .slice(0, slash)
    .replace(/([A-Za-z]+)(\.?)(\s*)$/, (match, word: string, dot: string, gap: string) => {
      const fixed = MONTH_SPELLING_FIXES[word.toUpperCase()];
      return fixed ? `${fixed}${gap}` : match;
    });

  return `${head}/${year + 1}`;
}

/**
 * The student category each class implies.
 *
 * `sm_students.student_category_id` is a stored copy of this fact, and the marks scanner reads the
 * mark scheme from it (`TITLES_BY_CATEGORY[category]`). When the two disagree, the wrong scheme is
 * applied: a GRADE K pupil left on `NURSERY` has `CA1`/`CA2`/`REPORT` stripped off their paper,
 * because those columns exist only in the GRADEK scheme.
 *
 * They drifted because nothing set the category when a pupil changed class. `promoteStudent` moved
 * class and section and left the category untouched, so every promoted pupil kept last year's value
 * forever — the active 2026/2027 roster on production had 45 such pupils, all exactly one rung
 * behind. `promoteStudent`, `demoteStudent` and `transferEnrollment` now call `categoryForClass`.
 *
 * `CRECHE` is `NURSERY` deliberately: the two classes share one mark scheme and one subject list, and
 * the printed log book gives them the same category.
 *
 * No entry means "not a class we recognise" (`GRADE 1`..`GRADE 6`, `KINDERGARTEN`, `PREPARATORY` from
 * the legacy year). Callers must leave the stored category alone rather than guess one.
 */
export const CATEGORY_BY_CLASS: Readonly<Record<string, string>> = {
  DAYCARE: "DAYCARE",
  CRECHE: "NURSERY",
  "NURSERY 1": "NURSERY",
  "NURSERY 2": "NURSERY",
  "GRADE K": "GRADEK",
  "LOWER BASIC 1": "LOWERBASIC",
  "LOWER BASIC 2": "LOWERBASIC",
  "LOWER BASIC 3": "LOWERBASIC",
  "MIDDLE BASIC 4": "MIDDLEBASIC",
  "MIDDLE BASIC 5": "MIDDLEBASIC",
  "MIDDLE BASIC 6": "MIDDLEBASIC",
  "UPPER BASIC 7": "UPPERBASIC",
};

/**
 * The category for a class name, or `null` when the name is not one we recognise.
 *
 * Normalised through `normalizeClassName`, so `MIDDLE  BASIC 4` (double space, as the live data has
 * it) resolves the same as `MIDDLE BASIC 4`.
 */
export function categoryForClass(className: string | null | undefined): string | null {
  return CATEGORY_BY_CLASS[normalizeClassName(className)] ?? null;
}
