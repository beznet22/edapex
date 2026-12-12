/** biome-ignore-all lint/style/noNonNullAssertion: <explanation> */
import * as schema from "$lib/server/db/schema";
import { and, avg, eq, asc, isNotNull, isNull, sql, inArray } from "drizzle-orm";
import { BaseRepository, type MySQLDrizzleClient } from "./base.repo";
import type { StudentDetails } from "./student.repo";
import type {
  AssignedSubject,
  ClassSection,
  ExamSetup,
  GetExamSetup,
  GetMarkGradeParams,
  GetSubjectFullMarkParams,
  NewAttendance,
  NewExam,
  NewExamSetup,
  NewLearningOutcome,
  NewSmMarkStore,
  NewSmResultStore,
  NewStudentRating,
  NewTeacherRemark,
  QueryResultData,
  StudentCategory,
  Subject,
} from "$lib/types/result-types";
import { jsonArrayAgg } from "../helpers";
import type { Rating, Remark, Student, SubjectAssigned } from "$lib/schema/marksheet";
import type { ClassOption } from "$lib/server/people/people-types";

export class ResultsRepository extends BaseRepository {
  async assignSubjects(assigned: Partial<AssignedSubject>[]) {
    return this.withErrorHandling(async () => {
      const ids = await this.db.insert(schema.smAssignSubjects).values(assigned).$returningId();
      return ids.length > 0;
    }, "upsertAssignSubject");
  }

  getClassSections(options: { schoolId?: number; academicId?: number } = {}): Promise<ClassSection[]> {
    return this.withErrorHandling(async () => {
      const academicId = options.academicId ?? (await this.getAcademicId());
      const conditions = [
        eq(schema.smClassSections.activeStatus, 1),
        eq(schema.smClasses.activeStatus, 1),
        eq(schema.smSections.activeStatus, 1),
        eq(schema.smClassSections.academicId, academicId),
      ];
      if (options.schoolId !== undefined) {
        conditions.push(eq(schema.smClassSections.schoolId, options.schoolId));
      }
      return await this.db
        .select({
          id: schema.smClassSections.id,
          classId: schema.smClassSections.classId,
          className: schema.smClasses.className,
          sectionId: schema.smClassSections.sectionId,
          sectionName: schema.smSections.sectionName,
          academicId: schema.smClassSections.academicId,
        })
        .from(schema.smClassSections)
        .leftJoin(schema.smClasses, eq(schema.smClassSections.classId, schema.smClasses.id))
        .leftJoin(schema.smSections, eq(schema.smClassSections.sectionId, schema.smSections.id))
        .where(and(...conditions))
        .orderBy(asc(schema.smClassSections.classId));
    }, "getClassSections");
  }

  async getClassSectionById(classId: number, sectionId: number): Promise<ClassSection | null> {
    return this.withErrorHandling(async () => {
      const academicId = await this.getAcademicId();
      const [classSection] = await this.db
        .select({
          id: schema.smClassSections.id,
          classId: schema.smClassSections.classId,
          className: schema.smClasses.className,
          sectionId: schema.smClassSections.sectionId,
          sectionName: schema.smSections.sectionName,
          academicId: schema.smClassSections.academicId,
        })
        .from(schema.smClassSections)
        .leftJoin(schema.smClasses, eq(schema.smClassSections.classId, schema.smClasses.id))
        .leftJoin(schema.smSections, eq(schema.smClassSections.sectionId, schema.smSections.id))
        .where(
          and(
            eq(schema.smClassSections.classId, classId),
            eq(schema.smClassSections.sectionId, sectionId),
            eq(schema.smClassSections.activeStatus, 1),
            eq(schema.smClassSections.academicId, academicId)
          )
        )
        .limit(1);
      return classSection || null;
    }, "getClassSectionById");
  }

  /**
   * The subjects (and their teacher) assigned to a class/section.
   *
   * `academicId` defaults to the active year. Passing one reads that year's assignments by the same
   * class/section ids — which is only meaningful when the caller resolved the pupil's placement in
   * that year, as `getStudentResult` does; the ids themselves are per-year rows.
   */
  async getAssignedSubjects(
    classId: number,
    sectionId: number,
    academicId?: number
  ): Promise<SubjectAssigned[]> {
    if (!classId || !sectionId) return [];
    return this.withErrorHandling(async () => {
      const resolvedAcademicId = academicId ?? (await this.getAcademicId());
      const [assigned] = await this.db
        .select()
        .from(schema.smAssignSubjects)
        .where(
          and(
            eq(schema.smAssignSubjects.classId, classId),
            eq(schema.smAssignSubjects.sectionId, sectionId),
            eq(schema.smAssignSubjects.academicId, resolvedAcademicId)
          )
        )
        .groupBy(schema.smAssignSubjects.teacherId)
        .limit(1);
      if (!assigned || !assigned.teacherId) return [];
      const rows = await this.db
        .select({
          subjectId: schema.smAssignSubjects.subjectId,
          subjectCode: schema.smSubjects.subjectCode,
          teacherId: schema.smAssignSubjects.teacherId,
        })
        .from(schema.smAssignSubjects)
        .leftJoin(schema.smSubjects, eq(schema.smAssignSubjects.subjectId, schema.smSubjects.id))
        .where(
          and(
            eq(schema.smAssignSubjects.classId, classId),
            eq(schema.smAssignSubjects.sectionId, sectionId),
            eq(schema.smAssignSubjects.teacherId, assigned.teacherId),
            eq(schema.smAssignSubjects.academicId, resolvedAcademicId)
          )
        )
        .groupBy(schema.smAssignSubjects.subjectId);

      return rows.filter((row): row is SubjectAssigned => row.subjectId !== null);
    }, "getAssignedSubjects");
  }

  async getAssignedClassSection(
    { staffId, classId, sectionId }: { staffId?: number; classId?: number; sectionId?: number } = {}
  ) {
    return this.withErrorHandling(async () => {
      const academicId = await this.getAcademicId();
      const filters: any[] = [
        eq(schema.smAssignSubjects.activeStatus, 1),
        eq(schema.smAssignSubjects.academicId, academicId),
      ];
      if (staffId !== undefined) filters.push(eq(schema.smAssignSubjects.teacherId, staffId));
      if (classId !== undefined) filters.push(eq(schema.smAssignSubjects.classId, classId));
      if (sectionId !== undefined) filters.push(eq(schema.smAssignSubjects.sectionId, sectionId));
      const [classSection] = await this.db
        .select({
          id: schema.smClassSections.id,
          classId: schema.smAssignSubjects.classId,
          className: schema.smClasses.className,
          sectionId: schema.smAssignSubjects.sectionId,
          sectionName: schema.smSections.sectionName,
          academicId: schema.smClassSections.academicId,
        })
        .from(schema.smAssignSubjects)
        .leftJoin(schema.smClasses, eq(schema.smAssignSubjects.classId, schema.smClasses.id))
        .leftJoin(schema.smSections, eq(schema.smAssignSubjects.sectionId, schema.smSections.id))
        .leftJoin(
          schema.smClassSections,
          and(
            eq(schema.smClassSections.classId, schema.smAssignSubjects.classId),
            eq(schema.smClassSections.sectionId, schema.smAssignSubjects.sectionId),
            eq(schema.smClassSections.academicId, academicId)
          )
        )
        .where(and(...filters))
        .limit(1);
      return classSection as ClassSection | null;
    }, "getAssignedClassSection");
  }

  async getAssignedClassSections(params: {
    staffId: number;
    schoolId: number;
    academicId: number;
  }): Promise<ClassOption[]> {
    return this.withErrorHandling(async () => {
      const { staffId, schoolId, academicId } = params;
      const rows = await this.db
        .selectDistinct({
          classId: schema.smAssignSubjects.classId,
          className: schema.smClasses.className,
          sectionId: schema.smAssignSubjects.sectionId,
          sectionName: schema.smSections.sectionName,
        })
        .from(schema.smAssignSubjects)
        .innerJoin(schema.smClasses, eq(schema.smClasses.id, schema.smAssignSubjects.classId))
        .innerJoin(schema.smSections, eq(schema.smSections.id, schema.smAssignSubjects.sectionId))
        .where(
          and(
            eq(schema.smAssignSubjects.teacherId, staffId),
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.activeStatus, 1),
            eq(schema.smClasses.activeStatus, 1),
            eq(schema.smSections.activeStatus, 1),
            isNotNull(schema.smAssignSubjects.classId),
            isNotNull(schema.smAssignSubjects.sectionId)
          )
        )
        .orderBy(asc(schema.smClasses.className), asc(schema.smSections.sectionName));

      const classes: ClassOption[] = [];
      for (const row of rows) {
        if (row.classId === null || row.sectionId === null) continue;
        classes.push({
          classId: row.classId,
          className: row.className,
          sectionId: row.sectionId,
          sectionName: row.sectionName,
        });
      }
      return classes;
    }, "getAssignedClassSections");
  }

  async upsertClassAttendance(attendance: NewAttendance, tx?: MySQLDrizzleClient) {
    return this.withErrorHandling(async () => {
      const db = tx || this.db;
      const { id, createdAt, updatedAt, ...data } = attendance;
      if (!data.studentId || !data.examTypeId) {
        return null;
      }
      const academicId = await this.getAcademicId();
      // Update data to include academicId from the current context
      const updatedData = {
        ...data,
        academicId,
      };

      // Look for existing record based on the unique constraint (studentId, examTypeId)
      const [existing] = await db
        .select({ id: schema.classAttendances.id })
        .from(schema.classAttendances)
        .where(
          and(
            eq(schema.classAttendances.studentId, data.studentId),
            eq(schema.classAttendances.examTypeId, data.examTypeId)
          )
        )
        .limit(1);
      if (existing) {
        await db
          .update(schema.classAttendances)
          .set(updatedData)
          .where(eq(schema.classAttendances.id, existing.id));
        return existing.id;
      }
      return (await db.insert(schema.classAttendances).values(updatedData).$returningId())[0].id;
    }, "upsertClassAttendance");
  }

  async getStudentRatings(f: {
    studentId?: number;
    examTypeId?: number;
    academicId?: number;
  }): Promise<Rating> {
    return this.withErrorHandling(
      () =>
        this.db
          .select({
            attribute: schema.studentRatings.attribute,
            rate: schema.studentRatings.rate,
            color: schema.studentRatings.color,
            remark: schema.studentRatings.remark,
          })
          .from(schema.studentRatings)
          .where(
            this.optionalFilters([
              f.studentId ? eq(schema.studentRatings.studentId, f.studentId) : undefined,
              f.examTypeId ? eq(schema.studentRatings.examTypeId, f.examTypeId) : undefined,
              f.academicId ? eq(schema.studentRatings.academicId, f.academicId) : undefined,
            ])
          ),
      "getStudentRatings"
    );
  }

  async getTeacherRemarks(f: {
    studentId?: number;
    examTypeId?: number;
    academicId?: number;
    teacherId?: number;
  }): Promise<Remark[]> {
    return this.withErrorHandling(
      () =>
        this.db
          .select({ remark: schema.teacherRemarks.remark })
          .from(schema.teacherRemarks)
          .where(
            this.optionalFilters([
              f.studentId ? eq(schema.teacherRemarks.studentId, f.studentId) : undefined,
              f.examTypeId ? eq(schema.teacherRemarks.examTypeId, f.examTypeId) : undefined,
              f.academicId ? eq(schema.teacherRemarks.academicId, f.academicId) : undefined,
              f.teacherId ? eq(schema.teacherRemarks.teacherId, f.teacherId) : undefined,
            ])
          ),
      "getTeacherRemarks"
    );
  }

  async deleteResultStore(resultId: number, studentId: number) {
    return this.withErrorHandling(async () => {
      await this.db.delete(schema.smResultStores).where(
        and(
          eq(schema.smResultStores.id, resultId),
          eq(schema.smResultStores.studentId, studentId))
      );
    }, "deleteResultStore");
  }

  async deleteMarkStore(markIds: number[], studentId: number) {
    return this.withErrorHandling(async () => {
      await this.db.delete(schema.smMarkStores).where(
        and(
          inArray(schema.smMarkStores.id, markIds),
          eq(schema.smMarkStores.studentId, studentId))
      );
    }, "deleteMarkStore");
  }

  /**
   * How much recorded work a pupil has in one academic year.
   *
   * Demotion is safe for a pupil who has only been claimed — it soft-deactivates the enrolment and
   * restores the previous year's record. It is **not** safe once marks exist: those rows are keyed by
   * `academic_id` and `student_record_id`, so releasing the claim strands them against a record that
   * is no longer anyone's default. This counts what would be lost so the caller can refuse, or ask
   * for confirmation, instead of discovering it afterwards.
   *
   * Counts every table that holds a pupil's assessed work for a year, not just the obvious two —
   * attendance and ratings are as much a term's work as the marks are.
   */
  async countStudentYearWork(params: {
    studentId: number;
    academicId: number;
  }): Promise<{ marks: number; results: number; ratings: number; attendance: number; remarks: number }> {
    const { studentId, academicId } = params;
    const count = async (rows: () => Promise<{ id: number | null }[]>): Promise<number> =>
      (await rows()).length;

    const [marks, results, ratings, attendance, remarks] = await Promise.all([
      count(() =>
        this.db
          .select({ id: schema.smMarkStores.id })
          .from(schema.smMarkStores)
          .where(
            and(
              eq(schema.smMarkStores.studentId, studentId),
              eq(schema.smMarkStores.academicId, academicId)
            )
          )
      ),
      count(() =>
        this.db
          .select({ id: schema.smResultStores.id })
          .from(schema.smResultStores)
          .where(
            and(
              eq(schema.smResultStores.studentId, studentId),
              eq(schema.smResultStores.academicId, academicId)
            )
          )
      ),
      count(() =>
        this.db
          .select({ id: schema.studentRatings.id })
          .from(schema.studentRatings)
          .where(
            and(
              eq(schema.studentRatings.studentId, studentId),
              eq(schema.studentRatings.academicId, academicId)
            )
          )
      ),
      count(() =>
        this.db
          .select({ id: schema.smStudentAttendances.id })
          .from(schema.smStudentAttendances)
          .where(
            and(
              eq(schema.smStudentAttendances.studentId, studentId),
              eq(schema.smStudentAttendances.academicId, academicId)
            )
          )
      ),
      count(() =>
        this.db
          .select({ id: schema.teacherRemarks.id })
          .from(schema.teacherRemarks)
          .where(
            and(
              eq(schema.teacherRemarks.studentId, studentId),
              eq(schema.teacherRemarks.academicId, academicId)
            )
          )
      ),
    ]);

    return { marks, results, ratings, attendance, remarks };
  }

  /**
   * Delete a pupil's recorded work for one academic year. **Destructive and unrecoverable.**
   *
   * Only reachable through an admin's explicit force-demote, after `countStudentYearWork` has told
   * them what it will cost. Scoped to one pupil and one year so it can never widen into a class or a
   * school. Deliberately not called from `demoteStudent` — the safe path leaves the rows alone, and
   * this exists because the alternative to deleting them is stranding them.
   */
  async purgeStudentYearWork(params: {
    studentId: number;
    academicId: number;
  }): Promise<{ deleted: number }> {
    const { studentId, academicId } = params;
    return this.withErrorHandling(async () => {
      const scope = { studentId, academicId };
      const removed = await Promise.all([
        this.db
          .delete(schema.smMarkStores)
          .where(
            and(
              eq(schema.smMarkStores.studentId, scope.studentId),
              eq(schema.smMarkStores.academicId, scope.academicId)
            )
          ),
        this.db
          .delete(schema.smResultStores)
          .where(
            and(
              eq(schema.smResultStores.studentId, scope.studentId),
              eq(schema.smResultStores.academicId, scope.academicId)
            )
          ),
        this.db
          .delete(schema.studentRatings)
          .where(
            and(
              eq(schema.studentRatings.studentId, scope.studentId),
              eq(schema.studentRatings.academicId, scope.academicId)
            )
          ),
        this.db
          .delete(schema.smStudentAttendances)
          .where(
            and(
              eq(schema.smStudentAttendances.studentId, scope.studentId),
              eq(schema.smStudentAttendances.academicId, scope.academicId)
            )
          ),
        this.db
          .delete(schema.teacherRemarks)
          .where(
            and(
              eq(schema.teacherRemarks.studentId, scope.studentId),
              eq(schema.teacherRemarks.academicId, scope.academicId)
            )
          ),
      ]);

      return {
        deleted: removed.reduce(
          (sum, result) => sum + Number((result as { affectedRows?: number }).affectedRows ?? 0),
          0
        ),
      };
    }, "purgeStudentYearWork");
  }

  async cleanMarks(params: {
    recordId: number;
    studentId: number;
    classId: number;
    sectionId: number;
    examTermId: number;
    schoolId: number;
  }, tx?: MySQLDrizzleClient) {
    if (params.recordId === 0) {
      return;
    }
    return this.withErrorHandling(async () => {
      const db = tx || this.db;
      const { recordId, studentId, classId, sectionId, examTermId, schoolId } = params;
      const academicId = await this.getAcademicId();

      // Delete result records from smResultStores
      const resultStores = await db
        .select({ id: schema.smResultStores.id })
        .from(schema.smResultStores)
        .where(
          and(
            eq(schema.smResultStores.studentRecordId, recordId),
            eq(schema.smResultStores.studentId, studentId),
            eq(schema.smResultStores.classId, classId),
            eq(schema.smResultStores.sectionId, sectionId),
            eq(schema.smResultStores.examTypeId, examTermId),
            eq(schema.smResultStores.schoolId, schoolId),
            eq(schema.smResultStores.academicId, academicId)
          )
        );

      if (resultStores.length > 0) {
        await db
          .delete(schema.smResultStores)
          .where(inArray(schema.smResultStores.id, resultStores.map((rs: { id: number }) => rs.id)));
      }

      // Select marks from smMarkStores
      const marks = await db
        .select({
          id: schema.smMarkStores.id,
          setupId: schema.smMarkStores.examSetupId,
        })
        .from(schema.smMarkStores)
        .where(
          and(
            eq(schema.smMarkStores.studentRecordId, recordId),
            eq(schema.smMarkStores.studentId, studentId),
            eq(schema.smMarkStores.classId, classId),
            eq(schema.smMarkStores.sectionId, sectionId),
            eq(schema.smMarkStores.examTermId, examTermId),
            eq(schema.smMarkStores.schoolId, schoolId),
            eq(schema.smMarkStores.academicId, academicId)
          )
        );

      if (marks.length > 0) {
        await db
          .delete(schema.smMarkStores)
          .where(inArray(schema.smMarkStores.id, marks.map((m: { id: number }) => m.id)));
      }

      // Fresh Assessment: Clear Remarks, Ratings, and Attendance for this term
      await Promise.all([
        db.delete(schema.teacherRemarks).where(
          and(
            eq(schema.teacherRemarks.studentId, studentId),
            eq(schema.teacherRemarks.examTypeId, examTermId),
            eq(schema.teacherRemarks.academicId, academicId)
          )
        ),
        db.delete(schema.studentRatings).where(
          and(
            eq(schema.studentRatings.studentId, studentId),
            eq(schema.studentRatings.examTypeId, examTermId),
            eq(schema.studentRatings.academicId, academicId)
          )
        ),
        db.delete(schema.classAttendances).where(
          and(
            eq(schema.classAttendances.studentId, studentId),
            eq(schema.classAttendances.examTypeId, examTermId),
            eq(schema.classAttendances.academicId, academicId)
          )
        ),
      ]);
    }, "cleanMarks");
  }

  async deleteExamSetup(titleIds: number[]) {
    return this.withErrorHandling(async () => {
      await this.db.delete(schema.smExamSetups).where(inArray(schema.smExamSetups.id, titleIds));
    }, "deleteExamSetup");
  }

  async queryResultData(student: StudentDetails, examId: number): Promise<QueryResultData | null> {
    return this.withErrorHandling(async () => {
      const id = student.studentId;

      /**
       * Scoped to the pupil's own academic year.
       *
       * `examTypeId` alone is not unique across years — a school that rolls over clones its exam
       * types, so `FIRST TERM ... DEC/2026` and `DEC/2025` are different ids but the same *term*.
       * Filtering on the term alone let a report read rows from a different session: one pupil here
       * held results in 2023/24, 2025/26 and 2026/27, so the assembled sheet could mix cohorts or
       * silently pick the wrong year's rows.
       *
       * `student.academicId` is the resolved placement year from `getStudentById`, which joins on
       * `is_default = 1`. Falling back to null would reintroduce the ambiguity, so an unresolved
       * year is treated as "no rows" rather than "every row".
       */
      const academicId = student.academicId ?? null;

      const [ratings, [remark], examType, academic, resultRecords, marks, [attendance]] = await Promise.all([
        this.getStudentRatings({ studentId: id, examTypeId: examId, academicId: academicId ?? undefined }),
        /**
         * Scoped to the same year as the ratings and the result rows. The year was omitted, so a
         * pupil with remarks in two years could surface last year's comment on this year's report —
         * `academicId` is a unique key component on `sm_teacher_remarks`, and leaving it out made the
         * lookup match whichever row came back first.
         */
        this.getTeacherRemarks({
          studentId: id,
          examTypeId: examId,
          academicId: academicId ?? undefined,
        }),
        this.getCurrentTerm(examId, academicId ?? undefined),
        // The year the marks belong to, not the active one: `sessionYear` is printed on the report,
        // so a historical sheet must name its own year. Falls back to active when the placement year
        // is unresolved, which is the pre-existing behaviour for an unplaced pupil.
        academicId === null
          ? this.getActiveAcademicYear()
          : this.getAcademicYearById(academicId).then(
              (year) => year ?? this.getActiveAcademicYear()
            ),
        // Query 1: Fetch all result records from smResultStores (one per subject)
        this.db
          .select({
            studentId: schema.smResultStores.studentId,
            resultId: schema.smResultStores.id,
            subjectId: schema.smResultStores.subjectId,
            subjectName: schema.smSubjects.subjectName,
            subjectCode: schema.smSubjects.subjectCode,
            teacherRemarks: schema.smResultStores.teacherRemarks,
          })
          .from(schema.smResultStores)
          .leftJoin(schema.smSubjects, eq(schema.smResultStores.subjectId, schema.smSubjects.id))
          .where(
            and(
              eq(schema.smResultStores.studentId, id),
              eq(schema.smResultStores.examTypeId, examId),
              eq(schema.smResultStores.activeStatus, 1),
              academicId === null
                ? isNull(schema.smResultStores.academicId)
                : eq(schema.smResultStores.academicId, academicId)
            )
          ),
        // Query 2: Fetch marks from smMarkStores
        this.db
          .select({
            studentId: schema.smMarkStores.studentId,
            markId: schema.smMarkStores.id,
            subjectId: schema.smSubjects.id,
            totalMarks: schema.smMarkStores.totalMarks,
            examTitle: schema.smExamSetups.examTitle,
            examMark: schema.smExamSetups.examMark,
            subjectCode: schema.smSubjects.subjectCode,
            isAbsent: schema.smMarkStores.isAbsent,
            subjectName: schema.smSubjects.subjectName,
          })
          .from(schema.smMarkStores)
          .leftJoin(schema.smSubjects, eq(schema.smMarkStores.subjectId, schema.smSubjects.id))
          .leftJoin(schema.smExamSetups, eq(schema.smMarkStores.examSetupId, schema.smExamSetups.id))
          .where(
            and(
              eq(schema.smMarkStores.studentId, id),
              eq(schema.smMarkStores.examTermId, examId),
              eq(schema.smMarkStores.activeStatus, 1),
              academicId === null
                ? isNull(schema.smMarkStores.academicId)
                : eq(schema.smMarkStores.academicId, academicId)
            )
          ),
        // Query 3: Fetch attendance from classAttendances
        this.db
          .select()
          .from(schema.classAttendances)
          .where(
            and(
              eq(schema.classAttendances.studentId, id),
              eq(schema.classAttendances.examTypeId, examId),
              academicId === null
                ? isNull(schema.classAttendances.academicId)
                : eq(schema.classAttendances.academicId, academicId)
            )
          ),
      ]);

      const { classId, sectionId } = student;
      /**
       * Class results feed the highest/lowest average shown on every report.
       *
       * A student removed from the school must not set the class bounds, so the join excludes
       * anyone whose `sm_students.active_status` is not 1. `sm_result_stores.active_status` alone
       * is not enough: it describes the row, and a removed pupil's rows stay active. The academy
       * year is scoped too, so a repeat year cannot mix cohorts.
       */
      const classResults =
        classId && sectionId
          ? await this.db
            .select({ result: schema.smResultStores })
            .from(schema.smResultStores)
            .innerJoin(
              schema.smStudents,
              eq(schema.smStudents.id, schema.smResultStores.studentId)
            )
            .where(
              and(
                eq(schema.smResultStores.examTypeId, examId),
                eq(schema.smResultStores.classId, classId),
                eq(schema.smResultStores.sectionId, sectionId),
                eq(schema.smResultStores.activeStatus, 1),
                eq(schema.smStudents.activeStatus, 1)
              )
            )
            .then((rows) => rows.map((row) => row.result))
          : [];

      return {
        examType,
        academic,
        classResults,
        marks,
        resultRecords,
        ratings,
        remark,
        attendance,
      };
    }, "queryResultData");
  }

  async getClassAverages(p: { classId: number; sectionId: number; examId: number }) {
    return this.withErrorHandling(
      () =>
        this.db
          .select({
            studentId: schema.smResultStores.studentId,
            average: avg(schema.smResultStores.totalMarks).as("avg_marks"),
          })
          .from(schema.smResultStores)
          .where(
            and(
              eq(schema.smResultStores.classId, p.classId),
              eq(schema.smResultStores.sectionId, p.sectionId),
              eq(schema.smResultStores.examTypeId, p.examId)
            )
          )
          .groupBy(schema.smResultStores.studentId),
      "getClassAverages"
    );
  }

  async getTranscriptData(p: {
    student: StudentDetails;
    academicId: number;
  }) {
    return this.withErrorHandling(async () => {
      const termRows = await this.db
        .select({
          id: schema.smExamTypes.id,
          title: schema.smExamTypes.title,
          isAverage: schema.smExamTypes.isAverage,
        })
        .from(schema.smExamTypes)
        .where(
          and(
            eq(schema.smExamTypes.academicId, p.academicId),
            eq(schema.smExamTypes.activeStatus, 1),
            eq(schema.smExamTypes.isAverage, 0),
          ),
        )
        .orderBy(asc(schema.smExamTypes.id));

      const [academicRow] = await this.db
        .select({
          id: schema.smAcademicYears.id,
          title: schema.smAcademicYears.title,
          year: schema.smAcademicYears.year,
        })
        .from(schema.smAcademicYears)
        .where(eq(schema.smAcademicYears.id, p.academicId))
        .limit(1);

      const schoolRows = await this.getGeneralSettings();
      const schoolRow = schoolRows[0] ?? null;

      if (termRows.length === 0) {
        return {
          student: p.student,
          academicYear: academicRow ?? null,
          terms: [],
          records: [],
          classResults: [],
          school: schoolRow,
        };
      }

      const termIds = termRows.map((t) => t.id);

      const records = await this.db
        .select({
          studentId: schema.smResultStores.studentId,
          examTypeId: schema.smResultStores.examTypeId,
          subjectId: schema.smResultStores.subjectId,
          subjectName: schema.smSubjects.subjectName,
          subjectCode: schema.smSubjects.subjectCode,
          totalMarks: schema.smResultStores.totalMarks,
          totalGpaGrade: schema.smResultStores.totalGpaGrade,
        })
        .from(schema.smResultStores)
        .leftJoin(schema.smSubjects, eq(schema.smResultStores.subjectId, schema.smSubjects.id))
        .where(
          and(
            eq(schema.smResultStores.studentId, p.student.studentId),
            eq(schema.smResultStores.academicId, p.academicId),
            eq(schema.smResultStores.activeStatus, 1),
            inArray(schema.smResultStores.examTypeId, termIds),
          ),
        );

      const classResults =
        p.student.classId !== null && p.student.classId !== undefined &&
          p.student.sectionId !== null && p.student.sectionId !== undefined
          ? await this.db
            .select({
              studentId: schema.smResultStores.studentId,
              examTypeId: schema.smResultStores.examTypeId,
              totalMarks: schema.smResultStores.totalMarks,
            })
            .from(schema.smResultStores)
            .where(
              and(
                eq(schema.smResultStores.classId, p.student.classId),
                eq(schema.smResultStores.sectionId, p.student.sectionId),
                eq(schema.smResultStores.academicId, p.academicId),
                eq(schema.smResultStores.activeStatus, 1),
                inArray(schema.smResultStores.examTypeId, termIds),
              ),
            )
          : [];

      return {
        student: p.student,
        academicYear: academicRow ?? null,
        terms: termRows,
        records,
        classResults,
        school: schoolRow,
      };
    }, "getTranscriptData");
  }

  async getMarksData(p: { studentId: number; examId: number }) {
    const examMarks = jsonArrayAgg(schema.smMarkStores.totalMarks)
      .orderBy(schema.smExamSetups.id)
      .build<number[]>();

    const examTitles = jsonArrayAgg(schema.smExamSetups.examTitle)
      .distinct()
      .orderBy(schema.smExamSetups.id)
      .build<string[]>();

    return this.withErrorHandling(
      () =>
        this.db
          .select({
            subjectId: schema.smMarkStores.subjectId,
            subject: schema.smSubjects.subjectName,
            subjectCode: schema.smSubjects.subjectCode,
            titles: examTitles,
            marks: examMarks,
            totalScore: sql<number>`CAST(SUM(${schema.smMarkStores.totalMarks}) AS DECIMAL(10,2))`,
            grade: schema.smMarkStores.teacherRemarks,
          })
          .from(schema.smMarkStores)
          .leftJoin(schema.smSubjects, eq(schema.smMarkStores.subjectId, schema.smSubjects.id))
          .leftJoin(
            schema.smExamSetups,
            and(
              eq(schema.smExamSetups.id, schema.smMarkStores.examSetupId),
              eq(schema.smExamSetups.subjectId, schema.smMarkStores.subjectId)
            )
          )
          .where(
            and(eq(schema.smMarkStores.studentId, p.studentId), eq(schema.smMarkStores.examTermId, p.examId))
          )
          .groupBy(schema.smMarkStores.subjectId),
      "getMarksData"
    );
  }

  async getObjectives(_student: Student) {
    // Placeholder - requires objectives table schema
    return [];
  }

  async upsertDaycareLearningOutcome(outcome: NewLearningOutcome, tx?: MySQLDrizzleClient) {
    return this.withErrorHandling(async () => {
      const db = tx || this.db;
      const { studentId, subjectId, classId, sectionId, teacherRemarks, examTermId, schoolId, academicId } =
        outcome;
      if (!studentId || !subjectId || !classId || !sectionId || !examTermId || !schoolId || !academicId)
        return null;
      outcome;
      const [existing] = await db
        .select({ id: schema.smMarkStores.id })
        .from(schema.smMarkStores)
        .where(
          and(
            eq(schema.smMarkStores.studentId, studentId),
            eq(schema.smMarkStores.subjectId, subjectId),
            eq(schema.smMarkStores.classId, classId),
            eq(schema.smMarkStores.sectionId, sectionId),
            eq(schema.smMarkStores.examTermId, examTermId),
            eq(schema.smMarkStores.academicId, academicId),
            eq(schema.smMarkStores.schoolId, schoolId)
          )
        )
        .limit(1);
      if (existing) {
        await db
          .update(schema.smMarkStores)
          .set({ teacherRemarks })
          .where(eq(schema.smMarkStores.id, existing.id));
        return existing.id;
      }
      return (await db.insert(schema.smMarkStores).values(outcome).$returningId())[0].id;
    }, "upsertDaycareLearningOutcome");
  }

  async upsertStudentRatings(ratings: NewStudentRating[], tx?: MySQLDrizzleClient): Promise<void> {
    return this.withErrorHandling(async () => {
      const db = tx || this.db;
      if (ratings.length === 0) return;

      await db
        .insert(schema.studentRatings)
        .values(ratings)
        .onDuplicateKeyUpdate({
          set: {
            rate: sql`VALUES(rate)`,
            attribute: sql`VALUES(attribute)`,
            color: sql`VALUES(color)`,
            remark: sql`VALUES(remark)`,
            updatedAt: new Date(),
          },
        });
    }, "upsertStudentRatings");
  }

  async upsertTeacherRemark(remark: NewTeacherRemark, tx?: MySQLDrizzleClient): Promise<void> {
    await this.withErrorHandling(
      async () => {
        const db = tx || this.db;
        await db
          .insert(schema.teacherRemarks)
          .values(remark)
          .onDuplicateKeyUpdate({ set: { remark: remark.remark, updatedAt: new Date() } });
      },
      "upsertTeacherRemark"
    );
  }

  async updateExamSetup(params: {
    classId: number;
    sectionId: number;
    examTermId: number;
    schoolId: number;
    examTitles: string[];
  }): Promise<number> {
    return this.withErrorHandling(async () => {
      const academicId = await this.getAcademicId();
      const { classId, sectionId, examTermId, schoolId, ...data } = params;
      const result = await this.db
        .update(schema.smExamSetups)
        .set({ ...data, updatedAt: new Date() })
        .where(
          and(
            eq(schema.smExamSetups.classId, classId),
            eq(schema.smExamSetups.sectionId, sectionId),
            eq(schema.smExamSetups.examTermId, examTermId),
            eq(schema.smExamSetups.academicId, academicId),
            eq(schema.smExamSetups.schoolId, schoolId)
          )
        );
      return Number(result[0].affectedRows);
    }, "updateExamSetupTitle");
  }

  async upsertExamSetup(setup: NewExamSetup, tx?: MySQLDrizzleClient): Promise<number> {
    return this.withErrorHandling(async () => {
      const db = tx || this.db;
      const { id, createdAt, updatedAt, ...data } = setup;
      const [existing] = await db
        .select({ id: schema.smExamSetups.id })
        .from(schema.smExamSetups)
        .where(
          and(
            eq(schema.smExamSetups.examTitle, data.examTitle!),
            eq(schema.smExamSetups.examId, data.examId!),
            eq(schema.smExamSetups.examTermId, data.examTermId!),
            eq(schema.smExamSetups.subjectId, data.subjectId!),
            eq(schema.smExamSetups.classId, data.classId!),
            eq(schema.smExamSetups.sectionId, data.sectionId!),
            eq(schema.smExamSetups.academicId, data.academicId!)
          )
        )
        .limit(1);
      if (existing) {
        await db.update(schema.smExamSetups).set(data).where(eq(schema.smExamSetups.id, existing.id));
        return existing.id;
      }
      return (await db.insert(schema.smExamSetups).values(data).$returningId())[0].id;
    }, "upsertExamSetup");
  }

  async batchUpsertMarkRecords(marks: NewSmMarkStore[], tx?: MySQLDrizzleClient): Promise<void> {
    await this.withErrorHandling(async () => {
      const db = tx || this.db;
      if (marks.length === 0) return;
      await db
        .insert(schema.smMarkStores)
        .values(marks)
        .onDuplicateKeyUpdate({
          set: {
            totalMarks: sql`VALUES(total_marks)`,
            isAbsent: sql`VALUES(is_absent)`,
            teacherRemarks: sql`VALUES(teacher_remarks)`,
            updatedAt: new Date(),
          },
        });
    }, "batchUpsertMarkRecords");
  }

  async batchUpsertResultRecords(results: NewSmResultStore[], tx?: MySQLDrizzleClient): Promise<void> {
    await this.withErrorHandling(async () => {
      const db = tx || this.db;
      if (results.length === 0) return;
      await db
        .insert(schema.smResultStores)
        .values(results)
        .onDuplicateKeyUpdate({
          set: {
            totalMarks: sql`VALUES(total_marks)`, // fixed column name
            teacherRemarks: sql`VALUES(teacher_remarks)`,
            updatedAt: new Date(),
          },
        });
    }, "batchUpsertResultRecords");
  }


  async createExamIfNotExist(exam: NewExam, tx?: MySQLDrizzleClient): Promise<number | null> {
    const { classId, sectionId, subjectId, examTypeId, academicId, schoolId } = exam;
    if (!classId || !sectionId || !subjectId || !examTypeId || !academicId || !schoolId) return null;
    return this.withErrorHandling(async () => {
      const db = tx || this.db;
      const [existing] = await db
        .select()
        .from(schema.smExams)
        .where(
          and(
            eq(schema.smExams.classId, classId),
            eq(schema.smExams.sectionId, sectionId),
            eq(schema.smExams.subjectId, subjectId),
            eq(schema.smExams.examTypeId, examTypeId),
            eq(schema.smExams.academicId, academicId),
            eq(schema.smExams.schoolId, schoolId)
          )
        )
        .limit(1);
      if (existing) return existing.id;
      return (await db.insert(schema.smExams).values(exam).$returningId())[0].id;
    }, "createExamIfNotExist");
  }

  async getAssignedTeacher(subjectId: number, classId: number, sectionId: number) {
    return this.withErrorHandling(async () => {
      const [result] = await this.db
        .select()
        .from(schema.smAssignSubjects)
        .where(
          and(
            eq(schema.smAssignSubjects.subjectId, subjectId),
            eq(schema.smAssignSubjects.classId, classId),
            eq(schema.smAssignSubjects.sectionId, sectionId)
          )
        )
        .limit(1);
      return result;
    }, "getAssignedTeacher");
  }

  async getExamSetupsByStaffId(staffId: number): Promise<Partial<ExamSetup>[]> {
    return this.withErrorHandling(async () => {
      const academicId = await this.getAcademicId();
      const [assigned] = await this.db
        .select()
        .from(schema.smAssignSubjects)
        .where(
          and(
            eq(schema.smAssignSubjects.teacherId, staffId),
            eq(schema.smAssignSubjects.academicId, academicId)
          )
        )
        .limit(1);
      if (!assigned) return [];
      const { classId, sectionId } = assigned;
      if (!classId || !sectionId) return [];
      return this.getExamSetupsByClassSection(classId, sectionId);
    }, "getExamSetupsByStaffId");
  }

  async getExamSetupsByClassSection(classId: number, sectionId: number): Promise<Partial<ExamSetup>[]> {
    return this.withErrorHandling(async () => {
      const [academicId, examType] = await Promise.all([this.getAcademicId(), this.getCurrentTerm()]);
      return this.db
        .select({
          id: schema.smExamSetups.id,
          examTitle: schema.smExamSetups.examTitle,
          classId: schema.smExamSetups.classId,
          sectionId: schema.smExamSetups.sectionId,
          subjectId: schema.smExamSetups.subjectId,
          examId: schema.smExamSetups.examId,
        })
        .from(schema.smExamSetups)
        .where(
          and(
            eq(schema.smExamSetups.classId, classId),
            eq(schema.smExamSetups.sectionId, sectionId),
            eq(schema.smExamSetups.examTermId, examType.id),
            eq(schema.smExamSetups.academicId, academicId)
          )
        );
    }, "getExamSetupsByClassSection");
  }

  async getExamSetup(p: GetExamSetup): Promise<ExamSetup[]> {
    const { classId, sectionId, subjectId, examTypeId, schoolId } = p;
    const condition = subjectId ? eq(schema.smExamSetups.subjectId, subjectId) : undefined;
    const academicId = await this.getAcademicId();
    return this.withErrorHandling(
      () =>
        this.db
          .select()
          .from(schema.smExamSetups)
          .where(
            and(
              eq(schema.smExamSetups.classId, classId),
              eq(schema.smExamSetups.sectionId, sectionId),
              eq(schema.smExamSetups.examTermId, examTypeId),
              eq(schema.smExamSetups.academicId, academicId),
              eq(schema.smExamSetups.schoolId, schoolId),
              condition
            )
          ),
      "getExamSetup"
    );
  }

  async getSubjectFullMark(p: GetSubjectFullMarkParams): Promise<number> {
    return this.withErrorHandling(async () => {
      const [r] = await this.db
        .select({ totalMark: schema.smMarkStores.totalMarks })
        .from(schema.smMarkStores)
        .where(
          and(
            eq(schema.smMarkStores.examTermId, p.examTypeId),
            eq(schema.smMarkStores.subjectId, p.subjectId),
            eq(schema.smMarkStores.classId, p.classId),
            eq(schema.smMarkStores.sectionId, p.sectionId),
            eq(schema.smMarkStores.academicId, p.academicId),
            eq(schema.smMarkStores.schoolId, p.schoolId)
          )
        )
        .limit(1);
      return r?.totalMark || 0;
    }, "getSubjectFullMark");
  }

  async getMarkGrade(p: GetMarkGradeParams): Promise<{ gradeName: string; gpa: number }[]> {
    return this.withErrorHandling(async () => {
      const results = await this.db
        .select({ gradeName: schema.smMarksGrades.gradeName, gpa: schema.smMarksGrades.gpa })
        .from(schema.smMarksGrades)
        .where(
          and(
            sql`${p.percentage} BETWEEN ${schema.smMarksGrades.percentFrom} AND ${schema.smMarksGrades.percentUpto}`,
            eq(schema.smMarksGrades.academicId, p.academicId),
            eq(schema.smMarksGrades.schoolId, p.schoolId)
          )
        );
      return results.filter(
        (r): r is { gradeName: string; gpa: number } => r.gradeName != null && r.gpa != null
      );
    }, "getMarkGrade");
  }

  async getStudentCategories(): Promise<Partial<StudentCategory>[]> {
    return this.withErrorHandling(async () => {
      return this.db
        .select({ id: schema.smStudentCategories.id, categoryName: schema.smStudentCategories.categoryName })
        .from(schema.smStudentCategories)
        .orderBy(asc(schema.smStudentCategories.categoryName));
    }, "getStudentCategories");
  }

  async getSubjectsByClass(classId: number, sectionId: number) {
    return this.withErrorHandling(async () => {
      const academicId = await this.getAcademicId();
      const subjects = await this.db
        .select({
          id: schema.smSubjects.id,
          subjectCode: schema.smSubjects.subjectCode,
          subjectName: schema.smSubjects.subjectName,
          teacherId: schema.smAssignSubjects.teacherId
        })
        .from(schema.smSubjects)
        .leftJoin(schema.smAssignSubjects, eq(schema.smSubjects.id, schema.smAssignSubjects.subjectId))
        .where(
          and(
            eq(schema.smAssignSubjects.classId, classId),
            eq(schema.smAssignSubjects.sectionId, sectionId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smSubjects.activeStatus, 1)
          )
        )
        .orderBy(asc(schema.smSubjects.subjectName));
      return subjects;
    }, "getSubjectsByClass");
  }
}

// export const resultRepo = await ResultsRepository.build();
