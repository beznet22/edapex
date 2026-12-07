/**
 * Demoting a claimed pupil, through the action the roster calls.
 *
 * The `ClaimService.release` internals are covered by `claim-service.test.ts`. What is new here is
 * the wrapper: it resolves the **active** year itself, enforces that the pupil is on a roster the
 * caller teaches, maps `release`'s reason codes onto statuses, and logs the move.
 *
 * **Why this is not wrapped in a transaction.** The action resolves its own provider through
 * `requireStaff`, on its own connection — a claim opened inside a test transaction is invisible to
 * it, so a transactional harness tests nothing and fails puzzlingly. Instead each test claims, acts,
 * and releases in `finally`. Claim-then-demote is a round trip to the original state, so a passing
 * run leaves the database exactly as it found it.
 */
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ClaimService } from "$lib/server/promotions/claim.service";
import {
  smClasses,
  smSections,
  smSubjects,
  smMarkStores,
  studentRecords,
} from "$lib/server/db/sms-schema";
import { demoteStudentAction } from "../../src/routes/(chat)/people/people-actions";
import type { AuthUser } from "$lib/types/auth-types";

const SCHOOL_ID = 1;

/** A signed-in administrator: staff and a manager, so roster scope passes for any class. */
const ADMIN: AuthUser = {
  id: 1,
  staffId: 1,
  schoolId: SCHOOL_ID,
  activeStatus: 1,
  isAdministrator: true,
  role: "admin",
};

const form = (entries: Record<string, string>): FormData => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
};

const serviceFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ClaimService(
    new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }))
  );

/**
 * Claim one pupil for the duration of `body`, then undo it.
 *
 * Year ids are read live rather than pinned: the dev database is reset between sessions, and
 * hard-coded ids go stale the moment it is.
 */
async function withClaimedPupil(
  body: (args: { studentId: number; targetYear: number }) => Promise<void>
): Promise<void> {
  const db = await getDatabase();
  const service = serviceFor(db);
  const years = await service.listAcademicYears(SCHOOL_ID);

  const active = years.find((year) => year.isActive === true);
  if (!active) throw new Error("Test needs an active academic year on dev");

  const source = years.filter((year) => year.id < active.id).sort((a, b) => b.id - a.id)[0];
  if (!source) throw new Error("Test needs a year before the active one");

  const pool = await service.listPool({
    schoolId: SCHOOL_ID,
    targetAcademicId: active.id,
    sourceAcademicId: source.id,
    pageSize: 1,
  });
  const pupil = pool.rows[0];
  if (!pupil) throw new Error("Test needs a claimable pupil");

  const [cls] = await db
    .select({ id: smClasses.id })
    .from(smClasses)
    .where(eq(smClasses.academicId, active.id))
    .limit(1);
  const [sec] = await db
    .select({ id: smSections.id })
    .from(smSections)
    .where(eq(smSections.schoolId, SCHOOL_ID))
    .limit(1);

  await service.claim({
    studentId: pupil.studentId,
    classId: cls.id,
    sectionId: sec.id,
    targetAcademicId: active.id,
    sourceAcademicId: source.id,
  });

  try {
    await body({ studentId: pupil.studentId, targetYear: active.id });
  } finally {
    // Idempotent: when the test already demoted, this reports nothing to undo and changes nothing.
    await service.release({ studentId: pupil.studentId, targetAcademicId: active.id });
  }
}

describe("demoteStudentAction", () => {
  it("refuses a caller who is not staff", async () => {
    const result = await demoteStudentAction(null, form({ studentId: "1" }));
    expect(result).toMatchObject({ ok: false, status: 403 });
  });

  it("rejects a missing student id before touching the database", async () => {
    const result = await demoteStudentAction(ADMIN, form({}));
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it("returns a claimed pupil to the pool", async () => {
    const db = await getDatabase();

    const liveInTarget = async (studentId: number, targetYear: number): Promise<number> =>
      (
        await db
          .select({ id: studentRecords.id })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, studentId),
              eq(studentRecords.academicId, targetYear),
              eq(studentRecords.isDefault, 1)
            )
          )
          .limit(1)
      ).length;

    await withClaimedPupil(async ({ studentId, targetYear }) => {
      expect(await liveInTarget(studentId, targetYear)).toBe(1);

      const result = await demoteStudentAction(ADMIN, form({ studentId: String(studentId) }));
      expect(result).toEqual({ ok: true });

      // The target-year record is gone, which is what puts them back in the pool.
      expect(await liveInTarget(studentId, targetYear)).toBe(0);
    });
  });

  it("reports a conflict when there is nothing left to undo", async () => {
    await withClaimedPupil(async ({ studentId }) => {
      const first = await demoteStudentAction(ADMIN, form({ studentId: String(studentId) }));
      expect(first).toEqual({ ok: true });

      // Second click: no live claim remains, so this must report it rather than silently pass.
      const second = await demoteStudentAction(ADMIN, form({ studentId: String(studentId) }));
      expect(second).toMatchObject({ ok: false, status: 409 });
    });
  });

  it("refuses a pupil who is not on the caller's roster", async () => {
    /**
     * A plain teacher with no assignments. The pupil *is* claimed, so the "not enrolled" path cannot
     * produce this result — only the roster check can.
     */
    const unassigned: AuthUser = {
      id: 2,
      staffId: 999_999,
      schoolId: SCHOOL_ID,
      activeStatus: 1,
      isAdministrator: false,
      role: "teacher",
    };

    await withClaimedPupil(async ({ studentId }) => {
      const result = await demoteStudentAction(unassigned, form({ studentId: String(studentId) }));
      expect(result).toMatchObject({ ok: false, status: 403 });
      expect(result.ok === false && result.error).toContain("not in a class you teach");
    });
  });
});

/**
 * The marks guard.
 *
 * A pupil who has been claimed but not marked can be released freely. Once work is recorded, the
 * release would strand it against an enrolment nobody can reach, so the action refuses and only an
 * administrator may force it — deleting that work deliberately.
 *
 * These insert a single synthetic mark row and remove it in `finally`; they never touch real marks.
 */
describe("demoteStudentAction — pupils with recorded work", () => {
  it("refuses a plain demote, reports the counts, and leaves the work intact", async () => {
    const db = await getDatabase();

    await withClaimedPupil(async ({ studentId, targetYear }) => {
      // A minimal synthetic mark row, enough to trip the guard.
      const [subject] = await db
        .select({ id: smSubjects.id })
        .from(smSubjects)
        .limit(1);

      await db.insert(smMarkStores).values({
        studentId,
        subjectId: subject.id,
        examTermId: null,
        examSetupId: null,
        totalMarks: 1,
        academicId: targetYear,
        schoolId: SCHOOL_ID,
        studentRollNo: 1,
        studentAddmissionNo: 1,
        isAbsent: 0,
      } as never);

      try {
        const result = await demoteStudentAction(ADMIN, form({ studentId: String(studentId) }));
        expect(result).toMatchObject({ ok: false, status: 409 });
        expect(result.ok === false && result.work?.marks).toBe(1);

        // Still enrolled: a refusal must not move the pupil.
        const [stillEnrolled] = await db
          .select({ id: studentRecords.id })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, studentId),
              eq(studentRecords.academicId, targetYear),
              eq(studentRecords.isDefault, 1)
            )
          )
          .limit(1);
        expect(stillEnrolled).toBeDefined();
      } finally {
        await db
          .delete(smMarkStores)
          .where(
            and(eq(smMarkStores.studentId, studentId), eq(smMarkStores.academicId, targetYear))
          );
      }
    });
  });

  it("allows an administrator to force it, deleting the work", async () => {
    const db = await getDatabase();

    await withClaimedPupil(async ({ studentId, targetYear }) => {
      const [subject] = await db.select({ id: smSubjects.id }).from(smSubjects).limit(1);

      await db.insert(smMarkStores).values({
        studentId,
        subjectId: subject.id,
        examTermId: null,
        examSetupId: null,
        totalMarks: 1,
        academicId: targetYear,
        schoolId: SCHOOL_ID,
        studentRollNo: 1,
        studentAddmissionNo: 1,
        isAbsent: 0,
      } as never);

      const result = await demoteStudentAction(
        ADMIN,
        form({ studentId: String(studentId), force: "true" })
      );
      expect(result).toEqual({ ok: true });

      // The synthetic mark is gone — deleted, not stranded.
      const [remaining] = await db
        .select({ id: smMarkStores.id })
        .from(smMarkStores)
        .where(
          and(eq(smMarkStores.studentId, studentId), eq(smMarkStores.academicId, targetYear))
        )
        .limit(1);
      expect(remaining).toBeUndefined();
    });
  });

  it("refuses a force from a non-administrator", async () => {
    const teacher: AuthUser = {
      id: 3,
      staffId: 1,
      schoolId: SCHOOL_ID,
      activeStatus: 1,
      isAdministrator: false,
      role: "teacher",
    };

    const db = await getDatabase();
    await withClaimedPupil(async ({ studentId, targetYear }) => {
      const [subject] = await db.select({ id: smSubjects.id }).from(smSubjects).limit(1);
      await db.insert(smMarkStores).values({
        studentId,
        subjectId: subject.id,
        examTermId: null,
        examSetupId: null,
        totalMarks: 1,
        academicId: targetYear,
        schoolId: SCHOOL_ID,
        studentRollNo: 1,
        studentAddmissionNo: 1,
        isAbsent: 0,
      } as never);

      try {
        const result = await demoteStudentAction(
          teacher,
          form({ studentId: String(studentId), force: "true" })
        );
        // Either the roster check or the admin check refuses it; both are 403 and neither moves a
        // pupil who has marks.
        expect(result).toMatchObject({ ok: false, status: 403 });
      } finally {
        await db
          .delete(smMarkStores)
          .where(
            and(eq(smMarkStores.studentId, studentId), eq(smMarkStores.academicId, targetYear))
          );
      }
    });
  });
});
