import { and, eq, ne, sql } from "drizzle-orm";
import * as schema from "$lib/server/db/schema";
import { BaseRepository } from "./base.repo";
import { normaliseSubjectCode } from "$lib/server/people/subject-keys";

/**
 * Catalogue writes for `sm_subjects`.
 *
 * Subjects are **per academic year**, not global: `academic_id` is part of the identity, and the same
 * code legitimately exists in several years (`CCA` is rows 6, 23 and 47 in three different years).
 * Every write here is therefore scoped to the caller's year, and a "duplicate code" means a duplicate
 * *within that year* — never across years.
 *
 * Nothing else in the codebase writes this table except the year-bootstrap clone, which inserts rows
 * it copies from the previous year. Before this, an admin had no way to correct a subject's name or
 * code after the rollover created it, and a teacher had no way to add one they teach.
 */
export class SubjectRepository extends BaseRepository {
  /**
   * The row that already uses this code in this year, if any.
   *
   * Returns the whole row rather than a boolean so a caller can name it in the error — "already used
   * by CULTURAL CREATIVE ART" is actionable; "duplicate code" is not.
   */
  async findCodeConflict(params: {
    schoolId: number;
    academicId: number;
    code: string;
    /** Exclude this row — an edit that leaves the code unchanged must not conflict with itself. */
    ignoreId?: number;
  }): Promise<{ id: number; subjectName: string | null; subjectCode: string | null } | null> {
    const { schoolId, academicId, code, ignoreId } = params;
    return this.withErrorHandling(async () => {
      const rows = await this.db
        .select({
          id: schema.smSubjects.id,
          subjectName: schema.smSubjects.subjectName,
          subjectCode: schema.smSubjects.subjectCode,
        })
        .from(schema.smSubjects)
        .where(
          and(
            eq(schema.smSubjects.schoolId, schoolId),
            eq(schema.smSubjects.academicId, academicId),
            ignoreId === undefined ? undefined : ne(schema.smSubjects.id, ignoreId)
          )
        );

      const target = normaliseSubjectCode(code);
      const hit = rows.find(
        (row) => row.subjectCode !== null && normaliseSubjectCode(row.subjectCode) === target
      );
      return hit ?? null;
    }, "findCodeConflict");
  }

  /**
   * Creates a subject in the caller's year.
   *
   * Named `createSubject` rather than `create`: `BaseRepository` already provides a generic `create`
   * and overriding it with a narrower signature is what the type error said, correctly.
   *
   * Internal — call it through the action, which validates the code and resolves the year. Returns
   * the row so the caller can immediately assign it without re-reading the catalogue.
   */
  async createSubject(params: {
    schoolId: number;
    academicId: number;
    subjectName: string;
    subjectCode: string;
    subjectType?: "T" | "P";
    actorId: number;
  }): Promise<{ id: number; subjectName: string; subjectCode: string }> {
    const { schoolId, academicId, subjectName, subjectCode, subjectType, actorId } = params;
    return this.withErrorHandling(async () => {
      const [inserted] = await this.db
        .insert(schema.smSubjects)
        .values({
          subjectName,
          subjectCode,
          subjectType: subjectType ?? "T",
          activeStatus: 1,
          schoolId,
          academicId,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .$returningId();

      return { id: inserted.id, subjectName, subjectCode };
    }, "createSubject");
  }

  /**
   * Renames a subject and/or changes its code.
   *
   * Scoped by `schoolId` and `academicId` deliberately. Marks, results and offerings all join on
   * `subject_id`, so a rename propagates to every class using the subject *in this year* and cannot
   * reach another year's row — which is what makes it safe for a teacher to do.
   */
  async updateSubject(params: {
    subjectId: number;
    schoolId: number;
    academicId: number;
    subjectName: string;
    subjectCode: string;
    actorId: number;
  }): Promise<{ updated: boolean }> {
    const { subjectId, schoolId, academicId, subjectName, subjectCode, actorId } = params;
    return this.withErrorHandling(async () => {
      const [result] = await this.db
        .update(schema.smSubjects)
        .set({ subjectName, subjectCode, updatedBy: actorId })
        .where(
          and(
            eq(schema.smSubjects.id, subjectId),
            eq(schema.smSubjects.schoolId, schoolId),
            eq(schema.smSubjects.academicId, academicId),
            eq(schema.smSubjects.activeStatus, 1)
          )
        );
      return { updated: Number(result?.affectedRows ?? 0) > 0 };
    }, "updateSubject");
  }

  /**
   * How many class sections teach this subject this year.
   *
   * A subject is not owned by a class — `sm_assign_subjects` is what binds one to a class — so a
   * rename is school-wide within the year. The dialog states this number before saving rather than
   * letting someone discover it afterwards.
   */
  async countOfferings(params: {
    subjectId: number;
    schoolId: number;
    academicId: number;
  }): Promise<number> {
    const { subjectId, schoolId, academicId } = params;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({ n: sql<number>`COUNT(DISTINCT ${schema.smAssignSubjects.classId}, ${schema.smAssignSubjects.sectionId})` })
        .from(schema.smAssignSubjects)
        .where(
          and(
            eq(schema.smAssignSubjects.subjectId, subjectId),
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        );
      return Number(row?.n ?? 0);
    }, "countSubjectOfferings");
  }
}
