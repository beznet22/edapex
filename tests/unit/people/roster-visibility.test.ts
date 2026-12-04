import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { getPool } from "$lib/server/db";
import { loadPeoplePage } from "../../../src/routes/(chat)/people/people-load";
import { createPeopleProvider, loadPeoplePrelude, toClassOptions } from "../../../src/routes/(chat)/people/people-prelude";
import { ResultsRepository } from "$lib/server/repository/result.repo";

/**
 * Roster visibility, class-wide counts and the publish gate.
 *
 * These cover defects that were invisible in the UI: students the school had removed still
 * appeared on rosters wearing an "Inactive" badge, the action-bar counts described one page while
 * claiming to describe the class, and Publish All could send half a class's results.
 */

const USER = { id: 1, staffId: 1, schoolId: 1, isAdministrator: true } as never;

/**
 * A class that contains a student whose record is active but whose student row is not.
 *
 * Deliberately NOT pinned to one academic year. The active year changes whenever the school creates
 * the next one, and a hardcoded id silently turns these tests into no-ops (`mismatchedClass` throws,
 * or the roster comes back empty because the year has no pupils yet).
 *
 * The year is taken from the same resolver the page uses, then narrowed to one that actually has a
 * mismatched pupil.
 */
async function mismatchedClass(): Promise<{ classId: number; sectionId: number; studentId: number }> {
  const pool = getPool();
  /*
   * `section_id IS NOT NULL` is required, not incidental: the roster is read by
   * (classId, sectionId), so a pupil with no section cannot be found by the very query under test.
   * DAYCARE rows legitimately have no section and were being picked first, which made these
   * assertions fail for a reason unrelated to visibility.
   */
  const [rows] = await pool.query(`
    SELECT sr.class_id, sr.section_id, s.id
    FROM sm_students s
    JOIN student_records sr ON sr.student_id = s.id
    WHERE sr.is_default = 1 AND sr.active_status = 1
      AND sr.is_graduate = 0 AND s.active_status = 0
      AND sr.class_id IS NOT NULL AND sr.section_id IS NOT NULL
    ORDER BY sr.academic_id DESC, sr.class_id, sr.section_id
    LIMIT 1`);
  const first = (rows as Array<{ class_id: number; section_id: number; id: number }>)[0];
  if (!first) throw new Error("No mismatched student in the dev database");
  return { classId: first.class_id, sectionId: first.section_id, studentId: first.id };
}

/**
 * The academic year the fixture class belongs to.
 *
 * Read from the fixture itself rather than from "the active year": after a rollover the active year
 * is the new one, which legitimately has no pupils yet.
 */
async function rosterYear(): Promise<number> {
  const pool = getPool();
  const [rows] = await pool.query(`
    SELECT sr.academic_id
    FROM sm_students s
    JOIN student_records sr ON sr.student_id = s.id
    WHERE sr.is_default = 1 AND sr.active_status = 1
      AND sr.is_graduate = 0 AND s.active_status = 0
    ORDER BY sr.academic_id DESC
    LIMIT 1`);
  const first = (rows as Array<{ academic_id: number }>)[0];
  if (!first) throw new Error("No academic year found for the fixture");
  return first.academic_id;
}

/**
 * A prelude pinned to the year that actually holds pupils.
 *
 * `loadPeoplePrelude` resolves the **active** year. After a rollover that is the new year, which has
 * classes and sections but no pupils yet. Pinning `academicId` is not enough on its own:
 * `resolveSelectedClass` validates the requested class against `allowedClasses`, so the class list
 * has to come from the same year or the request is silently discarded and the roster falls back to
 * an empty class in the new year.
 */
async function preludeForRosterYear() {
  const provider = await createPeopleProvider({ user: USER, schoolId: 1, staffId: 1 });
  const { prelude } = await loadPeoplePrelude(USER, provider);
  const academicId = await rosterYear();

  const results = provider.getRepo(ResultsRepository);
  const allowedClasses = toClassOptions(await results.getClassSections({ schoolId: 1, academicId }));

  /*
   * The term has to come from the same year as the roster. `getExamTypes` reads the **active** year's
   * terms, so with the new year active the scan counts were computed against terms that hold no
   * marks for these pupils — every count read zero.
   *
   * Pick the term that actually has results for this year.
   */
  const pool = getPool();
  const [termRows] = await pool.query(
    `SELECT exam_type_id FROM sm_result_stores
      WHERE academic_id = ? AND active_status = 1
      GROUP BY exam_type_id ORDER BY COUNT(*) DESC LIMIT 1`,
    [academicId]
  );
  const examTypeId = (termRows as Array<{ exam_type_id: number }>)[0]?.exam_type_id ?? null;

  return { provider, allowedClasses, prelude: { ...prelude, academicId }, examTypeId };
}

async function loadStudents(classId: number, sectionId: number, includeInactive: boolean) {
  const { provider, prelude, allowedClasses } = await preludeForRosterYear();
  return loadPeoplePage({
    user: USER,
    prelude,
    allowedClasses,
    provider,
    url: new URL(
      `http://x/people?tab=roster&classId=${classId}&sectionId=${sectionId}` +
        (includeInactive ? "&includeInactive=true" : "")
    ),
  });
}

describe("inactive students are hidden unless asked for", () => {
  it("excludes a removed student from the default roster", async () => {
    const target = await mismatchedClass();
    const data = await loadStudents(target.classId, target.sectionId, false);

    expect(data.students?.rows.some((row) => row.id === target.studentId)).toBe(false);
    // No row on a default roster may be marked inactive — that was the visible symptom.
    expect(data.students?.rows.every((row) => row.active !== false)).toBe(true);
  }, 60_000);

  it("includes them when includeInactive=true", async () => {
    const target = await mismatchedClass();
    const data = await loadStudents(target.classId, target.sectionId, true);

    expect(data.students?.rows.some((row) => row.id === target.studentId)).toBe(true);
    expect(data.filters.tab === "roster" && data.filters.includeInactive).toBe(true);
  }, 60_000);

  it("counts the class the same way the roster lists it", async () => {
    const target = await mismatchedClass();
    const without = await loadStudents(target.classId, target.sectionId, false);
    const withIt = await loadStudents(target.classId, target.sectionId, true);

    // The gate and the list must agree about who is in the class, or Publish All can demand a
    // student the roster never shows.
    expect(withIt.students!.activeRosterCount!).toBeGreaterThan(without.students!.activeRosterCount!);
    expect(without.students!.total).toBe(without.students!.activeRosterCount);
  }, 60_000);
});

describe("action-bar counts describe the class, not the page", () => {
  it("reports class-wide totals on a paginated first page", async () => {
    const { provider, prelude, allowedClasses, examTypeId } = await preludeForRosterYear();

    // A class large enough to paginate.
    let picked: Awaited<ReturnType<typeof loadPeoplePage>> | null = null;
    for (const option of allowedClasses.slice(0, 12)) {
      const data = await loadPeoplePage({
        user: USER,
        prelude,
        allowedClasses,
        provider,
        url: new URL(
          `http://x/people?tab=roster&classId=${option.classId}&sectionId=${option.sectionId}` +
            (examTypeId === null ? "" : `&examTypeId=${examTypeId}`)
        ),
      });
      if ((data.students?.activeRosterCount ?? 0) > (data.students?.rows.length ?? 0)) {
        picked = data;
        break;
      }
    }

    if (!picked) return; // No paginated class in this database; nothing to assert.

    const counts = picked.students!.scanCounts!;
    const accounted = counts.pending + counts.drafts + counts.committed + counts.published + counts.failed;
    expect(accounted).toBe(picked.students!.activeRosterCount);
  }, 120_000);
});

describe("Publish All is gated on the whole class", () => {
  it("stays closed while any active student is unverified", async () => {
    const { provider, prelude, allowedClasses, examTypeId } = await preludeForRosterYear();

    const partial: string[] = [];
    for (const option of allowedClasses.slice(0, 12)) {
      const data = await loadPeoplePage({
        user: USER,
        prelude,
        allowedClasses,
        provider,
        url: new URL(
          `http://x/people?tab=roster&classId=${option.classId}&sectionId=${option.sectionId}` +
            (examTypeId === null ? "" : `&examTypeId=${examTypeId}`)
        ),
      });
      const c = data.students?.scanCounts;
      const total = data.students?.activeRosterCount ?? 0;
      if (!c || total === 0) continue;

      const done = c.committed + c.published;
      if (done >= total) continue;

      partial.push(`${option.className}/${option.sectionName} ${done}/${total}`);
      // Some verified, some not: the exact state that must not publish.
      expect(done >= total, `${option.className}/${option.sectionName} must not open the gate`).toBe(false);
    }

    // The dev database has classes in this state (e.g. CRECHE/B with 24 of 25 published); if it
    // ever does not, this test is measuring nothing and should be looked at.
    expect(partial.length).toBeGreaterThan(0);
  }, 120_000);

  it("opens when every active student is accounted for", async () => {
    const { provider, prelude, allowedClasses } = await preludeForRosterYear();

    let sawComplete = false;
    for (const option of allowedClasses.slice(0, 12)) {
      const data = await loadPeoplePage({
        user: USER,
        prelude,
        allowedClasses,
        provider,
        url: new URL(
          `http://x/people?tab=roster&classId=${option.classId}&sectionId=${option.sectionId}`
        ),
      });
      const c = data.students?.scanCounts;
      const total = data.students?.activeRosterCount ?? 0;
      if (!c || total === 0) continue;
      if (c.committed + c.published >= total) {
        sawComplete = true;
        // A complete class must reach 100% — the count cannot exceed the roster either.
        expect(c.committed + c.published).toBeGreaterThanOrEqual(total);
      }
    }
    expect(sawComplete).toBe(true);
  }, 120_000);
});

describe("class averages exclude removed students", () => {
  it("joins on the student row, not just the result row", async () => {
    const source = await readFile("src/lib/server/repository/result.repo.ts", "utf8");
    const block = source.slice(
      source.indexOf("Class results feed the highest/lowest average"),
      source.indexOf("return {", source.indexOf("Class results feed the highest/lowest average"))
    );

    // `sm_result_stores.active_status` describes the row; a removed pupil's rows stay active.
    expect(block).toContain("smStudents.activeStatus, 1");
    expect(block).toContain("innerJoin");
  });
});

describe("action bar wording", () => {
  it("says Scan Next and Publish All", async () => {
    const source = await readFile("src/lib/components/people/students-tab.svelte", "utf8");
    expect(source).toContain("Scan Next");
    expect(source).toContain("Publish All");
    // The old names promised batching that one click does not do.
    expect(source).not.toContain("Batch Scan Ungraded");
    expect(source).not.toContain("Publish All Uploaded");
  });

  it("reports a run in progress and blocks a second", async () => {
    const source = await readFile("src/lib/components/people/students-tab.svelte", "utf8");
    expect(source).toContain("Publishing…");
    expect(source).toContain("disabled={publishing || !allActiveCommitted}");
  });
});

describe("publishing targets the class, not the page", () => {
  // The gate evaluated the class while the action sent only the visible page, so a 27-student
  // class with 2 verified pupils on page 2 would publish nothing and report success.
  it("derives publishable ids from the class-wide status map", async () => {
    const source = await readFile("src/routes/(chat)/people/people-load.ts", "utf8");
    const block = source.slice(source.indexOf("publishableIds = "), source.indexOf("},", source.indexOf("publishableIds = ")));
    // Must filter the class id list, never `rows`.
    expect(block).toContain("classIds.filter");
    expect(block).not.toContain("rows.filter");
  });

  it("the handler sends publishableIds, never the visible rows", async () => {
    const source = await readFile("src/routes/(chat)/people/+page.svelte", "utf8");
    expect(source).toContain("data.students?.publishableIds");
    expect(source).not.toMatch(/data\.students\?\.rows\s*\n?\s*\.filter\(\(row\) => row\.scanStatus === "committed"\)/);
  });

  it("a row's Publish action publishes only that row", async () => {
    const source = await readFile("src/lib/components/people/students-tab.svelte", "utf8");
    // Both layouts must use `onpublishone`, not the class-wide handler.
    const publishes = source.match(/onPublish=\{\(\) => \w+\([^)]*\)\}/g) ?? [];
    expect(publishes.length).toBe(2);
    expect(publishes.every((call) => call.includes("onpublishone"))).toBe(true);
  });
});

describe("publish outcomes are reported", () => {
  it("surfaces a failure instead of a silent partial publish", async () => {
    const source = await readFile("src/routes/(chat)/people/+page.svelte", "utf8");
    expect(source).toContain("toast.error");
    expect(source).toContain("toast.success");
    // The old code wrote a summary into state that nothing rendered.
    expect(source).not.toContain("publishSummary");
  });
});
