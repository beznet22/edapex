import { and, asc, desc, eq, inArray, isNull, like, ne, or, sql } from "drizzle-orm";
import type { ScopedRepositoryProvider } from "../mastra/scoped-repository";
import type { MySQLDrizzleClient } from "../repository/base.repo";
import {
  smClasses,
  smClassSections,
  smSections,
  smAcademicYears,
  smStaffs,
  smStudentPromotions,
  smStudents,
  studentRecords,
} from "../db/sms-schema";
import { StudentRepository } from "../repository/student.repo";
import { ResultsRepository } from "../repository/result.repo";

/**
 * Claiming: a teacher takes a pupil from last year's roll and enrolls them into their own class.
 *
 * The model is deliberately thin. A claim **is** a promotion, so it goes through `promoteStudent`,
 * which already owns the transaction, the audit row in `sm_student_promotions`, the roll-number
 * allocation, the chat-group migration and the fee assignment. There is no second write path to keep
 * in step with it.
 *
 * The four guardrails, and where each one lives:
 *
 * 1. **No double claims.** Enforced by the database — `uniq_default_per_year` on
 *    `student_records.default_key`. Two teachers claiming the same pupil at the same instant means the
 *    second transaction raises `ER_DUP_ENTRY`. A UI check would be a race; this is not.
 * 2. **Release.** `release` reverses the most recent promotion through `demoteStudent`, which vacates
 *    the new record, restores the old one and deletes the promotion row. Not a delete of the pupil.
 * 3. **Graduation.** Terminal-class pupils are marked `is_graduate` before claiming opens, so leavers
 *    never enter the pool. The pool query excludes them.
 * 4. **Leftovers.** `listLeftovers` re-reads the pool after the window. Whatever remains is either a
 *    pupil who left or one a teacher missed, and an admin resolves it.
 */

/** A pupil available to be claimed, with the class they came from. */
export interface PoolRow {
  studentId: number;
  fullName: string;
  admissionNo: number | null;
  /** Where the pupil currently is — last year's class, so a teacher can recognise their own. */
  fromClassName: string | null;
  fromSectionName: string | null;
  fromClassId: number | null;
  fromSectionId: number | null;
}

export interface PoolQuery {
  schoolId: number;
  /** The year being enrolled into. A pupil already here is not in the pool. */
  targetAcademicId: number;
  /** The year pupils come from. `null` accepts pupils from any earlier year. */
  sourceAcademicId: number | null;
  /** Free text over name and admission number. */
  search?: string;
  /**
   * Narrow to pupils coming from one **class**, across every section.
   *
   * Deliberately not section-scoped: a teacher holding `LOWER BASIC 2A` is looking for the whole of
   * last year's `LOWER BASIC 2`, because 2A pupils may have been in 2B and the physical register only
   * tells them the class. Claiming still targets a specific section.
   */
  fromClassId?: number | null;
  page?: number;
  pageSize?: number;
  /**
   * Read inside the caller's transaction.
   *
   * Needed because a claim that has not committed is invisible to a separate connection: a caller
   * that claims and then re-reads the pool would still see the pupil. Page loads omit this and read
   * committed state, which is the normal path.
   */
  tx?: MySQLDrizzleClient;
}

export interface PoolPage {
  rows: PoolRow[];
  total: number;
}

/** A pupil already enrolled in the target year, and who put them there. */
export interface ClaimedRow {
  studentId: number;
  fullName: string;
  admissionNo: number | null;
  classId: number | null;
  sectionId: number | null;
  className: string | null;
  sectionName: string | null;
  /** The teacher's display name, or null when the enrolment predates the actor column. */
  promotedBy: string | null;
  promotedById: number | null;
}

export interface ClaimedPage {
  rows: ClaimedRow[];
  total: number;
}

/** One claimable class/section, as the class picker needs it. */
export interface TeachableClass {
  classId: number;
  sectionId: number;
  className: string | null;
  sectionName: string | null;
}

/** Raised when the pupil already has a live enrolment in the target year. */
export class AlreadyClaimedError extends Error {
  constructor(
    readonly studentId: number,
    readonly academicId: number
  ) {
    super(`Student ${studentId} is already enrolled in academic year ${academicId}`);
    this.name = "AlreadyClaimedError";
  }
}

export class ClaimService {
  constructor(private readonly provider: ScopedRepositoryProvider) {}

  private get db(): MySQLDrizzleClient {
    return this.provider.getDb();
  }

  private get students(): StudentRepository {
    return this.provider.getRepo(StudentRepository);
  }

  /**
   * Pupils who can still be claimed.
   *
   * Three conditions, each carrying weight:
   *
   *   - **active**, so a pupil marked as having left is not offered.
   *   - **not already in the target year**, so a claim removes the pupil from every other teacher's
   *     list the moment it commits.
   *   - **has a source-year record**, when a source year is given. A pupil with no previous enrolment
   *     is an *admission*, not a claim, and `promoteStudent` would refuse them anyway
   *     (`PromotionSourceRecordMissingError`). Leaving them in the pool would offer a button that
   *     always fails.
   *
   * Graduates are excluded through `is_graduate`, matching the roster query, so a terminal-class pupil
   * marked as graduated does not appear.
   */
  async listPool(query: PoolQuery): Promise<PoolPage> {
    const client = query.tx ?? this.db;
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 50));

    const conditions = [
      eq(smStudents.schoolId, query.schoolId),
      eq(smStudents.activeStatus, 1),
      // No live enrolment for the target year.
      sql`NOT EXISTS (
        SELECT 1 FROM student_records t
         WHERE t.student_id = ${smStudents.id}
           AND t.academic_id = ${query.targetAcademicId}
           AND t.is_default = 1
      )`,
    ];

    if (query.sourceAcademicId !== null) {
      // Must come from the source year, and must not have graduated out of it.
      conditions.push(
        sql`EXISTS (
          SELECT 1 FROM student_records s
           WHERE s.student_id = ${smStudents.id}
             AND s.academic_id = ${query.sourceAcademicId}
             AND s.is_default = 1
             AND s.is_graduate = 0
        )`
      );

      if (query.fromClassId != null) {
        // Class only, every section. A section-scoped pool would hide pupils the teacher is looking
        // for: last year's 2A and 2B are one class to the person holding the register.
        conditions.push(
          sql`EXISTS (
            SELECT 1 FROM student_records c
             WHERE c.student_id = ${smStudents.id}
               AND c.academic_id = ${query.sourceAcademicId}
               AND c.is_default = 1
               AND c.class_id = ${query.fromClassId}
          )`
        );
      }
    }

    /**
     * Token search: every whitespace-separated term must match somewhere.
     *
     * `ED AAR` finds `EDOKA AARON`, and `1044` finds admission 1044. Token AND rather than a single
     * substring: the register lists names in varying order, so `OYARE EDOKA` and `EDOKA OYARE` are
     * the same child and a whole-string `LIKE` would match only one of them.
     *
     * One character still searches — a clerk typing `A` expects the list to narrow as they type, and
     * refusing until two characters makes the box feel broken. The cost is a leading-wildcard scan on
     * 900 rows, which is immaterial.
     */
    const terms = (query.search ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 5);

    for (const term of terms) {
      const pattern = `%${term}%`;
      // Admission numbers are ints, so compare as text. Only for numeric terms — `CAST(NULL AS CHAR)`
      // is NULL and would never match anyway, but building the clause only when it can match keeps
      // the generated SQL readable.
      const clause = /^\d+$/.test(term)
        ? or(
            like(smStudents.fullName, pattern),
            sql`CAST(${smStudents.admissionNo} AS CHAR) LIKE ${pattern}`
          )
        : like(smStudents.fullName, pattern);
      conditions.push(clause as never);
    }

    const where = and(...conditions);

    const [rows, counted] = await Promise.all([
      client
        .select({
          studentId: smStudents.id,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
        })
        .from(smStudents)
        .where(where)
        .orderBy(asc(smStudents.fullName))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      client.select({ total: sql<number>`COUNT(*)` }).from(smStudents).where(where),
    ]);

    // Where each pupil came from, one query for the whole page rather than one per row.
    const origins = await this.loadOrigins(
      rows.map((row) => row.studentId),
      query.sourceAcademicId,
      query.tx
    );

    return {
      rows: rows.map((row) => {
        const origin = origins.get(row.studentId);
        return {
          studentId: row.studentId,
          fullName: row.fullName ?? "",
          admissionNo: row.admissionNo ?? null,
          fromClassName: origin?.className ?? null,
          fromSectionName: origin?.sectionName ?? null,
          fromClassId: origin?.classId ?? null,
          fromSectionId: origin?.sectionId ?? null,
        };
      }),
      total: Number(counted[0]?.total ?? 0),
    };
  }

  /** Class and section each pupil held in the source year, keyed by student id. */
  private async loadOrigins(
    studentIds: readonly number[],
    sourceAcademicId: number | null,
    tx?: MySQLDrizzleClient
  ): Promise<
    Map<
      number,
      {
        className: string | null;
        sectionName: string | null;
        classId: number | null;
        sectionId: number | null;
      }
    >
  > {
    const out = new Map<
      number,
      {
        className: string | null;
        sectionName: string | null;
        classId: number | null;
        sectionId: number | null;
      }
    >();
    if (studentIds.length === 0 || sourceAcademicId === null) return out;

    const rows = await (tx ?? this.db)
      .select({
        studentId: studentRecords.studentId,
        classId: studentRecords.classId,
        sectionId: studentRecords.sectionId,
        className: smClasses.className,
        sectionName: smSections.sectionName,
      })
      .from(studentRecords)
      .leftJoin(smClasses, eq(smClasses.id, studentRecords.classId))
      .leftJoin(smSections, eq(smSections.id, studentRecords.sectionId))
      .where(
        and(
          inArray(studentRecords.studentId, [...studentIds]),
          eq(studentRecords.academicId, sourceAcademicId),
          eq(studentRecords.isDefault, 1)
        )
      );

    for (const row of rows) {
      if (row.studentId === null) continue;
      out.set(row.studentId, {
        className: row.className ?? null,
        sectionName: row.sectionName ?? null,
        classId: row.classId ?? null,
        sectionId: row.sectionId ?? null,
      });
    }
    return out;
  }

  /**
   * Claim one pupil into one class.
   *
   * `resultStatus` is `PROMOTED` rather than `PASSED`: a claim records that the pupil moved into the
   * teacher's class, not that they passed an assessment. The register's pass/fail lives in the term
   * results and is untouched here.
   *
   * The duplicate check gives a clear error message; the unique index is what actually guarantees it.
   * Two concurrent claims both pass this check and one still fails on the insert — which is correct,
   * and is why the check is not the guardrail.
   */
  async claim(params: {
    studentId: number;
    classId: number;
    sectionId: number;
    targetAcademicId: number;
    sourceAcademicId: number;
    /** The teacher claiming — `sm_staffs.id`. Recorded on the promotion row. */
    teacherId?: number | null;
    /** Join an outer transaction instead of opening one. */
    tx?: MySQLDrizzleClient;
  }): Promise<{ ok: true }> {
    const client = params.tx ?? this.db;

    const [existing] = await client
      .select({ id: studentRecords.id })
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.studentId, params.studentId),
          eq(studentRecords.academicId, params.targetAcademicId),
          eq(studentRecords.isDefault, 1)
        )
      )
      .limit(1);

    if (existing) {
      throw new AlreadyClaimedError(params.studentId, params.targetAcademicId);
    }

    await this.students.promoteStudent({
      studentId: params.studentId,
      classId: params.classId,
      sectionId: params.sectionId,
      sessionId: params.targetAcademicId,
      fromAcademicId: params.sourceAcademicId,
      resultStatus: "PROMOTED",
      teacherId: params.teacherId ?? null,
      // Threaded through deliberately. `promoteStudent` opens and **commits its own transaction**
      // when `tx` is absent, so a caller wrapping this in `db.transaction` would still see the claim
      // committed after a rollback. Passing it keeps the claim inside the caller's transaction.
      tx: params.tx,
    });

    return { ok: true };
  }

  /**
   * Undo a claim — the release button.
   *
   * Delegates to `demoteStudent`, the exact inverse of the promotion: it vacates the target record,
   * restores the source record, rewrites the denormalised `sm_students` columns and deletes the
   * `sm_student_promotions` row. The pupil returns to the pool because their target-year record is gone.
   *
   * Refuses when the latest promotion did not land in the target year, so releasing cannot silently
   * revert an unrelated, older move.
   */
  async release(params: {
    studentId: number;
    targetAcademicId: number;
    /** Read and write inside the caller's transaction rather than on a separate connection. */
    tx?: MySQLDrizzleClient;
  }): Promise<{ ok: true } | { ok: false; reason: "no-promotion" | "wrong-year" }> {
    // Read the promotion on the caller's connection. `getLatestPromotion` uses `this.db`, which cannot
    // see a claim that has not committed yet — so a claim-then-release inside one transaction would
    // report "no-promotion" for a promotion that is right there in the caller's transaction.
    const client = params.tx ?? this.db;
    const [promotion] = await client
      .select()
      .from(smStudentPromotions)
      .where(eq(smStudentPromotions.studentId, params.studentId))
      .orderBy(desc(smStudentPromotions.id))
      .limit(1);

    if (!promotion) return { ok: false, reason: "no-promotion" };

    if (promotion.currentSessionId !== params.targetAcademicId) {
      return { ok: false, reason: "wrong-year" };
    }
    if (
      promotion.currentClassId === null ||
      promotion.currentSectionId === null ||
      promotion.previousClassId === null ||
      promotion.previousSectionId === null ||
      promotion.previousSessionId === null
    ) {
      return { ok: false, reason: "no-promotion" };
    }

    await this.students.demoteStudent({
      studentId: params.studentId,
      promotionId: promotion.id,
      currentClassId: promotion.currentClassId,
      currentSectionId: promotion.currentSectionId,
      currentSessionId: promotion.currentSessionId,
      previousClassId: promotion.previousClassId,
      previousSectionId: promotion.previousSectionId,
      previousSessionId: promotion.previousSessionId,
      previousRollNumber: promotion.previousRollNumber ?? null,
      tx: params.tx,
    });

    return { ok: true };
  }

  /**
   * Mark a terminal class's pupils as graduated, so they leave the pool.
   *
   * Sets `is_graduate` on the pupils' records in the **source** year. Both the pool query and the
   * roster query exclude graduates, so this is the one switch they share.
   *
   * Admin-only at the call site: graduating is a decision about children leaving the school.
   */
  async graduateTerminalClass(params: {
    schoolId: number;
    academicId: number;
    classId: number;
    /** Join the caller's transaction; without it this opens a second connection and can deadlock. */
    tx?: MySQLDrizzleClient;
  }): Promise<{ graduated: number }> {
    const result = await (params.tx ?? this.db)
      .update(studentRecords)
      .set({ isGraduate: 1 })
      .where(
        and(
          eq(studentRecords.schoolId, params.schoolId),
          eq(studentRecords.academicId, params.academicId),
          eq(studentRecords.classId, params.classId),
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.isGraduate, 0)
        )
      );

    return { graduated: Number(result[0]?.affectedRows ?? 0) };
  }

  /**
   * The leftovers, once the claiming window has closed.
   *
   * The same read as the pool, under a different name because its meaning has changed: these are no
   * longer claimable, they are unaccounted for. Anything still here either left the school or was
   * missed by a teacher.
   */
  async listLeftovers(params: {
    schoolId: number;
    targetAcademicId: number;
    sourceAcademicId: number | null;
    tx?: MySQLDrizzleClient;
  }): Promise<PoolRow[]> {
    const page = await this.listPool({ ...params, pageSize: 2000 });
    return page.rows;
  }

  /**
   * Pupils already enrolled in the target year — the "Claimed" view.
   *
   * This is the counterpart the pool never had. A claim is silent: the pupil leaves the unclaimed list
   * and appears on the claimer's roster, and a teacher whose pupil was taken by mistake sees only an
   * absence. This answers *where did they go, and who did it*.
   *
   * Visible to every teacher, not just admins, because the person who notices the mistake is the one
   * whose register is short — waiting for an admin to look would mean the error survives to term.
   */
  async listClaimed(params: {
    schoolId: number;
    targetAcademicId: number;
    /** Optional: narrow to one class in the target year. */
    classId?: number | null;
    page?: number;
    pageSize?: number;
    /** Read inside the caller's transaction — a claim that has not committed is invisible without it. */
    tx?: MySQLDrizzleClient;
  }): Promise<ClaimedPage> {
    const client = params.tx ?? this.db;
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, params.pageSize ?? 50));

    const conditions = [
      eq(smStudents.schoolId, params.schoolId),
      eq(smStudents.activeStatus, 1),
      eq(studentRecords.academicId, params.targetAcademicId),
      eq(studentRecords.isDefault, 1),
    ];
    if (params.classId != null) conditions.push(eq(studentRecords.classId, params.classId));

    const where = and(...conditions);

    const [rows, counted] = await Promise.all([
      client
        .select({
          studentId: smStudents.id,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
          classId: studentRecords.classId,
          sectionId: studentRecords.sectionId,
          className: smClasses.className,
          sectionName: smSections.sectionName,
          teacherId: smStudentPromotions.teacherId,
          teacherName: smStaffs.fullName,
        })
        .from(studentRecords)
        .innerJoin(smStudents, eq(smStudents.id, studentRecords.studentId))
        .leftJoin(smClasses, eq(smClasses.id, studentRecords.classId))
        .leftJoin(smSections, eq(smSections.id, studentRecords.sectionId))
        /**
         * LEFT JOIN **only the claim row** — the one that put the pupil into this year.
         *
         * Joining on `current_session_id` alone multiplies the result: a transfer also writes a row
         * for the same year, so a pupil who was moved appeared twice. `promoteStudent` records
         * `PASSED`/`REPEATED`, and a claim records `PROMOTED`; a `MOVED` row is the correction, not
         * the claim, so it is excluded here.
         *
         * LEFT rather than INNER: a pupil enrolled by the year bootstrap or an AI tool has no claim
         * row at all, and hiding them would make the view lie about who is in the year.
         */
        .leftJoin(
          smStudentPromotions,
          and(
            eq(smStudentPromotions.studentId, smStudents.id),
            eq(smStudentPromotions.currentSessionId, params.targetAcademicId),
            ne(smStudentPromotions.resultStatus, "MOVED")
          )
        )
        .leftJoin(smStaffs, eq(smStaffs.id, smStudentPromotions.teacherId))
        .where(where)
        .orderBy(asc(smStudents.fullName))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      client
        .select({ total: sql<number>`COUNT(*)` })
        .from(studentRecords)
        .innerJoin(smStudents, eq(smStudents.id, studentRecords.studentId))
        .where(where),
    ]);

    return {
      rows: rows.map((row) => ({
        studentId: row.studentId,
        fullName: row.fullName ?? "",
        admissionNo: row.admissionNo ?? null,
        classId: row.classId ?? null,
        sectionId: row.sectionId ?? null,
        className: row.className ?? null,
        sectionName: row.sectionName ?? null,
        promotedBy: row.teacherName ?? null,
        promotedById: row.teacherId ?? null,
      })),
      total: Number(counted[0]?.total ?? 0),
    };
  }

  /**
   * Move an already-claimed pupil into a different class in the same year.
   *
   * **Not demote-then-promote.** That sequence would delete the promotion row (losing `promoted_by`,
   * the only evidence of who made the original claim), write two false history entries reading as if
   * the pupil left and returned, and briefly unenrol them so any teacher could claim them again. This
   * does the same four effects in one transaction and keeps the history honest.
   *
   * Roll number and chat groups are reassigned, not inherited: carrying the old class's roll into a
   * new class collides with a pupil already holding it, and leaving the groups stale means the pupil
   * keeps receiving their old class's messages and misses their new one's.
   */
  async transfer(params: {
    studentId: number;
    classId: number;
    sectionId: number;
    targetAcademicId: number;
    /** The teacher making the move — recorded as the promotion actor. */
    teacherId?: number | null;
    /** Join the caller's transaction, so a just-made claim is visible. */
    tx?: MySQLDrizzleClient;
  }): Promise<{ ok: true; from: { classId: number | null; sectionId: number | null } }> {
    return this.students.transferEnrollment({
      studentId: params.studentId,
      classId: params.classId,
      sectionId: params.sectionId,
      academicId: params.targetAcademicId,
      teacherId: params.teacherId ?? null,
      tx: params.tx,
    });
  }

  /**
   * Resolve a leftover as having left the school.
   *
   * Flips `active_status` rather than deleting anything: the marks history has to survive, and a pupil
   * who returns must be recoverable.
   */
  async markLeft(params: { studentId: number }): Promise<{ ok: true }> {
    await this.students.updateStudentStatus({ studentId: params.studentId, active: false });
    return { ok: true };
  }

  /** The graduates of a year, so the wizard can show what leaving the school actually means. */
  async countGraduates(params: {
    schoolId: number;
    academicId: number;
  }): Promise<number> {
    const [row] = await this.db
      .select({ total: sql<number>`COUNT(*)` })
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.schoolId, params.schoolId),
          eq(studentRecords.academicId, params.academicId),
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.isGraduate, 1)
        )
      );
    return Number(row?.total ?? 0);
  }

  /**
   * Every academic year, with whether it has classes and whether it is flagged active.
   *
   * `hasStructure` matters because a year with no class rows cannot hold a pupil — placing into it
   * would fail one row at a time instead of telling the admin what to do first.
   */
  async listAcademicYears(schoolId: number): Promise<
    { id: number; title: string; hasStructure: boolean; isActive: boolean }[]
  > {
    const rows = await this.db
      .select({
        id: smAcademicYears.id,
        title: smAcademicYears.title,
        year: smAcademicYears.year,
        isActive: smAcademicYears.activeStatus,
        classes: sql<number>`(
          SELECT COUNT(*) FROM sm_classes c WHERE c.academic_id = ${smAcademicYears.id}
        )`,
      })
      .from(smAcademicYears)
      .where(or(eq(smAcademicYears.schoolId, schoolId), isNull(smAcademicYears.schoolId)))
      .orderBy(asc(smAcademicYears.id));

    return rows.map((row) => ({
      id: row.id,
      title: row.title ?? (row.year !== null ? String(row.year) : `Year ${row.id}`),
      hasStructure: Number(row.classes) > 0,
      isActive: row.isActive === 1,
    }));
  }

  /**
   * How many pupils hold a live enrolment per academic year.
   *
   * The source year is chosen by this: "the most recent earlier year that still holds pupils", so a
   * brand-new empty year is never mistaken for where the school came from.
   */
  async listYearEnrollmentCounts(schoolId: number): Promise<Map<number, number>> {
    const rows = await this.db
      .select({
        academicId: studentRecords.academicId,
        total: sql<number>`COUNT(*)`,
      })
      .from(studentRecords)
      .where(and(eq(studentRecords.schoolId, schoolId), eq(studentRecords.isDefault, 1)))
      .groupBy(studentRecords.academicId);

    const out = new Map<number, number>();
    for (const row of rows) {
      if (row.academicId === null) continue;
      out.set(row.academicId, Number(row.total));
    }
    return out;
  }

  /**
   * The class/section pairs that exist in a year.
   *
   * Used for the pool's origin filter: a teacher scans their own physical register, so they filter by
   * where a pupil is *now* rather than where they are going.
   */
  async listClassSections(params: {
    schoolId: number;
    academicId: number;
  }): Promise<{ classId: number; sectionId: number; className: string | null; sectionName: string | null }[]> {
    const rows = await this.db
      .selectDistinct({
        classId: smClassSections.classId,
        sectionId: smClassSections.sectionId,
        className: smClasses.className,
        sectionName: smSections.sectionName,
      })
      .from(smClassSections)
      .innerJoin(smClasses, eq(smClasses.id, smClassSections.classId))
      .innerJoin(smSections, eq(smSections.id, smClassSections.sectionId))
      .where(
        and(eq(smClasses.schoolId, params.schoolId), eq(smClasses.academicId, params.academicId))
      )
      .orderBy(asc(smClasses.className), asc(smSections.sectionName));

    return rows
      .filter((row) => row.classId !== null && row.sectionId !== null)
      .map((row) => ({
        classId: row.classId as number,
        sectionId: row.sectionId as number,
        className: row.className,
        sectionName: row.sectionName,
      }));
  }

  /**
   * Class/section pairs a teacher may claim into.
   *
   * A teacher's classes come from their **subject assignments** (`sm_assign_subjects`), which already
   * support several classes per teacher — one `selectDistinct` over the assignments yields every pair.
   * Admins may claim anywhere, which is what the leftovers audit needs.
   */
  async teachableClasses(params: {
    staffId: number | null;
    schoolId: number;
    academicId: number;
    isAdmin: boolean;
  }): Promise<TeachableClass[]> {
    if (!params.isAdmin) {
      if (params.staffId === null) return [];
      return this.provider.getRepo(ResultsRepository).getAssignedClassSections({
        staffId: params.staffId,
        schoolId: params.schoolId,
        academicId: params.academicId,
      });
    }

    const rows = await this.db
      .selectDistinct({
        classId: smClassSections.classId,
        sectionId: smClassSections.sectionId,
        className: smClasses.className,
        sectionName: smSections.sectionName,
      })
      .from(smClassSections)
      .innerJoin(smClasses, eq(smClasses.id, smClassSections.classId))
      .innerJoin(smSections, eq(smSections.id, smClassSections.sectionId))
      .where(and(eq(smClasses.academicId, params.academicId), eq(smClasses.schoolId, params.schoolId)));

    return rows
      .filter((row) => row.classId !== null && row.sectionId !== null)
      .map((row) => ({
        classId: row.classId as number,
        sectionId: row.sectionId as number,
        className: row.className,
        sectionName: row.sectionName,
      }));
  }
}
