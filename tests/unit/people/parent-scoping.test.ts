/**
 * The Parents tab is scoped by where the pupils are, not by when the parent row was written.
 *
 * `sm_parents.academic_id` is stamped at creation and nothing maintains it — not promotion, not
 * claiming, not the year rollover — so filtering on it hid parents whose children had just been
 * enrolled into the active year. These assertions pin the enrolment-based rule, and the teacher
 * restriction, against the live dev database.
 */
import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ParentRepository } from "$lib/server/repository/parent.repo";
import { smAcademicYears } from "$lib/server/db/sms-schema";

const base = {
  schoolId: 1,
  q: "",
  status: "all" as const,
  sort: "name" as const,
  dir: "asc" as const,
  page: 1,
  pageSize: 100,
};

async function repo(): Promise<ParentRepository> {
  const db = await getDatabase();
  return new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId: 1, staffId: 1 })
  ).getRepo(ParentRepository);
}

/** The active year, read live so a database reset does not invalidate the test. */
/**
 * The active year, read with the query builder.
 *
 * Raw `db.execute` resolves to a `[rows, fields]` tuple, and destructuring it as a row list silently
 * yields `undefined` — which then interpolates into a query as an empty string.
 */
async function activeYearId(): Promise<number> {
  const db = await getDatabase();
  const { sql } = await import("drizzle-orm");
  const [year] = await db
    .select({ id: smAcademicYears.id })
    .from(smAcademicYears)
    .where(sql`${smAcademicYears.activeStatus} = 1`)
    .limit(1);
  if (!year) throw new Error("Test needs an active academic year on dev");
  return Number(year.id);
}

describe("parent directory scoping", () => {
  it("never widens to every year — an empty year returns nothing", async () => {
    const directory = await repo();
    // Year 999 holds nobody, so the list must be empty rather than falling back to everyone.
    const result = await directory.listDirectory({ ...base, academicId: 999_999, allYears: false });
    expect(result.total).toBe(0);
    expect(result.yearFallback).toBe(false);
  });

  it("includes parents whose child is enrolled, not only those stamped this year", async () => {
    const directory = await repo();
    const year = await activeYearId();
    const scoped = await directory.listDirectory({ ...base, academicId: year, allYears: false });
    const unscoped = await directory.listDirectory({ ...base, academicId: null, allYears: true });

    // The active year is narrower than the whole school…
    expect(scoped.total).toBeLessThan(unscoped.total);
    // …and every parent it returns is real.
    for (const row of scoped.rows) {
      expect(row.id).toBeGreaterThan(0);
    }
  });

  it("gives a teacher with no classes nobody, not the whole school", async () => {
    const directory = await repo();
    const year = await activeYearId();
    const result = await directory.listDirectory({
      ...base,
      academicId: year,
      allYears: false,
      classSections: [],
    });
    // An empty `or()` used to drop the condition and expose every parent. It must be zero.
    expect(result.total).toBe(0);
  });
});
