/**
 * Creating a class, and unassigning a teacher.
 *
 * Both are new, and both have a failure mode that is silent rather than loud:
 *
 *   - class creation that is not idempotent duplicates a class in a year, which makes every roster
 *     and every assignment ambiguous from then on;
 *   - "unassign" implemented as `deactivateAssignment` removes the *subject* from the class, so the
 *     offering disappears and the pupils silently lose a subject they are being taught.
 *
 * Everything here builds a synthetic class and deletes it in `finally`, so a passing run leaves the
 * year exactly as it found it.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { smAcademicYears, smClasses, smStaffs, smSubjects } from "$lib/server/db/sms-schema";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import {
  AssignmentRepository,
  AssignmentReplaceRequiredError,
} from "$lib/server/repository/assignment.repo";

const SCHOOL_ID = 1;

/**
 * The active year, read with the query builder rather than raw `execute`.
 *
 * `db.execute` resolves to a `[rows, fields]` tuple, so destructuring it as `rows[0]` silently
 * yielded `undefined` and every downstream query interpolated an empty id.
 */
async function activeYearId(): Promise<number> {
  const db = await getDatabase();
  const [year] = await db
    .select({ id: smAcademicYears.id })
    .from(smAcademicYears)
    .where(sql`${smAcademicYears.activeStatus} = 1`)
    .limit(1);
  if (!year) throw new Error("Test needs an active academic year on dev");
  return Number(year.id);
}

async function repo(): Promise<AssignmentRepository> {
  const db = await getDatabase();
  return new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }))
    .getRepo(AssignmentRepository);
}

async function activeClassCount(academicId: number): Promise<number> {
  const db = await getDatabase();
  const [row] = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(smClasses)
    .where(sql`${smClasses.schoolId} = ${SCHOOL_ID} AND ${smClasses.academicId} = ${academicId}`);
  return Number(row?.n ?? 0);
}

/** Remove a synthetic class and everything the test attached to it. */
async function dropClass(classId: number): Promise<void> {
  const db = await getDatabase();
  await db.execute(sql`DELETE FROM sm_assign_subjects WHERE class_id = ${classId}`);
  await db.execute(sql`DELETE FROM sm_class_sections WHERE class_id = ${classId}`);
  await db.execute(sql`DELETE FROM sm_classes WHERE id = ${classId}`);
}

/**
 * Sweep anything a previous failed run left behind.
 *
 * A test that throws before its `finally` attaches leaves a synthetic class in the year, and the
 * next run then counts it and fails on arithmetic that has nothing to do with the code under test.
 */
async function dropStrayTestClasses(): Promise<void> {
  const db = await getDatabase();
  const strays = await db
    .select({ id: smClasses.id })
    .from(smClasses)
    .where(
      sql`${smClasses.className} LIKE 'ZZ TEST%' OR ${smClasses.className} LIKE 'TEST CLASS%' OR ${smClasses.className} LIKE 'UNASSIGN TEST%'`
    );
  for (const row of strays) await dropClass(Number(row.id));
}

describe("createClass", () => {
  beforeEach(dropStrayTestClasses);

  it("creates the requested sections, names them A..N, and reuses shared section rows", async () => {
    const academicId = await activeYearId();
    const assignments = await repo();
    const name = `ZZ TEST ${Date.now()}`;

    const three = await assignments.createClass({
      schoolId: SCHOOL_ID,
      academicId,
      className: name,
      sectionCount: 3,
      actorId: 1,
    });

    try {
      expect(three.created).toBe(true);
      expect(three.sections.map((s) => s.sectionName)).toEqual(["A", "B", "C"]);

      // Sections are per year and shared, so a second class must point at the *same* A row.
      const one = await assignments.createClass({
        schoolId: SCHOOL_ID,
        academicId,
        className: `${name} B`,
        sectionCount: 1,
        actorId: 1,
      });
      try {
        expect(one.sections[0].sectionId).toBe(three.sections[0].sectionId);
      } finally {
        await dropClass(one.classId);
      }
    } finally {
      await dropClass(three.classId);
    }
  });

  it("is idempotent by name, so a double click cannot duplicate a class", async () => {
    const academicId = await activeYearId();
    const assignments = await repo();
    const name = `ZZ TEST ${Date.now()}`;
    const before = await activeClassCount(academicId);

    const first = await assignments.createClass({
      schoolId: SCHOOL_ID,
      academicId,
      className: name,
      sectionCount: 1,
      actorId: 1,
    });
    try {
      const second = await assignments.createClass({
        schoolId: SCHOOL_ID,
        academicId,
        className: name,
        sectionCount: 1,
        actorId: 1,
      });

      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.classId).toBe(first.classId);
      expect(await activeClassCount(academicId)).toBe(before + 1);
    } finally {
      await dropClass(first.classId);
    }
  });

  it("caps sections at four", async () => {
    const academicId = await activeYearId();
    const assignments = await repo();

    const made = await assignments.createClass({
      schoolId: SCHOOL_ID,
      academicId,
      className: `ZZ TEST ${Date.now()}`,
      sectionCount: 99,
      actorId: 1,
    });
    try {
      expect(made.sections.length).toBe(4);
    } finally {
      await dropClass(made.classId);
    }
  });
});

describe("clearOfferingTeacher", () => {
  beforeEach(dropStrayTestClasses);

  it("keeps the subject and clears the teacher", async () => {
    const academicId = await activeYearId();
    const assignments = await repo();
    const db = await getDatabase();

    const made = await assignments.createClass({
      schoolId: SCHOOL_ID,
      academicId,
      className: `ZZ TEST ${Date.now()}`,
      sectionCount: 1,
      actorId: 1,
    });

    try {
      const [subject] = (await db
        .select({ id: sql<number>`id` })
        .from(sql`sm_subjects`)
        .limit(1)) as unknown as { id: number }[];

      const sectionId = made.sections[0].sectionId;
      await assignments.createOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        classId: made.classId,
        sectionId,
        subjectIds: [subject.id],
        actorId: 1,
      });

      const offerings = await assignments.listOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        classId: made.classId,
        sectionId,
      });
      await assignments.assignOfferingTeacher({
        schoolId: SCHOOL_ID,
        academicId,
        offeringIds: offerings.map((o) => o.id),
        teacherId: 1,
        replace: false,
        actorId: 1,
      });

      const [assigned] = await assignments.listOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        classId: made.classId,
        sectionId,
      });
      expect(assigned.teacherId).toBe(1);

      const cleared = await assignments.clearOfferingTeacher({
        offeringId: assigned.id,
        schoolId: SCHOOL_ID,
        academicId,
        actorId: 1,
      });
      expect(cleared.cleared).toBe(true);

      const after = await assignments.listOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        classId: made.classId,
        sectionId,
      });

      // The subject survived — this is the whole point, and what `deactivateAssignment` gets wrong.
      expect(after).toHaveLength(1);
      expect(after[0].teacherId).toBeNull();
      expect(after[0].active).toBe(true);
    } finally {
      await dropClass(made.classId);
    }
  });
});

describe("conflict detail", () => {
  beforeEach(dropStrayTestClasses);

  it("names the subject and teacher when a replace is required", async () => {
    /**
     * The generic "confirm the replacement" checkbox asked the admin to agree to an unnamed takeover.
     * `describeOfferings` is what lets the dialog ask the real question — "take MUSIC from Ade?" — so
     * this pins that the ids carried by `AssignmentReplaceRequiredError` resolve to something a
     * person can read.
     */
    const academicId = await activeYearId();
    const assignments = await repo();
    const db = await getDatabase();

    const made = await assignments.createClass({
      schoolId: SCHOOL_ID,
      academicId,
      className: `ZZ TEST ${Date.now()}`,
      sectionCount: 1,
      actorId: 1,
    });

    try {
      const sectionId = made.sections[0].sectionId;
      const staff = await db
        .select({ id: smStaffs.id })
        .from(smStaffs)
        .where(eq(smStaffs.activeStatus, 1))
        .limit(2);
      const [subject] = await db.select({ id: smSubjects.id }).from(smSubjects).limit(1);

      await assignments.createOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        classId: made.classId,
        sectionId,
        subjectIds: [subject.id],
        actorId: 1,
      });

      const [offering] = await assignments.listOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        classId: made.classId,
        sectionId,
      });
      await assignments.assignOfferingTeacher({
        schoolId: SCHOOL_ID,
        academicId,
        offeringIds: [offering.id],
        teacherId: staff[0].id,
        replace: false,
        actorId: 1,
      });

      // A second teacher asking for the same subject must be told to confirm…
      await expect(
        assignments.assignOfferingTeacher({
          schoolId: SCHOOL_ID,
          academicId,
          offeringIds: [offering.id],
          teacherId: staff[1].id,
          replace: false,
          actorId: 1,
        })
      ).rejects.toBeInstanceOf(AssignmentReplaceRequiredError);

      // …and the mistake must not have been written. `replace` is refused before any update.
      const [still] = await assignments.listOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        classId: made.classId,
        sectionId,
      });
      expect(still.teacherId).toBe(staff[0].id);

      // The dialog gets readable names, not ids.
      const detail = await assignments.describeOfferings({
        schoolId: SCHOOL_ID,
        academicId,
        offeringIds: [offering.id],
      });
      expect(detail).toHaveLength(1);
      expect(detail[0].subjectName).toBeTruthy();
      expect(detail[0].teacherName).toBeTruthy();
    } finally {
      await dropClass(made.classId);
    }
  });
});
