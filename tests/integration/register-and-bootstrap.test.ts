/**
 * The register, parsed against real data — the coverage that used to live in `promotions-flow.test.ts`
 * alongside the (now deleted) staging tables.
 *
 * Only the parts that survived matter here: the parser against the real export, and the structure-only
 * bootstrap proving it moves nobody. Neither touches the staging tables, so neither needed to go.
 *
 * Everything rolls back or runs with `dryRun`. Nothing deletes school data.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { YearBootstrapService } from "$lib/server/service/year-bootstrap.service";
import { parseRegister } from "$lib/server/promotions/register-parse";
import { eq } from "drizzle-orm";
import { smClasses } from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;
const REGISTER = "docs/people-page/assets/LLA_Learners_Register_Details.csv";

const providerFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }));

describe("register parsing — the real export", () => {
  it("resolves every row to a real class and keeps MIDDLE BASIC 6 whole", async () => {
    const db = await getDatabase();

    const rows = await db
      .select({ className: smClasses.className })
      .from(smClasses)
      .where(eq(smClasses.schoolId, SCHOOL_ID));
    const classNames = rows.map((row) => (row.className ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
    // `UPPER BASIC 7` exists only in the new year — it is the class the bootstrap adds — so the
    // source year's list alone would leave its 10 pupils unresolved.
    const withUpper = classNames.includes("UPPER BASIC 7") ? classNames : [...classNames, "UPPER BASIC 7"];

    const parsed = parseRegister(readFileSync(REGISTER, "utf8"), withUpper);

    expect(parsed.error).toBeNull();
    expect(parsed.rows).toHaveLength(686);
    expect(parsed.rows.filter((row) => row.className === "")).toHaveLength(0);

    const statuses = parsed.rows.reduce<Record<string, number>>((acc, row) => {
      acc[row.status] = (acc[row.status] ?? 0) + 1;
      return acc;
    }, {});
    expect(statuses.returning).toBe(566);
    expect(statuses.new).toBe(116);
    expect(statuses.unknown).toBe(4);

    // Only the `N/A` cells fail to parse as dates.
    const undated = parsed.rows.filter((row) => row.dateOfBirth === null);
    expect(undated.every((row) => /n\/?a/i.test(row.rawDateOfBirth))).toBe(true);

    // MIDDLE BASIC 6 carries no section letter and must not be read as section `6`.
    const mb6 = parsed.rows.filter((row) => row.className === "MIDDLE BASIC 6");
    expect(mb6).toHaveLength(22);
    expect(mb6.every((row) => row.sectionName === null)).toBe(true);

    expect(parsed.rows.filter((row) => row.className === "UPPER BASIC 7")).toHaveLength(10);
  }, 60_000);
});

describe("structure-only bootstrap", () => {
  it("builds the new year's structure and moves nobody", async () => {
    const db = await getDatabase();
    const service = new YearBootstrapService(providerFor(db));

    const result = await service.run({
      schoolId: SCHOOL_ID,
      actorStaffId: 1,
      sourceAcademicId: SOURCE_YEAR,
      target: {
        year: "2026",
        title: "2027/2028",
        startingDate: "2027-09-01",
        endingDate: "2028-07-30",
      },
      mode: "structure-only",
      selectedStudentIds: [],
      repeatStudentIds: [],
      createUpperBasic: true,
      activate: false,
      dryRun: true,
    });

    expect(result.mode).toBe("structure-only");
    expect(result.promoted).toBe(0);
    expect(result.repeated).toBe(0);
    expect(result.graduated).toBe(0);
    // The structure is still fully built — that is what the mode is for.
    expect(result.structure.classes).toBe(11);
  }, 300_000);
});
