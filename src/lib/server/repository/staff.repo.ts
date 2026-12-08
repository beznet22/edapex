// /src/lib/server/repository/student.repo.ts

import { and, asc, desc, eq, isNull, like, ne, or, sql, type SQL } from "drizzle-orm";
import {
  infixRoles,
  smAssignSubjects,
  smBaseSetups,
  smClasses,
  smDesignations,
  smHumanDepartments,
  smParents,
  smSections,
  smStaffs,
  smStudentCategories,
  smStudents,
  studentRecords,
  users,
} from "$lib/server/db/sms-schema";
import { searchOrder } from "../people/search-rank";
import { BaseRepository, type MySQLDrizzleClient } from "./base.repo";
import { hashPwd } from "$lib/server/helpers/utils";
import type {
  SortDir,
  StaffDirectoryRow,
  StaffSort,
  StaffStats,
  StaffStatus,
} from "$lib/server/people/people-types";

export type StaffDetails = {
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
  categoryName: string | null;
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
};

export type StaffDesignation = {
  id: number;
  title: string | null;
};

export type StaffDepartment = {
  id: number;
  title: string | null;
};

export type StaffRow = typeof smStaffs.$inferSelect;

/**
 * The opt-in shortcut. Deliberately not the default: one shared password across every new account
 * means a single leak opens all of them, so it is only used when an admin explicitly asks for it —
 * and the account is then flagged, so the teacher is made to choose their own at next sign-in.
 */
export const DEFAULT_STAFF_PASSWORD = "123456";

export class StaffRepository extends BaseRepository {
  /** Slice 1: Fetch a staff row by id. Replaces raw `staffRepo.db.select(...).from(smStaffs)` in manageAccessLogic (B10). */
  async getById(teacherId: number): Promise<StaffRow | null> {
    if (!teacherId) return null;
    return this.withErrorHandling(async () => {
      const [staff] = await this.db
        .select()
        .from(smStaffs)
        .where(eq(smStaffs.id, teacherId))
        .limit(1);
      return staff ?? null;
    }, "getById");
  }

  async getStaffRegistrationOptions() {
    return this.withErrorHandling(async () => {
      const designations = await this.db
        .select({ id: smDesignations.id, name: smDesignations.title })
        .from(smDesignations)
        .where(eq(smDesignations.activeStatus, 1));

      const departments = await this.db
        .select({ id: smHumanDepartments.id, name: smHumanDepartments.name })
        .from(smHumanDepartments)
        .where(eq(smHumanDepartments.activeStatus, 1));

      const roles = await this.db
        .select({ id: infixRoles.id, name: infixRoles.name })
        .from(infixRoles)
        .where(eq(infixRoles.activeStatus, 1));

      const genders = await this.db
        .select({ id: smBaseSetups.id, name: smBaseSetups.baseSetupName })
        .from(smBaseSetups)
        .where(and(eq(smBaseSetups.activeStatus, 1), eq(smBaseSetups.baseGroupId, 1))); // Assuming baseGroupId 1 is for gender

      return {
        designations,
        departments,
        roles,
        genders,
      };
    }, "getStaffRegistrationOptions");
  }

  async createStaff(input: {
    /** Use the shared default password instead of a random one. */
    useDefaultPassword?: boolean;
    firstName: string;
    lastName: string;
    email: string;
    mobile: string;
    designationId: number;
    departmentId: number;
    roleId: number;
    genderId: number;
    qualification?: string;
    experience?: string;
    dateOfBirth?: Date;
    schoolId?: number;
  }) {
    // Check if user already exists outside withErrorHandling to avoid generic DB error wrapping
    const [existingUser] = await this.db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (existingUser) {
      throw new Error("USER_EXISTS");
    }

    return this.withErrorHandling(async () => {
      const schoolId = input.schoolId || 1;
      const fullName = `${input.firstName} ${input.lastName}`.trim();

      /**
       * Random by default; `123456` only when the admin asks for it.
       *
       * A fixed default for every account is a real weakness — one leaked credential opens every
       * new staff login — so the shortcut is opt-in and always marks the account as needing a
       * change. `is_registered = 0` drives the forced-change prompt at next sign-in, which means the
       * shortcut is a convenience for the admin, not a permanent state for the teacher.
       */
      const password = input.useDefaultPassword
        ? DEFAULT_STAFF_PASSWORD
        : Math.random().toString(36).slice(-8);

      const [user] = await this.db.insert(users).values({
        fullName,
        email: input.email,
        phoneNumber: input.mobile,
        roleId: input.roleId,
        password: hashPwd(password),
        activeStatus: 1,
        schoolId,
        walletBalance: 0,
        /**
         * `0` = "this login still carries a password somebody else chose", which is what the
         * forced-change prompt keys off. True for both the random and the `123456` case: in each,
         * the admin knows the password and the teacher never picked one.
         */
        isRegistered: 0,
      });

      const userId = user.insertId;

      const [staff] = await this.db.insert(smStaffs).values({
        firstName: input.firstName,
        lastName: input.lastName,
        fullName,
        email: input.email,
        mobile: input.mobile,
        qualification: input.qualification,
        experience: input.experience,
        designationId: input.designationId,
        departmentId: input.departmentId,
        roleId: input.roleId,
        genderId: input.genderId,
        dateOfBirth: input.dateOfBirth,
        userId: userId,
        schoolId,
        activeStatus: 1,
      });

      return {
        id: staff.insertId,
        userId,
        fullName,
        email: input.email,
        password, // Return plain password for the UI to show once
        usedDefaultPassword: input.useDefaultPassword === true,
      };
    }, "createStaff");
  }

  async updateStaff(params: {
    staffId: number;
    firstName?: string;
    lastName?: string;
    mobile?: string;
    email?: string;
    qualification?: string;
    experience?: string;
    dateOfBirth?: Date;
  }) {
    return this.withErrorHandling(async () => {
      const { staffId, firstName, lastName, mobile, email, qualification, experience, dateOfBirth } = params;
      const [staff] = await this.db.select().from(smStaffs).where(eq(smStaffs.id, staffId)).limit(1);
      if (!staff) throw new Error("STAFF_NOT_FOUND");

      const staffUpdate: Record<string, unknown> = {};
      if (firstName !== undefined) staffUpdate.firstName = firstName;
      if (lastName !== undefined) staffUpdate.lastName = lastName;
      if (mobile !== undefined) staffUpdate.mobile = mobile;
      if (email !== undefined) staffUpdate.email = email;
      if (qualification !== undefined) staffUpdate.qualification = qualification;
      if (experience !== undefined) staffUpdate.experience = experience;
      if (dateOfBirth !== undefined) staffUpdate.dateOfBirth = dateOfBirth;

      const resolvedFirstName = firstName ?? staff.firstName;
      const resolvedLastName = lastName ?? staff.lastName;
      const fullName = `${resolvedFirstName} ${resolvedLastName}`.trim();
      if (firstName !== undefined || lastName !== undefined) {
        staffUpdate.fullName = fullName;
      }

      if (Object.keys(staffUpdate).length > 0) {
        await this.db.update(smStaffs).set(staffUpdate).where(eq(smStaffs.id, staffId));
      }

      const userUpdate: Record<string, unknown> = {};
      if (firstName !== undefined || lastName !== undefined) userUpdate.fullName = fullName;
      if (email !== undefined) userUpdate.email = email;
      if (mobile !== undefined) userUpdate.phoneNumber = mobile;

      if (Object.keys(userUpdate).length > 0 && staff.userId) {
        await this.db.update(users).set(userUpdate).where(eq(users.id, staff.userId));
      }

      return { success: true, staffId, fullName };
    }, "updateStaff");
  }

  async updateStaffPhoto(staffId: number, photoPath: string) {
    const [updated] = await this.db
      .update(smStaffs)
      .set({ staffPhoto: photoPath })
      .where(eq(smStaffs.id, staffId));
    return updated.affectedRows > 0;
  }

  /**
   * Matches a designation by its title, accepting either the display form or a slug.
   *
   * The previous version lowercased and underscored the input — `class_teacher` — and compared it
   * to a column that stores `Class Teacher`, so every multi-word designation missed and only
   * single-word titles like `IT` ever worked.
   *
   * Underscores are now collapsed to spaces on **both** sides, which means the same call answers
   * both callers: the pasted form says `Class Teacher`, the enrol-staff tool's schema says
   * `class_teacher`, and both land on row 8.
   */
  async resolveDesignationId(name: string): Promise<number | null> {
    const needle = name.trim().replace(/[_\s]+/g, " ").toUpperCase();
    if (needle === "") return null;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({ id: smDesignations.id })
        .from(smDesignations)
        .where(
          and(
            eq(smDesignations.activeStatus, 1),
            eq(
              sql`REPLACE(UPPER(TRIM(${smDesignations.title})), '_', ' ')`,
              needle
            ),
          ),
        )
        .limit(1);
      return row?.id ?? null;
    }, "resolveDesignationId");
  }

  /**
   * Case-insensitive department match.
   *
   * `sm_human_departments.name` is not consistently cased — the live table holds `Academic`,
   * `ADMIN` and `MANAGEMENT` side by side — so an exact comparison only matched when the caller
   * typed the stored casing exactly.
   */
  async resolveDepartmentId(name: string): Promise<number | null> {
    if (!name.trim()) return null;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({ id: smHumanDepartments.id })
        .from(smHumanDepartments)
        .where(
          and(
            eq(smHumanDepartments.activeStatus, 1),
            eq(sql`UPPER(TRIM(${smHumanDepartments.name}))`, name.trim().toUpperCase()),
          ),
        )
        .limit(1);
      return row?.id ?? null;
    }, "resolveDepartmentId");
  }

  async getStaffByEmail(email: string): Promise<StaffRow | null> {
    if (!email) return null;
    const [staff] = await this.db
      .select()
      .from(smStaffs)
      .where(eq(smStaffs.email, email))
      .limit(1);
    return staff ?? null;
  }

  async searchStaff(filters: { departmentId?: number; designationId?: number }) {
    return this.withErrorHandling(async () => {
      const { departmentId, designationId } = filters;

      if (departmentId || designationId) {
        // Search by department or designation
        const conditions = [eq(smStaffs.activeStatus, 1)];
        if (departmentId) conditions.push(eq(smStaffs.departmentId, departmentId));
        if (designationId) conditions.push(eq(smStaffs.designationId, designationId));

        const staffList = await this.db
          .select({
            teacherId: smStaffs.id,
            fullName: smStaffs.fullName,
            email: smStaffs.email,
            designation: smDesignations.title,
            department: smHumanDepartments.name,
          })
          .from(smStaffs)
          .leftJoin(smDesignations, eq(smStaffs.designationId, smDesignations.id))
          .leftJoin(smHumanDepartments, eq(smStaffs.departmentId, smHumanDepartments.id))
          .where(and(...conditions));

        return staffList.map(a => ({
          teacherId: a.teacherId,
          fullName: a.fullName,
          email: a.email,
          designation: a.designation,
          department: a.department,
        }));
      }
      return [];
    }, "searchStaff");
  }

  async updateStaffStatus(params: { email?: string; teacherId?: number; active: boolean }) {
    return this.withErrorHandling(async () => {
      const { email, teacherId, active } = params;
      let user;

      // Find user by either email or teacherId (staff id)
      if (email) {
        [user] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
      } else if (teacherId) {
        const [staff] = await this.db.select().from(smStaffs).where(eq(smStaffs.id, teacherId)).limit(1);
        if (staff && staff.userId) {
          [user] = await this.db.select().from(users).where(eq(users.id, staff.userId)).limit(1);
        }
      }

      if (!user) {
        throw new Error("USER_NOT_FOUND");
      }

      const activeStatus = active ? 1 : 0;

      // Update users table
      await this.db.update(users).set({ activeStatus }).where(eq(users.id, user.id));

      // Update sm_staffs table
      await this.db.update(smStaffs).set({ activeStatus }).where(eq(smStaffs.userId, user.id));

      return {
        success: true,
        email: user.email,
        fullName: user.fullName,
        active,
      };
    }, "updateStaffStatus");
  }

  async deleteStaff(params: { email?: string; teacherId?: number }) {
    return this.withErrorHandling(async () => {
      const { email, teacherId } = params;
      let user;

      // Find user by either email or teacherId (staff id)
      if (email) {
        [user] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
      } else if (teacherId) {
        const [staff] = await this.db.select().from(smStaffs).where(eq(smStaffs.id, teacherId)).limit(1);
        if (staff && staff.userId) {
          [user] = await this.db.select().from(users).where(eq(users.id, staff.userId)).limit(1);
        }
      }

      if (!user) {
        throw new Error("USER_NOT_FOUND");
      }

      // Delete from sm_staffs table first (foreign key dependency usually dictates this order)
      await this.db.delete(smStaffs).where(eq(smStaffs.userId, user.id));

      // Delete from users table
      await this.db.delete(users).where(eq(users.id, user.id));

      return {
        success: true,
        email: user.email,
        fullName: user.fullName,
      };
    }, "deleteStaff");
  }

  async listDirectory(params: {
    schoolId: number;
    q: string;
    status: StaffStatus;
    includeInactive: boolean;
    sort: StaffSort;
    dir: SortDir;
    page: number;
    pageSize: number;
  }): Promise<{ rows: StaffDirectoryRow[]; total: number; stats: StaffStats }> {
    return this.withErrorHandling(async () => {
      const { schoolId, q, status, includeInactive, sort, dir, page, pageSize } = params;
      const linkedExpr = sql<number>`(${smStaffs.userId} > 1 AND ${users.id} IS NOT NULL)`;
      const nameExpr = sql<string>`COALESCE(NULLIF(${smStaffs.fullName}, ''), CONCAT_WS(' ', ${smStaffs.firstName}, ${smStaffs.lastName}))`;
      const roleExpr = sql<string>`COALESCE(${smDesignations.title}, ${smHumanDepartments.name})`;

      const conditions: SQL<unknown>[] = [eq(smStaffs.schoolId, schoolId)];
      if (status === "inactive") {
        conditions.push(eq(smStaffs.activeStatus, 0));
      } else if (status === "active") {
        conditions.push(eq(smStaffs.activeStatus, 1));
      } else if (!includeInactive) {
        conditions.push(eq(smStaffs.activeStatus, 1));
      }
      if (status === "no_email") {
        conditions.push(or(isNull(smStaffs.email), eq(smStaffs.email, "")) as SQL<unknown>);
      }
      if (status === "linked") {
        conditions.push(sql`(${smStaffs.userId} > 1 AND ${users.id} IS NOT NULL)`);
      }
      if (status === "unlinked") {
        conditions.push(sql`NOT (${smStaffs.userId} > 1 AND ${users.id} IS NOT NULL)`);
      }
      if (q) {
        const pattern = `%${q}%`;
        conditions.push(
          or(
            like(smStaffs.fullName, pattern),
            like(smStaffs.firstName, pattern),
            like(smStaffs.lastName, pattern),
            like(smStaffs.email, pattern),
            like(smStaffs.mobile, pattern)
          ) as SQL<unknown>
        );
      }

      const where = and(...conditions);
      const sortExpr =
        sort === "role"
          ? roleExpr
          : sort === "status"
            ? sql<number>`${smStaffs.activeStatus}`
            : nameExpr;
      /**
       * Ranked before sorted: a search for `chi` puts every name *starting* with it above the ones
       * that merely contain it. Applying `dir` to the rank too would bury the prefix hits at the
       * bottom of a descending list.
       */
      const order = q
        ? searchOrder(
            q,
            { name: nameExpr, alsoMatch: [smStaffs.email, smStaffs.mobile] },
            sortExpr,
            dir
          )
        : [dir === "desc" ? desc(sortExpr) : asc(sortExpr)];

      const rowsPromise = this.db
        .select({
          id: smStaffs.id,
          fullName: smStaffs.fullName,
          firstName: smStaffs.firstName,
          lastName: smStaffs.lastName,
          email: smStaffs.email,
          mobile: smStaffs.mobile,
          staffPhoto: smStaffs.staffPhoto,
          userId: smStaffs.userId,
          activeStatus: smStaffs.activeStatus,
          designation: smDesignations.title,
          department: smHumanDepartments.name,
          linked: linkedExpr,
          isAdministrator: sql<boolean>`COALESCE(${users.isAdministrator} = 'yes', 0)`,
        })
        .from(smStaffs)
        .leftJoin(users, eq(users.id, smStaffs.userId))
        .leftJoin(smDesignations, eq(smDesignations.id, smStaffs.designationId))
        .leftJoin(smHumanDepartments, eq(smHumanDepartments.id, smStaffs.departmentId))
        .where(where)
        .orderBy(...order, asc(smStaffs.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const statsPromise = this.db
        .select({
          total: sql<number>`COUNT(*)`,
          active: sql<number>`COALESCE(SUM(${smStaffs.activeStatus} = 1), 0)`,
          noEmail: sql<number>`COALESCE(SUM(${smStaffs.email} IS NULL OR ${smStaffs.email} = ''), 0)`,
          linked: sql<number>`COALESCE(SUM(${linkedExpr}), 0)`,
        })
        .from(smStaffs)
        .leftJoin(users, eq(users.id, smStaffs.userId))
        .where(where);

      const [rowsRaw, statsRows] = await Promise.all([rowsPromise, statsPromise]);
      const statsRow = statsRows[0];
      const rows: StaffDirectoryRow[] = rowsRaw.map((row) => ({
        id: row.id,
        fullName: row.fullName,
        firstName: row.firstName,
        lastName: row.lastName,
        email: row.email,
        mobile: row.mobile,
        staffPhoto: row.staffPhoto,
        userId: row.userId,
        active: row.activeStatus === 1,
        linked: Number(row.linked) === 1,
        designation: row.designation,
        department: row.department,
        // MySQL returns 1/0 for the comparison, so coerce rather than trusting the driver.
        isAdministrator: Number(row.isAdministrator) === 1,
      }));
      const stats: StaffStats = {
        total: Number(statsRow?.total ?? 0),
        active: Number(statsRow?.active ?? 0),
        noEmail: Number(statsRow?.noEmail ?? 0),
        linked: Number(statsRow?.linked ?? 0),
      };
      return { rows, total: stats.total, stats };
    }, "listDirectory");
  }

  async getStaffByClassSection(params: { classId: number; sectionId: number }) {
    const { classId, sectionId } = params;
    return this.withErrorHandling(async () => {
      const academicId = await this.getAcademicId();
      const [classSection] = await this.db
        .select({
          teacherId: smAssignSubjects.teacherId,
          classId: smAssignSubjects.classId,
          sectionId: smAssignSubjects.sectionId,
          subjectId: smAssignSubjects.subjectId,
        })
        .from(smAssignSubjects)
        .where(
          and(
            eq(smAssignSubjects.classId, classId),
            eq(smAssignSubjects.sectionId, sectionId),
            eq(smAssignSubjects.activeStatus, 1),
            eq(smAssignSubjects.academicId, academicId)
          )
        )
        .limit(1);
      return classSection;
    }, "getStaffClassSection");
  }

// ✅ Singleton export — the only one you need
// export const staffRepo = await StaffRepository.build();

/**
 * Grant or revoke the `users.is_administrator` flag.
 *
 * This is the **only** thing the "Make admin" button writes. Three signals grant admin — the flag, the
 * `it`/`admin` designation, and the `Admin`/`Super admin` role — and the button deliberately touches
 * only one of them, so it can add authority but never silently remove access someone holds by role or
 * designation.
 *
 * Refuses to leave the school with no admin at all: if this flag is the last thing keeping anyone in,
 * revoking it locks every administrator out of the UI with no way back in.
 */
async setAdministrator(params: {
  staffId: number;
  schoolId: number;
  isAdmin: boolean;
  /** Join the caller's transaction; without it this writes on its own connection. */
  tx?: MySQLDrizzleClient;
}): Promise<{ ok: true } | { ok: false; reason: "not-found" | "last-admin" }> {
  return this.withErrorHandling(async () => {
    const client = params.tx ?? this.db;
    const [staff] = await client
      .select({ userId: smStaffs.userId })
      .from(smStaffs)
      .where(and(eq(smStaffs.id, params.staffId), eq(smStaffs.schoolId, params.schoolId)))
      .limit(1);

    if (!staff) return { ok: false as const, reason: "not-found" as const };
    // Only NULL means "no login". User id 1 is the school's Super admin — excluding it, as an earlier
    // `userId > 1` did, would make the very first administrator unmanageable.
    if (staff.userId === null) {
      return { ok: false as const, reason: "not-found" as const };
    }

    if (!params.isAdmin) {
      const [remaining] = await client
        .select({ total: sql<number>`COUNT(*)` })
        .from(users)
        .where(
          and(
            eq(users.schoolId, params.schoolId),
            eq(users.isAdministrator, "yes"),
            ne(users.id, staff.userId)
          )
        );
      if (Number(remaining?.total ?? 0) === 0) {
        return { ok: false as const, reason: "last-admin" as const };
      }
    }

    await client
      .update(users)
      .set({ isAdministrator: params.isAdmin ? "yes" : "no" })
      .where(eq(users.id, staff.userId));

    return { ok: true as const };
  }, "setAdministrator");
}
}
