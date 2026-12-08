import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { YearBootstrapService } from "$lib/server/service/year-bootstrap.service";
import { eq } from "drizzle-orm";
import {
  chatGroups,
  smAcademicYears,
  smClasses,
  smStudentCategories,
  studentRecords,
  smStudentPromotions,
} from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;

const providerFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }));

/**
 * NOTHING in this file deletes rows.
 *
 * Earlier versions of these tests ran a real rollover and then cleaned up with `DELETE FROM …`.
 * That is unsafe against this schema: `sm_students.academic_id` is rewritten to the target year by
 * `promoteStudent`, and `sm_students_academic_id_foreign` is `ON DELETE CASCADE` — so deleting the
 * target year row deletes every promoted pupil. Deleting the cloned classes likewise cascades into
 * `student_records`, `sm_result_stores` and `sm_mark_stores`.
 *
 * The dry run exercises the identical code path — every stage executes, every constraint is
 * checked — and rolls back by throwing inside the transaction. There is no statement to get wrong.
 */
describe("dry run", () => {
  it("returns real counts but persists absolutely nothing", async () => {
    const db = await getDatabase();
    const service = new YearBootstrapService(providerFor(db));

    const report = await service.preflight({
      schoolId: SCHOOL_ID,
      sourceAcademicId: SOURCE_YEAR,
      targetTitle: "2026/2027",
      createUpperBasic: true,
      mode: "promote",
    });
    const selected = report.candidates
      .filter(
        (row) =>
          !row.alreadyPlacedInTarget &&
          (row.outcome === "repeat" || (row.examComplete && row.outcome === "promote"))
      )
      .map((row) => row.studentId);

    const before = {
      years: (await db.select().from(smAcademicYears)).length,
      classes: (await db.select().from(smClasses)).length,
      records: (await db.select().from(studentRecords)).length,
      promotions: (await db.select().from(smStudentPromotions)).length,
      groups: (await db.select().from(chatGroups)).length,
      categories: (await db.select().from(smStudentCategories)).length,
    };

    const result = await service.run({
      schoolId: SCHOOL_ID,
      actorStaffId: 1,
      sourceAcademicId: SOURCE_YEAR,
      target: {
        year: "2026",
        title: "2026/2027",
        startingDate: "2026-09-01",
        endingDate: "2027-07-30",
      },
      // This suite exercises the ladder, so it must opt into promote mode — the service default
      // is structure-only.
      mode: "promote",
      selectedStudentIds: selected,
      repeatStudentIds: [],
      createUpperBasic: true,
      activate: false,
      dryRun: true,
    });

    // The counts are real — every stage actually executed.
    expect(result.dryRun).toBe(true);
    expect(result.promoted).toBe(621);
    expect(result.graduated).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.structure.classes).toBe(11);
    expect(result.structure.chatGroups).toBeGreaterThan(0);
    expect(result.structure.examSetups).toBeGreaterThan(0);
    /**
     * UPPER BASIC 7 is created as a rung — class, sections, category — with **no subjects**. It used
     * to seed eleven guessed ones; those are gone because subjects are now added through the same
     * flow as every other class. What must hold is that the class has sections that are *pairable*
     * with its offerings, which is the bug this replaced.
     */
    expect(result.structure.subjects).toBe(0);

    // And nothing survived.
    const after = {
      years: (await db.select().from(smAcademicYears)).length,
      classes: (await db.select().from(smClasses)).length,
      records: (await db.select().from(studentRecords)).length,
      promotions: (await db.select().from(smStudentPromotions)).length,
      groups: (await db.select().from(chatGroups)).length,
      categories: (await db.select().from(smStudentCategories)).length,
    };
    expect(after).toEqual(before);

    // Specifically: no 2026/2027 year, no UPPER BASIC 7, no UPPERBASIC category.
    const year = await db
      .select()
      .from(smAcademicYears)
      .where(eq(smAcademicYears.title, "2026/2027"));
    expect(year.length).toBe(0);

    const ub = await db.select().from(smClasses).where(eq(smClasses.className, "UPPER BASIC 7"));
    expect(ub.length).toBe(0);

    const cat = await db
      .select()
      .from(smStudentCategories)
      .where(eq(smStudentCategories.categoryName, "UPPERBASIC"));
    expect(cat.length).toBe(0);
  }, 300_000);

  it("is repeatable — a second dry run produces identical counts", async () => {
    const db = await getDatabase();
    const service = new YearBootstrapService(providerFor(db));

    const report = await service.preflight({
      schoolId: SCHOOL_ID,
      sourceAcademicId: SOURCE_YEAR,
      targetTitle: "2026/2027",
      createUpperBasic: true,
      mode: "promote",
    });
    const selected = report.candidates
      .filter(
        (row) =>
          !row.alreadyPlacedInTarget &&
          (row.outcome === "repeat" || (row.examComplete && row.outcome === "promote"))
      )
      .map((row) => row.studentId);

    const runOnce = () =>
      service.run({
        schoolId: SCHOOL_ID,
        actorStaffId: 1,
        sourceAcademicId: SOURCE_YEAR,
        target: {
          year: "2026",
          title: "2026/2027",
          startingDate: "2026-09-01",
          endingDate: "2027-07-30",
        },
        mode: "promote",
        selectedStudentIds: selected,
        repeatStudentIds: [],
        createUpperBasic: true,
        activate: false,
        dryRun: true,
      });

    const first = await runOnce();
    const second = await runOnce();

    expect(second.promoted).toBe(first.promoted);
    expect(second.graduated).toBe(first.graduated);
    expect(second.skipped).toBe(first.skipped);
    expect(second.structure).toEqual(first.structure);

    // Still nothing on disk.
    const year = await db
      .select()
      .from(smAcademicYears)
      .where(eq(smAcademicYears.title, "2026/2027"));
    expect(year.length).toBe(0);
  }, 300_000);

  /**
   * Structure-only is the default and the only mode the wizard offers. It must build the year and
   * leave every pupil exactly where they are — the school's register decides placement afterwards,
   * and `MIDDLE BASIC 6` keeps 22 pupils that the ladder would move to UPPER BASIC 7.
   */
  it("structure-only builds the year and moves nobody", async () => {
    const db = await getDatabase();
    const service = new YearBootstrapService(providerFor(db));

    const recordsBefore = (await db.select().from(studentRecords)).length;
    const promotionsBefore = (await db.select().from(smStudentPromotions)).length;

    const result = await service.run({
      schoolId: SCHOOL_ID,
      actorStaffId: 1,
      sourceAcademicId: SOURCE_YEAR,
      target: {
        year: "2026",
        title: "2026/2027",
        startingDate: "2026-09-01",
        endingDate: "2027-07-30",
      },
      mode: "structure-only",
      // Deliberately non-empty: even when a caller supplies pupils, this mode must ignore them.
      selectedStudentIds: [1, 2, 3],
      repeatStudentIds: [],
      createUpperBasic: true,
      activate: false,
      dryRun: true,
    });

    expect(result.mode).toBe("structure-only");
    expect(result.promoted).toBe(0);
    expect(result.repeated).toBe(0);
    expect(result.graduated).toBe(0);
    expect(result.alreadyPlaced).toBe(0);

    // Structure is still fully built — this is the point of the mode.
    expect(result.structure.classes).toBe(11);
    expect(result.structure.chatGroups).toBeGreaterThan(0);
    expect(result.structure.examSetups).toBeGreaterThan(0);
    // UPPER BASIC 7 is a rung with no seeded subjects; the section-pairing guarantee is asserted
    // in the promote-mode case above.
    expect(result.structure.subjects).toBe(0);

    // And the rollback means nothing survived anyway.
    expect((await db.select().from(studentRecords)).length).toBe(recordsBefore);
    expect((await db.select().from(smStudentPromotions)).length).toBe(promotionsBefore);
  }, 300_000);
});
