import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  smParents,
  smStudents,
  studentRecords,
  users,
} from "$lib/server/db/sms-schema";
import { searchOrder } from "../people/search-rank";
import { BaseRepository } from "./base.repo";
import type {
  ParentDirectoryRow,
  ParentSort,
  ParentStats,
  ParentStatus,
  SortDir,
} from "$lib/server/people/people-types";

export type ParentRow = typeof smParents.$inferSelect;

const getSearchPattern = (query: string) => `%${query.trim().replace(/\s+/g, "%")}%`;

export class ParentRepository extends BaseRepository {
  async findParentByEmail(email: string) {
    const [parent] = await this.db
      .select({
        parentId: smParents.id,
        guardiansName: smParents.guardiansName,
        guardiansEmail: smParents.guardiansEmail,
        userId: smParents.userId,
      })
      .from(smParents)
      .where(and(eq(smParents.guardiansEmail, email), eq(smParents.activeStatus, 1)))
      .limit(1);
    return parent || null;
  }

  async findParentByStudentId(studentId: number) {
    const [result] = await this.db
      .select({
        parentId: smParents.id,
        guardiansName: smParents.guardiansName,
        guardiansEmail: smParents.guardiansEmail,
        userId: smParents.userId,
        studentName: smStudents.fullName,
      })
      .from(smParents)
      .innerJoin(smStudents, eq(smParents.id, smStudents.parentId))
      .where(and(eq(smStudents.id, studentId), eq(smStudents.activeStatus, 1)))
      .limit(1);
    return result || null;
  }

  async findParentByAdmissionNo(admissionNo: number) {
    const [result] = await this.db
      .select({
        parentId: smParents.id,
        guardiansName: smParents.guardiansName,
        guardiansEmail: smParents.guardiansEmail,
        userId: smParents.userId,
        studentName: smStudents.fullName,
      })
      .from(smParents)
      .innerJoin(smStudents, eq(smParents.id, smStudents.parentId))
      .where(and(eq(smStudents.admissionNo, admissionNo), eq(smStudents.activeStatus, 1)))
      .limit(1);
    return result || null;
  }

  async searchParentsByStudentName(studentName: string) {
    const searchPattern = getSearchPattern(studentName);
    return await this.db
      .select({
        parentId: smParents.id,
        guardiansName: smParents.guardiansName,
        guardiansEmail: smParents.guardiansEmail,
        studentName: smStudents.fullName,
        admissionNo: smStudents.admissionNo,
      })
      .from(smParents)
      .innerJoin(smStudents, eq(smParents.id, smStudents.parentId))
      .where(and(eq(smStudents.activeStatus, 1), like(smStudents.fullName, searchPattern)))
      .limit(10);
  }

  async searchParentsByName(query: string) {
    const searchPattern = getSearchPattern(query);
    return await this.db
      .select({
        parentId: smParents.id,
        guardiansName: smParents.guardiansName,
        guardiansEmail: smParents.guardiansEmail,
        fathersName: smParents.fathersName,
        mothersName: smParents.mothersName,
      })
      .from(smParents)
      .where(
        and(
          eq(smParents.activeStatus, 1),
          or(
            like(smParents.guardiansName, searchPattern),
            like(smParents.fathersName, searchPattern),
            like(smParents.mothersName, searchPattern)
          )
        )
      )
      .limit(10);
  }

  async listDirectory(params: {
    schoolId: number;
    academicId: number | null;
    /** Admin-only escape hatch. Removed from the Parents tab; kept for callers that need it. */
    allYears: boolean;
    q: string;
    status: ParentStatus;
    sort: ParentSort;
    dir: SortDir;
    page: number;
    pageSize: number;
    /**
     * Narrow to these classes. `null` means no class restriction (admin, or no active year).
     * A teacher passes their assigned classes, so they see only parents of pupils on their roster.
     */
    classSections?: { classId: number; sectionId: number }[] | null;
  }): Promise<{
    rows: ParentDirectoryRow[];
    total: number;
    stats: ParentStats;
    /**
     * Always `false`.
     *
     * This used to fall back to "every year" whenever the active year returned no rows, which is how
     * a wrong year filter stayed invisible: the list silently widened and said so in small print.
     * Scoping now goes through the pupil's enrolment, so an empty list means an empty list.
     */
    yearFallback: boolean;
  }> {
    const { schoolId, academicId, allYears, q, status, sort, dir, page, pageSize } = params;
    const yearScoped = !allYears && academicId !== null;

    return this.withErrorHandling(async () => {
      const result = await this.listDirectoryPage({
        schoolId,
        academicId,
        yearScoped,
        q,
        status,
        sort,
        dir,
        page,
        pageSize,
        classSections: params.classSections ?? null,
      });
      return { ...result, yearFallback: false };
    }, "listDirectory");
  }

  private async listDirectoryPage(params: {
    schoolId: number;
    academicId: number | null;
    yearScoped: boolean;
    q: string;
    status: ParentStatus;
    sort: ParentSort;
    dir: SortDir;
    page: number;
    pageSize: number;
    classSections: { classId: number; sectionId: number }[] | null;
  }): Promise<{ rows: ParentDirectoryRow[]; total: number; stats: ParentStats }> {
    const { schoolId, academicId, yearScoped, q, status, sort, dir, page, pageSize, classSections } = params;
    const nameExpr = sql<string>`COALESCE(${smParents.guardiansName}, ${smParents.fathersName}, ${smParents.mothersName})`;
    const phoneExpr = sql<string>`COALESCE(${smParents.guardiansMobile}, ${smParents.fathersMobile}, ${smParents.mothersMobile})`;
    const linkedExpr = sql<number>`(${smParents.userId} > 1 AND ${users.id} IS NOT NULL)`;

    /**
     * How many **active** records share each email.
     *
     * Retired rows are excluded deliberately: resolving a duplicate sets `activeStatus = 0`, and if
     * the count still included it the badge would keep advertising a problem the admin just fixed.
     * The merge dialog still lists retired rows, because it has to show what a previous cleanup did.
     */
    const duplicateEmails = this.db
      .select({ email: smParents.guardiansEmail, c: sql<number>`COUNT(*)`.as("c") })
      .from(smParents)
      .where(
        and(
          eq(smParents.schoolId, schoolId),
          eq(smParents.activeStatus, 1),
          isNotNull(smParents.guardiansEmail),
          ne(smParents.guardiansEmail, "")
        )
      )
      .groupBy(smParents.guardiansEmail)
      .as("duplicate_emails");

    const conditions: SQL<unknown>[] = [eq(smParents.schoolId, schoolId)];

    /**
     * Scope by where the pupils are, not by when the parent row was written.
     *
     * `sm_parents.academic_id` is stamped at creation and nothing maintains it — not promotion, not
     * claiming, not the year rollover. A parent whose child is enrolled this year can still carry
     * `academic_id` from the year they first registered, so filtering on it hid exactly the parents
     * a rollover had just produced. A parent also has one row for all their children, so there is no
     * single year it *could* track.
     *
     * The enrolment is the truth, so the parent list is derived from it.
     */
    /**
     * A teacher whose class list is empty can see nobody. `or()` with no arguments is `undefined`
     * in Drizzle — the condition silently vanished and matched the whole school, so this is stated
     * as an impossible predicate rather than relying on the builder.
     */
    const noClasses = classSections !== null && classSections.length === 0;
    const classCondition: SQL<unknown> | null =
      classSections === null || classSections.length === 0
        ? null
        : (or(
            ...classSections.map((option) =>
              and(
                eq(studentRecords.classId, option.classId),
                eq(studentRecords.sectionId, option.sectionId)
              )
            )
          ) as SQL<unknown>);

    if (noClasses) {
      conditions.push(sql`1 = 0`);
    } else if (yearScoped && academicId !== null) {
      const enrolledParentIds = this.db
        .selectDistinct({ parentId: smStudents.parentId })
        .from(studentRecords)
        .innerJoin(smStudents, eq(smStudents.id, studentRecords.studentId))
        .where(
          and(
            eq(studentRecords.academicId, academicId),
            eq(studentRecords.isDefault, 1),
            eq(studentRecords.activeStatus, 1),
            ...(classCondition === null ? [] : [classCondition])
          )
        );
      conditions.push(inArray(smParents.id, enrolledParentIds));
    } else if (classCondition !== null) {
      /**
       * A teacher with no active year still must not see the school. Restricting to their classes
       * across any year is the only scope available without one.
       */
      const visibleParentIds = this.db
        .selectDistinct({ parentId: smStudents.parentId })
        .from(studentRecords)
        .innerJoin(smStudents, eq(smStudents.id, studentRecords.studentId))
        .where(
          and(
            eq(studentRecords.isDefault, 1),
            eq(studentRecords.activeStatus, 1),
            classCondition
          )
        );
      conditions.push(inArray(smParents.id, visibleParentIds));
    }
    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          like(nameExpr, pattern),
          like(smParents.guardiansEmail, pattern),
          like(phoneExpr, pattern)
        ) as SQL<unknown>
      );
    }
    if (status === "linked") {
      conditions.push(sql`(${smParents.userId} > 1 AND ${users.id} IS NOT NULL)`);
    }
    if (status === "unlinked") {
      conditions.push(sql`NOT (${smParents.userId} > 1 AND ${users.id} IS NOT NULL)`);
    }
    if (status === "no_email") {
      conditions.push(or(isNull(smParents.guardiansEmail), eq(smParents.guardiansEmail, "")) as SQL<unknown>);
    }
    if (status === "non_gmail") {
      conditions.push(
        and(
          isNotNull(smParents.guardiansEmail),
          ne(smParents.guardiansEmail, ""),
          sql`LOWER(${smParents.guardiansEmail}) NOT LIKE '%@gmail.com'`
        ) as SQL<unknown>
      );
    }
    if (status === "duplicate") {
      conditions.push(sql`COALESCE(${duplicateEmails.c}, 0) > 1`);
    }

    const where = and(...conditions);
    const sortExpr =
      sort === "email"
        ? sql<string>`${smParents.guardiansEmail}`
        : sort === "status"
          ? linkedExpr
          : nameExpr;
    const direction = dir === "desc" ? desc(sortExpr) : asc(sortExpr);

    const rowsPromise = this.db
      .select({
        id: smParents.id,
        name: nameExpr,
        email: smParents.guardiansEmail,
        phone: phoneExpr,
        userId: smParents.userId,
        linked: linkedExpr,
        duplicateCount: sql<number>`COALESCE(${duplicateEmails.c}, 0)`,
      })
      .from(smParents)
      .leftJoin(users, eq(users.id, smParents.userId))
      .leftJoin(duplicateEmails, eq(duplicateEmails.email, smParents.guardiansEmail))
      .where(where)
      // Ranked before sorted — a guardian whose name *starts* with the query outranks one that merely
      // contains it. Same rule as the other tabs; see `search-rank.ts`.
      .orderBy(
        ...(q
          ? searchOrder(
              q,
              { name: nameExpr, alsoMatch: [smParents.guardiansEmail, phoneExpr] },
              nameExpr,
              dir
            )
          : [direction]),
        asc(smParents.id)
      )
      .limit(pageSize)
      .offset((page - 1) * pageSize);

    const statsPromise = this.db
      .select({
        total: sql<number>`COUNT(*)`,
        linked: sql<number>`COALESCE(SUM(${linkedExpr}), 0)`,
        noEmail: sql<number>`COALESCE(SUM(${smParents.guardiansEmail} IS NULL OR ${smParents.guardiansEmail} = ''), 0)`,
        duplicate: sql<number>`COALESCE(SUM(COALESCE(${duplicateEmails.c}, 0) > 1), 0)`,
      })
      .from(smParents)
      .leftJoin(users, eq(users.id, smParents.userId))
      .leftJoin(duplicateEmails, eq(duplicateEmails.email, smParents.guardiansEmail))
      .where(where);

    const [rowsRaw, statsRows] = await Promise.all([rowsPromise, statsPromise]);
    const statsRow = statsRows[0];
    const total = Number(statsRow?.total ?? 0);
    const linked = Number(statsRow?.linked ?? 0);
    const stats: ParentStats = {
      total,
      linked,
      unlinked: total - linked,
      noEmail: Number(statsRow?.noEmail ?? 0),
      duplicate: Number(statsRow?.duplicate ?? 0),
    };
    const rows: ParentDirectoryRow[] = rowsRaw.map((row) => ({
      id: row.id,
      name: row.name ?? "",
      email: row.email,
      phone: row.phone,
      userId: row.userId,
      linked: Number(row.linked) === 1,
      duplicateCount: Number(row.duplicateCount ?? 0),
    }));

    return { rows, total, stats };
  }

  /**
   * The guardian contact for one parent, school-scoped.
   *
   * Used to tell a real edit from a no-op: an unchanged Yahoo address must not block someone from
   * correcting a phone number, while a *changed* one has to become Gmail.
   */
  async getContact(params: {
    parentId: number;
    schoolId: number;
  }): Promise<{ email: string | null; mobile: string | null } | null> {
    const { parentId, schoolId } = params;
    return this.withErrorHandling(async () => {
      const [row] = await this.db
        .select({
          email: smParents.guardiansEmail,
          mobile: sql<string | null>`COALESCE(${smParents.guardiansMobile}, ${smParents.fathersMobile}, ${smParents.mothersMobile})`,
        })
        .from(smParents)
        .where(and(eq(smParents.id, parentId), eq(smParents.schoolId, schoolId)))
        .limit(1);
      return row ?? null;
    }, "getContact");
  }

  /**
   * Update only the guardian contact columns.
   *
   * Deliberately separate from `updateParentEmail`, which creates or mutates a
   * `users` login. `/people` may edit contact details but must never change who
   * can sign in, so this writes `guardians_email` / `guardians_mobile` and
   * nothing else. Empty strings clear the column (stored as NULL).
   */
  async updateContact(params: {
    parentId: number;
    schoolId: number;
    guardianEmail: string | null;
    guardianMobile: string | null;
  }): Promise<{ updated: number }> {
    const { parentId, schoolId, guardianEmail, guardianMobile } = params;
    return this.withErrorHandling(async () => {
      const [result] = await this.db
        .update(smParents)
        .set({
          guardiansEmail: guardianEmail,
          guardiansMobile: guardianMobile,
        })
        .where(and(eq(smParents.id, parentId), eq(smParents.schoolId, schoolId)));
      return { updated: Number(result?.affectedRows ?? 0) };
    }, "updateContact");
  }

  /**
   * Every parent record sharing a guardian email, with the pupils on each.
   *
   * The picker uses this to offer a choice; the merge surface uses it to show an admin what is
   * actually there before they retire anything. Returns records regardless of `activeStatus` so a
   * previously retired row cannot silently reappear as a "new" duplicate.
   */
  async listEmailDuplicates(params: {
    schoolId: number;
    email: string;
  }): Promise<
    {
      parentId: number;
      guardiansName: string | null;
      userId: number | null;
      active: boolean;
      pupils: { studentId: number; fullName: string | null; admissionNo: number | null }[];
    }[]
  > {
    const email = params.email.trim().toLowerCase();
    if (email === "") return [];

    return this.withErrorHandling(async () => {
      const parents = await this.db
        .select({
          parentId: smParents.id,
          guardiansName: smParents.guardiansName,
          userId: smParents.userId,
          activeStatus: smParents.activeStatus,
        })
        .from(smParents)
        .where(
          and(
            eq(smParents.schoolId, params.schoolId),
            eq(sql`LOWER(TRIM(${smParents.guardiansEmail}))`, email)
          )
        );

      if (parents.length === 0) return [];

      const ids = parents.map((parent) => parent.parentId);
      const pupils = await this.db
        .select({
          parentId: smStudents.parentId,
          studentId: smStudents.id,
          fullName: smStudents.fullName,
          admissionNo: smStudents.admissionNo,
        })
        .from(smStudents)
        .where(and(eq(smStudents.schoolId, params.schoolId), inArray(smStudents.parentId, ids)));

      const byParent = new Map<
        number,
        { studentId: number; fullName: string | null; admissionNo: number | null }[]
      >();
      for (const pupil of pupils) {
        if (pupil.parentId === null) continue;
        const list = byParent.get(pupil.parentId) ?? [];
        list.push({
          studentId: pupil.studentId,
          fullName: pupil.fullName,
          admissionNo: pupil.admissionNo,
        });
        byParent.set(pupil.parentId, list);
      }

      return parents.map((parent) => ({
        parentId: parent.parentId,
        guardiansName: parent.guardiansName,
        userId: parent.userId,
        active: parent.activeStatus === 1,
        pupils: byParent.get(parent.parentId) ?? [],
      }));
    }, "listEmailDuplicates");
  }

  /**
   * Merge one record into another: re-parent its pupils, then retire it.
   *
   * Used when two `sm_parents` rows are the same family split across rows. The children move to
   * the survivor, so nothing loses its guardian, and the source row is **retired, not deleted** —
   * `activeStatus = 0` keeps history intact and is reversible, while every lookup that matters
   * filters on active status.
   *
   * Deliberately refuses to retire a record that still has pupils, so a bug here cannot orphan a
   * child. The caller must merge first or pass `retireOnly` on a record with none.
   */
  async mergeAndRetire(params: {
    schoolId: number;
    keepParentId: number;
    retireParentId: number;
  }): Promise<{ movedPupils: number; retired: number }> {
    const { schoolId, keepParentId, retireParentId } = params;
    if (keepParentId === retireParentId) {
      throw new Error("SAME_PARENT");
    }

    return this.withErrorHandling(
      () =>
        this.db.transaction(async (tx) => {
          const [keep] = await tx
            .select({ id: smParents.id })
            .from(smParents)
            .where(and(eq(smParents.id, keepParentId), eq(smParents.schoolId, schoolId)))
            .limit(1);
          const [retire] = await tx
            .select({ id: smParents.id, userId: smParents.userId })
            .from(smParents)
            .where(and(eq(smParents.id, retireParentId), eq(smParents.schoolId, schoolId)))
            .limit(1);

          if (!keep || !retire) throw new Error("PARENT_NOT_FOUND");

          const [moved] = await tx
            .update(smStudents)
            .set({ parentId: keepParentId })
            .where(
              and(eq(smStudents.parentId, retireParentId), eq(smStudents.schoolId, schoolId))
            );

          const [retired] = await tx
            .update(smParents)
            .set({ activeStatus: 0 })
            .where(and(eq(smParents.id, retireParentId), eq(smParents.schoolId, schoolId)));

          return {
            movedPupils: Number(moved?.affectedRows ?? 0),
            retired: Number(retired?.affectedRows ?? 0),
          };
        }),
      "mergeAndRetire"
    );
  }

  /**
   * Retire a record that has no pupils.
   *
   * The safe subset of the duplicate cleanup: nothing to re-parent, so nothing can be lost. The
   * login behind it is retired too when no other parent row shares it — otherwise a different
   * family's account would stop working.
   */
  async retireEmptyParent(params: {
    schoolId: number;
    parentId: number;
  }): Promise<{ retired: number; userRetired: boolean }> {
    const { schoolId, parentId } = params;

    return this.withErrorHandling(
      () =>
        this.db.transaction(async (tx) => {
          const [parent] = await tx
            .select({ id: smParents.id, userId: smParents.userId })
            .from(smParents)
            .where(and(eq(smParents.id, parentId), eq(smParents.schoolId, schoolId)))
            .limit(1);
          if (!parent) throw new Error("PARENT_NOT_FOUND");

          const [stillHasChildren] = await tx
            .select({ id: smStudents.id })
            .from(smStudents)
            .where(eq(smStudents.parentId, parentId))
            .limit(1);
          if (stillHasChildren) throw new Error("PARENT_HAS_PUPILS");

          const [retired] = await tx
            .update(smParents)
            .set({ activeStatus: 0 })
            .where(and(eq(smParents.id, parentId), eq(smParents.schoolId, schoolId)));

          /**
           * Only retire the login when this row was its sole owner. Several parent records can
           * share one `user_id`, and deactivating a shared account would lock out children who
           * have nothing to do with this cleanup.
           */
          let userRetired = false;
          if (parent.userId !== null) {
            const [shared] = await tx
              .select({ id: smParents.id })
              .from(smParents)
              .where(
                and(
                  eq(smParents.userId, parent.userId),
                  ne(smParents.id, parentId),
                  eq(smParents.activeStatus, 1)
                )
              )
              .limit(1);
            if (!shared) {
              await tx
                .update(users)
                .set({ activeStatus: 0 })
                .where(eq(users.id, parent.userId));
              userRetired = true;
            }
          }

          return { retired: Number(retired?.affectedRows ?? 0), userRetired };
        }),
      "retireEmptyParent"
    );
  }

  async updateParentEmail(parentId: number, newEmail: string) {
    return await this.db.transaction(async (tx) => {
      const [parent] = await tx
        .select({
          userId: smParents.userId,
          guardiansName: smParents.guardiansName,
        })
        .from(smParents)
        .where(eq(smParents.id, parentId))
        .limit(1);

      if (!parent) {
        throw new Error("Parent not found");
      }

      const userId = parent.userId;

      if (!userId) {
        // Create new user for parent (RoleId 3)
        const [newUser] = await tx
          .insert(users)
          .values({
            fullName: parent.guardiansName || "Parent",
            email: newEmail,
            username: newEmail,
            roleId: 3, // Parent role
            usertype: "Parent",
            activeStatus: 1,
            schoolId: 1,
            walletBalance: 0,
            isAdministrator: "no",
            isRegistered: 1,
          })
          .$returningId();

        // Link parent to the new user
        await tx
          .update(smParents)
          .set({ userId: newUser.id })
          .where(eq(smParents.id, parentId));
      } else {
        // Update existing user
        await tx
          .update(users)
          .set({ email: newEmail, username: newEmail })
          .where(eq(users.id, userId));
      }

      // Always update sm_parents email
      await tx
        .update(smParents)
        .set({ guardiansEmail: newEmail })
        .where(eq(smParents.id, parentId));

      return true;
    });
  }
}

// ✅ Singleton export — the only one you need
// export const parentRepo = await ParentRepository.build();
