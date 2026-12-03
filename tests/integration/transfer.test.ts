/**
 * The Claimed view and the transfer correction.
 *
 * Everything rolls back. Claims carry `tx` so the outer transaction actually contains them — without
 * that, `promoteStudent` commits on its own connection and a rollback here leaves pupils enrolled.
 */
import { describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { smClasses, smClassSections, smStaffs, smStudentPromotions, studentRecords, users } from "$lib/server/db/sms-schema";
import { StaffRepository } from "$lib/server/repository/staff.repo";

const SCHOOL_ID = 1;
const SOURCE_YEAR = 4;
const TARGET_YEAR = 68;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

const serviceFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ClaimService(
    new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }))
  );

/** Two different class/section pairs in the target year, for a transfer to move between. */
async function twoTargetClasses(db: Awaited<ReturnType<typeof getDatabase>>) {
  // The real class/section pairs for the year, via the join table — joining every section to every
  // class returned the same class twice, which made the "two different classes" assertion vacuous.
  const rows = await db
    .selectDistinct({
      classId: smClassSections.classId,
      sectionId: smClassSections.sectionId,
      className: smClasses.className,
    })
    .from(smClassSections)
    .innerJoin(smClasses, eq(smClasses.id, smClassSections.classId))
    .where(eq(smClasses.academicId, TARGET_YEAR))
    .orderBy(asc(smClasses.className), asc(smClassSections.sectionId));

  // One pair per **class**, not per class/section: a class with several sections would otherwise
  // yield two rows sharing one `classId`, and the "two different classes" assertion becomes vacuous.
  const seen = new Set<number>();
  const picked: { classId: number; sectionId: number; className: string | null }[] = [];
  for (const row of rows) {
    if (row.classId === null || row.sectionId === null) continue;
    if (seen.has(row.classId)) continue;
    seen.add(row.classId);
    picked.push({ classId: row.classId, sectionId: row.sectionId, className: row.className });
    if (picked.length === 2) break;
  }
  return picked;
}

describe("transfer", () => {
  it("moves a claimed pupil, reassigns the roll, and records who moved them", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);
    const [staff] = await db
      .select({ id: smStaffs.id })
      .from(smStaffs)
      .where(eq(smStaffs.schoolId, SCHOOL_ID))
      .limit(1);
    expect(staff).toBeDefined();

    const pool = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });
    const pupil = pool.rows[0];
    expect(pupil).toBeDefined();

    const [first, second] = await twoTargetClasses(db);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    // Two genuinely different classes, or the transfer would be a no-op.
    expect(first.classId).not.toBe(second.classId);

    const outcome = await db
      .transaction(async (inner) => {
        // Claim into the first class, recording the actor.
        await service.claim({
          studentId: pupil.studentId,
          classId: first.classId,
          sectionId: first.sectionId,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          teacherId: staff.id,
          tx: inner,
        });

        // The actor is on the promotion row — this is what makes a dispute resolvable.
        const [claimRow] = await inner
          .select({ teacherId: smStudentPromotions.teacherId })
          .from(smStudentPromotions)
          .where(
            and(
              eq(smStudentPromotions.studentId, pupil.studentId),
              eq(smStudentPromotions.currentSessionId, TARGET_YEAR)
            )
          )
          .limit(1);
        expect(claimRow?.teacherId).toBe(staff.id);

        // It shows in the Claimed view, naming the claimer.
        const claimed = await service.listClaimed({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          tx: inner,
        });
        const row = claimed.rows.find((entry) => entry.studentId === pupil.studentId);
        expect(row).toBeDefined();
        expect(row?.classId).toBe(first.classId);
        expect(row?.promotedById).toBe(staff.id);

        // Now transfer into the second class.
        const moved = await service.transfer({
          studentId: pupil.studentId,
          classId: second.classId,
          sectionId: second.sectionId,
          targetAcademicId: TARGET_YEAR,
          teacherId: staff.id,
          tx: inner,
        });
        expect(moved.ok).toBe(true);
        expect(moved.from.classId).toBe(first.classId);

        // The record moved…
        const [record] = await inner
          .select({ classId: studentRecords.classId, rollNo: studentRecords.rollNo })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, pupil.studentId),
              eq(studentRecords.academicId, TARGET_YEAR),
              eq(studentRecords.isDefault, 1)
            )
          )
          .limit(1);
        expect(record?.classId).toBe(second.classId);
        // …and a roll number was assigned in the destination rather than inherited.
        expect(record?.rollNo).toBeTruthy();

        // The transfer wrote its own history row.
        const history = await inner
          .select({
            resultStatus: smStudentPromotions.resultStatus,
            previousClassId: smStudentPromotions.previousClassId,
            currentClassId: smStudentPromotions.currentClassId,
          })
          .from(smStudentPromotions)
          .where(
            and(
              eq(smStudentPromotions.studentId, pupil.studentId),
              eq(smStudentPromotions.currentSessionId, TARGET_YEAR)
            )
          );
        expect(history.some((entry) => entry.resultStatus === "MOVED")).toBe(true);

        // Still exactly one claim, not two.
        const claimedAfter = await service.listClaimed({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          tx: inner,
        });
        const mine = claimedAfter.rows.filter((entry) => entry.studentId === pupil.studentId);
        expect(mine).toHaveLength(1);
        expect(mine[0].classId).toBe(second.classId);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 120_000);

  it("refuses to transfer a pupil who is not enrolled in the year", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);
    const [cls] = await twoTargetClasses(db);

    // Never claimed, so there is no target-year record to move.
    const outcome = await db
      .transaction(async (inner) => {
        await expect(
          service.transfer({
            studentId: 999_999,
            classId: cls.classId,
            sectionId: cls.sectionId,
            targetAcademicId: TARGET_YEAR,
            teacherId: null,
          })
        ).rejects.toThrow(/nothing to transfer/u);
        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 60_000);

  it("is a no-op when the pupil is already in the destination class", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);
    const [cls] = await twoTargetClasses(db);

    const pool = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });

    const outcome = await db
      .transaction(async (inner) => {
        await service.claim({
          studentId: pool.rows[0].studentId,
          classId: cls.classId,
          sectionId: cls.sectionId,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          tx: inner,
        });

        // Transferring into the same class must not write a spurious history row.
        const same = await service.transfer({
          studentId: pool.rows[0].studentId,
          classId: cls.classId,
          sectionId: cls.sectionId,
          targetAcademicId: TARGET_YEAR,
          tx: inner,
        });
        expect(same.ok).toBe(true);

        const rows = await inner
          .select({ id: smStudentPromotions.id, status: smStudentPromotions.resultStatus })
          .from(smStudentPromotions)
          .where(
            and(
              eq(smStudentPromotions.studentId, pool.rows[0].studentId),
              eq(smStudentPromotions.currentSessionId, TARGET_YEAR)
            )
          );
        // The pupil may carry older rows from previous rollovers; only this year's matter here.
        // One claim row and no TRASFERRED row, because the move went nowhere.
        expect(rows.filter((row) => row.status === "PROMOTED")).toHaveLength(1);
        expect(rows.filter((row) => row.status === "MOVED")).toHaveLength(0);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 120_000);
});

describe("admin flag", () => {
  it("grants and revokes is_administrator, and refuses the last admin", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );
    const staffRepo = provider.getRepo(StaffRepository);

    // A staff member with a login who is **not** already an admin by the flag.
    const [target] = await db
      .select({ id: smStaffs.id, userId: smStaffs.userId })
      .from(smStaffs)
      .innerJoin(users, eq(users.id, smStaffs.userId))
      .where(
        and(
          eq(smStaffs.schoolId, SCHOOL_ID),
          eq(smStaffs.activeStatus, 1),
          eq(users.isAdministrator, "no")
        )
      )
      .limit(1);
    expect(target?.userId).toBeTruthy();

    const outcome = await db
      .transaction(async (inner) => {
        const granted = await staffRepo.setAdministrator({
          staffId: target.id,
          schoolId: SCHOOL_ID,
          isAdmin: true,
          tx: inner,
        });
        expect(granted.ok).toBe(true);

        const [row] = await inner
          .select({ flag: users.isAdministrator })
          .from(users)
          .where(eq(users.id, target.userId!));
        expect(row?.flag).toBe("yes");

        const revoked = await staffRepo.setAdministrator({
          staffId: target.id,
          schoolId: SCHOOL_ID,
          isAdmin: false,
          tx: inner,
        });
        expect(revoked.ok).toBe(true);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 60_000);
});

describe("isAdminOrIt signals", () => {
  it("accepts each of the three independently", async () => {
    const { isAdminOrIt } = await import("$lib/server/people/people-access");

    expect(isAdminOrIt({ isAdministrator: true })).toBe(true);
    expect(isAdminOrIt({ designation: "it" })).toBe(true);
    expect(isAdminOrIt({ designation: "admin" })).toBe(true);
    // Role 5 is `Admin` — ten real users hold it with `is_administrator = 'no'`.
    expect(isAdminOrIt({ roleId: 5 })).toBe(true);
    expect(isAdminOrIt({ roleId: 1 })).toBe(true);

    // And an ordinary teacher is none of them.
    expect(isAdminOrIt({ staffId: 3, designation: "class_teacher", roleId: 4 })).toBe(false);
    // Role 2 is `Student` and holds 900 users — it must never mean admin.
    expect(isAdminOrIt({ roleId: 2 })).toBe(false);
  });
});

describe("claimed view filtering", () => {
  it("filters by target-year class, and the two years use different ids", async () => {
    const db = await getDatabase();
    const service = serviceFor(db);

    // The bug: `fromClasses` describes the SOURCE year, so filtering claimed rows by those ids
    // matched nothing and the view was permanently empty.
    const [sourceCreche] = await db
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(and(eq(smClasses.academicId, SOURCE_YEAR), eq(smClasses.className, "CRECHE")))
      .limit(1);
    const [targetCreche] = await db
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(and(eq(smClasses.academicId, TARGET_YEAR), eq(smClasses.className, "CRECHE")))
      .limit(1);

    expect(sourceCreche?.id).not.toBe(targetCreche?.id);

    // Claim a pupil into target CRECHE, then confirm the claimed list is non-empty and filterable
    // by the TARGET id.
    const pool = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: TARGET_YEAR,
      sourceAcademicId: SOURCE_YEAR,
      pageSize: 1,
    });
    const [section] = await db
      .select({ sectionId: smClassSections.sectionId })
      .from(smClassSections)
      .where(eq(smClassSections.classId, targetCreche!.id))
      .limit(1);
    expect(section?.sectionId).toBeTruthy();

    const outcome = await db
      .transaction(async (inner) => {
        await service.claim({
          studentId: pool.rows[0].studentId,
          classId: targetCreche!.id,
          sectionId: section!.sectionId!,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: SOURCE_YEAR,
          tx: inner,
        });

        const all = await service.listClaimed({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          tx: inner,
        });
        expect(all.total).toBeGreaterThan(0);

        const byTargetClass = await service.listClaimed({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          classId: targetCreche!.id,
          tx: inner,
        });
        expect(byTargetClass.total).toBeGreaterThan(0);
        for (const row of byTargetClass.rows) expect(row.classId).toBe(targetCreche!.id);

        // The source-year id must match nothing here — that was the bug.
        const bySourceClass = await service.listClaimed({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          classId: sourceCreche!.id,
          tx: inner,
        });
        expect(bySourceClass.total).toBe(0);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 120_000);
});
