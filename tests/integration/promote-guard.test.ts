import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import {
  PromotionSourceRecordMissingError,
  StudentRepository,
} from "$lib/server/repository/student.repo";
import { and, eq } from "drizzle-orm";
import { studentRecords, smStudentPromotions } from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

const providerFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }));

describe("promoteStudent — missing source record guard", () => {
  it("refuses instead of creating a second is_default row", async () => {
    const db = await getDatabase();

    // A pupil who genuinely exists but has no current record in this year.
    const [orphan] = await db
      .select({ studentId: studentRecords.studentId })
      .from(studentRecords)
      .where(
        and(eq(studentRecords.academicId, SOURCE_YEAR), eq(studentRecords.isDefault, 0))
      )
      .limit(1);
    expect(orphan).toBeDefined();

    const before = {
      records: await db.select().from(studentRecords),
      promotions: await db.select().from(smStudentPromotions),
    };

    await expect(
      db.transaction(async (tx) => {
        const studentRepo = providerFor(db).getRepo(StudentRepository);
        await studentRepo.promoteStudent({
          studentId: orphan.studentId as number,
          classId: 17,
          sectionId: 5,
          sessionId: SOURCE_YEAR,
          fromAcademicId: SOURCE_YEAR,
          tx: tx as never,
        });
        throw new Error("the guard should have thrown before this");
      })
    ).rejects.toBeInstanceOf(PromotionSourceRecordMissingError);

    // The error is actionable, not a generic DbInternalError.
    try {
      await db.transaction(async (tx) => {
        const studentRepo = providerFor(db).getRepo(StudentRepository);
        await studentRepo.promoteStudent({
          studentId: orphan.studentId as number,
          classId: 17,
          sectionId: 5,
          sessionId: SOURCE_YEAR,
          fromAcademicId: SOURCE_YEAR,
          tx: tx as never,
        });
      });
    } catch (error) {
      expect(error).toBeInstanceOf(PromotionSourceRecordMissingError);
      const typed = error as PromotionSourceRecordMissingError;
      expect(typed.studentId).toBe(orphan.studentId);
      expect(typed.academicId).toBe(SOURCE_YEAR);
      // Names the pupil and the year so a human can act on it.
      expect(typed.message).toContain(String(orphan.studentId));
      expect(typed.message).toContain(String(SOURCE_YEAR));
    }

    const after = {
      records: await db.select().from(studentRecords),
      promotions: await db.select().from(smStudentPromotions),
    };
    expect(after.records.length).toBe(before.records.length);
    expect(after.promotions.length).toBe(before.promotions.length);
  }, 120_000);

  it("still promotes a pupil who does have a current record", async () => {
    const db = await getDatabase();

    const [pupil] = await db
      .select({ studentId: studentRecords.studentId })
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

    await expect(
      db.transaction(async (tx) => {
        const studentRepo = providerFor(db).getRepo(StudentRepository);
        await studentRepo.promoteStudent({
          studentId: pupil.studentId as number,
          classId: 17,
          sectionId: 5,
          sessionId: SOURCE_YEAR,
          fromAcademicId: SOURCE_YEAR,
          tx: tx as never,
        });

        // The old row was vacated and a new current row created.
        const rows = await tx
          .select({ isDefault: studentRecords.isDefault, isPromote: studentRecords.isPromote })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, pupil.studentId as number),
              eq(studentRecords.academicId, SOURCE_YEAR)
            )
          );
        expect(rows.length).toBe(2);
        expect(rows.filter((row) => row.isDefault === 1).length).toBe(1);
        expect(rows.filter((row) => row.isPromote === 1).length).toBe(1);

        throw ROLLBACK;
      })
    ).rejects.toThrow("INTENTIONAL_ROLLBACK");
  }, 120_000);
});
