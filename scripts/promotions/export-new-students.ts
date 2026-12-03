/**
 * Exports the register's `New` pupils into their own CSV for `/people/admission`.
 *
 * WHY A SEPARATE FILE: the admission page creates pupils; it never places an existing one. All 116
 * `New` rows go here, and the 570 returning rows stay for the claim flow, so neither page has to
 * filter the other's work out.
 *
 * WHAT THIS FILE ADDS — and what it deliberately does not:
 *
 *   `parent_match` / `sibling_admission_no` / `sibling_names`
 *     `createStudentIfNotExists` already links a new pupil to an existing `sm_parents` row, first by
 *     sibling admission number and then by guardian email. Siblings are the reliable signal: 58
 *     guardian emails belong to more than one parent record and 224 parents already carry several
 *     pupils, so an email alone can land a child on the wrong family. Naming the sibling explicitly
 *     turns that guess into a decision.
 *
 *     Every one of the 116 New rows has a guardian email, so none is unlinkable. 93 match no existing
 *     pupil at all (a genuinely new family), 9 match exactly one sibling, and 11 match several — those
 *     11 need a person to choose, which is what `sibling_names` is for. The clerk sees the whole
 *     family before admitting, rather than discovering the duplicate afterwards.
 *
 *   `conflict`
 *     Only for the pupils marked New who already exist as a student. Three of the 116 do, under a
 *     reordered name. Admitting one would create a duplicate child with a fresh admission number
 *     while the original sits in the roster. Flagged, never dropped — silently filtering it would
 *     hide the error.
 *
 * No `db_student_id` column. A New pupil has no existing student record by definition, so it would be
 * blank on all 113 valid rows and mean nothing to the person reading the sheet.
 *
 * Read-only against the database. Writes exactly one file.
 *
 * Usage:
 *   pnpm tsx scripts/promotions/export-new-students.ts
 *   pnpm tsx scripts/promotions/export-new-students.ts --out path/to/file.csv
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { and, eq } from "drizzle-orm";
import * as schema from "../../src/lib/server/db/sms-schema";
import { parseRegister } from "../../src/lib/server/promotions/register-parse";
import { collapse } from "../../src/lib/server/promotions/register-parse";
import { normaliseName } from "../../src/lib/promotions/name";

const SCHOOL_ID = 1;
const REGISTER = "docs/people-page/assets/LLA_Learners_Register_Details.csv";
const DEFAULT_OUT = "docs/people-page/assets/LLA_New_Students_2026.csv";

/** The school's fourteen columns, verbatim, in order. */
const SOURCE_COLUMNS = [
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

const EXTRA_COLUMNS = [
  "parent_match",
  "sibling_admission_no",
  "sibling_names",
  "conflict",
] as const;

/** Order-insensitive token key: `JASON IFEANYI EBUBECHUKWU` === `IFEANYI EBUBECHUKWU JASON`. */
function nameKey(name: string): string {
  return normaliseName(name).split(" ").filter(Boolean).sort().join(" ");
}

/** RFC 4180 quoting — guardian names contain commas and the occasional quote. */
function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(values: readonly (string | number | null | undefined)[]): string {
  return values.map(csvCell).join(",");
}

interface ExistingPupil {
  admissionNo: number | null;
  fullName: string | null;
  guardianEmail: string | null;
}

async function main(): Promise<void> {
  const outIndex = process.argv.indexOf("--out");
  const outPath = outIndex > -1 ? process.argv[outIndex + 1] : DEFAULT_OUT;

  const pool = mysql.createPool({ uri: process.env.DATABASE_URL, connectionLimit: 3 });
  const db = drizzle(pool, { schema, mode: "default" });

  const classRows = await db
    .select({ className: schema.smClasses.className })
    .from(schema.smClasses)
    .where(eq(schema.smClasses.schoolId, SCHOOL_ID));
  const classNames = classRows
    .map((row) => collapse(row.className ?? ""))
    .filter(Boolean);

  const text = readFileSync(resolve(REGISTER), "utf8");
  const parsed = parseRegister(text, classNames);
  if (parsed.error) throw new Error(`The register could not be parsed: ${parsed.error}`);

  const existing: ExistingPupil[] = await db
    .select({
      admissionNo: schema.smStudents.admissionNo,
      fullName: schema.smStudents.fullName,
      guardianEmail: schema.smParents.guardiansEmail,
    })
    .from(schema.smStudents)
    .leftJoin(schema.smParents, eq(schema.smParents.id, schema.smStudents.parentId))
    .where(and(eq(schema.smStudents.schoolId, SCHOOL_ID), eq(schema.smStudents.activeStatus, 1)));

  const byEmail = new Map<string, ExistingPupil[]>();
  const byName = new Map<string, ExistingPupil[]>();
  for (const pupil of existing) {
    const email = (pupil.guardianEmail ?? "").toLowerCase().trim();
    if (email !== "") {
      const list = byEmail.get(email) ?? [];
      list.push(pupil);
      byEmail.set(email, list);
    }
    const key = nameKey(pupil.fullName ?? "");
    if (key !== "") {
      const list = byName.get(key) ?? [];
      list.push(pupil);
      byName.set(key, list);
    }
  }

  // Raw cells are pass-through: the clerk must see what the school wrote, not our normalisation.
  //
  // Indexed by **line number**, never by `S/N`. The register restarts `S/N` every page: 686 rows carry
  // only 28 distinct serials, so keying by serial silently aliased 29 different pupils onto one key
  // and leaked Returning pupils into this file. `parseRegister` numbers rows by physical line, which
  // is unique across the whole export.
  const sourceRecords = parseRawRecords(text);
  const rawByLine = new Map<number, Record<string, string>>();
  sourceRecords.forEach((record, index) => {
    // +2: one for the header row, one because `parseRegister` counts from 1.
    rawByLine.set(index + 2, record);
  });

  const newest = parsed.rows.filter((row) => row.status === "new");
  const tally: Record<string, number> = {};
  const lines: string[] = [csvRow([...SOURCE_COLUMNS, ...EXTRA_COLUMNS])];

  for (const row of newest) {
    const record = rawByLine.get(row.line) ?? {};
    const email = (row.guardianEmail ?? "").toLowerCase().trim();
    const siblings = email === "" ? [] : (byEmail.get(email) ?? []);
    const sameName = byName.get(nameKey(row.fullName)) ?? [];

    let conflict = "";
    if (sameName.length > 0) {
      conflict = "existing-pupil";
    }

    let parentMatch: string;
    if (siblings.length === 0) parentMatch = "none";
    else if (siblings.length === 1) parentMatch = "sibling";
    else parentMatch = "sibling-ambiguous";

    tally[conflict === "" ? parentMatch : conflict] =
      (tally[conflict === "" ? parentMatch : conflict] ?? 0) + 1;

    lines.push(
      csvRow([
        ...SOURCE_COLUMNS.map((column) => record[column] ?? ""),
        parentMatch,
        // Only name a sibling when it is unambiguous. With several, listing them all is what the
        // clerk needs, and `sibling_admission_no` stays blank so nothing silently picks one.
        siblings.length === 1 ? (siblings[0].admissionNo ?? "") : "",
        siblings.map((s) => s.fullName ?? "").filter(Boolean).join(" | "),
        conflict,
      ])
    );
  }

  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  writeFileSync(resolve(outPath), `${lines.join("\n")}\n`, "utf8");

  const total = newest.length;
  const blocked = tally["existing-pupil"] ?? 0;

  console.log(`register rows          ${parsed.rows.length}`);
  console.log(`marked New             ${total}`);
  console.log(`written to             ${outPath}\n`);
  console.log("parent linkage:");
  for (const key of ["none", "sibling", "sibling-ambiguous", "existing-pupil"]) {
    const count = tally[key] ?? 0;
    if (count > 0) console.log(`  ${key.padEnd(20)} ${String(count).padStart(3)}`);
  }
  console.log(`\nadmittable now        ${total - blocked}`);
  if (blocked > 0) {
    console.log(`blocked (already in DB) ${blocked} — confirm before admitting`);
  }

  await pool.end();
}

/**
 * Re-reads the register as raw objects for pass-through output.
 *
 * `parseRegister` normalises aggressively, which is right for matching and wrong for the sheet: the
 * admission clerk must see exactly the spelling the school wrote, including the raw date format.
 * A small RFC 4180 reader is used rather than `csv-parse` so the script carries no extra dependency
 * and cannot disagree with the parser about column order.
 */
function parseRawRecords(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, "");

  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i];
    if (inQuotes) {
      if (char === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n") {
      record.push(field);
      rows.push(record);
      record = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    rows.push(record);
  }

  if (rows.length === 0) return [];
  const header = rows[0].map((cell) => cell.trim());
  const out: Record<string, string>[] = [];
  for (const line of rows.slice(1)) {
    if (line.every((cell) => cell.trim() === "")) continue;
    const record: Record<string, string> = {};
    header.forEach((key, index) => {
      record[key] = line[index] ?? "";
    });
    out.push(record);
  }
  return out;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
