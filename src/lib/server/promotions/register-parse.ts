import { parse } from "csv-parse/sync";

/**
 * Parser for the school's learner register
 * (`docs/people-page/assets/LLA_Learners_Register_Details.csv`).
 *
 * This is the authoritative source for 2026/2027 placement, so it is parsed strictly: a renamed
 * column or a short row is an error, never a guess. Values the register leaves messy — dates in
 * thirteen shapes, class names with padding — are normalised here so the matching layer and the UI
 * only ever see clean data.
 *
 * `csv-parse` is imported here rather than hand-rolled: the file has guardian names containing
 * commas, and the in-repo `parseCsvLine` in `potluck.service.ts` is a single-line scanner that would
 * split those rows wrong. It also strips a UTF-8 BOM, without which the first header arrives as
 * `\uFEFFS/N`.
 */

/** The fourteen columns, in the order the school's export produces them. */
export const REGISTER_COLUMNS = [
  "S/N",
  "lastName",
  "firstName",
  "gender",
  "Date of Birth",
  "category",
  "assignedClass",
  "guardianRelation",
  "guardianName",
  "guardianPhone",
  "guardianEmail",
  "Status",
  "Guardian's NIN",
  "Learner's NIN",
] as const;

/**
 * Columns this repo adds to the school's export, for the admission page.
 *
 * Optional on read: the raw 14-column export still parses, and `parseRegister` fills these with
 * neutral values. That keeps the original file usable for anything that only needs the register.
 */
export const ENRICHED_COLUMNS = [
  "parent_match",
  "sibling_admission_no",
  "sibling_names",
  "conflict",
] as const;

/** How the pupil's guardian relates to a family already on file. */
export type ParentMatch = "none" | "sibling" | "sibling-ambiguous" | "unknown";

export type RegisterStatus = "returning" | "new" | "unknown";

/** One clean register row. Everything already normalised. */
export interface RegisterRow {
  /** 1-based position in the file, kept so the UI can point at a line. */
  line: number;
  serial: string;
  firstName: string;
  lastName: string;
  /** `LASTNAME FIRSTNAME`, upper-cased — the shape `sm_students.full_name` uses. */
  fullName: string;
  gender: "Male" | "Female" | null;
  /** ISO `YYYY-MM-DD`, or `null` when the cell is `N/A` or unparseable. */
  dateOfBirth: string | null;
  /** The raw DOB cell, so a teacher can see what the register actually said. */
  rawDateOfBirth: string;
  /** Register category (`DAYCARE`, `NURSERY`, `GRADEK`, `LOWER BASIC`, …). */
  category: string;
  /** Class name with padding collapsed, e.g. `MIDDLE BASIC 6`. */
  className: string;
  /** Section letter, or `null` for single-section classes (`DAYCARE`, `MIDDLE BASIC 6`). */
  sectionName: string | null;
  /** The raw `assignedClass` cell. */
  rawAssignedClass: string;
  guardianRelation: "father" | "mother" | "other";
  guardianName: string;
  guardianPhone: string;
  guardianEmail: string;
  status: RegisterStatus;
  statusRaw: string;
  /**
   * Whether a parent already exists for this pupil, and how confidently.
   *
   * `sibling` means exactly one existing pupil shares the guardian email, so the link is unambiguous.
   * `sibling-ambiguous` means several do — 58 guardian emails in this school cover more than one
   * parent record, so the clerk has to choose a family rather than the query choosing one.
   */
  parentMatch: ParentMatch;
  /** An existing pupil's admission number to link the parent through, when unambiguous. */
  siblingAdmissionNo: number | null;
  /** Every existing pupil sharing that guardian email, for the clerk to read. */
  siblingNames: string;
  /**
   * `existing-pupil` when someone with this exact name is already enrolled. Admitting them would
   * create a duplicate child, so the row is blocked until a human confirms.
   */
  conflict: "existing-pupil" | null;
}

export interface RegisterParseResult {
  rows: RegisterRow[];
  /** Rows that parsed but carry something a teacher should look at. */
  warnings: { line: number; message: string }[];
  /** `null` when the file parsed; a message when the file itself is unusable. */
  error: string | null;
}

/** Register categories lower-cased and stripped, mapped to `sm_student_categories.category_name`. */
const CATEGORY_BY_KEY: Record<string, string> = {
  daycare: "DAYCARE",
  creche: "NURSERY",
  nursery: "NURSERY",
  gradek: "GRADEK",
  "lower basic": "LOWERBASIC",
  lowerbasic: "LOWERBASIC",
  "middle basic": "MIDDLEBASIC",
  middlebasic: "MIDDLEBASIC",
  "upper basic": "UPPERBASIC",
  upperbasic: "UPPERBASIC",
};

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/** Collapse runs of whitespace and trim. `MIDDLE  BASIC 4` and `NURSERY  1` both appear in the DB. */
export function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Parse a date cell into ISO `YYYY-MM-DD`.
 *
 * The register mixes at least thirteen shapes: `30-Aug-2025`, `5-Aug-2025`, `30-08-2025`,
 * `5/06/2025`, `05/6/25`, `30/08/25`, and ten cells holding `N/A`. Numeric dates are read
 * **day-first** — the school writes `5/06/2025` for 5 June, and no value in the file has a first
 * component above 31 that would need month-first reading.
 */
export function parseRegisterDate(value: string): string | null {
  const raw = collapse(value).replace(/(\d)(st|nd|rd|th)\b/gi, "$1");
  if (raw === "" || /^n\/?a$/i.test(raw)) return null;

  const monthName = raw.match(/^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{2,4})$/);
  if (monthName) {
    const day = Number(monthName[1]);
    const month = MONTHS[monthName[2].slice(0, 4).toLowerCase()] ?? MONTHS[monthName[2].slice(0, 3).toLowerCase()];
    const year = expandYear(Number(monthName[3]));
    return buildIso(year, month, day);
  }

  const numeric = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    const year = expandYear(Number(numeric[3]));
    return buildIso(year, month, day);
  }

  return null;
}

/** `25` → `2025`. The school's records start in 2010, so anything below 100 is 20xx. */
function expandYear(year: number): number {
  if (year >= 100) return year;
  return 2000 + year;
}

function buildIso(year: number, month: number | undefined, day: number): string | null {
  if (month === undefined || !Number.isFinite(year) || !Number.isFinite(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Reject impossible days such as 31-Feb by round-tripping through a UTC date.
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) {
    return null;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Split `assignedClass` into a class name and a section letter.
 *
 * The cell is free text, so the split is driven by the **actual class names** in the target year
 * rather than by a pattern. Longest match wins, which is what keeps `MIDDLE BASIC 6` whole instead
 * of reading `6` as a section. Anything left after the class name is the section.
 *
 *   `LOWER BASIC 1A`   → LOWER BASIC 1 / A
 *   `GRADE KA`         → GRADE K       / A
 *   `MIDDLE BASIC 6`   → MIDDLE BASIC 6 / null
 *   `NURSERY 1A`       → NURSERY 1     / A
 */
export function splitAssignedClass(
  raw: string,
  knownClassNames: readonly string[]
): { className: string; sectionName: string | null } | null {
  const value = collapse(raw).toUpperCase();
  if (value === "") return null;

  const candidates = [...knownClassNames]
    .map((name) => collapse(name).toUpperCase())
    .filter((name) => name !== "")
    .sort((a, b) => b.length - a.length);

  for (const className of candidates) {
    if (!value.startsWith(className)) continue;
    const remainder = value.slice(className.length).trim();
    if (remainder === "") return { className, sectionName: null };
    if (/^[A-Z]$/.test(remainder)) return { className, sectionName: remainder };
    // A digit or another word follows — this is a different class, keep looking.
  }

  return null;
}

function normaliseParentMatch(value: string): ParentMatch {
  const key = collapse(value).toLowerCase();
  if (key === "none" || key === "sibling" || key === "sibling-ambiguous") return key;
  return "unknown";
}

function normaliseGuardianRelation(value: string): "father" | "mother" | "other" {
  const key = collapse(value).toLowerCase();
  if (key === "father" || key === "mother") return key;
  return "other";
}

function normaliseGender(value: string): "Male" | "Female" | null {
  const key = collapse(value).toLowerCase();
  if (key === "male" || key === "m") return "Male";
  if (key === "female" || key === "f") return "Female";
  return null;
}

/**
 * `returning` / `New` / `N/A`. The register is inconsistent about case — 2 rows spell it
 * `returning` — so comparison is case-insensitive.
 */
function normaliseStatus(value: string): RegisterStatus {
  const key = collapse(value).toLowerCase();
  if (key === "returning") return "returning";
  if (key === "new") return "new";
  return "unknown";
}

function normaliseCategory(value: string): string {
  // `lower basic 1` / `LOWERBASIC1` are the family `LOWERBASIC` — the level belongs to the class.
  const key = collapse(value).toLowerCase().replace(/[0-9]+$/, "");
  return CATEGORY_BY_KEY[key] ?? key.toUpperCase();
}

/**
 * Parse the register.
 *
 * `knownClassNames` must be the class names of the **target** year. The split cannot be guessed
 * from the file alone: `MIDDLE BASIC 6` has no section while `MIDDLE BASIC 5A` does, and only the
 * real class list distinguishes them.
 */
export function parseRegister(
  text: string,
  knownClassNames: readonly string[]
): RegisterParseResult {
  let raw: Record<string, string>[];
  try {
    raw = parse(text, {
      columns: true,
      // The export carries a UTF-8 BOM; without this the first key is `\uFEFFS/N`.
      bom: true,
      skip_empty_lines: true,
      trim: true,
      // A short or long row means a broken export — fail rather than silently shifting columns.
      relax_column_count: false,
    });
  } catch (error) {
    return {
      rows: [],
      warnings: [],
      error: error instanceof Error ? error.message : "The file could not be read as CSV",
    };
  }

  if (raw.length === 0) {
    return { rows: [], warnings: [], error: "The file has no data rows" };
  }

  const headers = Object.keys(raw[0]);
  const missing = REGISTER_COLUMNS.filter((column) => !headers.includes(column));
  if (missing.length > 0) {
    return {
      rows: [],
      warnings: [],
      error: `The file is missing required column(s): ${missing.join(", ")}`,
    };
  }

  const rows: RegisterRow[] = [];
  const warnings: { line: number; message: string }[] = [];

  raw.forEach((record, index) => {
    // +2: one for the header row, one because the UI counts from 1.
    const line = index + 2;

    const firstName = collapse(record["firstName"] ?? "");
    const lastName = collapse(record["lastName"] ?? "");
    if (firstName === "" && lastName === "") {
      warnings.push({ line, message: "Row has no name and was skipped" });
      return;
    }

    const rawAssignedClass = record["assignedClass"] ?? "";
    const split = splitAssignedClass(rawAssignedClass, knownClassNames);
    if (!split) {
      warnings.push({
        line,
        message: `Could not match "${collapse(rawAssignedClass)}" to a class in the new year`,
      });
    }

    const rawDate = record["Date of Birth"] ?? "";
    const dateOfBirth = parseRegisterDate(rawDate);
    if (dateOfBirth === null) {
      warnings.push({ line, message: `Unreadable date of birth "${collapse(rawDate)}"` });
    }

    const statusRaw = collapse(record["Status"] ?? "");
    const status = normaliseStatus(statusRaw);
    if (status === "unknown") {
      warnings.push({ line, message: `Unknown status "${statusRaw}"` });
    }

    rows.push({
      line,
      serial: collapse(record["S/N"] ?? ""),
      firstName,
      lastName,
      fullName: `${lastName} ${firstName}`.trim().toUpperCase(),
      gender: normaliseGender(record["gender"] ?? ""),
      dateOfBirth,
      rawDateOfBirth: collapse(rawDate),
      category: normaliseCategory(record["category"] ?? ""),
      className: split?.className ?? "",
      sectionName: split?.sectionName ?? null,
      rawAssignedClass: collapse(rawAssignedClass),
      guardianRelation: normaliseGuardianRelation(record["guardianRelation"] ?? ""),
      guardianName: collapse(record["guardianName"] ?? ""),
      guardianPhone: collapse(record["guardianPhone"] ?? ""),
      guardianEmail: collapse(record["guardianEmail"] ?? "").toLowerCase(),
      status,
      statusRaw,
      parentMatch: normaliseParentMatch(record["parent_match"] ?? ""),
      siblingAdmissionNo: Number.parseInt(collapse(record["sibling_admission_no"] ?? ""), 10) || null,
      siblingNames: collapse(record["sibling_names"] ?? ""),
      conflict: collapse(record["conflict"] ?? "").toLowerCase() === "existing-pupil"
        ? "existing-pupil"
        : null,
    });
  });

  return { rows, warnings, error: null };
}
