#!/usr/bin/env node
/**
 * Reset the database to a usable test state. **Non-destructive by default.**
 *
 *   node scripts/db/dbreset.mjs            # activate the newest year, reset counters
 *   node scripts/db/dbreset.mjs --dry-run  # print the plan, write nothing
 *
 * Deleting a year is opt-in, named, and confirmed:
 *
 *   node scripts/db/dbreset.mjs --delete-year 5 --yes
 *
 * ## Why the default deletes nothing
 *
 * An earlier version of this script wiped "every year except the oldest". On dev that would have
 * deleted 2025/2026 — 681 enrollments, 12,868 saved marksheets, 653 currently-active pupils. It was
 * the wrong default, and the dry run is the only reason it was caught.
 *
 * The state a test loop actually needs is: **one active year, sane ids**. That is what the default
 * does. Removing a year is a different, rarer intent and is gated accordingly.
 *
 * ## Why the active year must exist at all
 *
 * The New year wizard clones *from* the active year — `runNewYearAction` resolves it and refuses with
 * "No active academic year to roll over" when there is none. So an active year is a genuine
 * precondition, not an accident of the header's gate. This script exists to restore it after a test
 * run leaves every year deactivated.
 */
import { createConnection } from "mysql2/promise";
import { loadEnv, resolveTarget, colour, confirm } from "./lib.mjs";

const { ok, bad, warn, dim, bold } = colour;

/** Deleted children-first. The year row is handled last. */
const CHILD_TABLES = [
  "sm_exam_setups",
  "sm_exams",
  "sm_assign_subjects",
  "chat_groups",
  "sm_class_sections",
  "sm_subjects",
  "sm_classes",
  "sm_sections",
  "sm_exam_types",
  "student_records",
];

/** Already huge from test churn; clamping to `max(id)+1` makes the next ids sane again. */
const COUNTER_TABLES = [
  "sm_academic_years",
  "sm_students",
  "student_records",
  "sm_assign_subjects",
  "sm_classes",
  "sm_sections",
  "sm_subjects",
];

async function resetCounters(connection, dryRun) {
  for (const table of COUNTER_TABLES) {
    try {
      if (dryRun) {
        const [meta] = await connection.query(
          "SELECT AUTO_INCREMENT ai FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
          [table]
        );
        const [max] = await connection.query(`SELECT MAX(id) mx FROM \`${table}\``);
        const next = Number(meta[0]?.ai ?? 0);
        const top = Number(max[0]?.mx ?? 0);
        if (next - top > 1) {
          console.log(dim(`  ${table}: next ${next} → ${top + 1}`));
        }
      } else {
        await connection.query(`ALTER TABLE \`${table}\` AUTO_INCREMENT = 1`);
      }
    } catch (error) {
      console.log(warn(`  could not reset ${table}: ${error.message}`));
    }
  }
}

/**
 * The year that should be active: the newest one.
 *
 * A school rolls forward, so the most recent year is the one in session. Picking by date range would
 * be more faithful to `findActiveAcademicYear`, but after a wipe the ranges deliberately do not
 * contain today — that is the whole point of restoring the flag.
 */
function chooseActiveYear(years) {
  return [...years].sort((a, b) => b.id - a.id)[0] ?? null;
}

async function resetActiveYear(connection, years, dryRun) {
  const current = years.filter((year) => year.active_status === 1);

  if (current.length === 1) {
    console.log(ok(`\nActive year already set: ${current[0].id} — ${current[0].title}`));
    return current[0];
  }

  const wanted = chooseActiveYear(years);
  if (!wanted) {
    console.log(warn("\nNo academic years exist. Nothing to activate."));
    return null;
  }

  if (current.length > 1) {
    console.log(
      warn(`\n${current.length} years are active (${current.map((y) => y.id).join(", ")}); ` +
        `narrowing to ${wanted.id}.`)
    );
  } else {
    console.log(bold(`\nNo active year — activating ${wanted.id} (${wanted.title})`));
  }

  if (!dryRun) {
    await connection.query("UPDATE sm_academic_years SET active_status = 0");
    await connection.query("UPDATE sm_academic_years SET active_status = 1 WHERE id = ?", [wanted.id]);

    /**
     * `sm_general_settings.academic_id` is the school-wide pointer and is `ON DELETE SET NULL`.
     * Keeping it in step with the active year avoids a settings row that names a different year than
     * the rest of the app reads.
     */
    await connection.query("UPDATE sm_general_settings SET academic_id = ?, session_id = ?", [
      wanted.id,
      wanted.id,
    ]);
  }

  return wanted;
}

async function deleteYear(connection, yearId, argv, dryRun) {
  const [rows] = await connection.query(
    "SELECT id, title, active_status FROM sm_academic_years WHERE id = ?",
    [yearId]
  );
  const year = rows[0];
  if (!year) {
    console.log(warn(`\nYear ${yearId} does not exist — nothing to delete.`));
    return;
  }

  const [pupils] = await connection.query(
    "SELECT COUNT(*) n FROM sm_students WHERE academic_id = ?",
    [yearId]
  );
  const [marks] = await connection
    .query("SELECT COUNT(*) n FROM sm_result_stores WHERE academic_id = ?", [yearId])
    .catch(() => [[{ n: "?" }]]);
  const [enrollments] = await connection.query(
    "SELECT COUNT(*) n FROM student_records WHERE academic_id = ?",
    [yearId]
  );

  console.log(bold(`\nDELETE YEAR ${year.id} — ${year.title}`));
  console.table([
    { what: "enrollments", rows: Number(enrollments[0].n) },
    { what: "saved marksheets", rows: marks[0]?.n ?? "?" },
    { what: "pupils whose home year is this", rows: Number(pupils[0].n) },
  ]);

  /**
   * The **newest** survivor becomes the fallback, not the oldest.
   *
   * A school rolls forward: after deleting the year just created, the one to go back to is the most
   * recent remaining year — 2025/2026, not 2024/2025. Picking the oldest put the school two years
   * back and made the next New year clone from the wrong source, which is how this was noticed.
   */
  const [survivors] = await connection.query(
    "SELECT id, title FROM sm_academic_years WHERE id <> ? ORDER BY id DESC LIMIT 1",
    [yearId]
  );
  const fallback = survivors[0];
  if (!fallback) {
    console.error(bad("\nNo year would survive; pupils would have nowhere to go. Refusing."));
    process.exitCode = 2;
    return;
  }
  console.log(dim(`  pupils and settings will be repointed to ${fallback.id} (${fallback.title})`));

  if (dryRun) {
    console.log(warn("\n--dry-run: nothing was written."));
    return;
  }
  if (!(await confirm(`\nPermanently delete year ${year.id}? Type yes: `, argv))) {
    console.log("Aborted.");
    process.exitCode = 1;
    return;
  }

  /**
   * Deletes run in a transaction; the counter reset does not, because `ALTER TABLE` is DDL and
   * implicitly commits in MariaDB — including it would end the transaction early and make the
   * rollback below a lie.
   */
  await connection.beginTransaction();
  try {
    await connection.query("UPDATE sm_students SET academic_id = ? WHERE academic_id = ?", [
      fallback.id,
      yearId,
    ]);
    await connection.query(
      "UPDATE sm_general_settings SET academic_id = ?, session_id = ? WHERE academic_id = ?",
      [fallback.id, fallback.id, yearId]
    );
    for (const table of CHILD_TABLES) {
      await connection.query(`DELETE FROM \`${table}\` WHERE academic_id = ?`, [yearId]);
    }
    await connection.query("DELETE FROM sm_academic_years WHERE id = ?", [yearId]);
    await connection.commit();
    console.log(ok(`\nDeleted year ${yearId}.`));
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error(bad(`\nRolled back — nothing was deleted: ${error.message}`));
    process.exitCode = 2;
    return;
  }

  // The deleted year may have been the active one; restore the survivor.
  const [remaining] = await connection.query(
    "SELECT id, title, active_status FROM sm_academic_years ORDER BY id"
  );
  if (remaining.length > 0 && remaining.every((row) => row.active_status !== 1)) {
    await connection.query("UPDATE sm_academic_years SET active_status = 1 WHERE id = ?", [
      fallback.id,
    ]);
    console.log(dim(`  active year restored to ${fallback.id} (${fallback.title})`));
  }
}

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");

  const deleteIndex = argv.indexOf("--delete-year");
  const deleteYearId = deleteIndex === -1 ? null : Number(argv[deleteIndex + 1]);
  if (deleteIndex !== -1 && (!Number.isInteger(deleteYearId) || deleteYearId <= 0)) {
    console.error(bad("--delete-year needs a numeric year id."));
    process.exit(2);
  }

  const target = resolveTarget(argv);
  console.log(dim(`database: ${target.label}`));
  const connection = await createConnection(target.dsn);

  try {
    const [years] = await connection.query(
      "SELECT id, title, active_status FROM sm_academic_years ORDER BY id"
    );

    if (years.length === 0) {
      console.log(warn("\nNo academic years. Run the New year wizard in the app first."));
      return;
    }

    console.log(bold("\nYEARS"));
    console.table(years.map((year) => ({ ...year, active: year.active_status === 1 ? "YES" : "" })));

    if (deleteYearId !== null) {
      await deleteYear(connection, deleteYearId, argv, dryRun);
      const [after] = await connection.query(
        "SELECT id, title, active_status FROM sm_academic_years ORDER BY id"
      );
      if (after.length > 0) await resetActiveYear(connection, after, dryRun);
    } else {
      const active = await resetActiveYear(connection, years, dryRun);
      if (!active) {
        process.exitCode = 1;
        return;
      }
    }

    console.log(bold("\nCOUNTERS"));
    await resetCounters(connection, dryRun);
    const [counters] = await connection.query(
      `SELECT TABLE_NAME tbl, AUTO_INCREMENT next_id FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME IN (${COUNTER_TABLES.map(() => "?").join(",")})`,
      COUNTER_TABLES
    );
    console.table(counters);

    const [activeNow] = await connection.query(
      "SELECT id, title FROM sm_academic_years WHERE active_status = 1"
    );
    const next = counters.find((row) => row.tbl === "sm_academic_years");

    console.log(
      bold("\nREADY\n") +
        `  active year: ${activeNow[0] ? `${activeNow[0].id} — ${activeNow[0].title}` : "NONE"}\n` +
        `  next year id: ${next?.next_id ?? "?"}\n` +
        dim("  New year is enabled only while an active year exists.")
    );
    if (dryRun) console.log(warn("\n--dry-run: nothing was written."));
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(bad(`error: ${error.message}`));
  process.exit(2);
});
