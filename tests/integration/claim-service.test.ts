/**
 * The claim service against real data.
 *
 * Everything here either rolls back or asserts on reads. Nothing deletes a pupil: `sm_students` and
 * `sm_academic_years` both cascade into `student_records`, and deleting either destroys real marks.
 */
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ClaimService, AlreadyClaimedError } from "$lib/server/promotions/claim.service";
import { smClasses, smSections, studentRecords } from "$lib/server/db/sms-schema";

const SCHOOL_ID = 1;
/** 2025/2026 — where the pupils currently are. */
const SOURCE_YEAR = 4;
/** 2026/2027 — the year being enrolled into. Empty. */
const TARGET_YEAR = 68;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

const serviceFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ClaimService(
    new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }))
  );

describe("claim pool", () => {
  it("offers pupils from the source year and excludes those already enrolled", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);

    const pool = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 5,
    });

    // 647 active pupils hold a live year-4 record; 18 of those are already marked graduated, so
    // 629 are claimable. Measured on the dev database, not assumed.
    expect(pool.total).toBe(629);
    expect(pool.rows.length).toBe(5);

    // Rows identify the pupil. The origin class is usually present but not guaranteed: three pupils
    // hold a year-4 record with `class_id` NULL, so asserting every row has a class would be wrong.
    for (const row of pool.rows) {
      expect(row.studentId).toBeGreaterThan(0);
      expect(row.fullName).not.toBe("");
    }
    expect(pool.rows.some((row) => row.fromClassName !== null)).toBe(true);
  }, 60_000);

  it("drops a pupil from the pool the moment they are claimed", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);

    const before = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });
    const pupil = before.rows[0];
    expect(pupil).toBeDefined();

    const [cls] = await db
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(and(eq(smClasses.academicId, TARGET_YEAR), eq(smClasses.className, "MIDDLE BASIC 6")))
      .limit(1);
    const [sec] = await db
      .select({ id: smSections.id })
      .from(smSections)
      .where(eq(smSections.schoolId, SCHOOL_ID))
      .limit(1);
    expect(cls).toBeDefined();
    expect(sec).toBeDefined();

    const result = await db
      .transaction(async (inner) => {
        const claimed = await service.claim({
          studentId: pupil.studentId,
          classId: cls.id,
          sectionId: sec.id,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          tx: inner,
        });
        expect(claimed.ok).toBe(true);

        // Now enrolled, so gone from everyone else's pool.
        const after = await service.listPool({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          pageSize: 2000,
          tx: inner,
        });
        expect(after.total).toBe(before.total - 1);
        expect(after.rows.some((row) => row.studentId === pupil.studentId)).toBe(false);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(result).toBe("rolled-back");

    // And the rollback really restored the pool.
    const restored = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });
    expect(restored.total).toBe(before.total);
  }, 120_000);

  it("refuses a second claim of the same pupil", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);

    const pool = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });
    const pupil = pool.rows[0];

    const [cls] = await db
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(and(eq(smClasses.academicId, TARGET_YEAR), eq(smClasses.className, "MIDDLE BASIC 6")))
      .limit(1);
    const [sec] = await db
      .select({ id: smSections.id })
      .from(smSections)
      .where(eq(smSections.schoolId, SCHOOL_ID))
      .limit(1);

    const outcome = await db
      .transaction(async (inner) => {
        await service.claim({
          studentId: pupil.studentId,
          classId: cls.id,
          sectionId: sec.id,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          tx: inner,
        });

        // Second claim in the same transaction: the pre-check catches it.
        await expect(
          service.claim({
            studentId: pupil.studentId,
            classId: cls.id,
            sectionId: sec.id,
            targetAcademicId: TARGET_YEAR,
            sourceAcademicId: SOURCE_YEAR,
            tx: inner,
          })
        ).rejects.toThrow(AlreadyClaimedError);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 120_000);
});

describe("release", () => {
  it("restores the pupil to their source class and puts them back in the pool", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);

    const pool = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });
    const pupil = pool.rows[0];

    const [cls] = await db
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(and(eq(smClasses.academicId, TARGET_YEAR), eq(smClasses.className, "MIDDLE BASIC 6")))
      .limit(1);
    const [sec] = await db
      .select({ id: smSections.id })
      .from(smSections)
      .where(eq(smSections.schoolId, SCHOOL_ID))
      .limit(1);

    const result = await db
      .transaction(async (inner) => {
        await service.claim({
          studentId: pupil.studentId,
          classId: cls.id,
          sectionId: sec.id,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          tx: inner,
        });

        const released = await service.release({
          studentId: pupil.studentId,
          targetAcademicId: TARGET_YEAR,
          tx: inner,
        });
        expect(released).toEqual({ ok: true });

        // The target-year record is gone again…
        const [targetRecord] = await db
          .select({ id: studentRecords.id })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, pupil.studentId),
              eq(studentRecords.academicId, TARGET_YEAR),
              eq(studentRecords.isDefault, 1)
            )
          )
          .limit(1);
        expect(targetRecord).toBeUndefined();

        // …and the source record is live again.
        const [sourceRecord] = await db
          .select({ id: studentRecords.id, isDefault: studentRecords.isDefault })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, pupil.studentId),
              eq(studentRecords.academicId, SOURCE_YEAR)
            )
          )
          .limit(1);
        expect(sourceRecord?.isDefault).toBe(1);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(result).toBe("rolled-back");
  }, 120_000);
});

describe("graduation", () => {
  it("un-graduating a terminal class puts its pupils back in the pool", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);

    const [mb6] = await db
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(and(eq(smClasses.academicId, SOURCE_YEAR), eq(smClasses.className, "MIDDLE BASIC 6")))
      .limit(1);
    expect(mb6).toBeDefined();

    // MONTH ORDER MATTERS: MIDDLE BASIC 6 is **already** graduated on this database, so calling
    // `graduateTerminalClass` again correctly reports 0 affected rows. To prove the pool respects the
    // flag, clear it first and check the 18 pupils reappear, then confirm graduating them removes them.
    const before = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });

    const result = await db
      .transaction(async (inner) => {
        await inner
          .update(studentRecords)
          .set({ isGraduate: 0 })
          .where(
            and(
              eq(studentRecords.academicId, SOURCE_YEAR),
              eq(studentRecords.classId, mb6.id),
              eq(studentRecords.isDefault, 1)
            )
          );

        const reopened = await service.listPool({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          pageSize: 1,
          tx: inner,
        });
        // The 18 MB6 pupils are visible again.
        expect(reopened.total).toBe(before.total + 18);

        // And graduating them removes exactly those 18.
        const { graduated } = await service.graduateTerminalClass({
          schoolId: SCHOOL_ID,
          academicId: SOURCE_YEAR,
          classId: mb6.id,
          // Must join this transaction: a second connection cannot update rows this one holds.
          tx: inner,
        });
        expect(graduated).toBe(18);

        const after = await service.listPool({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          pageSize: 1,
          tx: inner,
        });
        expect(after.total).toBe(before.total);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(result).toBe("rolled-back");
  }, 120_000);
});
