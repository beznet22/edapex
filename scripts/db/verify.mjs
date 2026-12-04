#!/usr/bin/env node
/**
 * Verify — read-only. Answers "what state is this database in?"
 *
 * Never writes. Safe to run against any environment, including production.
 *
 *   node scripts/db/verify.mjs                 # uses DATABASE_URL
 *   node scripts/db/verify.mjs --env staging   # resolves from dokploy/.env
 *
 * Exits 1 if a hard invariant is broken (duplicate default enrollments, a year whose
 * classes are missing, pupils stranded at a wiped year), 0 otherwise.
 */
import { createConnection } from "mysql2/promise";
import { loadEnv, resolveTarget, colour } from "./lib.mjs";

const { ok, bad, warn, dim, bold } = colour;

export async function verify(connection) {
  const problems = [];
  const q = async (sql, params = []) => (await connection.query(sql, params))[0];

  const years = await q(
    "SELECT id, year, title, active_status, starting_date, ending_date FROM sm_academic_years ORDER BY id"
  );

  console.log(bold("\nACADEMIC YEARS"));
  if (years.length === 0) {
    console.log(warn("  none — the school has no year at all"));
  } else {
    console.table(
      years.map((row) => ({
        id: row.id,
        year: row.year,
        title: row.title,
        active: row.active_status === 1 ? "YES" : "",
        starts: row.starting_date?.toISOString?.().slice(0, 10) ?? row.starting_date,
        ends: row.ending_date?.toISOString?.().slice(0, 10) ?? row.ending_date,
      }))
    );
  }

  const structure = await q(`
    SELECT a.academic_id,
      (SELECT COUNT(*) FROM sm_classes c WHERE c.academic_id = a.academic_id) classes,
      (SELECT COUNT(*) FROM sm_class_sections cs WHERE cs.academic_id = a.academic_id) pairs,
      (SELECT COUNT(*) FROM sm_subjects s WHERE s.academic_id = a.academic_id) subjects,
      (SELECT COUNT(*) FROM sm_assign_subjects x WHERE x.academic_id = a.academic_id) assign_rows,
      (SELECT COUNT(*) FROM sm_assign_subjects x WHERE x.academic_id = a.academic_id AND x.teacher_id IS NULL) offerings,
      (SELECT COUNT(*) FROM sm_assign_subjects x WHERE x.academic_id = a.academic_id AND x.teacher_id IS NOT NULL) assigned,
      (SELECT COUNT(*) FROM student_records r WHERE r.academic_id = a.academic_id) records
    FROM (SELECT DISTINCT academic_id FROM sm_classes) a
    ORDER BY a.academic_id`);

  console.log(bold("\nSTRUCTURE PER YEAR"));
  console.table(structure);

  // A year with classes but no subject-pairs is half-built and will block promotion.
  for (const row of structure) {
    if (row.classes > 0 && row.pairs === 0) {
      problems.push(`year ${row.academic_id}: ${row.classes} classes but 0 class-section pairs`);
    }
  }

  console.log(bold("\nCOUNTERS"));
  const counterTables = [
    "sm_academic_years",
    "sm_students",
    "student_records",
    "sm_assign_subjects",
    "sm_classes",
    "sm_sections",
    "sm_subjects",
  ];
  const counters = [];
  for (const table of counterTables) {
    const [meta] = await q(
      "SELECT AUTO_INCREMENT ai FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      [table]
    );
    const [max] = await q(`SELECT MAX(id) mx FROM \`${table}\``);
    const next = Number(meta?.ai ?? 0);
    const top = Number(max?.mx ?? 0);
    counters.push({ table, next_id: next, max_id: top, gap: next - top });
  }
  console.table(counters);

  console.log(bold("\nINVARIANTS"));
  const checks = [
    {
      name: "duplicate default enrollments",
      want: 0,
      query: `SELECT COUNT(*) n FROM (
                SELECT student_id, academic_id FROM student_records
                WHERE is_default = 1 AND active_status = 1
                GROUP BY student_id, academic_id HAVING COUNT(*) > 1) x`,
    },
    {
      name: "duplicate (school, admission_no)",
      want: 0,
      query: `SELECT COUNT(*) n FROM (
                SELECT school_id, admission_no FROM sm_students
                WHERE admission_no IS NOT NULL
                GROUP BY school_id, admission_no HAVING COUNT(*) > 1) x`,
    },
    {
      name: "active years (want exactly 1 when any year exists)",
      want: null,
      query: "SELECT COUNT(*) n FROM sm_academic_years WHERE active_status = 1",
    },
    {
      name: "students pointing at a missing year",
      want: 0,
      query: `SELECT COUNT(*) n FROM sm_students s
              LEFT JOIN sm_academic_years y ON y.id = s.academic_id
              WHERE s.academic_id IS NOT NULL AND y.id IS NULL`,
    },
    {
      name: "records pointing at a missing year",
      want: 0,
      query: `SELECT COUNT(*) n FROM student_records r
              LEFT JOIN sm_academic_years y ON y.id = r.academic_id
              WHERE r.academic_id IS NOT NULL AND y.id IS NULL`,
    },
    {
      name: "records pointing at a missing class",
      want: 0,
      query: `SELECT COUNT(*) n FROM student_records r
              LEFT JOIN sm_classes c ON c.id = r.class_id
              WHERE r.class_id IS NOT NULL AND c.id IS NULL`,
    },
  ];

  for (const check of checks) {
    const [row] = await q(check.query);
    const value = Number(row?.n ?? 0);
    const expected = check.want === null ? (years.length > 0 ? 1 : 0) : check.want;
    const pass = value === expected;
    console.log(
      `  ${pass ? ok("PASS") : bad("FAIL")}  ${check.name}: ${value}` +
        (pass ? "" : dim(`  (want ${expected})`))
    );
    if (!pass) problems.push(`${check.name}: ${value}, want ${expected}`);
  }

  // The one that matters after a wipe: nobody may be stranded at a year that no longer exists.
  const [orphanPupils] = await q(`
    SELECT COUNT(*) n FROM student_records r
    LEFT JOIN sm_academic_years y ON y.id = r.academic_id
    WHERE y.id IS NULL`);
  if (Number(orphanPupils?.n ?? 0) > 0) {
    problems.push(`${orphanPupils.n} enrollment rows reference a deleted year`);
  }

  console.log(bold("\nTESTS EXPECTING A YEAR"));
  const [target] = await q(
    "SELECT id, title FROM sm_academic_years WHERE title = '2026/2027' LIMIT 1"
  );
  if (!target) {
    console.log(
      warn("  2026/2027 does not exist.") +
        dim(
          "\n  6 integration tests hardcode its id: transfer, self-assign-offerings, claim-service,\n" +
            "  roll-number-concurrency, admission, previous-picks. They will fail until it exists."
        )
    );
  } else {
    console.log(ok(`  2026/2027 exists at id ${target.id}`));
  }

  console.log("");
  if (problems.length === 0) {
    console.log(ok("OK — no invariant broken."));
  } else {
    console.log(bad(`${problems.length} problem(s):`));
    for (const problem of problems) console.log(bad(`  - ${problem}`));
  }
  return problems;
}

// Run directly, or import for reuse.
if (import.meta.url === `file://${process.argv[1]}`) {
  loadEnv();
  const target = resolveTarget(process.argv.slice(2));
  console.log(dim(`target: ${target.label}`));
  const connection = await createConnection(target.dsn);
  try {
    const problems = await verify(connection);
    await connection.end();
    process.exit(problems.length > 0 ? 1 : 0);
  } catch (error) {
    await connection.end().catch(() => {});
    console.error(bad(`error: ${error.message}`));
    process.exit(2);
  }
}
