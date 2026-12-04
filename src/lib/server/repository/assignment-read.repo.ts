import * as schema from "$lib/server/db/schema";
import { alias } from "drizzle-orm/mysql-core";
import { and, asc, eq, sql } from "drizzle-orm";
import { BaseRepository } from "./base.repo";
import type {
  ConflictRawRow,
  OfferingRow,
  SubjectOption,
} from "$lib/server/people/people-types";

export class AssignmentReadRepository extends BaseRepository {
  async listSubjectOptions(params: {
    schoolId: number;
    academicId: number;
  }): Promise<SubjectOption[]> {
    const { schoolId, academicId } = params;
    return this.withErrorHandling(async () => {
      const rows = await this.db
        .select({
          id: schema.smSubjects.id,
          subjectName: schema.smSubjects.subjectName,
          subjectCode: schema.smSubjects.subjectCode,
          subjectType: schema.smSubjects.subjectType,
        })
        .from(schema.smSubjects)
        .where(
          and(
            eq(schema.smSubjects.schoolId, schoolId),
            eq(schema.smSubjects.academicId, academicId),
            eq(schema.smSubjects.activeStatus, 1)
          )
        )
        .orderBy(asc(schema.smSubjects.subjectName));

      return rows.map((row) => ({
        id: row.id,
        subjectName: row.subjectName,
        subjectCode: row.subjectCode,
        subjectType: row.subjectType === "P" ? "P" : "T",
      }));
    }, "listSubjectOptions");
  }

  /**
   * Every offering in a year, keyed for the onboarding picker.
   *
   * The 3-step flow needs the subject list for each class the teacher selects, and issuing one query
   * per class would be a round trip per checkbox. One read, grouped in memory.
   */
  async listOfferingsForYear(params: {
    schoolId: number;
    academicId: number;
  }): Promise<
    {
      offeringId: number;
      classId: number | null;
      sectionId: number | null;
      subjectId: number | null;
      subjectName: string | null;
      teacherId: number | null;
    }[]
  > {
    const { schoolId, academicId } = params;
    return this.withErrorHandling(async () => {
      return this.db
        .select({
          offeringId: schema.smAssignSubjects.id,
          classId: schema.smAssignSubjects.classId,
          sectionId: schema.smAssignSubjects.sectionId,
          subjectId: schema.smAssignSubjects.subjectId,
          subjectName: schema.smSubjects.subjectName,
          teacherId: schema.smAssignSubjects.teacherId,
        })
        .from(schema.smAssignSubjects)
        .leftJoin(schema.smSubjects, eq(schema.smSubjects.id, schema.smAssignSubjects.subjectId))
        .where(
          and(
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        );
    }, "listOfferingsForYear");
  }

  /**
   * Resolve last year's assignments into *this* year's ids, for pre-ticking onboarding.
   *
   * Class, section and subject ids are per academic year — `CRECHE` is 12 in the source year and 757
   * in the target — so returning the source ids would produce picks that never match an offering and
   * leave every checkbox empty. Names are cloned verbatim, so they are the join key.
   *
   * Section names are *not* unique within a year: the target holds `A` twice, once cloned and once
   * created with UPPER BASIC 7. The join therefore goes through `sm_class_sections`, which pairs a
   * class with its own sections, and each side keeps a distinct alias so the source and target rows
   * do not collapse into one another.
   */
  async resolvePreviousPicks(params: {
    schoolId: number;
    sourceAcademicId: number;
    targetAcademicId: number;
    staffId: number;
  }): Promise<{ classId: number; sectionId: number; subjectId: number }[]> {
    const { schoolId, sourceAcademicId, targetAcademicId, staffId } = params;
    return this.withErrorHandling(async () => {
      const srcClass = alias(schema.smClasses, "src_class");
      const tgtClass = alias(schema.smClasses, "tgt_class");
      const srcSection = alias(schema.smSections, "src_section");
      const tgtSection = alias(schema.smSections, "tgt_section");
      const srcSubject = alias(schema.smSubjects, "src_subject");
      const tgtSubject = alias(schema.smSubjects, "tgt_subject");

      const rows = await this.db
        .selectDistinct({
          classId: tgtClass.id,
          sectionId: tgtSection.id,
          subjectId: tgtSubject.id,
        })
        .from(schema.smAssignSubjects)
        .innerJoin(srcClass, eq(srcClass.id, schema.smAssignSubjects.classId))
        .innerJoin(srcSection, eq(srcSection.id, schema.smAssignSubjects.sectionId))
        .innerJoin(srcSubject, eq(srcSubject.id, schema.smAssignSubjects.subjectId))
        // The same class by name, in the target year.
        .innerJoin(
          tgtClass,
          and(
            eq(tgtClass.academicId, targetAcademicId),
            eq(tgtClass.className, srcClass.className)
          )
        )
        // The target section belonging to *that* class — this is what disambiguates the two `A` rows.
        .innerJoin(
          schema.smClassSections,
          and(
            eq(schema.smClassSections.classId, tgtClass.id),
            eq(schema.smClassSections.academicId, targetAcademicId),
            eq(schema.smClassSections.activeStatus, 1)
          )
        )
        .innerJoin(
          tgtSection,
          and(
            eq(tgtSection.id, schema.smClassSections.sectionId),
            eq(tgtSection.sectionName, srcSection.sectionName)
          )
        )
        .innerJoin(
          tgtSubject,
          and(
            eq(tgtSubject.academicId, targetAcademicId),
            eq(tgtSubject.subjectCode, srcSubject.subjectCode)
          )
        )
        .where(
          and(
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, sourceAcademicId),
            eq(schema.smAssignSubjects.teacherId, staffId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        );

      return rows
        .filter(
          (row): row is { classId: number; sectionId: number; subjectId: number } =>
            row.classId !== null && row.sectionId !== null && row.subjectId !== null
        );
    }, "resolvePreviousPicks");
  }

  async listOfferings(params: {
    schoolId: number;
    academicId: number;
    classId: number;
    sectionId: number;
  }): Promise<OfferingRow[]> {
    const { schoolId, academicId, classId, sectionId } = params;
    return this.withErrorHandling(async () => {
      const rows = await this.db
        .select({
          id: schema.smAssignSubjects.id,
          classId: schema.smAssignSubjects.classId,
          sectionId: schema.smAssignSubjects.sectionId,
          subjectId: schema.smAssignSubjects.subjectId,
          subjectName: schema.smSubjects.subjectName,
          teacherId: schema.smAssignSubjects.teacherId,
          teacherName: schema.smStaffs.fullName,
          activeStatus: schema.smAssignSubjects.activeStatus,
        })
        .from(schema.smAssignSubjects)
        .leftJoin(schema.smSubjects, eq(schema.smSubjects.id, schema.smAssignSubjects.subjectId))
        .leftJoin(schema.smStaffs, eq(schema.smStaffs.id, schema.smAssignSubjects.teacherId))
        .where(
          and(
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.classId, classId),
            eq(schema.smAssignSubjects.sectionId, sectionId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        )
        .orderBy(asc(schema.smSubjects.subjectName));

      const offerings: OfferingRow[] = [];
      for (const row of rows) {
        if (row.subjectId === null || row.classId === null || row.sectionId === null) continue;
        offerings.push({
          id: row.id,
          classId: row.classId,
          sectionId: row.sectionId,
          subjectId: row.subjectId,
          subjectName: row.subjectName,
          teacherId: row.teacherId,
          teacherName: row.teacherName,
          active: row.activeStatus === 1,
        });
      }
      return offerings;
    }, "listOfferings");
  }

  async listConflicts(params: {
    schoolId: number;
    academicId: number;
  }): Promise<ConflictRawRow[]> {
    const { schoolId, academicId } = params;
    return this.withErrorHandling(async () => {
      return await this.db
        .select({
          classId: schema.smAssignSubjects.classId,
          sectionId: schema.smAssignSubjects.sectionId,
          subjectId: schema.smAssignSubjects.subjectId,
          activeTeachers: sql<number>`COUNT(*)`,
          teacherIds: sql<string>`GROUP_CONCAT(${schema.smAssignSubjects.teacherId} ORDER BY ${schema.smAssignSubjects.teacherId})`,
        })
        .from(schema.smAssignSubjects)
        .where(
          and(
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        )
        .groupBy(
          schema.smAssignSubjects.classId,
          schema.smAssignSubjects.sectionId,
          schema.smAssignSubjects.subjectId
        )
        .having(sql`COUNT(*) > 1`)
        .orderBy(
          asc(schema.smAssignSubjects.classId),
          asc(schema.smAssignSubjects.sectionId),
          asc(schema.smAssignSubjects.subjectId)
        );
    }, "listConflicts");
  }

  async getEligibility(params: {
    staffId: number;
    schoolId: number;
    academicId: number;
  }): Promise<{ activeAssignments: number }> {
    const { staffId, schoolId, academicId } = params;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({ activeAssignments: sql<number>`COUNT(*)` })
        .from(schema.smAssignSubjects)
        .where(
          and(
            eq(schema.smAssignSubjects.teacherId, staffId),
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        );
      return { activeAssignments: Number(row?.activeAssignments ?? 0) };
    }, "getEligibility");
  }
}
