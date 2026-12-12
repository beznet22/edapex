// /src/lib/server/repository/student.repo.ts

import { and, count, eq, isNotNull, ne, sql, like, or, desc, asc, inArray, type InferInsertModel } from "drizzle-orm";
import { categoryForClass } from "$lib/server/people/class-ladder";
import { type MySQLDrizzleClient } from "./base.repo";
import {
  classAttendances,
  smAssignSubjects,
  smBaseGroups,
  smBaseSetups,
  smClasses,
  smMarkStores,
  smParents,
  smSections,
  smClassSections,
  smStaffs,
  smStudentCategories,
  smStudents,
  studentRecords,
  users,
  smStudentPromotions,
  smAdmissionCounters,
  smSchools,
  smFeesMasters,
  smFeesAssigns,
  chatGroups,
  chatGroupUsers,
  smAcademicYears,
} from "$lib/server/db/sms-schema";
import { searchOrder, searchRank } from "../people/search-rank";
import { nameKey } from "$lib/promotions/name";
import { BaseRepository } from "./base.repo";
import { DbError } from "$lib/server/helpers/errors";
import type { Attendance } from "$lib/schema/result-input";
import type { NewAttendance, StudentRecord } from "$lib/types/result-types";
import { hashPwd } from "$lib/server/helpers/utils";
import type {
  SortDir,
  StudentEditOptions,
  StudentEditRow,
  StudentRosterRow,
  StudentSearchHit,
  StudentStats,
} from "$lib/server/people/people-types";

/**
 * A promotion was asked for a pupil with no current enrollment record in the source year.
 *
 * Carries a human-readable message rather than being wrapped into a generic `DbInternalError`,
 * because both callers surface it to a person: the wizard reports which pupil blocked the rollover,
 * and the AI write tool returns it as an `errorCode`.
 */
export class PromotionSourceRecordMissingError extends DbError {
  constructor(
    readonly studentId: number,
    readonly academicId: number
  ) {
    super(
      `Student ${studentId} has no current enrollment record for academic year ${academicId}. ` +
        `Promoting would create a second current record, so the promotion was refused.`
    );
  }
}

/**
 * Asked to move a pupil who holds no enrolment in that year.
 *
 * Carries a readable message rather than being wrapped into `DbInternalError`, because the caller shows
 * it: either the year is wrong or the pupil was never enrolled, and both need a human decision. Same
 * reasoning as `PromotionSourceRecordMissingError`.
 */
export class TransferTargetNotEnrolledError extends DbError {
  constructor(
    readonly studentId: number,
    readonly academicId: number
  ) {
    super(
      `Student ${studentId} has no enrolment in academic year ${academicId}, so there is nothing to transfer.`
    );
  }
}

export type StudentDetails = {
  studentId: number;
  admissionNo: number | null;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  mobile: string | null;
  studentPhoto: string | null;
  dateOfBirth: string | null; // Adjust based on actual type
  genderName: string | null;
  genderId: number | null;
  categoryName: string | null;
  studentCategoryId: number | null;
  parentId: number | null;
  guardiansName: string | null;
  guardiansMobile: string | null;
  guardiansEmail: string | null;
  classId: number | null;
  sectionId: number | null;
  className: string | null;
  sectionName: string | null;
  studentRecordId: number | null;
  schoolId: number | null;
  academicId: number | null;
  rollNo: number | null;
  userId: number | null;
};

export type ClassStudent = {
  id: number;
  name: string | null;
  admissionNo: number | null;
};

/** Guardian relation type */
export type GuardianRelation = "father" | "mother" | "other";

/**
 * A parent record the admin can link a new pupil to.
 *
 * One entry per `sm_parents` **row**, not per email. The live data has emails shared by up to three
 * separate parent rows (sometimes all pointing at one `user_id`), so collapsing them by email would
 * hide a choice the admin has to make.
 */
export type ParentCandidate = {
  parentId: number;
  guardiansName: string | null;
  guardiansEmail: string | null;
  guardiansMobile: string | null;
  /** The login behind this record. Several parent rows can share one. */
  userId: number | null;
  pupils: { fullName: string | null; admissionNo: number | null }[];
};

/** Minimal required input for creating a new student */
export type CreateStudentInput = {
  // Student info
  admissionNo?: number; // optional - only checks for existing student if provided
  firstName: string;
  lastName: string;
  email?: string;
  mobile?: string;
  dateOfBirth?: string;
  // Required references
  classId: number;
  sectionId: number;
  genderId: number;
  studentCategoryId: number;
  roleId?: number; // defaults to student role (2)
  schoolId?: number; // defaults to 1
  academicId?: number; // fetched from session if not provided
  // Parent/guardian info
  guardianRelation: GuardianRelation; // father, mother, or other
  guardiansName: string;
  guardiansMobile: string;
  guardiansEmail: string;
  /**
   * A parent the admin explicitly chose.
   *
   * When set, `createStudentIfNotExists` links this record and **skips the sibling and email
   * matching entirely** — a human has already answered the question, and re-deciding it would be
   * the silent guess the picker exists to prevent.
   */
  parentId?: number;
  // Optional sibling linkage
  siblingAdmissionNo?: number;
};

export class StudentRepository extends BaseRepository {
  /**
   * Creates a new student with all required related records (user, parent, student, student record)
   * if a student with the given admission number does not already exist.
   * @param input - Minimal required data for creating a student
   * @returns The existing or newly created student record
   */
  async createStudentIfNotExists(
    input: CreateStudentInput & { tx?: MySQLDrizzleClient }
  ): Promise<typeof smStudents.$inferSelect & { studentPassword: string; parentPassword: string | undefined }> {
    const {
      admissionNo,
      firstName,
      lastName,
      email,
      mobile,
      dateOfBirth,
      classId,
      sectionId,
      genderId,
      studentCategoryId,
      roleId = 2, // default student role
      schoolId = 1,
      guardianRelation,
      guardiansName,
      guardiansMobile,
      guardiansEmail,
      parentId: chosenParentId,
      siblingAdmissionNo,
      tx,
    } = input;

    // Construct full name from first and last name
    const fullName = `${firstName} ${lastName}`.trim();
    const academicId = input.academicId ?? (await this.getAcademicId());

    /**
     * One transaction for the whole admission.
     *
     * This used to be a bare sequence of statements, which left orphans on any mid-way failure: a
     * `users` login nobody owns, an `sm_parents` row pointing at nothing, or a student with no
     * `student_records` enrollment. Registering a whole intake makes that a certainty rather than a
     * risk, so every row now commits or rolls back together.
     *
     * Admission numbers are also minted inside the transaction under a row lock — see
     * `getNextAdmissionNo`. `MAX(admission_no) + 1` read outside a lock hands the same number to two
     * concurrent admissions.
     *
     * `tx` lets a caller fold the admission into its own transaction. Without it, a test that wraps
     * this call in `db.transaction` would still commit the admission, because this method would open
     * and commit a second, nested connection.
     */
    const run = async (
      client: MySQLDrizzleClient
    ): Promise<typeof smStudents.$inferSelect & { studentPassword: string; parentPassword: string | undefined }> => {
      const finalAdmissionNo = admissionNo ?? (await this.getNextAdmissionNo(schoolId, client));

      // Step 1: Check for existing student email conflicts
      if (email) {
        const [existingStudentUser] = await client.select().from(users).where(eq(users.email, email)).limit(1);
        if (existingStudentUser) {
          throw new Error("USER_EXISTS");
        }
      }

      let parentId: number | null = null;
      let parentPassword: string | undefined = undefined;
      let parentUserId: number | null = null;

      /**
       * Step 2: resolve the parent.
       *
       * An explicit `parentId` short-circuits every heuristic below. When an admin has picked a
       * record in the picker, that decision is final — re-running sibling/email matching on top of
       * it could quietly attach the child to a different family than the one they chose, which is
       * precisely the failure the picker exists to prevent.
       */
      let existingParentRecord: typeof smParents.$inferSelect | null = null;

      if (chosenParentId) {
        const [chosen] = await client
          .select()
          .from(smParents)
          .where(eq(smParents.id, chosenParentId))
          .limit(1);
        if (!chosen) throw new Error("PARENT_NOT_FOUND");
        existingParentRecord = chosen;
      }

      if (!existingParentRecord && siblingAdmissionNo) {
        const results = await client
          .select({
            parent: smParents,
          })
          .from(smStudents)
          .innerJoin(smParents, eq(smStudents.parentId, smParents.id))
          .where(eq(smStudents.admissionNo, siblingAdmissionNo))
          .limit(1);
        if (results.length > 0) {
          existingParentRecord = results[0].parent;
        }
      }

      if (!existingParentRecord && guardiansEmail) {
        const [parent] = await client
          .select()
          .from(smParents)
          .where(eq(smParents.guardiansEmail, guardiansEmail))
          .limit(1);
        if (parent) {
          existingParentRecord = parent;
        }
      }

      if (existingParentRecord) {
        parentId = existingParentRecord.id;
        parentUserId = existingParentRecord.userId;

        // Verify if the linked user account actually exists
        let userExists = false;
        if (parentUserId) {
          const [u] = await client
            .select({ id: users.id })
            .from(users)
            .where(eq(users.id, parentUserId))
            .limit(1);
          userExists = !!u;
        }

        // If no userId or user record is gone, RECOVER/CREATE it
        if (!userExists) {
          parentPassword = Math.random().toString(36).slice(-8);
          const [recoveredUser] = await client
            .insert(users)
            .values({
              fullName: existingParentRecord.guardiansName || guardiansName,
              email: existingParentRecord.guardiansEmail || guardiansEmail,
              phoneNumber: existingParentRecord.guardiansMobile || guardiansMobile,
              password: hashPwd(parentPassword),
              usertype: "parent",
              roleId: 3,
              schoolId,
              walletBalance: 0,
              activeStatus: 1,
            })
            .$returningId();

          parentUserId = recoveredUser.id;
          // Update the existing parent record with the new userId
          await client.update(smParents).set({ userId: parentUserId }).where(eq(smParents.id, parentId!));
        }
      } else if (guardiansEmail) {
        // No smParents record, check if a USER with this email already exists (orphaned user)
        const [orphanedUser] = await client
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.email, guardiansEmail), eq(users.roleId, 3)))
          .limit(1);

        if (orphanedUser) {
          parentUserId = orphanedUser.id;
        }
      }

      // Step 3: Create parent record if not found (or link it to orphaned user)
      if (!parentId) {
        if (!parentUserId) {
          parentPassword = Math.random().toString(36).slice(-8);
          const [newUser] = await client
            .insert(users)
            .values({
              fullName: guardiansName,
              email: guardiansEmail,
              phoneNumber: guardiansMobile,
              password: hashPwd(parentPassword),
              usertype: "parent",
              roleId: 3,
              schoolId,
              walletBalance: 0,
              activeStatus: 1,
            })
            .$returningId();
          parentUserId = newUser.id;
        }

        const parentData: Record<string, any> = {
          guardiansName,
          guardiansMobile,
          guardiansEmail,
          guardiansRelation: guardianRelation,
          userId: parentUserId,
          schoolId,
          academicId,
          activeStatus: 1,
        };

        if (guardianRelation === "father") {
          parentData.fathersName = guardiansName;
          parentData.fathersMobile = guardiansMobile;
        } else if (guardianRelation === "mother") {
          parentData.mothersName = guardiansName;
          parentData.mothersMobile = guardiansMobile;
        }

        const [newParent] = await client.insert(smParents).values(parentData).$returningId();
        parentId = newParent.id;
      }

      // Generate temporary student password
      const studentPassword = Math.random().toString(36).slice(-8);

      // Step 4: Create a User for the student
      const [user] = await client
        .insert(users)
        .values({
          fullName,
          email,
          phoneNumber: mobile,
          password: hashPwd(studentPassword),
          usertype: "student",
          roleId,
          schoolId,
          walletBalance: 0,
          activeStatus: 1,
        })
        .$returningId();

      // Step 5: Create the Student record
      const [newStudent] = await client
        .insert(smStudents)
        .values({
          admissionNo: finalAdmissionNo,
          fullName,
          firstName,
          lastName,
          email,
          mobile,
          dateOfBirth,
          parentId: parentId,
          userId: user.id,
          roleId,
          genderId,
          studentCategoryId,
          classId,
          sectionId,
          sessionId: academicId,
          academicId,
          schoolId,
          activeStatus: 1,
        })
        .$returningId();

      // Step 6: Create the Student Record (class enrollment)
      await client.insert(studentRecords).values({
        studentId: newStudent.id,
        classId,
        sectionId,
        sessionId: academicId,
        academicId,
        schoolId,
        isDefault: 1,
        isPromote: 0,
        activeStatus: 1,
      });

      // Return the full student record
      const [createdStudent] = await client
        .select()
        .from(smStudents)
        .where(eq(smStudents.id, newStudent.id))
        .limit(1);

      return {
        ...createdStudent,
        studentPassword,
        parentPassword,
      };
    };

    return tx ? await run(tx) : await this.db.transaction(run);
  }

  async getStudentBySiblings() {
    const student = await this.db
      .select({
        studentId: smStudents.id,
        admissionNo: smStudents.admissionNo,
        fullName: smStudents.fullName,
        parentId: smStudents.parentId,
        guardiansName: smParents.guardiansName,
        guardiansEmail: smParents.guardiansEmail,
      })
      .from(smParents)
      .leftJoin(smStudents, and(eq(smParents.id, smStudents.parentId), eq(smParents.activeStatus, 1)))
      .where(and(eq(smStudents.activeStatus, 1)))
      .groupBy(smParents.id);

    return student || null;
  }

  async getClassRosterPage(params: {
    schoolId: number;
    academicId: number;
    classId: number;
    sectionId: number;
    q: string;
    sort: "name";
    dir: SortDir;
    page: number;
    pageSize: number;
    /**
     * Include students whose `sm_students.active_status` is not 1.
     *
     * The roster filters `student_records.active_status`, but the status pill reads
     * `sm_students.active_status` — different columns that disagree for 7 students in the dev
     * database (record active, student removed). Those pupils therefore showed up in the roster
     * wearing an "Inactive" badge, which reads as a broken filter. A removed student is only shown
     * when the viewer explicitly asks, matching the staff tab.
     */
    includeInactive?: boolean;
  }): Promise<{ rows: StudentRosterRow[]; total: number; stats: StudentStats }> {
    return this.withErrorHandling(async () => {
      const { schoolId, academicId, classId, sectionId, q, dir, page, pageSize } = params;
      const conditions = [
        eq(studentRecords.schoolId, schoolId),
        eq(studentRecords.academicId, academicId),
        eq(studentRecords.classId, classId),
        eq(studentRecords.sectionId, sectionId),
        eq(studentRecords.isGraduate, 0),
      ];
      /**
       * A roster is the pupils who are *in* the class: the enrolment is the default one, it is
       * active, and the pupil is active. All three have to be demanded together and relaxed together.
       *
       * Only the pupil flag used to be relaxed, so a pupil whose enrolment row was deactivated — what
       * a bad promotion leaves behind — was invisible with "show inactive" off *and* on. Student 261
       * sat in MIDDLE BASIC 4 A with `is_default = 0, active_status = 0` and could not be found from
       * any screen.
       */
      if (!params.includeInactive) {
        conditions.push(
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.activeStatus, 1),
          eq(smStudents.activeStatus, 1)
        );
      }
      if (q) {
        const pattern = `%${q}%`;
        conditions.push(
          or(
            like(smStudents.fullName, pattern),
            like(smStudents.admissionNo, pattern)
          ) as (typeof conditions)[number]
        );
      }

      const where = and(...conditions);
      const nameExpr = sql<string>`COALESCE(NULLIF(${smStudents.fullName}, ''), CONCAT_WS(' ', ${smStudents.firstName}, ${smStudents.lastName}))`;
      const direction = dir === "desc" ? desc(nameExpr) : asc(nameExpr);

      const rowsPromise = this.db
        .select({
          id: smStudents.id,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
          studentPhoto: smStudents.studentPhoto,
          activeStatus: smStudents.activeStatus,
          classId: studentRecords.classId,
          className: smClasses.className,
          sectionId: studentRecords.sectionId,
          sectionName: smSections.sectionName,
        })
        .from(smStudents)
        .innerJoin(studentRecords, eq(smStudents.id, studentRecords.studentId))
        .leftJoin(smClasses, eq(smClasses.id, studentRecords.classId))
        .leftJoin(smSections, eq(smSections.id, studentRecords.sectionId))
        .where(where)
        // Ranked before sorted — `chi` puts names starting CHI above ones containing it. Same rule
        // as the other tabs; see `search-rank.ts`.
        .orderBy(
          ...(q
            ? searchOrder(
                q,
                { name: nameExpr, alsoMatch: [smStudents.admissionNo] },
                nameExpr,
                dir
              )
            : [direction]),
          asc(smStudents.id)
        )
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const statsPromise = this.db
        .select({
          total: sql<number>`COUNT(*)`,
          active: sql<number>`COALESCE(SUM(${smStudents.activeStatus} = 1), 0)`,
          noAdmission: sql<number>`COALESCE(SUM(${smStudents.admissionNo} IS NULL), 0)`,
        })
        .from(smStudents)
        .innerJoin(studentRecords, eq(smStudents.id, studentRecords.studentId))
        .where(where);

      const [rowsRaw, statsRows] = await Promise.all([rowsPromise, statsPromise]);
      const statsRow = statsRows[0];
      const total = Number(statsRow?.total ?? 0);
      const stats: StudentStats = {
        total,
        active: Number(statsRow?.active ?? 0),
        noAdmission: Number(statsRow?.noAdmission ?? 0),
      };
      const rows: StudentRosterRow[] = rowsRaw.map((row) => ({
        id: row.id,
        fullName: row.fullName,
        admissionNo: row.admissionNo,
        studentPhoto: row.studentPhoto,
        classId: row.classId ?? classId,
        className: row.className,
        sectionId: row.sectionId ?? sectionId,
        sectionName: row.sectionName,
        active: row.activeStatus === 1,
      }));

      return { rows, total, stats };
    }, "getClassRosterPage");
  }

  /**
   * Every active student in one class/section for a year, ids only.
   *
   * Publish gating is a class-wide question ("is the whole class verified?"), but the roster is
   * paginated, so the page's own rows cannot answer it. This deliberately mirrors
   * `getClassRosterPage`'s filters — same active/graduate/default rules — so the gate and the list
   * can never disagree about who is in the class.
   */
  /**
   * Find a pupil by name or admission number, **across every year and every class**.
   *
   * Every other list is scoped: the roster needs a current, active, default enrolment; the claim pool
   * needs a *previous*-year record and no target-year one. Between them sits a hole — a pupil whose
   * target-year row was deactivated by a bad promotion belongs to neither, so staff searching for her
   * were told she did not exist. This method has no such precondition: it reads the pupil table and
   * attaches whichever enrolment is newest, active or not, so the answer can be "here she is, and
   * here is why you cannot see her".
   */
  async searchStudentsEverywhere(params: {
    schoolId: number;
    q: string;
    limit?: number;
  }): Promise<StudentSearchHit[]> {
    return this.withErrorHandling(async () => {
      const limit = params.limit ?? 20;
      const pattern = `%${params.q}%`;
      const nameExpr = sql<string>`COALESCE(NULLIF(${smStudents.fullName}, ''), CONCAT_WS(' ', ${smStudents.firstName}, ${smStudents.lastName}))`;

      const rows = await this.db
        .select({
          studentId: smStudents.id,
          fullName: nameExpr,
          admissionNo: smStudents.admissionNo,
          studentActive: smStudents.activeStatus,
          className: smClasses.className,
          sectionName: smSections.sectionName,
          academicId: studentRecords.academicId,
          academicYear: smAcademicYears.year,
          recordActive: studentRecords.activeStatus,
          isDefault: studentRecords.isDefault,
        })
        .from(smStudents)
        .leftJoin(studentRecords, eq(studentRecords.studentId, smStudents.id))
        .leftJoin(smClasses, eq(smClasses.id, studentRecords.classId))
        .leftJoin(smSections, eq(smSections.id, studentRecords.sectionId))
        .leftJoin(smAcademicYears, eq(smAcademicYears.id, studentRecords.academicId))
        .where(
          and(
            eq(smStudents.schoolId, params.schoolId),
            or(
              sql`${nameExpr} LIKE ${pattern}`,
              sql`CAST(${smStudents.admissionNo} AS CHAR) LIKE ${pattern}`
            )
          )
        )
        // Newest enrolment first within a pupil, so the kept row is the current one.
        .orderBy(asc(nameExpr), desc(studentRecords.academicId))
        .limit(limit * 4);

      const seen = new Map<number, StudentSearchHit>();
      for (const row of rows) {
        if (seen.has(row.studentId)) continue;
        seen.set(row.studentId, {
          studentId: row.studentId,
          fullName: row.fullName,
          admissionNo: row.admissionNo,
          studentActive: row.studentActive,
          className: row.className,
          sectionName: row.sectionName,
          academicYear: row.academicYear,
          recordActive: row.recordActive,
          isDefault: row.isDefault,
        });
        if (seen.size >= limit) break;
      }
      return [...seen.values()];
    }, "searchStudentsEverywhere");
  }

  async getActiveRosterStudentIds(params: {
    schoolId: number;
    academicId: number;
    classId: number;
    sectionId: number;
    includeInactive?: boolean;
  }): Promise<number[]> {
    return this.withErrorHandling(async () => {
      const conditions = [
        eq(studentRecords.schoolId, params.schoolId),
        eq(studentRecords.academicId, params.academicId),
        eq(studentRecords.classId, params.classId),
        eq(studentRecords.sectionId, params.sectionId),
        eq(studentRecords.isGraduate, 0),
      ];
      // Kept in step with `getClassRosterPage`: the same three flags, relaxed by the same toggle.
      if (!params.includeInactive) {
        conditions.push(
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.activeStatus, 1),
          eq(smStudents.activeStatus, 1)
        );
      }

      const rows = await this.db
        .select({ id: smStudents.id })
        .from(smStudents)
        .innerJoin(studentRecords, eq(smStudents.id, studentRecords.studentId))
        .where(and(...conditions));

      return rows.map((row) => row.id);
    }, "getActiveRosterStudentIds");
  }

  /**
   * One student with the fields the `/people` edit modal exposes.
   *
   * Unlike `getStudentById`, this is school-scoped and does not hide inactive
   * students, so an administrator can still open (and re-activate) a removed
   * student from the roster. Class/section come from the default record for the
   * active academic year.
   */
  async getStudentForEdit(params: {
    studentId: number;
    schoolId: number;
    academicId: number;
  }): Promise<StudentEditRow | null> {
    const { studentId, schoolId, academicId } = params;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({
          id: smStudents.id,
          admissionNo: smStudents.admissionNo,
          rollNo: smStudents.rollNo,
          firstName: smStudents.firstName,
          lastName: smStudents.lastName,
          fullName: smStudents.fullName,
          dateOfBirth: smStudents.dateOfBirth,
          studentPhoto: smStudents.studentPhoto,
          genderId: smStudents.genderId,
          studentCategoryId: smStudents.studentCategoryId,
          activeStatus: smStudents.activeStatus,
          classId: studentRecords.classId,
          className: smClasses.className,
          sectionId: studentRecords.sectionId,
          sectionName: smSections.sectionName,
        })
        .from(smStudents)
        .leftJoin(
          studentRecords,
          and(
            eq(studentRecords.studentId, smStudents.id),
            eq(studentRecords.academicId, academicId),
            eq(studentRecords.isDefault, 1)
          )
        )
        .leftJoin(smClasses, eq(smClasses.id, studentRecords.classId))
        .leftJoin(smSections, eq(smSections.id, studentRecords.sectionId))
        .where(and(eq(smStudents.id, studentId), eq(smStudents.schoolId, schoolId)))
        .limit(1);

      if (!row) return null;
      return {
        id: row.id,
        admissionNo: row.admissionNo,
        rollNo: row.rollNo,
        firstName: row.firstName,
        lastName: row.lastName,
        fullName: row.fullName,
        dateOfBirth: row.dateOfBirth,
        studentPhoto: row.studentPhoto,
        genderId: row.genderId,
        studentCategoryId: row.studentCategoryId,
        classId: row.classId,
        className: row.className,
        sectionId: row.sectionId,
        sectionName: row.sectionName,
        active: row.activeStatus === 1,
      };
    }, "getStudentForEdit");
  }

  /**
   * Search existing students for the new-student modal's sibling picker.
   *
   * School-scoped and limited, so the picker can show `name · admission no ·
   * class` for confirmation instead of asking an admin to type an admission
   * number blind. The parent contact returned with each row is only used to
   * prefill the guardian fields; linking still goes through
   * `createStudentIfNotExists`.
   */
  async searchStudentsForSibling(params: {
    schoolId: number;
    academicId: number;
    q: string;
    limit?: number;
  }): Promise<
    {
      id: number;
      fullName: string | null;
      admissionNo: number | null;
      className: string | null;
      sectionName: string | null;
      guardianName: string | null;
      guardianEmail: string | null;
      guardianMobile: string | null;
    }[]
  > {
    const { schoolId, academicId, q, limit = 10 } = params;
    return this.withErrorHandling(async () => {
      const pattern = `%${q}%`;
      return await this.db
        .select({
          id: smStudents.id,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
          className: smClasses.className,
          sectionName: smSections.sectionName,
          guardianName: smParents.guardiansName,
          guardianEmail: smParents.guardiansEmail,
          guardianMobile: smParents.guardiansMobile,
        })
        .from(smStudents)
        .innerJoin(
          studentRecords,
          and(
            eq(studentRecords.studentId, smStudents.id),
            eq(studentRecords.academicId, academicId),
            eq(studentRecords.isDefault, 1),
            eq(studentRecords.activeStatus, 1)
          )
        )
        .leftJoin(smParents, eq(smParents.id, smStudents.parentId))
        .leftJoin(smClasses, eq(smClasses.id, studentRecords.classId))
        .leftJoin(smSections, eq(smSections.id, studentRecords.sectionId))
        .where(
          and(
            eq(smStudents.schoolId, schoolId),
            eq(smStudents.activeStatus, 1),
            or(
              like(smStudents.fullName, pattern),
              like(smStudents.admissionNo, pattern)
            )
          )
        )
        // A picker, not a table: ranking matters more here than anywhere, because the list is capped
        // and a substring match would push the exact prefix hit off the end.
        .orderBy(
          sql`${searchRank(q, { name: smStudents.fullName, alsoMatch: [smStudents.admissionNo] })} ASC`,
          asc(smStudents.fullName)
        )
        .limit(limit);
    }, "searchStudentsForSibling");
  }

  /** Gender and category options for the student edit modal (2 bounded queries). */
  async getStudentEditOptions(): Promise<StudentEditOptions> {
    return this.withErrorHandling(async () => {
      const [genders, categories] = await Promise.all([
        this.db
          .select({ id: smBaseSetups.id, name: smBaseSetups.baseSetupName })
          .from(smBaseSetups)
          .innerJoin(smBaseGroups, eq(smBaseSetups.baseGroupId, smBaseGroups.id))
          .where(and(eq(smBaseSetups.activeStatus, 1), eq(smBaseGroups.name, "Gender"))),
        this.db
          .select({ id: smStudentCategories.id, name: smStudentCategories.categoryName })
          .from(smStudentCategories),
      ]);
      return { genders, categories };
    }, "getStudentEditOptions");
  }

  /**
   * Pupils enrolled in a class/section.
   *
   * `academicId` defaults to the active year. An explicit year says "as enrolled then", which is the
   * only way to list a past year's class: its rows carry `is_default = 0`, so the default condition
   * is dropped for them. With no year passed, conditions are unchanged.
   */
  async getStudentsByClassSection(
    params: { classId: number; sectionId: number; academicId?: number },
    query?: string
  ) {
    const { classId, sectionId, academicId } = params;
    if (!classId || !sectionId) return null;
    const resolvedAcademicId = academicId ?? (await this.getAcademicId());

    const conditions = [
      eq(studentRecords.classId, classId),
      eq(studentRecords.sectionId, sectionId),
      eq(studentRecords.academicId, resolvedAcademicId),
      eq(studentRecords.activeStatus, 1),
      eq(smStudents.activeStatus, 1),
      ...(academicId === undefined ? [eq(studentRecords.isDefault, 1)] : []),
    ];

    if (query) {
      conditions.push(
        or(
          like(smStudents.fullName, `%${query}%`),
          like(smStudents.admissionNo, `%${query}%`)
        ) as any
      );
    }

    const students = await this.db
      .select({
        id: smStudents.id,
        name: smStudents.fullName,
        admissionNo: smStudents.admissionNo,
      })
      .from(smStudents)
      .innerJoin(studentRecords, eq(smStudents.id, studentRecords.studentId))
      .where(and(...conditions))
      .orderBy(asc(smStudents.id));
    return students;
  }

  async getStudentsByStaffId(staffId?: number) {
    if (!staffId) return null;
    const academicId = await this.getAcademicId();
    const [classSection] = await this.db
      .select()
      .from(smAssignSubjects)
      .where(
        and(
          eq(smAssignSubjects.teacherId, staffId),
          eq(smAssignSubjects.academicId, academicId),
          eq(smAssignSubjects.activeStatus, 1),
        ),
      )
      .limit(1);
    if (!classSection) return null;

    const students = await this.db
      .select({
        id: smStudents.id,
        name: smStudents.fullName,
        admissionNo: smStudents.admissionNo,
        // categoryId: smStudents.studentCategoryId,
      })
      .from(smStudents)
      // .innerJoin(
      //   smMarkStores,
      //   and(
      //     eq(smMarkStores.studentId, smStudents.id),
      //     eq(smMarkStores.examTermId, examType.id),
      //     eq(smMarkStores.activeStatus, 1),
      //     eq(smMarkStores.academicId, academicId),
      //     eq(smMarkStores.classId, classSection.classId || 0),
      //     eq(smMarkStores.sectionId, classSection.sectionId || 0),
      //     eq(smMarkStores.activeStatus, smStudents.activeStatus)
      //   )
      // )
      .innerJoin(studentRecords, eq(smStudents.id, studentRecords.studentId))
      .where(
        and(
          eq(studentRecords.classId, classSection.classId || 0),
          eq(studentRecords.sectionId, classSection.sectionId || 0),
          eq(studentRecords.academicId, academicId),
          eq(smStudents.activeStatus, 1),
        ),
      )
      .groupBy(smStudents.id);
    return students;
  }

  async createIfNotExistsStudentRecord(params: {
    studentId?: number | null;
    classId?: number | null;
    sectionId?: number | null;
  }) {
    const { studentId, classId, sectionId } = params;
    if (!studentId || !classId || !sectionId) return null;
    const academicId = await this.getAcademicId();
    const [record] = await this.db
      .select()
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.studentId, studentId),
          eq(studentRecords.classId, classId),
          eq(studentRecords.sectionId, sectionId),
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.academicId, academicId),
          eq(studentRecords.activeStatus, 1),
        ),
      )
      .limit(1);
    if (record) return record.id;
    const [inserted] = await this.db.insert(studentRecords).values({
      studentId,
      classId,
      sectionId,
      isDefault: 1,
      academicId,
      sessionId: academicId,
      schoolId: 1,
      activeStatus: 1,
    });
    if (inserted.affectedRows === 0) return null;
    return inserted.insertId;
  }

  async getStudentRecord(params: { classId: number; sectionId: number; studentId: number }): Promise<{
    id: number;
    categoryId: number | null;
    fullName: string | null;
    admissionNo: number | null;
  } | null> {
    const { classId, sectionId, studentId } = params;
    if (!classId || !sectionId || !studentId) return null;
    const academicId = await this.getAcademicId();
    const [record] = await this.db
      .select({
        id: studentRecords.id,
        categoryId: smStudents.studentCategoryId,
        fullName: smStudents.fullName,
        admissionNo: smStudents.admissionNo,
      })
      .from(studentRecords)
      .leftJoin(smStudents, eq(studentRecords.studentId, smStudents.id))
      .where(
        and(
          eq(studentRecords.studentId, studentId),
          eq(studentRecords.classId, classId),
          eq(studentRecords.sectionId, sectionId),
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.academicId, academicId),
          eq(studentRecords.activeStatus, 1),
        ),
      )
      .limit(1);
    return record || null;
  }

  async getStudentRecordByAdmissionNo(admissionNo: number): Promise<StudentRecord | null> {
    const academicId = await this.getAcademicId();
    const [record] = await this.db
      .select({
        id: smStudents.id,
        userId: smStudents.userId,
        recordId: studentRecords.id,
        classId: studentRecords.classId,
        sectionId: studentRecords.sectionId,
        studentId: studentRecords.studentId,
        isDefault: studentRecords.isDefault,
        fullName: smStudents.fullName,
        admissionNo: smStudents.admissionNo,
        parentId: smStudents.parentId,
        schoolId: smStudents.schoolId,
      })
      .from(smStudents)
      .leftJoin(
        studentRecords,
        and(
          eq(smStudents.id, studentRecords.studentId),
          eq(studentRecords.academicId, academicId),
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.activeStatus, 1),
        ),
      )
      .where(and(eq(smStudents.admissionNo, admissionNo), eq(smStudents.activeStatus, 1)))
      .limit(1);
    return record || null;
  }

  async updateStudent(student: Partial<StudentDetails> & { studentId: number }) {
    const updateData: Record<string, any> = {};

    /**
     * `full_name` is a stored copy of `first_name || last_name`, and three screens read it while the
     * edit form writes the parts: the Students list displays and searches it, and the report card
     * prints it. Saving a rename updated the parts and left `full_name` behind, so a pupil was
     * "MSENDOO SHAKPANDE" in their profile and "MSENDO SHAKPANDE" on their result.
     *
     * Derived only when the caller did **not** send `full_name`, so the marksheet path — which passes
     * a name read off the scanned paper — still wins.
     */
    if (
      student.fullName === undefined &&
      (student.firstName !== undefined || student.lastName !== undefined)
    ) {
      let first = student.firstName;
      let last = student.lastName;
      if (first === undefined || last === undefined) {
        const [current] = await this.db
          .select({ firstName: smStudents.firstName, lastName: smStudents.lastName })
          .from(smStudents)
          .where(eq(smStudents.id, student.studentId))
          .limit(1);
        first ??= current?.firstName ?? "";
        last ??= current?.lastName ?? "";
      }
      const derived = `${first ?? ""} ${last ?? ""}`.trim();
      if (derived !== "") updateData.fullName = derived;
    }

    if (student.fullName !== undefined) updateData.fullName = student.fullName;
    if (student.firstName !== undefined) updateData.firstName = student.firstName;
    if (student.lastName !== undefined) updateData.lastName = student.lastName;
    if (student.dateOfBirth !== undefined) updateData.dateOfBirth = student.dateOfBirth;
    if (student.genderId !== undefined) updateData.genderId = student.genderId;
    if (student.studentCategoryId !== undefined) updateData.studentCategoryId = student.studentCategoryId;
    if (student.classId !== undefined) updateData.classId = student.classId;
    if (student.sectionId !== undefined) updateData.sectionId = student.sectionId;
    if (student.rollNo !== undefined) updateData.rollNo = student.rollNo;

    if (Object.keys(updateData).length === 0) return null;

    const [updated] = await this.db
      .update(smStudents)
      .set(updateData)
      .where(eq(smStudents.id, student.studentId));

    if (updated.affectedRows === 0) return null;
    return updated;
  }

  async updateStudentPhoto(studentId: number, photoPath: string) {
    const [updated] = await this.db
      .update(smStudents)
      .set({ studentPhoto: photoPath })
      .where(eq(smStudents.id, studentId));
    return updated.affectedRows > 0;
  }

  async updateStudentCategoryId(studentId: number, studentCategoryId: number, tx?: MySQLDrizzleClient) {
    const db = tx || this.db;
    const [updated] = await db
      .update(smStudents)
      .set({ studentCategoryId })
      .where(eq(smStudents.id, studentId));
    return updated.affectedRows > 0;
  }

  /**
   * Resolve a pupil's placement.
   *
   * `academicId` defaults to the active year, which is what every existing caller wants. Passing one
   * asks for the placement the pupil held in *that* year instead. The rows are never rewritten by a
   * promotion — each year keeps its own enrolment, with `is_default = 1` only on the current one —
   * so a past year is resolvable long after the pupil has moved on, and `queryResultData` then reads
   * the marks stored under that same year.
   *
   * The `isDefault` condition is dropped only for an explicit year: a historic row is never the
   * default, so demanding it would make every past year return an unplaced pupil. With no year
   * passed the conditions are exactly what they were.
   */
  async getStudentById(
    id?: number,
    isAdminNo = false,
    academicId?: number
  ): Promise<StudentDetails | null> {
    if (!id) return null;
    const resolvedAcademicId = academicId ?? (await this.getAcademicId());
    const field = isAdminNo ? smStudents.admissionNo : smStudents.id;

    const [student] = await this.db
      .select({
        studentId: smStudents.id,
        admissionNo: smStudents.admissionNo,
        fullName: smStudents.fullName,
        firstName: smStudents.firstName,
        lastName: smStudents.lastName,
        email: smParents.guardiansEmail,
        mobile: smParents.guardiansMobile,
        studentPhoto: smStudents.studentPhoto,
        dateOfBirth: smStudents.dateOfBirth,
        genderName: smBaseSetups.baseSetupName,
        categoryName: smStudentCategories.categoryName,
        parentId: smStudents.parentId,
        guardiansName: smParents.guardiansName,
        guardiansMobile: smParents.guardiansMobile,
        guardiansEmail: smParents.guardiansEmail,
        classId: studentRecords.classId,
        sectionId: studentRecords.sectionId,
        className: smClasses.className,
        sectionName: smSections.sectionName,
        studentRecordId: studentRecords.id,
        schoolId: studentRecords.schoolId,
        academicId: studentRecords.academicId,
        genderId: smStudents.genderId,
        studentCategoryId: smStudents.studentCategoryId,
        rollNo: smStudents.rollNo,
        userId: smStudents.userId,
      })
      .from(smStudents)
      .leftJoin(smBaseSetups, eq(smStudents.genderId, smBaseSetups.id))
      .leftJoin(smParents, eq(smStudents.parentId, smParents.id))
      .leftJoin(smStudentCategories, eq(smStudents.studentCategoryId, smStudentCategories.id))
      .leftJoin(
        studentRecords,
        and(
          eq(smStudents.id, studentRecords.studentId),
          eq(studentRecords.academicId, resolvedAcademicId),
          eq(studentRecords.activeStatus, 1),
          ...(academicId === undefined ? [eq(studentRecords.isDefault, 1)] : []),
        ),
      )
      .leftJoin(smClasses, eq(studentRecords.classId, smClasses.id))
      .leftJoin(smSections, eq(studentRecords.sectionId, smSections.id))
      .where(and(eq(field, id), eq(smStudents.activeStatus, 1)))
      .limit(1);

    return student || null;
  }

  /** Alias for test compatibility and Mastra tool contracts */
  async getById(id?: number, isAdminNo = false): Promise<StudentDetails | null> {
    return this.getStudentById(id, isAdminNo);
  }

  /**
   * Returns a full raw student row by id (not the detailed join StudentDetails).
   * Used by demoteStudentTool to get current class/section/session.
   */
  async getRawStudentById(studentId: number): Promise<typeof smStudents.$inferSelect | null> {
    if (!studentId) return null;
    const [student] = await this.db
      .select()
      .from(smStudents)
      .where(eq(smStudents.id, studentId))
      .limit(1);
    return student ?? null;
  }

  /**
   * Get the latest promotion record for a student.
   */
  async getLatestPromotion(studentId: number): Promise<typeof smStudentPromotions.$inferSelect | null> {
    const [record] = await this.db
      .select()
      .from(smStudentPromotions)
      .where(eq(smStudentPromotions.studentId, studentId))
      .orderBy(desc(smStudentPromotions.id))
      .limit(1);
    return record ?? null;
  }

  /**
   * Revert a student promotion: deactivates the current default record,
   * reactivates the previous record, and updates smStudents back.
   * Returns the promotion details needed for audit logging.
   */
  async demoteStudent(params: {
    studentId: number;
    promotionId: number;
    currentClassId: number;
    currentSectionId: number;
    currentSessionId: number;
    previousClassId: number;
    previousSectionId: number;
    previousSessionId: number;
    previousRollNumber: number | null;
    /**
     * Join an outer transaction instead of opening one.
     *
     * Without this, a caller that wraps a promote-then-demote in its own transaction gets the demote
     * committed on a separate connection — so a rollback restores nothing, and the vacated record is
     * visible to everyone else mid-flight.
     */
    tx?: MySQLDrizzleClient;
  }) {
    return this.withErrorHandling(async () => {
      const { studentId, promotionId, currentClassId, currentSectionId, currentSessionId, previousClassId, previousSectionId, previousSessionId, previousRollNumber } = params;

      const run = async (tx: MySQLDrizzleClient) => {
        const [currentRecord] = await tx
          .select({ id: studentRecords.id })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, studentId),
              eq(studentRecords.classId, currentClassId),
              eq(studentRecords.sectionId, currentSectionId),
              eq(studentRecords.academicId, currentSessionId),
              eq(studentRecords.isDefault, 1),
            ),
          )
          .limit(1);

        const [previousRecord] = await tx
          .select({ id: studentRecords.id })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, studentId),
              eq(studentRecords.classId, previousClassId),
              eq(studentRecords.sectionId, previousSectionId),
              eq(studentRecords.academicId, previousSessionId),
            ),
          )
          .limit(1);

        if (currentRecord) {
          await tx
            .update(studentRecords)
            .set({ isDefault: 0, activeStatus: 0 })
            .where(eq(studentRecords.id, currentRecord.id));
        }

        if (previousRecord) {
          await tx
            .update(studentRecords)
            .set({ isDefault: 1, isPromote: 0, activeStatus: 1 })
            .where(eq(studentRecords.id, previousRecord.id));
        }

        await tx
          .update(smStudents)
          .set({
            classId: previousClassId,
            sectionId: previousSectionId,
            sessionId: previousSessionId,
            academicId: previousSessionId,
            rollNo: previousRollNumber,
          })
          .where(eq(smStudents.id, studentId));

        // The pupil is back in the previous class, so the category follows them there.
        await this.syncCategoryToClass(tx, studentId, previousClassId);

        await tx
          .delete(smStudentPromotions)
          .where(eq(smStudentPromotions.id, promotionId));
      };

      // Same contract as `promoteStudent`: join an existing transaction, or own one.
      if (params.tx) await run(params.tx);
      else await this.db.transaction(run);

      return { success: true, studentId, previousClassId, previousSectionId, previousSessionId };
    }, "demoteStudent");
  }

  /**
   * Move an already-enrolled pupil to a different class **within the same academic year**.
   *
   * For correcting a claim made by the wrong teacher. Deliberately not `demoteStudent` followed by
   * `promoteStudent`:
   *
   *   - demote **deletes** the promotion row, destroying the `teacher_id` that records who claimed
   *     the pupil — the only evidence an admin has when resolving the dispute;
   *   - the pair writes two false history entries, reading as if the pupil left and returned;
   *   - between the two calls the pupil holds no enrolment, so they reappear in the claim pool for
   *     anyone to take.
   *
   * The roll number is reassigned rather than carried over: inheriting the old class's roll gives two
   * pupils the same number in the destination. Chat groups are migrated, matching `promoteStudent`,
   * or the pupil keeps their old class's messages and misses their new one's.
   */
  async transferEnrollment(params: {
    studentId: number;
    classId: number;
    sectionId: number;
    academicId: number;
    teacherId?: number | null;
    /**
     * Join the caller's transaction.
     *
     * Without it this opens a second connection, which cannot see a claim that has not committed yet —
     * so transferring immediately after claiming reports "no enrolment" for a pupil the caller is
     * looking at. Same contract as `promoteStudent` and `demoteStudent`.
     */
    tx?: MySQLDrizzleClient;
  }): Promise<{ ok: true; from: { classId: number | null; sectionId: number | null } }> {
    return this.withErrorHandling(async () => {
      const { studentId, classId, sectionId, academicId, teacherId = null } = params;

      const run = async (tx: MySQLDrizzleClient) => {
        const [record] = await tx
          .select({
            id: studentRecords.id,
            classId: studentRecords.classId,
            sectionId: studentRecords.sectionId,
          })
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, studentId),
              eq(studentRecords.academicId, academicId),
              eq(studentRecords.isDefault, 1)
            )
          )
          .limit(1);

        // Nothing to move: the caller has the wrong year, or the pupil is not enrolled. Both need a
        // human decision, so fail loudly rather than silently doing nothing.
        if (!record) {
          throw new TransferTargetNotEnrolledError(studentId, academicId);
        }

        // Already there: a no-op rather than a pointless history entry.
        if (record.classId === classId && record.sectionId === sectionId) {
          return { ok: true as const, from: { classId: record.classId, sectionId: record.sectionId } };
        }

        const [student] = await tx
          .select({
            id: smStudents.id,
            fullName: smStudents.fullName,
            userId: smStudents.userId,
            rollNo: smStudents.rollNo,
            admissionNo: smStudents.admissionNo,
            schoolId: smStudents.schoolId,
          })
          .from(smStudents)
          .where(eq(smStudents.id, studentId))
          .limit(1);
        if (!student) throw new Error("STUDENT_NOT_FOUND");

        const rollNo = await this.getNextRollNo(classId, sectionId, academicId, tx);

        await tx
          .update(studentRecords)
          .set({ classId, sectionId, rollNo: String(rollNo) })
          .where(eq(studentRecords.id, record.id));

        await tx
          .update(smStudents)
          .set({ classId, sectionId, rollNo })
          .where(eq(smStudents.id, studentId));

        // Same rule as promotion: the category follows the class, or the scanner keeps applying the
        // previous class's mark scheme to this pupil's papers.
        await this.syncCategoryToClass(tx, studentId, classId);

        // A promotion row of its own, so the move is visible in history and names the actor. Both
        // class ids are in the same year — this is a correction, not a promotion.
        await tx.insert(smStudentPromotions).values({
          studentId,
          previousClassId: record.classId,
          previousSectionId: record.sectionId,
          previousSessionId: academicId,
          currentClassId: classId,
          currentSectionId: sectionId,
          currentSessionId: academicId,
          // `previous_roll_number` / `current_roll_number` are INT, unlike
          // `student_records.roll_no` which is a varchar.
          previousRollNumber: student.rollNo ?? null,
          currentRollNumber: rollNo,
          // `result_status` is VARCHAR(10) and "TRANSFERRED" is 11 characters — it would be silently
          // truncated or rejected depending on sql_mode. "MOVED" fits and says what happened.
          resultStatus: "MOVED",
          studentInfo: JSON.stringify(student),
          admissionNumber: student.admissionNo,
          schoolId: student.schoolId,
          academicId,
          teacherId,
        });

        // Chat groups follow the pupil, exactly as `promoteStudent` does it.
        if (student.userId) {
          const oldGroups = await tx
            .select({ id: chatGroups.id })
            .from(chatGroups)
            .where(
              and(
                eq(chatGroups.classId, record.classId ?? 0),
                eq(chatGroups.sectionId, record.sectionId ?? 0),
                eq(chatGroups.academicId, academicId)
              )
            );

          if (oldGroups.length > 0) {
            await tx.delete(chatGroupUsers).where(
              and(
                inArray(
                  chatGroupUsers.groupId,
                  oldGroups.map((group) => group.id)
                ),
                eq(chatGroupUsers.userId, student.userId)
              )
            );
          }

          const newGroups = await tx
            .select({ id: chatGroups.id })
            .from(chatGroups)
            .where(
              and(
                eq(chatGroups.classId, classId),
                eq(chatGroups.sectionId, sectionId),
                eq(chatGroups.academicId, academicId)
              )
            );

          for (const group of newGroups) {
            await tx.insert(chatGroupUsers).values({
              groupId: group.id,
              userId: student.userId,
              role: 1,
              addedBy: 1,
              createdAt: new Date(),
            });
          }
        }

        return { ok: true as const, from: { classId: record.classId, sectionId: record.sectionId } };
      };

      return params.tx ? await run(params.tx) : await this.db.transaction(run);
    }, "transferEnrollment", {
      // Surface the "not enrolled" case unchanged: the caller shows it to a person.
      passThrough: (error) => error instanceof TransferTargetNotEnrolledError,
    });
  }

  /** Slice 1: Resolve a genderId from a human-readable gender name. Returns null if not found. */
  async resolveGenderId(name: string): Promise<number | null> {
    if (!name) return null;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({ id: smBaseSetups.id })
        .from(smBaseSetups)
        .innerJoin(smBaseGroups, eq(smBaseSetups.baseGroupId, smBaseGroups.id))
        .where(
          and(
            eq(smBaseGroups.name, "Gender"),
            eq(smBaseSetups.activeStatus, 1),
            eq(smBaseSetups.baseSetupName, name),
          ),
        )
        .limit(1);
      return row?.id ?? null;
    }, "resolveGenderId");
  }

  /**
   * Every parent record that carries this guardian email, with the pupils already linked to it.
   *
   * This is what the parent picker offers. It returns **one entry per `sm_parents` row** rather
   * than one per email, because the live data genuinely has several rows for one address — and
   * sometimes all of them point at the same `user_id`. Collapsing them would present a choice as if
   * it were settled.
   *
   * The comparison is case-insensitive: emails are lowercased on some write paths but not all, and
   * a case mismatch showing "no matches" is how a duplicate parent gets created.
   */
  async findParentCandidatesByEmail(params: {
    schoolId: number;
    email: string;
  }): Promise<ParentCandidate[]> {
    const email = params.email.trim().toLowerCase();
    if (email === "") return [];

    return this.withErrorHandling(async () => {
      const parents = await this.db
        .select({
          parentId: smParents.id,
          guardiansName: smParents.guardiansName,
          guardiansEmail: smParents.guardiansEmail,
          guardiansMobile: smParents.guardiansMobile,
          userId: smParents.userId,
        })
        .from(smParents)
        .where(
          and(
            eq(smParents.schoolId, params.schoolId),
            eq(smParents.activeStatus, 1),
            eq(sql`LOWER(TRIM(${smParents.guardiansEmail}))`, email)
          )
        );

      if (parents.length === 0) return [];

      const ids = parents.map((parent) => parent.parentId);
      const pupils = await this.db
        .select({
          parentId: smStudents.parentId,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
        })
        .from(smStudents)
        .where(and(eq(smStudents.schoolId, params.schoolId), inArray(smStudents.parentId, ids)));

      const byParent = new Map<number, { fullName: string | null; admissionNo: number | null }[]>();
      for (const pupil of pupils) {
        if (pupil.parentId === null) continue;
        const list = byParent.get(pupil.parentId) ?? [];
        list.push({ fullName: pupil.fullName, admissionNo: pupil.admissionNo });
        byParent.set(pupil.parentId, list);
      }

      return parents.map((parent) => ({
        ...parent,
        pupils: byParent.get(parent.parentId) ?? [],
      }));
    }, "findParentCandidatesByEmail");
  }

  /**
   * Whether a pupil with this name (and birth date) is already on file.
   *
   * This is the live check `AdmissionService.listCandidates` performs against the whole school, but
   * for **one** pupil. It replaces reliance on the export's `conflict` column: that flag is written
   * once by `scripts/promotions/export-new-students.ts`, so a hand-typed pupil never had a check at
   * all, and a re-uploaded export without the enrichment column silently lost it.
   *
   * Name alone is not enough — the register contains repeated names, and two children can genuinely
   * share one. With no birth date there is nothing to disambiguate them, so the name alone counts as
   * a match: admitting would duplicate a child, and the caller asks a human to confirm.
   *
   * The comparison sorts the name's tokens, so `OKONKWO CHIAMAKA` and `CHIAMAKA OKONKWO` are the
   * same pupil. That is the same rule the export uses (`nameKey`), which is why three pupils in this
   * intake are flagged despite their names appearing in a different order.
   */
  async findExistingPupil(params: {
    schoolId: number;
    firstName: string;
    lastName: string;
    dateOfBirth?: string | null;
  }): Promise<{ id: number; fullName: string; admissionNo: number | null } | null> {
    const target = nameKey(`${params.lastName} ${params.firstName}`);
    if (target === "") return null;

    return this.withErrorHandling(async () => {
      const rows = await this.db
        .select({
          id: smStudents.id,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
          dateOfBirth: smStudents.dateOfBirth,
        })
        .from(smStudents)
        .where(eq(smStudents.schoolId, params.schoolId));

      const wanted = params.dateOfBirth ?? null;
      const hit = rows.find((row) => {
        if (nameKey(row.fullName ?? "") !== target) return false;
        // A known birth date must agree. Without one, the name alone is the only signal there is.
        return wanted === null || (row.dateOfBirth ?? null) === wanted;
      });

      return hit
        ? { id: hit.id, fullName: hit.fullName ?? "", admissionNo: hit.admissionNo ?? null }
        : null;
    }, "findExistingPupil");
  }

  /**
   * Resolves a student category from a human-readable name.
   *
   * The column stores the compact form (`LOWERBASIC`, `MIDDLEBASIC`, `GRADEK`) while every form
   * admins read from writes it spaced (`LOWER BASIC`, `MIDDLE BASIC`, `GRADE K`). An exact match
   * therefore missed the two commonest categories. Both sides are compared with spacing and
   * punctuation removed, which makes `LOWER BASIC` and `LOWERBASIC` the same value — the same rule
   * the scan matcher uses for subject codes.
   */
  async resolveStudentCategoryId(name: string): Promise<number | null> {
    if (!name.trim()) return null;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({ id: smStudentCategories.id })
        .from(smStudentCategories)
        .where(
          eq(
            sql`REPLACE(REPLACE(UPPER(${smStudentCategories.categoryName}), ' ', ''), '/', '')`,
            name.trim().toUpperCase().replace(/[^A-Z0-9]/g, ""),
          ),
        )
        .limit(1);
      return row?.id ?? null;
    }, "resolveStudentCategoryId");
  }

  /** Slice 1: Fetch a student's rollNo and admissionNo in one round trip. Used by grading tool to avoid hard-coded 1s (B4). */
  async getRollNoAndAdmissionNo(studentId: number): Promise<{ rollNo: number | null; admissionNo: number | null }> {
    if (!studentId) return { rollNo: null, admissionNo: null };
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({ rollNo: smStudents.rollNo, admissionNo: smStudents.admissionNo })
        .from(smStudents)
        .where(eq(smStudents.id, studentId))
        .limit(1);
      return {
        rollNo: row?.rollNo ?? null,
        admissionNo: row?.admissionNo ?? null,
      };
    }, "getRollNoAndAdmissionNo");
  }

  getStuendtsByParentId(parentId: number) {
    return this.db
      .select()
      .from(smStudents)
      .where(and(eq(smStudents.parentId, parentId), eq(smStudents.activeStatus, 1)));
  }

  /**
   * Get all options needed for student registration form
   * @returns Object with classes, sections, categories, genders, and guardian relations
   */
  async getStudentRegistrationOptions() {
    const academicId = await this.getAcademicId();

    // Fetch all data in parallel
    const [classes, sections, categories, genders] = await Promise.all([
      // Classes
      this.db
        .select({ id: smClasses.id, name: smClasses.className })
        .from(smClasses)
        .where(and(eq(smClasses.activeStatus, 1), eq(smClasses.academicId, academicId))),

      // Sections
      this.db
        .select({ id: smSections.id, name: smSections.sectionName })
        .from(smSections)
        .where(and(eq(smSections.activeStatus, 1), eq(smSections.academicId, academicId))),

      // Student categories (not filtered by academicId as categories are typically global)
      this.db
        .select({ id: smStudentCategories.id, name: smStudentCategories.categoryName })
        .from(smStudentCategories),

      // Genders (baseGroupId 1 is typically for genders, fetching by joining with base groups)
      this.db
        .select({
          id: smBaseSetups.id,
          name: smBaseSetups.baseSetupName,
          groupName: smBaseGroups.name,
        })
        .from(smBaseSetups)
        .innerJoin(smBaseGroups, eq(smBaseSetups.baseGroupId, smBaseGroups.id))
        .where(and(eq(smBaseSetups.activeStatus, 1), eq(smBaseGroups.name, "Gender"))),
    ]);

    return {
      classes,
      sections,
      categories,
      genders: genders.map((g) => ({ id: g.id, name: g.name })),
      guardianRelations: [
        { value: "father", label: "Father" },
        { value: "mother", label: "Mother" },
        { value: "other", label: "Other" },
      ],
    };
  }

  /**
   * Resolves class and section names to their corresponding IDs.
   * @param className - The name of the class
   * @param sectionName - The name of the section
   * @returns The resolved IDs or null if not found
   */
  async getClassAndSectionByName(className: string, sectionName: string) {
    const academicId = await this.getAcademicId();

    const [data] = await this.db
      .select({
        classId: smClasses.id,
        sectionId: smSections.id,
      })
      .from(smClassSections)
      .innerJoin(smClasses, eq(smClassSections.classId, smClasses.id))
      .innerJoin(smSections, eq(smClassSections.sectionId, smSections.id))
      .where(
        and(
          eq(smClasses.className, className.toUpperCase()),
          eq(smSections.sectionName, sectionName.toUpperCase()),
          eq(smClasses.activeStatus, 1),
          eq(smSections.activeStatus, 1),
          eq(smClassSections.activeStatus, 1),
          eq(smClasses.academicId, academicId),
        ),
      )
      .limit(1);

    return data || null;
  }

  /**
   * Searches for available class and section combinations.
   * @param query - Optional search string to filter by class or section name
   * @returns Array of matching class/section combinations with their IDs
   */
  async searchClassSection(query?: string) {
    const academicId = await this.getAcademicId();

    const filters = [
      eq(smClasses.activeStatus, 1),
      eq(smSections.activeStatus, 1),
      eq(smClassSections.activeStatus, 1),
      eq(smClasses.academicId, academicId),
    ];

    if (query) {
      const searchPattern = `%${query.toUpperCase()}%`;
      filters.push(
        or(
          like(smClasses.className, searchPattern),
          like(smSections.sectionName, searchPattern),
          like(sql`CONCAT(${smClasses.className}, ' ', ${smSections.sectionName})`, searchPattern),
          like(sql`CONCAT(${smClasses.className}, ${smSections.sectionName})`, searchPattern),
        ) as any,
      );
    }

    return await this.db
      .select({
        classId: smClasses.id,
        className: smClasses.className,
        sectionId: smSections.id,
        sectionName: smSections.sectionName,
      })
      .from(smClassSections)
      .innerJoin(smClasses, eq(smClassSections.classId, smClasses.id))
      .innerJoin(smSections, eq(smClassSections.sectionId, smSections.id))
      .where(and(...filters))
      .limit(20);
  }

  /**
   * Assigns a student to a new class/section.
   * - Performs a direct upsert (create or update) on the student_records table.
   */
  async assignClassSection(
    params: {
      studentId: number;
      classId: number;
      sectionId: number;
    },
    tx?: MySQLDrizzleClient,
  ) {
    return this.withErrorHandling(async () => {
      const db = tx || this.db;
      const { studentId, classId, sectionId } = params;
      const academicId = await this.getAcademicId();

      // Upsert destination record
      const [existingDest] = await db
        .select({ id: studentRecords.id })
        .from(studentRecords)
        .where(and(eq(studentRecords.studentId, studentId), eq(studentRecords.academicId, academicId)))
        .limit(1);

      if (existingDest) {
        await db
          .update(studentRecords)
          .set({ activeStatus: 1, isDefault: 1, classId, sectionId })
          .where(eq(studentRecords.id, existingDest.id));
      } else {
        await db.insert(studentRecords).values({
          studentId,
          classId,
          sectionId,
          academicId,
          sessionId: academicId,
          schoolId: 1,
          isDefault: 1,
          activeStatus: 1,
        });
      }

      // Sync sm_students as well for consistency in denormalized fields
      await db.update(smStudents).set({ classId, sectionId }).where(eq(smStudents.id, studentId));

      return true;
    }, "assignClassSection");
  }

  /**
   * Promotes a student to a new class/session while preserving history, assigning fees, and updating chat groups.
   *
   * `tx` lets a caller run this **inside an existing transaction**, which the year-bootstrap pipeline
   * requires: that pipeline clones the target year's classes first, and a separate connection cannot
   * see those uncommitted rows under REPEATABLE-READ. Without it, each promotion also commits on its
   * own, so a failure halfway through a rollover leaves pupils promoted into a year whose structure
   * was rolled back.
   *
   * `fromAcademicId` pins the year being promoted *out of*. The default is the date-resolved active
   * year, which is wrong during a rollover: by the time the pipeline runs, the active year may
   * already be the target.
   */
  /**
   * Rewrite a pupil's category from the class they are now in.
   *
   * `student_category_id` is what the marks scanner reads its mark scheme from, so a pupil whose
   * category did not follow them to a new class loses columns: a GRADE K pupil left on `NURSERY` has
   * `CA1`/`CA2`/`REPORT` stripped, because those exist only in the GRADEK scheme.
   *
   * Best-effort by design. A class name that is not on the ladder (`GRADE 1`..`GRADE 6`,
   * `KINDERGARTEN`, `PREPARATORY` from the legacy year) or a category row that does not exist leaves
   * the stored value alone — a wrong guess here is worse than a stale value, because it silently
   * changes which columns a paper is allowed to have.
   */
  private async syncCategoryToClass(
    tx: MySQLDrizzleClient,
    studentId: number,
    classId: number
  ): Promise<void> {
    const [cls] = await tx
      .select({ className: smClasses.className })
      .from(smClasses)
      .where(eq(smClasses.id, classId))
      .limit(1);

    const wanted = categoryForClass(cls?.className);
    if (!wanted) return;

    const [category] = await tx
      .select({ id: smStudentCategories.id })
      .from(smStudentCategories)
      .where(eq(smStudentCategories.categoryName, wanted))
      .limit(1);
    if (!category) return;

    await tx
      .update(smStudents)
      .set({ studentCategoryId: category.id })
      .where(eq(smStudents.id, studentId));
  }

  async promoteStudent(params: {
    studentId: number;
    classId: number;
    sectionId: number;
    sessionId?: number;
    rollNo?: number;
    resultStatus?: string;
    fromAcademicId?: number;
    /**
     * The teacher making the claim or transfer — `sm_staffs.id`.
     *
     * Optional because the year-bootstrap pipeline promotes in bulk on behalf of the school rather
     * than a person, and the AI write tools act without a staff context. Every path a human takes
     * through the claim UI supplies it.
     */
    teacherId?: number | null;
    tx?: MySQLDrizzleClient;
  }) {
    return this.withErrorHandling(async () => {
      const currentAcademicId = params.fromAcademicId ?? (await this.getAcademicId());
      const targetAcademicId = params.sessionId || currentAcademicId;
      const { studentId, classId, sectionId, rollNo, resultStatus = "PASSED" } = params;

      const run = async (tx: MySQLDrizzleClient) => {
        // 1. Fetch current student state for audit log
        const [student] = await tx.select().from(smStudents).where(eq(smStudents.id, studentId)).limit(1);
        if (!student) throw new Error("STUDENT_NOT_FOUND");

        const [currentRecord] = await tx
          .select()
          .from(studentRecords)
          .where(
            and(
              eq(studentRecords.studentId, studentId),
              eq(studentRecords.isDefault, 1),
              eq(studentRecords.academicId, currentAcademicId),
            ),
          )
          .limit(1);

        /**
         * A promotion must vacate the pupil's current record. Without one there is nothing to
         * vacate, so the insert below would create a *second* `is_default = 1` row for the same
         * year — the exact invariant violation the bootstrap preflight treats as a hard blocker,
         * and one nothing in the schema prevents (`student_records` has no unique constraint).
         *
         * Failing loudly is the only safe option: the caller either has the wrong source year or
         * the pupil was never enrolled, and both need a human decision.
         */
        if (!currentRecord) {
          throw new PromotionSourceRecordMissingError(studentId, currentAcademicId);
        }

        // 2. Create Audit Record in sm_student_promotions
        await tx.insert(smStudentPromotions).values({
          studentId,
          previousClassId: student.classId,
          previousSectionId: student.sectionId,
          previousSessionId: currentAcademicId,
          currentClassId: classId,
          currentSectionId: sectionId,
          currentSessionId: targetAcademicId,
          previousRollNumber: student.rollNo,
          currentRollNumber: rollNo || student.rollNo,
          resultStatus,
          studentInfo: JSON.stringify(student),
          admissionNumber: student.admissionNo,
          schoolId: student.schoolId,
          // Records the year the pupil is moving *out of* — the row is discoverable as
          // "who moved in 2025/2026?". Omitting it let the column default to 1, so every
          // rollover's audit trail piled into the oldest year.
          academicId: currentAcademicId,
          // Who did it. Without this a claim is untraceable — see
          // `scripts/sql/2026_12_07_promotion_actor.sql`.
          teacherId: params.teacherId ?? null,
          createdAt: new Date(),
        });

        // 3. Complete Roll Number logic
        const finalRollNo = rollNo ?? (await this.getNextRollNo(classId, sectionId, targetAcademicId, tx));

        // 4. Update existing current record
        if (currentRecord) {
          await tx
            .update(studentRecords)
            .set({ isDefault: 0, isPromote: 1 })
            .where(eq(studentRecords.id, currentRecord.id));
        }

        // 5. Insert new record for target session
        const [newRecord] = await tx
          .insert(studentRecords)
          .values({
            studentId,
            classId,
            sectionId,
            academicId: targetAcademicId,
            sessionId: targetAcademicId,
            schoolId: student.schoolId || 1,
            isDefault: 1,
            isPromote: 0,
            activeStatus: 1,
          })
          .$returningId();

        // 6. Update main student table
        await tx
          .update(smStudents)
          .set({
            classId,
            sectionId,
            sessionId: targetAcademicId,
            academicId: targetAcademicId,
            rollNo: finalRollNo,
          })
          .where(eq(smStudents.id, studentId));

        // 6b. The category follows the class. Without this a promoted pupil keeps the previous
        //     year's category indefinitely and the scanner applies the wrong mark scheme — see
        //     `syncCategoryToClass`.
        await this.syncCategoryToClass(tx, studentId, classId);

        // 7. Auto-Assign Fees (assignDirectFees)
        const classMasters = await tx
          .select()
          .from(smFeesMasters)
          .where(
            and(
              eq(smFeesMasters.classId, classId),
              eq(smFeesMasters.academicId, targetAcademicId),
              eq(smFeesMasters.activeStatus, 1),
            ),
          );

        for (const master of classMasters) {
          await tx.insert(smFeesAssigns).values({
            studentId,
            recordId: newRecord.id,
            feesMasterId: master.id,
            feesAmount: master.amount,
            academicId: targetAcademicId,
            schoolId: student.schoolId || 1,
            activeStatus: 1,
          });
        }

        // 8. Chat Group Migration
        if (student.userId) {
          const oldGroups = await tx
            .select({ id: chatGroups.id })
            .from(chatGroups)
            .where(
              and(
                eq(chatGroups.classId, student.classId || 0),
                eq(chatGroups.sectionId, student.sectionId || 0),
                eq(chatGroups.academicId, currentAcademicId),
              ),
            );

          if (oldGroups.length > 0) {
            await tx.delete(chatGroupUsers).where(
              and(
                inArray(
                  chatGroupUsers.groupId,
                  oldGroups.map((g) => g.id),
                ),
                eq(chatGroupUsers.userId, student.userId),
              ),
            );
          }

          const newGroups = await tx
            .select({ id: chatGroups.id })
            .from(chatGroups)
            .where(
              and(
                eq(chatGroups.classId, classId),
                eq(chatGroups.sectionId, sectionId),
                eq(chatGroups.academicId, targetAcademicId),
              ),
            );

          for (const g of newGroups) {
            await tx.insert(chatGroupUsers).values({
              groupId: g.id,
              userId: student.userId,
              role: 1,
              addedBy: 1,
              createdAt: new Date(),
            });
          }
        }

        return true;
      };

      // Joining an existing transaction vs owning one. The bootstrap folds every pupil into a
      // single transaction; the AI write tool still gets its own.
      return params.tx ? await run(params.tx) : await this.db.transaction(run);
    }, "promoteStudent", {
      // Surface this one unchanged: both callers show it to a human, and a generic
      // `DbInternalError` would hide which pupil blocked the run.
      passThrough: (error) => error instanceof PromotionSourceRecordMissingError,
    });
  }

  /**
   * Next roll number for a class/section **in a given academic year**.
   *
   * Reads `student_records`, not `sm_students`. `sm_students.class_id/section_id` are denormalised
   * and are only rewritten *after* the new record is inserted, so querying them returns last year's
   * placement — every pupil promoted into a section then computes the same number and they collide.
   *
   * Serialised by locking the **class row**, not the max roll row. Locking the max row cannot work in
   * this flow: a new year starts with zero enrolments, so there is no row to lock and every
   * concurrent claimer reads `MAX = NULL` and is handed roll 1. The class row always exists, so
   * `FOR UPDATE` on it queues the claimers instead. Roll numbers are per-year and restart at 1, so
   * legacy duplicates in older years cannot affect this.
   */
  private async getNextRollNo(
    classId: number,
    sectionId: number,
    academicId: number,
    tx: MySQLDrizzleClient,
  ): Promise<number> {
    // Serialisation point. Must be the first statement of this method so every claimer contends on
    // the same row before reading the max.
    await tx
      .select({ id: smClasses.id })
      .from(smClasses)
      .where(eq(smClasses.id, classId))
      .limit(1)
      .for("update");

    const [lastRoll] = await tx
      .select({ rollNo: studentRecords.rollNo })
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.classId, classId),
          eq(studentRecords.sectionId, sectionId),
          eq(studentRecords.academicId, academicId),
          eq(studentRecords.isDefault, 1),
        ),
      )
      // `student_records.roll_no` is a varchar, so a plain DESC would order "9" above "10".
      .orderBy(desc(sql`CAST(${studentRecords.rollNo} AS UNSIGNED)`))
      .limit(1);

    const last = Number.parseInt(lastRoll?.rollNo ?? "", 10);
    return (Number.isInteger(last) ? last : 0) + 1;
  }

  /**
   * Mints the next admission number inside the caller's transaction, from a monotonic counter.
   *
   * **Not `MAX(admission_no) + 1`.** That derives the next number from the pupils themselves, which
   * fails when a pupil is deleted: remove the child holding 1044 for a data-entry mistake and the next
   * admission is also 1044. Two children then share a number in the school's history, with only one of
   * them still in the table. An admission number is written on the register, the report card and the
   * receipt — it cannot be reclaimed.
   *
   * The counter row is read `FOR UPDATE`, so two concurrent admissions serialize here rather than
   * racing. Because this all runs inside the caller's transaction, a rolled-back admission also rolls
   * back the increment: the number is simply not consumed.
   *
   * Seeded lazily on first use from the highest number the school has already issued, so numbering
   * continues from where it actually is rather than restarting.
   */
  private async getNextAdmissionNo(schoolId: number, tx: MySQLDrizzleClient): Promise<number> {
    // Seed row first, then lock it. Two admissions arriving before the counter exists would both see
    // no row, both read the same MAX, and both insert — a duplicate. Locking the *school* row first
    // gives the two callers a single contention point that always exists, whatever the counter's
    // state. Same reasoning as `getNextRollNo` locking the class row.
    await tx
      .select({ id: smSchools.id })
      .from(smSchools)
      .where(eq(smSchools.id, schoolId))
      .limit(1)
      .for("update");

    const [counter] = await tx
      .select({ lastNo: smAdmissionCounters.lastNo })
      .from(smAdmissionCounters)
      .where(eq(smAdmissionCounters.schoolId, schoolId))
      .limit(1)
      .for("update");

    if (!counter) {
      // First admission since the counter table was introduced. `MAX` is read once, under the same
      // transaction, so the school's numbering continues from where it actually is.
      const [highest] = await tx
        .select({ admissionNo: smStudents.admissionNo })
        .from(smStudents)
        .where(eq(smStudents.schoolId, schoolId))
        .orderBy(desc(smStudents.admissionNo))
        .limit(1);

      const seed = (highest?.admissionNo ?? 0) + 1;
      await tx.insert(smAdmissionCounters).values({ schoolId, lastNo: seed });
      return seed;
    }

    const next = counter.lastNo + 1;
    await tx
      .update(smAdmissionCounters)
      .set({ lastNo: next })
      .where(eq(smAdmissionCounters.schoolId, schoolId));

    return next;
  }

  async searchStudent(query: string, filter?: { classId?: number | null; sectionId?: number | null }) {
    return this.withErrorHandling(async () => {
      const searchPattern = `%${query}%`;
      const conds: Array<ReturnType<typeof like> | ReturnType<typeof eq>> = [
        like(smStudents.fullName, searchPattern),
        eq(studentRecords.isDefault, 1), // Only show their active/default class
      ];
      if (filter?.classId != null) {
        conds.push(eq(studentRecords.classId, filter.classId));
      }
      if (filter?.sectionId != null) {
        conds.push(eq(studentRecords.sectionId, filter.sectionId));
      }
      const students = await this.db
        .select({
          studentId: smStudents.id,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
          className: smClasses.className,
          sectionName: smSections.sectionName,
          activeStatus: smStudents.activeStatus,
        })
        .from(smStudents)
        .leftJoin(studentRecords, eq(smStudents.id, studentRecords.studentId))
        .leftJoin(smClasses, eq(studentRecords.classId, smClasses.id))
        .leftJoin(smSections, eq(studentRecords.sectionId, smSections.id))
        .where(and(...conds))
        .limit(20);

      return students;
    }, "searchStudent");
  }

  async updateStudentStatus(params: { studentId: number; active: boolean }) {
    return this.withErrorHandling(async () => {
      const { studentId, active } = params;
      const [student] = await this.db.select().from(smStudents).where(eq(smStudents.id, studentId)).limit(1);

      if (!student) {
        throw new Error("USER_NOT_FOUND");
      }

      const activeStatus = active ? 1 : 0;

      // Update student table
      await this.db.update(smStudents).set({ activeStatus }).where(eq(smStudents.id, studentId));

      // Update student_records table
      await this.db
        .update(studentRecords)
        .set({ activeStatus })
        .where(eq(studentRecords.studentId, studentId));

      // Update user table only if userId exists
      if (student.userId) {
        await this.db.update(users).set({ activeStatus }).where(eq(users.id, student.userId));
      }

      return {
        success: true,
        studentId,
        fullName: student.fullName,
        active,
      };
    }, "updateStudentStatus");
  }

  async deleteStudent(params: { studentId: number }) {
    return this.withErrorHandling(async () => {
      const { studentId } = params;
      const [student] = await this.db.select().from(smStudents).where(eq(smStudents.id, studentId)).limit(1);

      if (!student) {
        throw new Error("USER_NOT_FOUND");
      }

      // 1. Delete Student Records
      await this.db.delete(studentRecords).where(eq(studentRecords.studentId, studentId));

      // 2. Delete Student
      await this.db.delete(smStudents).where(eq(smStudents.id, studentId));

      // 3. Delete associated User account
      if (student.userId) {
        await this.db.delete(users).where(eq(users.id, student.userId));
      }

      // Note: We leave the smParents record intact, as they may have other children enrolled.

      return {
        success: true,
        studentId,
        fullName: student.fullName,
      };
    }, "deleteStudent");
  }
}

// ✅ Singleton export — the only one you need
// export const studentRepo = await StudentRepository.build();
