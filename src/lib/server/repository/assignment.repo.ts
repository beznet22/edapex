import * as schema from "$lib/server/db/schema";
import type { MySQLDrizzleClient } from "./base.repo";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  AssignmentConflictError,
  AssignmentReplaceRequiredError,
  LegacyAssignmentRepository,
  normalizeIds,
  passAssignmentErrors,
} from "./assignment-legacy.repo";

export {
  AssignmentConflictError,
  AssignmentReplaceRequiredError,
  MAX_ASSIGNMENT_IDS,
} from "./assignment-legacy.repo";

/**
 * Hard ceiling on sections per class.
 *
 * The dialog lets the admin choose 1–4, and this is the same limit re-checked server-side so a
 * hand-crafted request cannot create E, F, G…  Four is the practical maximum the school uses.
 */
export const MAX_SECTIONS = 4;

export class AssignmentRepository extends LegacyAssignmentRepository {
  async createOfferings(params: {
    schoolId: number;
    academicId: number;
    classId: number;
    sectionId: number;
    subjectIds: number[];
    actorId: number;
  }): Promise<{ created: number; reactivated: number; skipped: number }> {
    const { schoolId, academicId, classId, sectionId, actorId } = params;
    const subjectIds = normalizeIds(params.subjectIds);
    return this.withErrorHandling(async () => {
      return await this.db.transaction(async (tx) => {
        const existing = await tx
          .select({
            id: schema.smAssignSubjects.id,
            subjectId: schema.smAssignSubjects.subjectId,
            activeStatus: schema.smAssignSubjects.activeStatus,
          })
          .from(schema.smAssignSubjects)
          .where(
            and(
              eq(schema.smAssignSubjects.schoolId, schoolId),
              eq(schema.smAssignSubjects.academicId, academicId),
              eq(schema.smAssignSubjects.classId, classId),
              eq(schema.smAssignSubjects.sectionId, sectionId),
              inArray(schema.smAssignSubjects.subjectId, subjectIds)
            )
          );

        const existingBySubject = new Map<number, { id: number; activeStatus: number }>();
        for (const row of existing) {
          if (row.subjectId === null) continue;
          existingBySubject.set(row.subjectId, { id: row.id, activeStatus: row.activeStatus });
        }

        const reactivateIds: number[] = [];
        const createSubjectIds: number[] = [];
        let skipped = 0;
        for (const subjectId of subjectIds) {
          const found = existingBySubject.get(subjectId);
          if (!found) createSubjectIds.push(subjectId);
          else if (found.activeStatus === 1) skipped += 1;
          else reactivateIds.push(found.id);
        }

        if (reactivateIds.length > 0) {
          await tx
            .update(schema.smAssignSubjects)
            .set({ activeStatus: 1, teacherId: null, updatedBy: actorId })
            .where(
              and(
                inArray(schema.smAssignSubjects.id, reactivateIds),
                eq(schema.smAssignSubjects.schoolId, schoolId),
                eq(schema.smAssignSubjects.academicId, academicId)
              )
            );
        }

        if (createSubjectIds.length > 0) {
          await tx.insert(schema.smAssignSubjects).values(
            createSubjectIds.map((subjectId) => ({
              schoolId,
              classId,
              sectionId,
              subjectId,
              teacherId: null,
              academicId,
              activeStatus: 1,
              createdBy: actorId,
              updatedBy: actorId,
            }))
          );
        }

        return {
          created: createSubjectIds.length,
          reactivated: reactivateIds.length,
          skipped,
        };
      });
    }, "createOfferings");
  }

  /**
   * Create a class for a year, with one or more sections.
   *
   * Sections are **shared per year** (`sm_sections` holds `A`, `B`, `C` once each) and attached to
   * classes through `sm_class_sections`, which is how the existing data is shaped. Creating a class
   * therefore means: reuse or create the named section rows, then link this class to them.
   *
   * Idempotent by class name, matching `cloneStructure`: a second call with the same name returns
   * the existing class instead of duplicating it, because a duplicate class in the same year makes
   * every downstream roster and assignment ambiguous.
   *
   * `sectionCount` is capped at 4 (`A`–`D`) by the caller's dialog, and re-checked here.
   */
  async createClass(params: {
    schoolId: number;
    academicId: number;
    className: string;
    sectionCount: number;
    actorId: number;
  }): Promise<{
    classId: number;
    className: string;
    created: boolean;
    /** Section names added by this call — empty when the class already had them all. */
    added: string[];
    sections: { sectionId: number; sectionName: string }[];
  }> {
    const { schoolId, academicId, actorId } = params;

    const className = params.className.trim().replace(/\s+/g, " ").slice(0, 200);
    if (className.length === 0) {
      throw new Error("Class name is required");
    }
    const sectionCount = Math.min(MAX_SECTIONS, Math.max(1, Math.trunc(params.sectionCount)));
    const sectionNames = Array.from({ length: sectionCount }, (_, index) =>
      String.fromCharCode("A".charCodeAt(0) + index)
    );

    return this.withErrorHandling(async () => {
      return await this.db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: schema.smClasses.id, className: schema.smClasses.className })
          .from(schema.smClasses)
          .where(
            and(
              eq(schema.smClasses.schoolId, schoolId),
              eq(schema.smClasses.academicId, academicId),
              sql`UPPER(REPLACE(${schema.smClasses.className}, ' ', '')) = UPPER(REPLACE(${className}, ' ', ''))`
            )
          )
          .limit(1);

        if (existing) {
          const linked = await tx
            .select({
              sectionId: schema.smSections.id,
              sectionName: schema.smSections.sectionName,
            })
            .from(schema.smClassSections)
            .innerJoin(schema.smSections, eq(schema.smSections.id, schema.smClassSections.sectionId))
            .where(
              and(
                eq(schema.smClassSections.classId, existing.id),
                eq(schema.smClassSections.academicId, academicId)
              )
            )
            .orderBy(schema.smSections.sectionName);

          /**
           * An existing class gains the sections it is missing.
           *
           * This used to return immediately, so asking for `MIDDLE BASIC 5` with three sections
           * reported "already exists" and changed nothing — leaving an admin with no way to add the
           * `C` section a class genuinely gained mid-year. Adding sections to an existing class is
           * the same operation as creating them, so it happens here rather than through a second
           * control.
           *
           * Only missing names are created. A class already holding A, B and C is untouched when the
           * form asks for two.
           */
          const have = new Set(linked.map((row) => row.sectionName.toUpperCase()));
          const missing = sectionNames.filter((name) => !have.has(name));

          for (const sectionName of missing) {
            // Sections are per year and shared between classes, so reuse before inserting.
            const [existingSection] = await tx
              .select({ id: schema.smSections.id })
              .from(schema.smSections)
              .where(
                and(
                  eq(schema.smSections.schoolId, schoolId),
                  eq(schema.smSections.academicId, academicId),
                  sql`UPPER(${schema.smSections.sectionName}) = ${sectionName}`
                )
              )
              .limit(1);

            const sectionId =
              existingSection?.id ??
              (
                await tx
                  .insert(schema.smSections)
                  .values({
                    sectionName,
                    activeStatus: 1,
                    schoolId,
                    academicId,
                    createdBy: actorId,
                    updatedBy: actorId,
                  })
                  .$returningId()
              )[0].id;

            await tx.insert(schema.smClassSections).values({
              classId: existing.id,
              sectionId,
              activeStatus: 1,
              schoolId,
              academicId,
            });
          }

          const after = missing.length
            ? await tx
                .select({
                  sectionId: schema.smSections.id,
                  sectionName: schema.smSections.sectionName,
                })
                .from(schema.smClassSections)
                .innerJoin(
                  schema.smSections,
                  eq(schema.smSections.id, schema.smClassSections.sectionId)
                )
                .where(
                  and(
                    eq(schema.smClassSections.classId, existing.id),
                    eq(schema.smClassSections.academicId, academicId)
                  )
                )
                .orderBy(schema.smSections.sectionName)
            : linked;

          return {
            classId: existing.id,
            className: existing.className,
            created: false,
            added: missing,
            sections: after.map((row) => ({
              sectionId: row.sectionId,
              sectionName: row.sectionName,
            })),
          };
        }

        const [insertedClass] = await tx
          .insert(schema.smClasses)
          .values({
            className,
            activeStatus: 1,
            schoolId,
            academicId,
            createdBy: actorId,
            updatedBy: actorId,
          })
          .$returningId();

        const sections: { sectionId: number; sectionName: string }[] = [];
        for (const sectionName of sectionNames) {
          // Sections are per year and reused across classes, so look before creating.
          const [existingSection] = await tx
            .select({ id: schema.smSections.id })
            .from(schema.smSections)
            .where(
              and(
                eq(schema.smSections.schoolId, schoolId),
                eq(schema.smSections.academicId, academicId),
                sql`UPPER(${schema.smSections.sectionName}) = ${sectionName}`
              )
            )
            .limit(1);

          let sectionId: number;
          if (existingSection) {
            sectionId = existingSection.id;
          } else {
            const [insertedSection] = await tx
              .insert(schema.smSections)
              .values({
                sectionName,
                activeStatus: 1,
                schoolId,
                academicId,
                createdBy: actorId,
                updatedBy: actorId,
              })
              .$returningId();
            sectionId = insertedSection.id;
          }

          await tx.insert(schema.smClassSections).values({
            classId: insertedClass.id,
            sectionId,
            schoolId,
            academicId,
            activeStatus: 1,
          });
          sections.push({ sectionId, sectionName });
        }

        return {
          classId: insertedClass.id,
          className,
          created: true,
          added: sections.map((row) => row.sectionName),
          sections,
        };
      });
    }, "createClass");
  }

  /**
   * Remove the teacher from a class subject, keeping the subject itself.
   *
   * Distinct from `deactivateAssignment`, and the distinction matters: deactivating sets
   * `active_status = 0`, which **removes the subject from the class** — the offering disappears and
   * every pupil in that class loses the subject. Unassigning clears `teacher_id` only, so the
   * offering returns to "no teacher" and can be picked up again.
   *
   * `teacher_id` is nullable precisely so this state can exist.
   */
  async clearOfferingTeacher(params: {
    offeringId: number;
    schoolId: number;
    academicId: number;
    actorId: number;
  }): Promise<{ cleared: boolean }> {
    const { offeringId, schoolId, academicId, actorId } = params;
    return this.withErrorHandling(async () => {
      const [result] = await this.db
        .update(schema.smAssignSubjects)
        .set({ teacherId: null, updatedBy: actorId })
        .where(
          and(
            eq(schema.smAssignSubjects.id, offeringId),
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        );
      return { cleared: Number(result?.affectedRows ?? 0) > 0 };
    }, "clearOfferingTeacher");
  }

  /**
   * Release **every** offering a teacher holds this year.
   *
   * This is what "start afresh" means: `canSelfAssign` requires `activeAssignments === 0`, so
   * clearing one subject is not enough to reopen onboarding — the teacher would be left unable to
   * reach the wizard they were told to use. Either all of them go, or the action is a no-op.
   *
   * Same semantics as `clearOfferingTeacher`: `teacher_id` is set to NULL and the offering survives.
   * Deactivating instead would remove the subject from the class and take it away from every pupil
   * in it, which is a different and much larger change.
   */
  async clearTeacherOfferings(params: {
    schoolId: number;
    academicId: number;
    teacherId: number;
    actorId: number;
  }): Promise<{ cleared: number }> {
    const { schoolId, academicId, teacherId, actorId } = params;
    return this.withErrorHandling(async () => {
      const [result] = await this.db
        .update(schema.smAssignSubjects)
        .set({ teacherId: null, updatedBy: actorId })
        .where(
          and(
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.teacherId, teacherId),
            eq(schema.smAssignSubjects.activeStatus, 1)
          )
        );
      return { cleared: Number(result?.affectedRows ?? 0) };
    }, "clearTeacherOfferings");
  }

  /**
   * Describe offerings by id, with their current teacher.
   *
   * `assignOfferingTeacher` raises `AssignmentReplaceRequiredError` carrying only ids. An admin
   * deciding whether to take a subject over needs to know *whose* it is and *what* it is, so this
   * resolves them in one query rather than making the dialog ask again.
   */
  async describeOfferings(params: {
    schoolId: number;
    academicId: number;
    offeringIds: number[];
  }): Promise<
    { offeringId: number; subjectName: string | null; teacherId: number | null; teacherName: string | null }[]
  > {
    const { schoolId, academicId } = params;
    const offeringIds = params.offeringIds.filter(
      (id) => Number.isInteger(id) && id > 0
    );
    if (offeringIds.length === 0) return [];

    return this.withErrorHandling(async () => {
      const rows = await this.db
        .select({
          offeringId: schema.smAssignSubjects.id,
          subjectName: schema.smSubjects.subjectName,
          teacherId: schema.smAssignSubjects.teacherId,
          // Staff rows carry a display name that may be null for older records.
          fullName: schema.smStaffs.fullName,
          firstName: schema.smStaffs.firstName,
          lastName: schema.smStaffs.lastName,
        })
        .from(schema.smAssignSubjects)
        .leftJoin(schema.smSubjects, eq(schema.smSubjects.id, schema.smAssignSubjects.subjectId))
        .leftJoin(schema.smStaffs, eq(schema.smStaffs.id, schema.smAssignSubjects.teacherId))
        .where(
          and(
            inArray(schema.smAssignSubjects.id, offeringIds),
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId)
          )
        );

      return rows.map((row) => {
        const assembled = `${row.firstName ?? ""} ${row.lastName ?? ""}`.trim();
        return {
          offeringId: row.offeringId,
          subjectName: row.subjectName,
          teacherId: row.teacherId,
          teacherName: row.fullName ?? (assembled.length > 0 ? assembled : null),
        };
      });
    }, "describeOfferings");
  }

  async assignOfferingTeacher(params: {
    schoolId: number;
    academicId: number;
    offeringIds: number[];
    teacherId: number;
    replace: boolean;
    actorId: number;
  }): Promise<{ updated: number; skipped: number }> {
    const { schoolId, academicId, teacherId, replace, actorId } = params;
    const offeringIds = normalizeIds(params.offeringIds);
    return this.withErrorHandling(
      async () => {
        return await this.db.transaction(async (tx) => {
          const rows = await tx
            .select({
              id: schema.smAssignSubjects.id,
              teacherId: schema.smAssignSubjects.teacherId,
              activeCount: sql<number>`(
                SELECT COUNT(*) FROM sm_assign_subjects a2
                WHERE a2.school_id = sm_assign_subjects.school_id
                  AND a2.academic_id = sm_assign_subjects.academic_id
                  AND a2.class_id = sm_assign_subjects.class_id
                  AND a2.section_id = sm_assign_subjects.section_id
                  AND a2.subject_id = sm_assign_subjects.subject_id
                  AND a2.active_status = 1
              )`,
            })
            .from(schema.smAssignSubjects)
            .where(
              and(
                inArray(schema.smAssignSubjects.id, offeringIds),
                eq(schema.smAssignSubjects.schoolId, schoolId),
                eq(schema.smAssignSubjects.academicId, academicId),
                eq(schema.smAssignSubjects.activeStatus, 1)
              )
            )
            .for("update");

          if (rows.length !== offeringIds.length) {
            throw new Error("One or more offerings are not active assignments for this school");
          }
          if (rows.some((row) => Number(row.activeCount) > 1)) {
            throw new AssignmentConflictError();
          }

          const replaceRequiredIds = rows
            .filter((row) => row.teacherId !== null && row.teacherId !== teacherId)
            .map((row) => row.id);
          if (replaceRequiredIds.length > 0 && !replace) {
            throw new AssignmentReplaceRequiredError(replaceRequiredIds);
          }

          const updateIds = rows
            .filter((row) => row.teacherId !== teacherId)
            .map((row) => row.id);
          const skipped = rows.length - updateIds.length;

          if (updateIds.length > 0) {
            await tx
              .update(schema.smAssignSubjects)
              .set({ teacherId, updatedBy: actorId })
              .where(
                and(
                  inArray(schema.smAssignSubjects.id, updateIds),
                  eq(schema.smAssignSubjects.schoolId, schoolId),
                  eq(schema.smAssignSubjects.academicId, academicId)
                )
              );
          }

          return { updated: updateIds.length, skipped };
        });
      },
      "assignOfferingTeacher",
      { passThrough: passAssignmentErrors }
    );
  }

  /**
   * Claim several classes in one submission.
   *
   * Onboarding is one event, not one per class: a teacher who takes MIDDLE BASIC 4A and 4B would
   * otherwise have to complete the flow, become non-eligible (`activeAssignments === 0` fails), and
   * then have no way to claim the second — which is the state that left teachers half-configured.
   *
   * Runs inside a single transaction, so a conflict on class three leaves nothing stamped from
   * classes one and two.
   */
  async selfAssignMany(params: {
    schoolId: number;
    academicId: number;
    staffId: number;
    picks: { classId: number; sectionId: number; subjectIds: number[] }[];
    actorId: number;
    /** Pass the caller's transaction so a rollback around the whole flow contains these writes. */
    tx?: MySQLDrizzleClient;
  }): Promise<{ assigned: number; alreadyAssigned: number }> {
    const { schoolId, academicId, staffId, picks, actorId, tx } = params;
    return this.withErrorHandling(
      async () => {
        const run = async (client: MySQLDrizzleClient) => {
          let assigned = 0;
          let alreadyAssigned = 0;

          for (const pick of picks) {
            for (const subjectId of normalizeIds(pick.subjectIds)) {
              const rows = await client
                .select({
                  id: schema.smAssignSubjects.id,
                  teacherId: schema.smAssignSubjects.teacherId,
                })
                .from(schema.smAssignSubjects)
                .where(
                  and(
                    eq(schema.smAssignSubjects.schoolId, schoolId),
                    eq(schema.smAssignSubjects.academicId, academicId),
                    eq(schema.smAssignSubjects.classId, pick.classId),
                    eq(schema.smAssignSubjects.sectionId, pick.sectionId),
                    eq(schema.smAssignSubjects.subjectId, subjectId),
                    eq(schema.smAssignSubjects.activeStatus, 1)
                  )
                )
                .for("update");

              if (rows.length > 1) throw new AssignmentConflictError();

              const row = rows[0];
              if (!row) {
                /**
                 * No offering yet — **create it and claim it in one step**.
                 *
                 * The class is already fixed by the caller (step 1 of onboarding, or the admin's
                 * class picker), so the subject is not free-floating: "this subject, for this class,
                 * this year" *is* an offering. Refusing here forced a teacher to find an
                 * administrator before they could teach a subject the catalogue already contains,
                 * which is the dead end this replaces.
                 *
                 * The guard that mattered is preserved: the subject must exist in this school and
                 * year, checked below. Without that, "create if missing" would let a crafted
                 * submission manufacture a subject the school never had.
                 */
                const [subject] = await client
                  .select({ id: schema.smSubjects.id })
                  .from(schema.smSubjects)
                  .where(
                    and(
                      eq(schema.smSubjects.id, subjectId),
                      eq(schema.smSubjects.schoolId, schoolId),
                      eq(schema.smSubjects.academicId, academicId),
                      eq(schema.smSubjects.activeStatus, 1)
                    )
                  )
                  .limit(1);

                if (!subject) {
                  throw new AssignmentConflictError(
                    "That subject is not in this year's catalogue."
                  );
                }

                await client.insert(schema.smAssignSubjects).values({
                  schoolId,
                  classId: pick.classId,
                  sectionId: pick.sectionId,
                  subjectId,
                  teacherId: staffId,
                  academicId,
                  activeStatus: 1,
                  createdBy: actorId,
                  updatedBy: actorId,
                });
                assigned += 1;
                continue;
              }
              if (row.teacherId === staffId) {
                alreadyAssigned += 1;
              } else if (row.teacherId !== null) {
                throw new AssignmentConflictError(
                  "This subject is already assigned to another teacher. Ask an administrator to resolve it."
                );
              } else {
                await client
                  .update(schema.smAssignSubjects)
                  .set({ teacherId: staffId, updatedBy: actorId })
                  .where(eq(schema.smAssignSubjects.id, row.id));
                assigned += 1;
              }
            }
          }

          return { assigned, alreadyAssigned };
        };

        return tx ? run(tx) : this.db.transaction(run);
      },
      "selfAssignMany",
      { passThrough: passAssignmentErrors }
    );
  }

  async selfAssign(params: {
    schoolId: number;
    academicId: number;
    staffId: number;
    classId: number;
    sectionId: number;
    subjectIds: number[];
    actorId: number;
  }): Promise<{ assigned: number; alreadyAssigned: number }> {
    const { schoolId, academicId, staffId, classId, sectionId, actorId } = params;
    const subjectIds = normalizeIds(params.subjectIds).sort((a, b) => a - b);
    return this.withErrorHandling(
      async () => {
        return await this.db.transaction(async (tx) => {
          let assigned = 0;
          let alreadyAssigned = 0;

          for (const subjectId of subjectIds) {
            const rows = await tx
              .select({
                id: schema.smAssignSubjects.id,
                teacherId: schema.smAssignSubjects.teacherId,
              })
              .from(schema.smAssignSubjects)
              .where(
                and(
                  eq(schema.smAssignSubjects.schoolId, schoolId),
                  eq(schema.smAssignSubjects.academicId, academicId),
                  eq(schema.smAssignSubjects.classId, classId),
                  eq(schema.smAssignSubjects.sectionId, sectionId),
                  eq(schema.smAssignSubjects.subjectId, subjectId),
                  eq(schema.smAssignSubjects.activeStatus, 1)
                )
              )
              .for("update");

            if (rows.length > 1) {
              throw new AssignmentConflictError();
            }

            const row = rows[0];
            if (!row) {
              /**
               * A teacher may only claim an offering that already exists. Without this, a crafted
               * submission could manufacture a class-subject pair the admin never configured, and
               * the timetable would then disagree with the school's own structure.
               */
              throw new AssignmentConflictError(
                "That subject is not offered for this class. Ask an administrator to add it."
              );
            } else if (row.teacherId === staffId) {
              alreadyAssigned += 1;
            } else if (row.teacherId !== null) {
              throw new AssignmentConflictError(
                "This subject is already assigned to another teacher. Ask an administrator to resolve it."
              );
            } else {
              await tx
                .update(schema.smAssignSubjects)
                .set({ teacherId: staffId, updatedBy: actorId })
                .where(eq(schema.smAssignSubjects.id, row.id));
              assigned += 1;
            }
          }

          return { assigned, alreadyAssigned };
        });
      },
      "selfAssign",
      { passThrough: passAssignmentErrors }
    );
  }

  async resolveConflict(params: {
    schoolId: number;
    academicId: number;
    classId: number;
    sectionId: number;
    subjectId: number;
    keepRowId: number;
    actorId: number;
  }): Promise<{ deactivated: number }> {
    const { schoolId, academicId, classId, sectionId, subjectId, keepRowId, actorId } = params;
    return this.withErrorHandling(async () => {
      const keepIsActive = sql`EXISTS (
        SELECT 1 FROM (
          SELECT id, school_id, academic_id, class_id, section_id, subject_id, active_status
          FROM sm_assign_subjects
        ) AS keep
        WHERE keep.id = ${keepRowId}
          AND keep.school_id = ${schoolId}
          AND keep.academic_id = ${academicId}
          AND keep.class_id = ${classId}
          AND keep.section_id = ${sectionId}
          AND keep.subject_id = ${subjectId}
          AND keep.active_status = 1
      )`;

      const [result] = await this.db
        .update(schema.smAssignSubjects)
        .set({ activeStatus: 0, updatedBy: actorId })
        .where(
          and(
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId),
            eq(schema.smAssignSubjects.classId, classId),
            eq(schema.smAssignSubjects.sectionId, sectionId),
            eq(schema.smAssignSubjects.subjectId, subjectId),
            eq(schema.smAssignSubjects.activeStatus, 1),
            sql`${schema.smAssignSubjects.id} <> ${keepRowId}`,
            keepIsActive
          )
        );

      return { deactivated: Number(result?.affectedRows ?? 0) };
    }, "resolveConflict");
  }

  async deactivateAssignment(params: {
    offeringId: number;
    schoolId: number;
    academicId: number;
    actorId: number;
  }): Promise<{ deactivated: boolean }> {
    const { offeringId, schoolId, academicId, actorId } = params;
    return this.withErrorHandling(async () => {
      const [result] = await this.db
        .update(schema.smAssignSubjects)
        .set({ activeStatus: 0, updatedBy: actorId })
        .where(
          and(
            eq(schema.smAssignSubjects.id, offeringId),
            eq(schema.smAssignSubjects.schoolId, schoolId),
            eq(schema.smAssignSubjects.academicId, academicId)
          )
        );
      return { deactivated: Number(result?.affectedRows ?? 0) > 0 };
    }, "deactivateAssignment");
  }
}
