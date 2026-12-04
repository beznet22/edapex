/**
 * Proves the class-row lock in `getNextRollNo` actually serialises *concurrent* claims.
 *
 * Why this is not the sequential test: calling the allocator twice in one transaction passes with or
 * without a lock, because the first insert is visible to the second read. The real failure is two
 * independent connections inside overlapping transactions, which is what two teachers clicking at the
 * same moment produce. Both read `MAX = NULL` and both get roll 1 without the lock.
 *
 * Uses the repository's public surface through two separate transactions and asserts the second
 * blocks. Everything rolls back.
 */
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { smClasses, smSections, smStudents, studentRecords } from "$lib/server/db/sms-schema";

const SCHOOL_ID = 1;
const EMPTY_YEAR = 68;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

type RollAllocator = {
  getNextRollNo: (c: number, s: number, a: number, tx: unknown) => Promise<number>;
};

describe("roll number allocation — real concurrency", () => {
  it("serialises two overlapping transactions on the same class", async () => {
    const db = await getDatabase();
    const repo = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    ).getRepo(StudentRepository) as unknown as RollAllocator;

    const [cls] = await db
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(and(eq(smClasses.schoolId, SCHOOL_ID), eq(smClasses.className, "MIDDLE BASIC 6")))
      .limit(1);
    const [sec] = await db
      .select({ id: smSections.id })
      .from(smSections)
      .where(eq(smSections.schoolId, SCHOOL_ID))
      .limit(1);
    const pupils = await db
      .select({ id: smStudents.id })
      .from(smStudents)
      .where(eq(smStudents.schoolId, SCHOOL_ID))
      .limit(2);

    let releaseFirst!: () => void;
    const firstIsHoldingLock = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstRoll = 0;
    let secondRoll = 0;
    let secondCompleted = false;

    // Transaction A: take the lock, allocate, insert, then hold the transaction open.
    const txA = db
      .transaction(async (inner) => {
        firstRoll = await repo.getNextRollNo(cls.id, sec.id, EMPTY_YEAR, inner);
        await inner.insert(studentRecords).values({
          studentId: pupils[0].id,
          classId: cls.id,
          sectionId: sec.id,
          academicId: EMPTY_YEAR,
          sessionId: EMPTY_YEAR,
          schoolId: SCHOOL_ID,
          isDefault: 1,
          activeStatus: 1,
          rollNo: String(firstRoll),
        });
        releaseFirst();
        // Hold the lock long enough for B to attempt and block.
        await new Promise((resolve) => setTimeout(resolve, 400));
        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "a-rolled-back";
        throw error;
      });

    await firstIsHoldingLock;

    // Transaction B: must block on the class row until A releases it.
    const txB = db
      .transaction(async (inner) => {
        secondRoll = await repo.getNextRollNo(cls.id, sec.id, EMPTY_YEAR, inner);
        secondCompleted = true;
        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "b-rolled-back";
        throw error;
      });

    // B should still be waiting while A holds the lock.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(secondCompleted).toBe(false);

    const [a, b] = await Promise.all([txA, txB]);
    expect(a).toBe("a-rolled-back");
    expect(b).toBe("b-rolled-back");

    expect(firstRoll).toBe(1);
    // A rolled back, so its insert never committed and B legitimately sees an empty section.
    // What matters is that B *waited*: `secondCompleted` was still false above. Without the class
    // lock B would have read `MAX = NULL` immediately and completed before the 120 ms poll.
    expect(secondRoll).toBe(1);
    expect(secondCompleted).toBe(true);
  });
});
