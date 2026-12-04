import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { BaseRepository, type MySQLDrizzleClient } from "./base.repo";
import {
  chatGroups,
  smAssignSubjects,
  smClassSections,
  smClasses,
  smExamSetups,
  smExams,
  smExamTypes,
  smMarkStores,
  smMarksGrades,
  smSections,
  smStudentCategories,
  smStudents,
  smSubjects,
  smResultStores,
  studentRecords,
} from "../db/sms-schema";
import {
  buildLadderEdges,
  markRequirementMet,
  missingRungs,
  isRepeatClass,
  nextLadderClass,
  nextTermTitle,
  normalizeClassName,
  type LadderClassRow,
} from "../people/class-ladder";

/** Compare subject codes ignoring punctuation and spacing (`INT. SCI` == `INTSCI`). */
const normalizeSubjectCode = (code: string | null | undefined): string =>
  (code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export interface BootstrapClassRow {
  id: number;
  className: string | null;
  activeStatus: number;
}

export interface PromotionCandidate {
  studentId: number;
  studentName: string | null;
  admissionNo: number | null;
  classId: number;
  sectionId: number;
  className: string | null;
  sectionName: string | null;
  categoryName: string | null;
  /** Resolved promotion target in the *new* year, or `null` when terminal. */
  nextClassId: number | null;
  nextClassName: string | null;
  /** Target section id matched by name in the new year; `null` when that section is missing. */
  nextSectionId: number | null;
  /**
   * What happens to this pupil:
   *   `promote`  move up the ladder
   *   `repeat`   stay in the same class in the new year (DAYCARE, or a teacher's hold-back)
   *   `graduate` no further class
   */
  outcome: "promote" | "repeat" | "graduate";
  /**
   * The class repeats by policy — DAYCARE. Its pupils are still carried forward; they simply do
   * not change class, so their teacher has a roster to record learning outcomes against.
   */
  repeatsByPolicy: boolean;
  /** An active `sm_result_stores` row for the year — the computed subject totals. */
  hasCommittedResults: boolean;
  /** An active `sm_mark_stores` row for the year — the marks a teacher actually entered. */
  hasMarks: boolean;
  /**
   * The pupil has enough evidence to be carried forward automatically:
   * results, plus marks unless the category is marks-less by design (DAYCARE).
   */
  examComplete: boolean;
  /**
   * Already has a current record in the target year. Re-runs leave these untouched, which is what
   * makes the bootstrap safe to run again for pupils who were missed.
   */
  alreadyPlacedInTarget: boolean;
}

export interface PreflightReport {
  sourceYearId: number;
  sourceYearTitle: string;
  targetYearId: number | null;
  targetYearTitle: string;
  targetExists: boolean;
  /** True when the target already has class rows — the run must resume, not re-clone. */
  targetHasStructure: boolean;
  sourceClasses: BootstrapClassRow[];
  /** Ladder rungs with a class row in the source year. */
  ladderComplete: boolean;
  missingRungs: string[];
  candidates: PromotionCandidate[];
  /** What the run was asked to do. In structure-only mode every candidate count is zero. */
  mode: "structure-only" | "promote";
  counts: {
    promote: number;
    /** DAYCARE pupils carried into a fresh same-class record. */
    repeat: number;
    graduate: number;
    withoutResults: number;
    /** Has a result row but no marks behind it — not auto-selected. */
    incompleteExams: number;
    /** Already have a current record in the target year — a re-run leaves them alone. */
    alreadyPlaced: number;
    selected: number;
  };
  blockers: string[];
}

/**
 * Read-only preflight + the clone primitives for the new-year pipeline.
 *
 * Every method that writes takes the transaction client so the whole bootstrap either commits or
 * disappears. Nothing here deletes: graduation flips flags on `student_records`.
 */
export class YearBootstrapRepository extends BaseRepository {
  /** Classes for one academic year, ordered so the wizard reads like the ladder. */
  async listClasses(
    academicId: number,
    tx: MySQLDrizzleClient = this.db
  ): Promise<BootstrapClassRow[]> {
    return this.withErrorHandling(async () => {
      const rows = await tx
        .select({
          id: smClasses.id,
          className: smClasses.className,
          activeStatus: smClasses.activeStatus,
        })
        .from(smClasses)
        .where(and(eq(smClasses.academicId, academicId), eq(smClasses.schoolId, this.tenant.schoolId)))
        .orderBy(smClasses.id);
      return rows;
    }, "listClasses");
  }

  /**
   * Resolve every class in `academicId` to its successor **within that same year** and persist the
   * three progression columns. Successors are resolved against the year's own rows by name, so a
   * `next_class_id` can never point across academic years.
   */
  async seedClassProgression(
    academicId: number,
    tx: MySQLDrizzleClient = this.db
  ): Promise<{ updated: number; terminal: number; unknown: number }> {
    return this.withErrorHandling(async () => {
      const rows = await tx
        .select({ id: smClasses.id, className: smClasses.className })
        .from(smClasses)
        .where(and(eq(smClasses.academicId, academicId), eq(smClasses.schoolId, this.tenant.schoolId)));

      const edges = buildLadderEdges(rows as LadderClassRow[]);
      let updated = 0;
      let terminal = 0;
      let unknown = 0;

      for (const [classId, edge] of edges) {
        if (edge.rank < 0) {
          unknown += 1;
          continue;
        }
        if (edge.toClassId === null) terminal += 1;
        await tx
          .update(smClasses)
          .set({ nextClassId: edge.toClassId, sortOrder: edge.sortOrder, rank: edge.rank })
          .where(and(eq(smClasses.id, classId), eq(smClasses.academicId, academicId)));
        updated += 1;
      }

      return { updated, terminal, unknown };
    }, "seedClassProgression");
  }

  /**
   * Every pupil who could be promoted into the target year, with their resolved destination.
   *
   * The destination is resolved **by class name through the ladder**, never by id. Class ids are
   * per-academic-year (`LOWER BASIC 2` is id 18 in 2025/2026 and a brand-new id in 2026/2027), so
   * any id-based lookup across years either misses or — worse — silently matches an unrelated class.
   *
   * `nextClassName` therefore comes from the ladder rather than from the source year's rows, which
   * is what makes `MIDDLE BASIC 6 → UPPER BASIC 7` resolve even though UPPER BASIC 7 does not
   * exist in the source year. A rung the ladder knows but the target year lacks leaves
   * `nextClassId` null and is reported as a blocker, not mistaken for graduation.
   */
  async buildCandidates(params: {
    schoolId: number;
    sourceAcademicId: number;
    /**
     * `null` when the target year does not exist yet. `alreadyPlacedInTarget` is then always false —
     * comparing against the source year would mark every pupil as already done.
     */
    targetAcademicId: number | null;
    targetClasses: readonly BootstrapClassRow[];
    targetSections: readonly { id: number; sectionName: string | null }[];
    /** Join the bootstrap transaction so the freshly cloned classes are visible. */
    tx?: MySQLDrizzleClient;
  }): Promise<PromotionCandidate[]> {
    return this.withErrorHandling(async () => {
      const { schoolId, sourceAcademicId } = params;
      const tx = params.tx ?? this.db;

      const rows = await tx
        .select({
          studentId: studentRecords.studentId,
          studentName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
          classId: studentRecords.classId,
          sectionId: studentRecords.sectionId,
          className: smClasses.className,
          sectionName: smSections.sectionName,
          categoryName: smStudentCategories.categoryName,
        })
        .from(studentRecords)
        .innerJoin(smStudents, eq(smStudents.id, studentRecords.studentId))
        .leftJoin(smClasses, eq(smClasses.id, studentRecords.classId))
        .leftJoin(smSections, eq(smSections.id, studentRecords.sectionId))
        .leftJoin(smStudentCategories, eq(smStudentCategories.id, smStudents.studentCategoryId))
        .where(
          and(
            eq(studentRecords.schoolId, schoolId),
            eq(studentRecords.academicId, sourceAcademicId),
            eq(studentRecords.isDefault, 1),
            eq(studentRecords.activeStatus, 1),
            eq(studentRecords.isGraduate, 0),
            eq(smStudents.activeStatus, 1)
          )
        )
        .orderBy(smClasses.className, smSections.sectionName, smStudents.fullName);

      if (rows.length === 0) return [];

      /**
       * "Genuinely sat the exams this year" needs **both** halves of the assessment pipeline:
       *
       *   sm_result_stores  the computed subject totals (what class averages read)
       *   sm_mark_stores    the individual marks the teacher actually entered
       *
       * A result row on its own can exist with no marks behind it — placeholder rows written with
       * `total_marks = 0`, or a half-finished write — and promoting on that alone would carry a
       * pupil forward who never sat the term.
       *
       * DAYCARE is exempt from the marks half **only**: those pupils are assessed on learning
       * outcomes, so `sm_mark_stores` is empty for them by design and demanding it would exclude
       * every baby in the school. That exemption is about the data shape, not about promotion —
       * DAYCARE repeats by policy and is still carried forward — see `isRepeatClass`.
       */
      const [resultRows, markRows] = await Promise.all([
        tx
          .selectDistinct({ studentId: smResultStores.studentId })
          .from(smResultStores)
          .where(
            and(
              eq(smResultStores.schoolId, schoolId),
              eq(smResultStores.academicId, sourceAcademicId),
              eq(smResultStores.activeStatus, 1)
            )
          ),
        tx
          .selectDistinct({ studentId: smMarkStores.studentId })
          .from(smMarkStores)
          .where(
            and(
              eq(smMarkStores.schoolId, schoolId),
              eq(smMarkStores.academicId, sourceAcademicId),
              eq(smMarkStores.activeStatus, 1)
            )
          ),
      ]);
      const withResults = new Set(resultRows.map((row) => row.studentId));
      const withMarks = new Set(markRows.map((row) => row.studentId));

      /**
       * Pupils who already have a current record in the target year. A re-run must leave these
       * completely alone — that is what makes the bootstrap safe to run again for stragglers
       * without disturbing placements already made.
       */
      const alreadyPlacedRows =
        params.targetAcademicId === null
          ? []
          : await tx
              .selectDistinct({ studentId: studentRecords.studentId })
              .from(studentRecords)
              .where(
                and(
                  eq(studentRecords.schoolId, schoolId),
                  eq(studentRecords.academicId, params.targetAcademicId),
                  eq(studentRecords.isDefault, 1),
                  eq(studentRecords.activeStatus, 1)
                )
              );
      const alreadyPlaced = new Set(alreadyPlacedRows.map((row) => row.studentId));

      const targetByName = new Map<string, BootstrapClassRow>();
      for (const row of params.targetClasses) {
        const name = normalizeClassName(row.className);
        if (name !== "" && !targetByName.has(name)) targetByName.set(name, row);
      }
      // Sections are matched by name across years — `A` in 2025/2026 is `A` in 2026/2027.
      const sectionByName = new Map<string, number>();
      for (const section of params.targetSections) {
        const name = normalizeClassName(section.sectionName);
        if (name !== "" && !sectionByName.has(name)) sectionByName.set(name, section.id);
      }

      const candidates: PromotionCandidate[] = [];
      for (const row of rows) {
        if (row.studentId === null || row.classId === null || row.sectionId === null) continue;

        // Ladder first: the successor name is a property of the class family, not of this year's
        // rows, so MIDDLE BASIC 6 resolves to UPPER BASIC 7 even before that class exists.
        const successorName = nextLadderClass(row.className);
        const destination = successorName === null ? null : targetByName.get(successorName) ?? null;
        const nextSectionId = sectionByName.get(normalizeClassName(row.sectionName)) ?? null;

        // A repeating class keeps its own name in the new year, so the destination is itself.
        const repeatsByPolicy = isRepeatClass(row.className);
        const repeatDestination = repeatsByPolicy ? targetByName.get(normalizeClassName(row.className)) ?? null : null;

        candidates.push({
          studentId: row.studentId,
          studentName: row.studentName,
          admissionNo: row.admissionNo,
          classId: row.classId,
          sectionId: row.sectionId,
          className: row.className,
          sectionName: row.sectionName,
          categoryName: row.categoryName,
          nextClassId: repeatsByPolicy ? repeatDestination?.id ?? null : destination?.id ?? null,
          nextClassName: repeatsByPolicy ? normalizeClassName(row.className) : successorName,
          nextSectionId,
          /**
           * DAYCARE repeats by policy, so its pupils are `repeat`, not `promote` and certainly not
           * excluded. Terminal means the ladder has no rung above this class; a rung the ladder
           * knows but the target year cannot supply is a *missing destination*, reported separately
           * in preflight — never silently treated as graduation.
           */
          outcome: repeatsByPolicy ? "repeat" : successorName === null ? "graduate" : "promote",
          repeatsByPolicy,
          hasCommittedResults: withResults.has(row.studentId),
          hasMarks: withMarks.has(row.studentId),
          examComplete: markRequirementMet(normalizeClassName(row.categoryName), {
            hasResults: withResults.has(row.studentId),
            hasMarks: withMarks.has(row.studentId),
          }),
          alreadyPlacedInTarget: alreadyPlaced.has(row.studentId),
        });
      }
      return candidates;
    }, "buildCandidates");
  }

  /** Section rows for a year, used to match sections across years by name. */
  async listSections(
    academicId: number,
    tx: MySQLDrizzleClient = this.db
  ): Promise<{ id: number; sectionName: string | null }[]> {
    return this.withErrorHandling(async () => {
      return tx
        .select({ id: smSections.id, sectionName: smSections.sectionName })
        .from(smSections)
        .where(eq(smSections.academicId, academicId))
        .orderBy(smSections.id);
    }, "listSections");
  }

  /**
   * Clone one year's structure into another. Returns the old→new id map, which every later stage
   * depends on — nothing may assume a class keeps its id across years.
   */
  async cloneStructure(params: {
    schoolId: number;
    sourceAcademicId: number;
    targetAcademicId: number;
    actorId: number;
    tx: MySQLDrizzleClient;
  }): Promise<{
    classMap: Map<number, number>;
    sectionMap: Map<number, number>;
    subjectMap: Map<number, number>;
    counts: { classes: number; sections: number; classSections: number; subjects: number; examTypes: number; exams: number; examSetups: number; marksGrades: number; chatGroups: number };
  }> {
    const { schoolId, sourceAcademicId, targetAcademicId, actorId, tx } = params;

    const classMap = new Map<number, number>();
    const sectionMap = new Map<number, number>();
    const subjectMap = new Map<number, number>();
    const counts = {
      classes: 0,
      sections: 0,
      classSections: 0,
      subjects: 0,
      examTypes: 0,
      exams: 0,
      examSetups: 0,
      marksGrades: 0,
      chatGroups: 0,
    };

    // --- classes ---
    // Idempotent by class name: a re-run reuses the target year's existing row instead of
    // creating a duplicate. Without this, running twice would double the class list.
    const targetClassRows = await tx
      .select({ id: smClasses.id, className: smClasses.className })
      .from(smClasses)
      .where(and(eq(smClasses.academicId, targetAcademicId), eq(smClasses.schoolId, schoolId)));
    const targetClassByName = new Map(
      targetClassRows.map((row) => [normalizeClassName(row.className), row.id])
    );

    const sourceClasses = await tx
      .select()
      .from(smClasses)
      .where(and(eq(smClasses.academicId, sourceAcademicId), eq(smClasses.schoolId, schoolId)));
    for (const row of sourceClasses) {
      const existingId = targetClassByName.get(normalizeClassName(row.className));
      if (existingId !== undefined) {
        classMap.set(row.id, existingId);
        continue;
      }
      const [inserted] = await tx
        .insert(smClasses)
        .values({
          className: row.className,
          passMark: row.passMark,
          activeStatus: row.activeStatus,
          schoolId,
          academicId: targetAcademicId,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .$returningId();
      classMap.set(row.id, inserted.id);
      targetClassByName.set(normalizeClassName(row.className), inserted.id);
      counts.classes += 1;
    }

    // --- sections ---
    const targetSectionRows = await tx
      .select({ id: smSections.id, sectionName: smSections.sectionName })
      .from(smSections)
      .where(and(eq(smSections.academicId, targetAcademicId), eq(smSections.schoolId, schoolId)));
    const targetSectionByName = new Map(
      targetSectionRows.map((row) => [normalizeClassName(row.sectionName), row.id])
    );

    const sourceSections = await tx
      .select()
      .from(smSections)
      .where(and(eq(smSections.academicId, sourceAcademicId), eq(smSections.schoolId, schoolId)));
    for (const row of sourceSections) {
      const existingId = targetSectionByName.get(normalizeClassName(row.sectionName));
      if (existingId !== undefined) {
        sectionMap.set(row.id, existingId);
        continue;
      }
      const [inserted] = await tx
        .insert(smSections)
        .values({
          sectionName: row.sectionName,
          activeStatus: row.activeStatus,
          schoolId,
          academicId: targetAcademicId,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .$returningId();
      sectionMap.set(row.id, inserted.id);
      targetSectionByName.set(normalizeClassName(row.sectionName), inserted.id);
      counts.sections += 1;
    }

    // --- class/section pairings ---
    const existingPairs = await tx
      .select({ classId: smClassSections.classId, sectionId: smClassSections.sectionId })
      .from(smClassSections)
      .where(
        and(eq(smClassSections.academicId, targetAcademicId), eq(smClassSections.schoolId, schoolId))
      );
    const pairKey = (classId: number | null, sectionId: number | null) => `${classId ?? 0}:${sectionId ?? 0}`;
    const existingPairKeys = new Set(existingPairs.map((row) => pairKey(row.classId, row.sectionId)));

    const sourcePairs = await tx
      .select()
      .from(smClassSections)
      .where(
        and(eq(smClassSections.academicId, sourceAcademicId), eq(smClassSections.schoolId, schoolId))
      );
    for (const row of sourcePairs) {
      const classId = row.classId === null ? null : classMap.get(row.classId) ?? null;
      const sectionId = row.sectionId === null ? null : sectionMap.get(row.sectionId) ?? null;
      if (classId === null) continue;
      if (existingPairKeys.has(pairKey(classId, sectionId))) continue;
      existingPairKeys.add(pairKey(classId, sectionId));
      await tx.insert(smClassSections).values({
        classId,
        sectionId,
        activeStatus: row.activeStatus,
        schoolId,
        academicId: targetAcademicId,
      });
      counts.classSections += 1;
    }

    // --- subjects ---
    const targetSubjectRows = await tx
      .select({ id: smSubjects.id, code: smSubjects.subjectCode })
      .from(smSubjects)
      .where(and(eq(smSubjects.academicId, targetAcademicId), eq(smSubjects.schoolId, schoolId)));
    const targetSubjectByCode = new Map(
      targetSubjectRows.map((row) => [normalizeSubjectCode(row.code), row.id])
    );

    const sourceSubjects = await tx
      .select()
      .from(smSubjects)
      .where(and(eq(smSubjects.academicId, sourceAcademicId), eq(smSubjects.schoolId, schoolId)));
    for (const row of sourceSubjects) {
      const existingId = targetSubjectByCode.get(normalizeSubjectCode(row.subjectCode));
      if (existingId !== undefined) {
        subjectMap.set(row.id, existingId);
        continue;
      }
      const [inserted] = await tx
        .insert(smSubjects)
        .values({
          subjectName: row.subjectName,
          subjectCode: row.subjectCode,
          passMark: row.passMark,
          subjectType: row.subjectType,
          activeStatus: row.activeStatus,
          schoolId,
          academicId: targetAcademicId,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .$returningId();
      subjectMap.set(row.id, inserted.id);
      targetSubjectByCode.set(normalizeSubjectCode(row.subjectCode), inserted.id);
      counts.subjects += 1;
    }

    // --- exam types (terms hang off the year) ---
    const sourceExamTypes = await tx
      .select()
      .from(smExamTypes)
      .where(and(eq(smExamTypes.academicId, sourceAcademicId), eq(smExamTypes.schoolId, schoolId)));
    const examTypeMap = new Map<number, number>();
    for (const row of sourceExamTypes) {
      // Titles carry the term date (`… - DEC/2025`); roll it forward so 2026/2027 does not print
      // last year's exam window on this year's reports. Untitled rows are copied as-is.
      const title = nextTermTitle(row.title) ?? row.title;
      const [inserted] = await tx
        .insert(smExamTypes)
        .values({
          title,
          activeStatus: row.activeStatus,
          isAverage: row.isAverage,
          percentage: row.percentage,
          averageMark: row.averageMark,
          percantage: row.percantage,
          schoolId,
          academicId: targetAcademicId,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .$returningId();
      examTypeMap.set(row.id, inserted.id);
      counts.examTypes += 1;
    }

    // --- exams ---
    const sourceExams = await tx
      .select()
      .from(smExams)
      .where(and(eq(smExams.academicId, sourceAcademicId), eq(smExams.schoolId, schoolId)));
    const examMap = new Map<number, number>();
    for (const row of sourceExams) {
      const classId = row.classId === null ? null : classMap.get(row.classId) ?? null;
      const sectionId = row.sectionId === null ? null : sectionMap.get(row.sectionId) ?? null;
      const subjectId = row.subjectId === null ? null : subjectMap.get(row.subjectId) ?? null;
      const examTypeId =
        row.examTypeId === null ? null : examTypeMap.get(row.examTypeId) ?? null;
      if (classId === null || subjectId === null) continue;
      const [inserted] = await tx
        .insert(smExams)
        .values({
          examMark: row.examMark,
          passMark: row.passMark,
          activeStatus: row.activeStatus,
          examTypeId,
          classId,
          sectionId,
          subjectId,
          schoolId,
          academicId: targetAcademicId,
        })
        .$returningId();
      examMap.set(row.id, inserted.id);
      counts.exams += 1;
    }

    // --- exam setups: the column definitions the scanner reads ---
    const sourceSetups = await tx
      .select()
      .from(smExamSetups)
      .where(and(eq(smExamSetups.academicId, sourceAcademicId), eq(smExamSetups.schoolId, schoolId)));
    for (const row of sourceSetups) {
      const classId = row.classId === null ? null : classMap.get(row.classId) ?? null;
      const sectionId = row.sectionId === null ? null : sectionMap.get(row.sectionId) ?? null;
      const subjectId = row.subjectId === null ? null : subjectMap.get(row.subjectId) ?? null;
      const examId = row.examId === null ? null : examMap.get(row.examId) ?? null;
      // `exam_term_id` is what `loadScanFacts` filters on. Dropping it would leave every cloned
      // setup unattached, and every scan in the new year would find zero columns.
      const examTermId =
        row.examTermId === null ? null : examTypeMap.get(row.examTermId) ?? null;
      if (classId === null || subjectId === null || examId === null) continue;
      await tx.insert(smExamSetups).values({
        examTitle: row.examTitle,
        examMark: row.examMark,
        activeStatus: row.activeStatus,
        examId,
        classId,
        subjectId,
        sectionId,
        examTermId,
        schoolId,
        academicId: targetAcademicId,
      });
      counts.examSetups += 1;
    }

    // --- grade bands ---
    const sourceGrades = await tx
      .select()
      .from(smMarksGrades)
      .where(and(eq(smMarksGrades.academicId, sourceAcademicId), eq(smMarksGrades.schoolId, schoolId)));
    for (const row of sourceGrades) {
      await tx.insert(smMarksGrades).values({
        gradeName: row.gradeName,
        gpa: row.gpa,
        from: row.from,
        up: row.up,
        percentFrom: row.percentFrom,
        percentUpto: row.percentUpto,
        description: row.description,
        activeStatus: row.activeStatus,
        schoolId,
        academicId: targetAcademicId,
        createdBy: actorId,
        updatedBy: actorId,
      });
      counts.marksGrades += 1;
    }

    /**
     * --- chat groups ---
     * `promoteStudent` moves each pupil out of their old class group and into the matching group
     * for the target year. With no target-year groups it finds nothing to join, so every promoted
     * pupil silently loses their class chat. Cloning them first is what makes that step work.
     *
     * `chat_groups.id` is a 36-char UUID, so ids cannot be reused — each clone gets a fresh one.
     */
    const sourceGroups = await tx
      .select()
      .from(chatGroups)
      .where(and(eq(chatGroups.academicId, sourceAcademicId), eq(chatGroups.schoolId, schoolId)));
    for (const row of sourceGroups) {
      await tx.insert(chatGroups).values({
        id: randomUUID(),
        name: row.name,
        description: row.description,
        photoUrl: row.photoUrl,
        privacy: row.privacy,
        readOnly: row.readOnly,
        groupType: row.groupType,
        createdBy: actorId,
        classId: row.classId === null ? null : classMap.get(row.classId) ?? null,
        sectionId: row.sectionId === null ? null : sectionMap.get(row.sectionId) ?? null,
        subjectId: row.subjectId === null ? null : subjectMap.get(row.subjectId) ?? null,
        teacherId: row.teacherId,
        schoolId,
        academicId: targetAcademicId,
      });
      counts.chatGroups += 1;
    }

    return { classMap, sectionMap, subjectMap, counts };
  }

  /**
   * Clone the *offerings* for the new year — which subjects each class teaches — without carrying
   * the teacher across.
   *
   * `sm_assign_subjects` holds two different things behind one row: an offering ("this class teaches
   * this subject", `teacher_id IS NULL`) and an assignment ("this teacher teaches it"). Only the first
   * is a property of the curriculum and belongs to the year; the second is a staffing decision that a
   * person has to make.
   *
   * Copying `teacher_id` is what made teachers open a new year holding classes they never chose — and
   * because `cloneStructure` remaps classes *by name*, they kept the class their pupils had just left.
   * The teacher now claims their own offering during onboarding, which is the only place a teacher is
   * attached to a subject for the year.
   */
  async cloneOfferings(params: {
    schoolId: number;
    sourceAcademicId: number;
    targetAcademicId: number;
    classMap: ReadonlyMap<number, number>;
    sectionMap: ReadonlyMap<number, number>;
    subjectMap: ReadonlyMap<number, number>;
    actorId: number;
    tx: MySQLDrizzleClient;
  }): Promise<{ cloned: number; skipped: number }> {
    const { schoolId, sourceAcademicId, targetAcademicId, classMap, sectionMap, subjectMap } = params;
    const { tx, actorId } = params;

    const rows = await tx
      .select()
      .from(smAssignSubjects)
      .where(
        and(
          eq(smAssignSubjects.academicId, sourceAcademicId),
          eq(smAssignSubjects.schoolId, schoolId),
          eq(smAssignSubjects.activeStatus, 1)
        )
      );

    /**
     * Seeded from the target year so a resumed run skips what is already there. Without this the
     * `seen` set only deduped within a single call, so a second run re-inserted every offering —
     * the schema has no unique index to stop it, because `(school, academic, class, section, subject)`
     * was never declared unique.
     */
    const existing = await tx
      .select({
        classId: smAssignSubjects.classId,
        sectionId: smAssignSubjects.sectionId,
        subjectId: smAssignSubjects.subjectId,
      })
      .from(smAssignSubjects)
      .where(
        and(
          eq(smAssignSubjects.academicId, targetAcademicId),
          eq(smAssignSubjects.schoolId, schoolId),
          eq(smAssignSubjects.activeStatus, 1)
        )
      );

    const seen = new Set<string>(
      existing.map((row) => `${row.classId ?? 0}:${row.sectionId ?? 0}:${row.subjectId ?? 0}`)
    );
    let cloned = 0;
    let skipped = 0;

    for (const row of rows) {
      const classId = row.classId === null ? null : classMap.get(row.classId) ?? null;
      const sectionId = row.sectionId === null ? null : sectionMap.get(row.sectionId) ?? null;
      const subjectId = row.subjectId === null ? null : subjectMap.get(row.subjectId) ?? null;
      if (classId === null || subjectId === null) {
        skipped += 1;
        continue;
      }

      // The key no longer includes the teacher, so two source teachers on one subject both collapse
      // into the single offering the new year needs — which is correct now that nobody is carried.
      const key = `${classId}:${sectionId ?? 0}:${subjectId}`;
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);

      await tx.insert(smAssignSubjects).values({
        teacherId: null,
        classId,
        sectionId,
        subjectId,
        activeStatus: 1,
        schoolId,
        academicId: targetAcademicId,
        createdBy: actorId,
        updatedBy: actorId,
      });
      cloned += 1;
    }

    return { cloned, skipped };
  }

  /** Target-year structure presence — the resume guard. */
  async hasStructure(academicId: number, tx: MySQLDrizzleClient = this.db): Promise<boolean> {
    return this.withErrorHandling(async () => {
      const [row] = await tx
        .select({ id: smClassSections.id })
        .from(smClassSections)
        .where(
          and(eq(smClassSections.academicId, academicId), eq(smClassSections.schoolId, this.tenant.schoolId))
        )
        .limit(1);
      return row !== undefined;
    }, "hasStructure");
  }

  /** Classes whose `next_class_id` escapes their own academic year — the corruption guard. */
  async findCrossYearLinks(academicId: number): Promise<number[]> {
    return this.withErrorHandling(async () => {
      const rows = await this.db
        .select({ id: smClasses.id, nextClassId: smClasses.nextClassId })
        .from(smClasses)
        .where(eq(smClasses.academicId, academicId));
      const byId = new Map(rows.map((row) => [row.id, row.nextClassId]));
      const bad: number[] = [];
      for (const row of rows) {
        if (row.nextClassId === null) continue;
        if (!byId.has(row.nextClassId)) bad.push(row.id);
      }
      return bad;
    }, "findCrossYearLinks");
  }

  /** Names for a set of class ids, for the wizard. */
  async classNamesById(ids: number[]): Promise<Map<number, string | null>> {
    if (ids.length === 0) return new Map();
    return this.withErrorHandling(async () => {
      const rows = await this.db
        .select({ id: smClasses.id, className: smClasses.className })
        .from(smClasses)
        .where(inArray(smClasses.id, ids));
      return new Map(rows.map((row) => [row.id, row.className]));
    }, "classNamesById");
  }

  /** Unlinked classes in the year — used by preflight to report missing ladder rungs. */
  async unlinkedClasses(academicId: number): Promise<BootstrapClassRow[]> {
    return this.withErrorHandling(async () => {
      return this.db
        .select({
          id: smClasses.id,
          className: smClasses.className,
          activeStatus: smClasses.activeStatus,
        })
        .from(smClasses)
        .where(
          and(
            eq(smClasses.academicId, academicId),
            eq(smClasses.schoolId, this.tenant.schoolId),
            isNull(smClasses.rank)
          )
        );
    }, "unlinkedClasses");
  }
}

export type { LadderClassRow };
export { missingRungs };
