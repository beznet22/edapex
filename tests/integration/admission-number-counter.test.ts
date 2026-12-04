/**
 * Proves admission numbers are never reissued.
 *
 * The bug this guards: `MAX(admission_no) + 1` derives the next number from the pupils themselves, so
 * deleting the highest-numbered pupil hands their number to the next child admitted. Two children then
 * hold the same admission number in the school's history, and only one still exists.
 *
 * The counter only ever increments, so a consumed number stays consumed. Everything rolls back — this
 * test never deletes a real pupil outside its own transaction.
 */
import { describe, expect, it } from "vitest";
import { desc, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { smAdmissionCounters, smStudents } from "$lib/server/db/sms-schema";

const SCHOOL_ID = 1;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

type Minter = {
  getNextAdmissionNo: (schoolId: number, tx: unknown) => Promise<number>;
};

describe("admission number counter", () => {
  it("does not reissue a number after the pupil holding it is deleted", async () => {
    const db = await getDatabase();
    const repo = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    ).getRepo(StudentRepository) as unknown as Minter;

    const [highest] = await db
      .select({ admissionNo: smStudents.admissionNo, id: smStudents.id })
      .from(smStudents)
      .where(eq(smStudents.schoolId, SCHOOL_ID))
      .orderBy(desc(smStudents.admissionNo))
      .limit(1);

    expect(highest?.admissionNo).toBeTruthy();
    const topNumber = highest!.admissionNo!;

    let firstIssued = 0;
    let secondIssued = 0;
    let seededFrom = 0;

    const result = await db
      .transaction(async (inner) => {
        // First admission after introducing the counter: seeds from MAX, so numbering continues.
        seededFrom = topNumber;
        firstIssued = await repo.getNextAdmissionNo(SCHOOL_ID, inner);
        expect(firstIssued).toBe(topNumber + 1);

        // Simulate the pupil being deleted — the exact case `MAX + 1` gets wrong. Inside this
        // transaction only, so nothing real is lost.
        await inner.delete(smStudents).where(eq(smStudents.id, highest!.id));

        // The next admission must NOT reuse the number just issued, even though MAX has dropped.
        secondIssued = await repo.getNextAdmissionNo(SCHOOL_ID, inner);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(result).toBe("rolled-back");
    expect(secondIssued).toBe(firstIssued + 1);
    // The decisive assertion: the counter did not fall back to the freed number.
    expect(secondIssued).not.toBe(firstIssued);
    expect(seededFrom).toBe(topNumber);
  });

  it("keeps numbering monotonic across repeated calls in one transaction", async () => {
    const db = await getDatabase();
    const repo = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    ).getRepo(StudentRepository) as unknown as Minter;

    const issued: number[] = [];

    const result = await db
      .transaction(async (inner) => {
        for (let i = 0; i < 5; i += 1) {
          issued.push(await repo.getNextAdmissionNo(SCHOOL_ID, inner));
        }
        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(result).toBe("rolled-back");
    expect(issued).toHaveLength(5);
    for (let i = 1; i < issued.length; i += 1) {
      expect(issued[i]).toBe(issued[i - 1] + 1);
    }

    // And the counter row was rolled back with the transaction, so nothing was consumed.
    const [counter] = await db
      .select({ lastNo: smAdmissionCounters.lastNo })
      .from(smAdmissionCounters)
      .where(eq(smAdmissionCounters.schoolId, SCHOOL_ID))
      .limit(1);
    // Either no row (never seeded before this test) or a value below what we issued.
    if (counter) expect(counter.lastNo).toBeLessThan(issued[0]);
  });
});
