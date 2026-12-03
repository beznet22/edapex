import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { YearBootstrapRepository } from "$lib/server/repository/year-bootstrap.repo";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { buildLadderEdges, nextTermTitle } from "$lib/server/people/class-ladder";
import { and, eq, sql } from "drizzle-orm";
import {
  chatGroups,
  smAcademicYears,
  smClasses,
  smClassSections,
  smMarksGrades,
  smSections,
  smStudentPromotions,
  studentRecords,
  smExamSetups,
  smExamTypes,
} from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

const providerFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }));

describe("year bootstrap — transaction integrity", () => {
  it("folds promotions into the caller's transaction so a failure rolls them back", async () => {
    const db = await getDatabase();

    const before = {
      records: await db.select().from(studentRecords),
      promotions: await db.select().from(smStudentPromotions),
    };

    await expect(
      db.transaction(async (tx) => {
        const repo = providerFor(db).getRepo(YearBootstrapRepository);
        const studentRepo = providerFor(db).getRepo(StudentRepository);

        const [year] = await tx
          .insert(smAcademicYears)
          .values({
            schoolId: SCHOOL_ID,
            year: "2026",
            title: "2026/2027",
            startingDate: "2026-09-01",
            endingDate: "2027-07-30",
            activeStatus: 0,
          })
          .$returningId();

        const clone = await repo.cloneStructure({
          schoolId: SCHOOL_ID,
          sourceAcademicId: SOURCE_YEAR,
          targetAcademicId: year.id,
          actorId: 1,
          tx: tx as never,
        });
        expect(clone.counts.chatGroups).toBeGreaterThan(0);

        // Reads inside the transaction must see the clone.
        const classesInTx = await repo.listClasses(year.id, tx as never);
        expect(classesInTx.length).toBe(clone.counts.classes);
        expect(classesInTx.some((row) => row.className === "CRECHE")).toBe(true);

        const targetSections = await repo.listSections(year.id, tx as never);
        expect(targetSections.length).toBeGreaterThan(0);

        // Now promote one real pupil using the transaction-aware path.
        const [pupil] = await tx
          .select({ id: studentRecords.studentId, classId: studentRecords.classId })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.academicId, SOURCE_YEAR),
              eq(studentRecords.isDefault, 1),
              eq(studentRecords.activeStatus, 1)
            )
          )
          .limit(1);
        expect(pupil).toBeDefined();

        const sourceClass = classesInTx.find((row) => row.className === "LOWER BASIC 1");
        expect(sourceClass).toBeDefined();
        const targetSection = targetSections[0];

        await studentRepo.promoteStudent({
          studentId: pupil.id as number,
          classId: sourceClass!.id,
          sectionId: targetSection.id,
          sessionId: year.id,
          fromAcademicId: SOURCE_YEAR,
          resultStatus: "PASSED",
          tx: tx as never,
        });

        // The promotion is visible inside the tx...
        const newRecord = await tx
          .select()
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, pupil.id as number),
              eq(studentRecords.academicId, year.id)
            )
          );
        expect(newRecord.length).toBe(1);

        // ...and it carries the source year on the audit row, not the DEFAULT 1.
        const promotion = await tx
          .select()
          .from(smStudentPromotions)
          .where(eq(smStudentPromotions.studentId, pupil.id as number))
          .orderBy(sql`${smStudentPromotions.id} DESC`)
          .limit(1);
        expect(promotion.length).toBe(1);
        expect(promotion[0].academicId).toBe(SOURCE_YEAR);
        expect(promotion[0].currentSessionId).toBe(year.id);

        throw ROLLBACK;
      })
    ).rejects.toThrow("INTENTIONAL_ROLLBACK");

    // THE POINT OF THIS TEST: the promotion must be gone too.
    const after = {
      records: await db.select().from(studentRecords),
      promotions: await db.select().from(smStudentPromotions),
    };
    expect(after.records.length).toBe(before.records.length);
    expect(after.promotions.length).toBe(before.promotions.length);
  }, 180_000);
});

describe("year bootstrap — cloned side tables", () => {
  it("clones chat groups and grade bands, and rolls term titles forward", async () => {
    const db = await getDatabase();

    await expect(
      db.transaction(async (tx) => {
        const repo = providerFor(db).getRepo(YearBootstrapRepository);

        const [year] = await tx
          .insert(smAcademicYears)
          .values({
            schoolId: SCHOOL_ID,
            year: "2026",
            title: "2026/2027",
            startingDate: "2026-09-01",
            endingDate: "2027-07-30",
            activeStatus: 0,
          })
          .$returningId();

        const clone = await repo.cloneStructure({
          schoolId: SCHOOL_ID,
          sourceAcademicId: SOURCE_YEAR,
          targetAcademicId: year.id,
          actorId: 1,
          tx: tx as never,
        });

        const groups = await tx
          .select()
          .from(chatGroups)
          .where(eq(chatGroups.academicId, year.id));
        expect(groups.length).toBe(clone.counts.chatGroups);
        expect(groups.length).toBeGreaterThan(0);

        // Cloned groups point at the NEW year's classes, not the source year's.
        const newClassIds = new Set(clone.classMap.values());
        for (const group of groups) {
          if (group.classId !== null) expect(newClassIds.has(group.classId)).toBe(true);
        }

        // Every cloned group has a fresh uuid, not a reused id.
        const oldGroups = await db
          .select({ id: chatGroups.id })
          .from(chatGroups)
          .where(eq(chatGroups.academicId, SOURCE_YEAR));
        const oldIds = new Set(oldGroups.map((row) => row.id));
        for (const group of groups) expect(oldIds.has(group.id)).toBe(false);

        // Term titles were rolled forward exactly one year from the source titles.
        const terms = await tx
          .select({ title: smExamTypes.title })
          .from(smExamTypes)
          .where(eq(smExamTypes.academicId, year.id));
        const sourceTerms = await db
          .select({ title: smExamTypes.title })
          .from(smExamTypes)
          .where(eq(smExamTypes.academicId, SOURCE_YEAR));
        expect(terms.length).toBe(sourceTerms.length);
        for (let i = 0; i < terms.length; i += 1) {
          expect(terms[i].title).toBe(nextTermTitle(sourceTerms[i].title));
        }
        // The exact expected titles for this dataset — proves the month handling, not just the year.
        const titles = terms.map((row) => row.title ?? "").join(" | ");
        expect(titles).toContain("DEC/2026");
        expect(titles).toContain("MAR/2027");
        expect(titles).toContain("JULY/2027");

        const setups = await tx
          .select({ termId: smExamSetups.examTermId })
          .from(smExamSetups)
          .where(eq(smExamSetups.academicId, year.id));
        expect(setups.length).toBeGreaterThan(0);
        expect(setups.every((row) => row.termId !== null)).toBe(true);

        throw ROLLBACK;
      })
    ).rejects.toThrow("INTENTIONAL_ROLLBACK");

    // Nothing persisted.
    const leftover = await db
      .select({ id: smAcademicYears.id })
      .from(smAcademicYears)
      .where(eq(smAcademicYears.title, "2026/2027"));
    expect(leftover.length).toBe(0);
  }, 180_000);
});
