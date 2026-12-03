import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { and, eq, sql } from "drizzle-orm";
import {
  smClassSections,
  smClasses,
  smParents,
  smSections,
  smStudentCategories,
  smStudents,
  studentRecords,
  users,
} from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;

const providerFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }));

/**
 * Admission is a four-table write — `users` (parent), `sm_parents`, `users` (student),
 * `sm_students`, `student_records`.
 *
 * It used to run as bare statements on the pool, so a failure in the middle left rows behind: a
 * login nobody owns, a guardian with no child, a student with no enrollment. Registering an intake
 * of 116 learners makes that a likely event rather than a rare one.
 *
 * These tests only ever roll back. Nothing is deleted, because `DELETE FROM sm_academic_years`
 * cascades into `sm_students` and `DELETE FROM sm_classes` cascades into `student_records` — both
 * have destroyed this database before.
 */
describe("admission is transactional", () => {
  /** A real class/section pair and the two picky FKs admission needs, read from live data. */
  async function fixture(db: Awaited<ReturnType<typeof getDatabase>>) {
    const [pair] = await db
      .select({
        classId: smClassSections.classId,
        sectionId: smClassSections.sectionId,
      })
      .from(smClassSections)
      .innerJoin(smClasses, eq(smClasses.id, smClassSections.classId))
      .where(eq(smClasses.academicId, SOURCE_YEAR))
      .limit(1);
    expect(pair).toBeDefined();

    const [category] = await db
      .select({ id: smStudentCategories.id })
      .from(smStudentCategories)
      .limit(1);
    expect(category).toBeDefined();

    return { classId: pair.classId as number, sectionId: pair.sectionId as number, categoryId: category.id };
  }

  it("leaves no orphan user or parent when a later step fails", async () => {
    const db = await getDatabase();
    const repo = providerFor(db).getRepo(StudentRepository);
    const { classId, sectionId, categoryId } = await fixture(db);

    // Unique per run so the test never collides with real data across runs.
    const stamp = Date.now();
    const guardianEmail = `tx-guardian-${stamp}@example.test`;
    const studentEmail = `tx-student-${stamp}@example.test`;

    const countsBefore = {
      users: (await db.select().from(users)).length,
      parents: (await db.select().from(smParents)).length,
      students: (await db.select().from(smStudents)).length,
      records: (await db.select().from(studentRecords)).length,
    };

    /**
     * Force the failure at the very last step — after the student `users` row, the `sm_parents`
     * row and the `sm_students` row have all been inserted — by making `student_records` reject the
     * write. A non-existent class id hits the FK on that insert only.
     *
     * The whole admission must roll back, so none of the earlier inserts survive.
     */
    await expect(
      repo.createStudentIfNotExists({
        firstName: "Transactional",
        lastName: "Probe",
        email: studentEmail,
        dateOfBirth: "2015-01-01",
        classId: 999_999_999,
        sectionId,
        genderId: 1,
        studentCategoryId: categoryId,
        academicId: SOURCE_YEAR,
        schoolId: SCHOOL_ID,
        guardianRelation: "father",
        guardiansName: "Probe Guardian",
        guardiansMobile: "08000000000",
        guardiansEmail: guardianEmail,
      })
    ).rejects.toBeTruthy();

    const countsAfter = {
      users: (await db.select().from(users)).length,
      parents: (await db.select().from(smParents)).length,
      students: (await db.select().from(smStudents)).length,
      records: (await db.select().from(studentRecords)).length,
    };

    // The decisive assertion: no orphan rows survived the failure.
    expect(countsAfter).toEqual(countsBefore);

    // And specifically nothing wearing this run's emails.
    const [orphanUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, guardianEmail))
      .limit(1);
    expect(orphanUser).toBeUndefined();

    const [orphanParent] = await db
      .select({ id: smParents.id })
      .from(smParents)
      .where(eq(smParents.guardiansEmail, guardianEmail))
      .limit(1);
    expect(orphanParent).toBeUndefined();

    const [orphanStudent] = await db
      .select({ id: smStudents.id })
      .from(smStudents)
      .where(eq(smStudents.email, studentEmail))
      .limit(1);
    expect(orphanStudent).toBeUndefined();
  }, 60_000);

  it("mints unique admission numbers for sequential admissions", async () => {
    const db = await getDatabase();
    const { classId, sectionId, categoryId } = await fixture(db);

    /**
     * Roll back, so the numbers are not burnt into the real table. Two admissions inside one
     * transaction that both succeed proves the mint is scoped and sequential; the lock itself only
     * matters across concurrent connections, which a single test cannot stage without a second
     * pool.
     */
    const result = await db
      .transaction(async (tx) => {
        const repo = providerFor(db).getRepo(StudentRepository);
        const stamp = Date.now();
        const make = (n: number) =>
          repo.createStudentIfNotExists({
            firstName: "Seq",
            lastName: `Probe${n}`,
            email: `seq-${stamp}-${n}@example.test`,
            dateOfBirth: "2015-01-01",
            classId,
            sectionId,
            genderId: 1,
            studentCategoryId: categoryId,
            academicId: SOURCE_YEAR,
            schoolId: SCHOOL_ID,
            guardianRelation: "mother",
            guardiansName: `Seq Guardian ${n}`,
            guardiansMobile: "08000000001",
            guardiansEmail: `seq-guardian-${stamp}-${n}@example.test`,
            tx: tx as never,
          });

        const first = await make(1);
        const second = await make(2);
        throw Object.assign(new Error("INTENTIONAL_ROLLBACK"), {
          first: first.admissionNo,
          second: second.admissionNo,
        });
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === "INTENTIONAL_ROLLBACK") {
          return error as Error & { first: number; second: number };
        }
        throw error;
      });

    expect(typeof result.first).toBe("number");
    expect(typeof result.second).toBe("number");
    // Distinct, and the second is exactly one more than the first.
    expect(result.second).toBeGreaterThan(result.first);
    expect(result.second - result.first).toBe(1);
  }, 60_000);

  it("never reuses an admission number already held in the school", async () => {
    const db = await getDatabase();
    const { classId, sectionId, categoryId } = await fixture(db);

    const [max] = await db
      .select({ value: sql<number>`MAX(${smStudents.admissionNo})` })
      .from(smStudents)
      .where(eq(smStudents.schoolId, SCHOOL_ID));
    const highest = Number(max?.value ?? 0);
    expect(highest).toBeGreaterThan(0);

    const result = await db
      .transaction(async (tx) => {
        const repo = providerFor(db).getRepo(StudentRepository);
        const stamp = Date.now();
        const created = await repo.createStudentIfNotExists({
          firstName: "Max",
          lastName: "Probe",
          email: `max-${stamp}@example.test`,
          dateOfBirth: "2015-01-01",
          classId,
          sectionId,
          genderId: 1,
          studentCategoryId: categoryId,
          academicId: SOURCE_YEAR,
          schoolId: SCHOOL_ID,
          guardianRelation: "other",
          guardiansName: "Max Guardian",
          guardiansMobile: "08000000002",
          guardiansEmail: `max-guardian-${stamp}@example.test`,
          tx: tx as never,
        });
        throw Object.assign(new Error("INTENTIONAL_ROLLBACK"), { minted: created.admissionNo });
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === "INTENTIONAL_ROLLBACK") {
          return error as Error & { minted: number };
        }
        throw error;
      });

    expect(result.minted).toBe(highest + 1);
  }, 60_000);
});
