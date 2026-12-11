/**
 * Prompt text only — no mapping logic (plan §3). Kept separate so changes to wording never
 * touch the transport or the DB composition.
 *
 * Wording rules learned from the benchmark (§3a):
 * - Name the artefact explicitly. "learner log book" alone made one model answer about a generic
 *   document; naming the printed column headers anchors it to the page.
 * - State the positional contract, because `marks` is re-keyed by index.
 * - Forbid invention. Blank cells must be null, never 0 — a 0 is a plausible-looking wrong mark.
 *
 * v2 additions, from a real failure on staging (`docs/people-page/mock-data/NURSERY1.jpeg`):
 *
 * - **Punctuation matters inside a subject code.** The page prints `KUW/EAD`; the model returned
 *   `KUWEAD` and the row became unmatchable, because code matching normalises by splitting on `/`.
 *   The nursery and creche sheets are built entirely from these compound codes
 *   (`CLL/JP`, `KUW/EAD`, `PSED/PD`, `PSRN/QR`), so one dropped slash blocks a whole subject.
 * - **The header row is not a subject.** `H/W CA PSYCHO ORAL EXAM` sits above the subject column and
 *   was being read as data on some attempts.
 * - **Column count is enforced downstream**, so say the count out loud rather than only implying it.
 *
 * v3 addition, from a live staging failure:
 *
 * - **Slash-bearing column titles are read inconsistently.** The database holds both `HW` and `H/W`
 *   for the same column (accumulated across years by different admins), and the model would return
 *   `HW` on one page and `H/W` on the next. Matching now normalises punctuation, so both spellings
 *   resolve; the prompt still asks for the printed form, because the paper is the evidence.
 */
const PROMPT_LINES = [
  "Read this photographed learner assessment log book (a school marks sheet).",
  "The page is a table: subject codes down the left, mark columns across the top.",
  "",
  "Rules:",
  "1. columnTitles — every printed mark-column header, left to right, page order. Short all-caps labels",
  "   (MTA, H/W, CA, PSYCHO, ORAL, EXAM). The subject-column header ('SUBJECT CODE') is not a column.",
  "   Keep a slash: `H/W`, not `HW`. Never split one header or merge two.",
  "2. records — one entry per subject row, top to bottom. `marks` has exactly one entry per",
  "   columnTitles entry, in the same order.",
  "3. subjectCode — character for character, every slash preserved (`KUW/EAD`, `CLL/JP`, `PSED/PD`).",
  "   Never join, drop, reorder or expand one.",
  "4. A blank, illegible or struck-through cell is null. Never 0, never a guess.",
  "   `marks` holds numbers or null — never strings, never \"28/30\" or \"N/A\".",
  "5. Student name and admission number exactly as printed. The admission number is a whole number;",
  "   if unreadable return your best reading and set pageConfidence to low.",
  "6. Whole numbers only — no ranges, fractions, averages or totals. Ignore any printed 'total' or",
  "   'average' row.",
  "7. daysOpened / daysPresent / daysAbsent from the attendance box; null when not printed.",
  "8. teacherRemark — the handwritten remark verbatim; null when the box is empty.",
  "9. ratings — only traits with a filled rating. A printed but unrated trait is rate: null.",
  "10. pageConfidence — low when any cell, name, admission number or code required guessing.",
  "",
  "Do not invent subjects, columns or students. Do not merge two subject rows. If a code is illegible,",
  "still return the row with your best reading and set pageConfidence to low — do not drop the row.",
].join("\n");

/**
 * The extraction prompt, with the class's own subjects named.
 *
 * **This is the fix for a silently dropped row.** A NURSERY 2 C sheet prints five subjects; the
 * model returned four, three times out of three, and omitted `BIBLE` — a row that is plainly legible
 * to a person. The v3 prompt does say "do not drop the row", but nothing told the model *which*
 * rows were required, so under strict structured output it simply left out the one it was least sure
 * of. Naming the list changed the result to five of five, three runs out of three.
 *
 * Measured against the same photographed sheet (`storage/marks-scans/1/5/8/627/f0359ad0….jpg`):
 *
 *   without the list: CLL/JP, KUW/EAD, PSED/PD, PSRN            (× 3)
 *   with the list:    BIBLE, CLL/JP, KUW/EAD, PSED/PD, PSRN     (× 3)
 *
 * The model still reports `pageConfidence: low` when the row is hard to read, which is correct — it
 * should be unsure, but it must not be silent.
 */
export function buildExtractionPrompt(input: {
  /** Subject codes this class is assigned. */
  subjects?: readonly string[];
  /** `DAYCARE` … `UPPERBASIC`; decides which mark columns are legal. */
  category?: string;
  /** That category's mark columns with their printed maxima. */
  columns?: readonly { title: string; max: number | null }[];
  /**
   * The pupil this scan is for, from our own records — never the roster.
   *
   * Only what removes work: the class (which the column scheme hangs on) and the admission number
   * (which is routinely left blank on the paper, and whose absence used to fail the page). The name
   * is deliberately **not** seeded: the one check that catches a teacher photographing the wrong
   * child is comparing a blind read against the record, and a seeded name gets read back.
   */
  pupil?: { className?: string | null; admissionNo?: number | null };
} = {}): string {
  const codes = [...new Set((input.subjects ?? []).map((code) => code.trim().toUpperCase()))].filter(
    (code) => code !== ""
  );
  const columns = (input.columns ?? []).filter((column) => column.title !== "");

  if (codes.length === 0 && columns.length === 0) return PROMPT_LINES;

  const seeded: string[] = [
    "",
    "--- THE SHEET'S OWN RECORD (authoritative) ---",
    "The page must be read against the class it belongs to. Nothing below may be inferred from the",
    "photograph alone; it is here so a faint row is recognised instead of omitted.",
  ];

  if (input.category) {
    seeded.push("", `Category: ${input.category}`);
  }

  const pupilClass = input.pupil?.className?.trim() ?? "";
  const pupilAdmission = input.pupil?.admissionNo ?? null;
  if (pupilClass !== "" || pupilAdmission !== null) {
    seeded.push("", "This scan is for:");
    if (pupilAdmission !== null) seeded.push(`  Admission ${pupilAdmission}`);
    if (pupilClass !== "") seeded.push(`  Class ${pupilClass}`);
    seeded.push(
      "From our records, not the page. Use them to keep the rows aligned with this class's scheme.",
      "Still read the name box from the page exactly as written — it is checked against our record.",
      "If an identity box on the page is blank, return null for it. Never copy these values into it."
    );
  }

  if (columns.length > 0) {
    const printed = columns
      .map((column) => (column.max === null ? column.title : `${column.title} (${column.max})`))
      .join(" | ");
    seeded.push(
      "",
      "Mark columns, exactly and in this order:",
      `  ${printed}`,
      "Use these titles verbatim — never add, rename or reorder one."
    );
  }

  if (codes.length > 0) {
    seeded.push(
      "",
      `Subject codes (${codes.length}), one \`records\` entry for each:`,
      ...codes.map((code) => `  - ${code}`),
      "Every printed row belongs to one of these codes: match it and return it, however faint the row.",
      "A code with no printed row must not be returned. An invented row of blanks is worse than a",
      "missing one, because nothing downstream can tell the two apart."
    );
  }

  return [PROMPT_LINES, ...seeded].join("\n");
}

/** Kept for callers that have no class context (the intake paste flow uses its own prompt). */
export const EXTRACTION_PROMPT = PROMPT_LINES;

/**
 * A record of the wording, for attribution when a prompt generation turns out to have a defect.
 *
 * v1 dropped slashes from compound subject codes; v2 read `H/W` and `HW` inconsistently; v4 names the
 * class's subjects, which stopped a row being dropped without a trace; v5 compacts the text — same
 * rules, ~45% fewer characters — and states the cell type outright, since a model answering "28/30" is
 * rejected by the schema and the page is lost over a formatting choice. v6 stops demanding a row for
 * every assigned code: the model obeyed and invented a blank row for a subject the page never printed.
 *
 * Nothing reads this yet — it is not written into the envelope — so it documents generations rather
 * than distinguishing them.
 */
export const EXTRACTION_PROMPT_VERSION = 6;
