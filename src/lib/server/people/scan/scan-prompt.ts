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
  "You are reading a photographed handwritten learner assessment log book (a school marks sheet).",
  "The page is laid out as a table: subject codes down the left, mark columns across the top.",
  "",
  "Extract exactly what is written on the page. Rules:",
  "",
  "1. `columnTitles` — read the printed mark column headers left to right and return every one, in page order.",
  "   These are short all-caps labels such as MTA, H/W, CA, PSYCHO, ORAL, EXAM. The subject column",
  "   header (e.g. 'SUBJECT CODE') is NOT a mark column — do not include it.",
  "   Copy a header containing a slash **with its slash** (`H/W`, not `HW`). Never split one header",
  "   into two columns, and never merge two headers into one.",
  "",
  "2. `records` — one entry per subject row, top to bottom. For each row, `marks` must contain exactly",
  "   one entry per column in `columnTitles`, in the same order. If there are 5 columns, every row has",
  "   exactly 5 marks.",
  "",
  "3. **Copy `subjectCode` character for character**, including every slash. Compound codes are",
  "   common and the slash is part of the code: `KUW/EAD`, `CLL/JP`, `PSED/PD`, `PSRN/QR`.",
  "   Never join, drop, reorder or guess the parts. `KUW/EAD` is not `KUWEAD`.",
  "   Copy the code as printed even when it looks like an abbreviation you could expand.",
  "",
  "4. A cell that is blank, illegible, or struck through is null. Never substitute 0, and never guess",
  "   a digit. A wrong number is worse than a missing one.",
  "",
  "5. Copy the student's name and admission number exactly as printed, not as you expect them to read.",
  "   The admission number is a whole number; if it is unreadable, still return your best reading and",
  "   set `pageConfidence` to low.",
  "",
  "6. Values are whole numbers only. Do not return ranges, fractions, averages or totals. Ignore any",
  "   printed 'total' or 'average' row at the bottom — it is not a subject and must not appear in",
  "   `records`.",
  "",
  "7. Read `daysOpened`, `daysPresent` and `daysAbsent` from the attendance box; null if not present.",
  "",
  "8. Return the teacher's handwritten remark in `teacherRemark`; null if the box is empty.",
  "",
  "9. Return trait ratings in `ratings` only when the page has a rating box with filled values;",
  "   otherwise return []. A printed trait name with no rating is rate: null, not a guessed number.",
  "",
  "10. Set `pageConfidence` to low if any cell, name, admission number or subject code required guessing.",
  "",
  "Do not invent subjects, columns, or students that are not on the page. Do not merge two subject",
  "rows into one. If a row's subject code is illegible, still return the row with your best reading",
  "and set `pageConfidence` to low — do not drop the row.",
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
      "A subject on this list must never be omitted, however faint its row — return your best",
      "reading of the code and set `pageConfidence` to low instead of leaving it out."
    );
  }

  return [PROMPT_LINES, ...seeded].join("\n");
}

/** Kept for callers that have no class context (the intake paste flow uses its own prompt). */
export const EXTRACTION_PROMPT = PROMPT_LINES;

/**
 * Bumped when the wording changes, so a stored envelope can be told apart from one produced by a
 * prompt that had a known defect. v1 dropped slashes from compound subject codes; v2 read `H/W`
 * and `HW` inconsistently across pages.
 */
/**
 * Bumped when the wording changes. v4 names the class's subjects, which stopped a row being dropped
 * without a trace.
 */
export const EXTRACTION_PROMPT_VERSION = 4;
