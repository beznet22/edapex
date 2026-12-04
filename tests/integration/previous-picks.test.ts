/**
 * Pre-ticking onboarding from last year.
 *
 * Class, section and subject ids are per academic year — `CRECHE` is 12 in 2025/2026 and 757 in
 * 2026/2027 — so "what did this teacher teach last year" has to be resolved into *this* year's ids
 * before it can pre-tick anything. Returning the source ids produces picks that match no offering,
 * which fails silently: every checkbox simply starts empty.
 *
 * The target year also holds `A` twice (one cloned, one created with UPPER BASIC 7), so section names
 * alone are ambiguous and the join has to go through `sm_class_sections`.
 */
import { describe, expect, it } from "vitest";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { smAssignSubjects, smClasses } from "$lib/server/db/sms-schema";
import { AssignmentReadRepository } from "$lib/server/repository/assignment-read.repo";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";

const SCHOOL_ID = 1;
const SOURCE_YEAR = 4;
const TARGET_YEAR = 68;

type Db = Awaited<ReturnType<typeof getDatabase>>;

const repoFor = (db: Db) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })).getRepo(
    AssignmentReadRepository
  );

/** A teacher who actually held assignments in the source year. */
async function teacherWithHistory(db: Db): Promise<number | null> {
  const [row] = await db
    .select({ teacherId: smAssignSubjects.teacherId })
    .from(smAssignSubjects)
    .where(
      and(
        eq(smAssignSubjects.schoolId, SCHOOL_ID),
        eq(smAssignSubjects.academicId, SOURCE_YEAR),
        isNotNull(smAssignSubjects.teacherId),
        eq(smAssignSubjects.activeStatus, 1)
      )
    )
    .limit(1);
  return row?.teacherId ?? null;
}

describe("resolvePreviousPicks", () => {
  it("maps last year's classes into this year's ids", async () => {
    const db = await getDatabase();
    const repo = repoFor(db);
    const staffId = await teacherWithHistory(db);
    if (staffId === null) throw new Error("No assigned teacher in the source year.");

    const picks = await repo.resolvePreviousPicks({
      schoolId: SCHOOL_ID,
      sourceAcademicId: SOURCE_YEAR,
      targetAcademicId: TARGET_YEAR,
      staffId,
    });

    expect(picks.length).toBeGreaterThan(0);

    // Every resolved class must belong to the target year, not the source.
    const targetClassIds = new Set(
      (
        await db
          .select({ id: smClasses.id })
          .from(smClasses)
          .where(eq(smClasses.academicId, TARGET_YEAR))
      ).map((row) => row.id)
    );
    for (const pick of picks) {
      expect(targetClassIds.has(pick.classId)).toBe(true);
    }
  }, 120_000);

  it("resolves to pairs that match a real offering, so the picker can pre-tick them", async () => {
    const db = await getDatabase();
    const repo = repoFor(db);
    const staffId = await teacherWithHistory(db);
    if (staffId === null) throw new Error("No assigned teacher in the source year.");

    const picks = await repo.resolvePreviousPicks({
      schoolId: SCHOOL_ID,
      sourceAcademicId: SOURCE_YEAR,
      targetAcademicId: TARGET_YEAR,
      staffId,
    });
    expect(picks.length).toBeGreaterThan(0);

    const offerings = await db
      .select({
        classId: smAssignSubjects.classId,
        sectionId: smAssignSubjects.sectionId,
        subjectId: smAssignSubjects.subjectId,
      })
      .from(smAssignSubjects)
      .where(
        and(
          eq(smAssignSubjects.schoolId, SCHOOL_ID),
          eq(smAssignSubjects.academicId, TARGET_YEAR),
          eq(smAssignSubjects.activeStatus, 1),
          isNull(smAssignSubjects.teacherId)
        )
      );

    const key = (row: { classId: number | null; sectionId: number | null; subjectId: number | null }) =>
      `${row.classId}:${row.sectionId}:${row.subjectId}`;
    const available = new Set(offerings.map(key));

    /**
     * This is the assertion that would have caught the bug: source ids resolve to nothing, so nothing
     * is pre-ticked and the teacher sees a blank form.
     */
    for (const pick of picks) {
      expect(available.has(key(pick))).toBe(true);
    }
  }, 120_000);
});
