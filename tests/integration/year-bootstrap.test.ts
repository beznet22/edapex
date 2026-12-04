import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { YearBootstrapRepository } from "$lib/server/repository/year-bootstrap.repo";
import { buildLadderEdges } from "$lib/server/people/class-ladder";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { and, eq, sql } from "drizzle-orm";
import {
  smAcademicYears,
  smClasses,
  smClassSections,
  smSections,
  smStudentCategories,
  smSubjects,
  smAssignSubjects,
  smExamSetups,
  smExamTypes,
} from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;

const providerFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }));

describe("year bootstrap — read-only preflight against the live dev DB", () => {
  it("resolves the 2025/2026 ladder from real class names and finds UPPER BASIC 7 missing", async () => {
    const db = await getDatabase();
    const repo = providerFor(db).getRepo(YearBootstrapRepository);
    const classes = await repo.listClasses(SOURCE_YEAR);

    expect(classes.length).toBeGreaterThan(0);

    const edges = buildLadderEdges(classes.map((row) => ({ id: row.id, className: row.className })));
    const byName = new Map(classes.map((row) => [row.className, row.id]));

    expect(edges.get(byName.get("DAYCARE")!)?.toClassId).toBe(byName.get("CRECHE"));
    expect(edges.get(byName.get("CRECHE")!)?.toClassId).toBe(byName.get("NURSERY  1"));
    expect(edges.get(byName.get("GRADE K")!)?.toClassId).toBe(byName.get("LOWER BASIC 1"));
    expect(edges.get(byName.get("LOWER BASIC 3")!)?.toClassId).toBe(byName.get("MIDDLE  BASIC 4"));
    expect(edges.get(byName.get("MIDDLE BASIC 5")!)?.toClassId).toBe(byName.get("MIDDLE BASIC 6"));

    // MIDDLE BASIC 6's successor is UPPER BASIC 7, which does not exist in 2025/2026. The edge
    // must still name it — the destination id is null only because the row is not there yet.
    const top = edges.get(byName.get("MIDDLE BASIC 6")!);
    expect(top?.toClassId).toBeNull();
    expect(top?.toClassName).toBe("UPPER BASIC 7");
  });

  it("builds candidates from committed results, excludes DAYCARE, and never crosses years", async () => {
    const db = await getDatabase();
    const repo = providerFor(db).getRepo(YearBootstrapRepository);
    const classes = await repo.listClasses(SOURCE_YEAR);
    const sections = await repo.listSections(SOURCE_YEAR);

    const candidates = await repo.buildCandidates({
      schoolId: SCHOOL_ID,
      sourceAcademicId: SOURCE_YEAR,
      targetAcademicId: null,
      targetClasses: classes,
      targetSections: sections,
    });

    expect(candidates.length).toBeGreaterThan(0);

    const daycare = candidates.filter(
      (row) => (row.categoryName ?? "").toUpperCase() === "DAYCARE"
    );
    expect(daycare.every((row) => row.repeatsByPolicy)).toBe(true);
    // DAYCARE pupils are now carried forward, repeating the same class.
    expect(daycare.every((row) => row.outcome === "repeat")).toBe(true);

    // Every resolved destination must belong to the class rows we supplied.
    const allowed = new Set(classes.map((row) => row.id));
    for (const row of candidates) {
      if (row.nextClassId !== null) expect(allowed.has(row.nextClassId)).toBe(true);
    }

    /**
     * MIDDLE BASIC 6 is the regression that matters: the source year has no UPPER BASIC 7 row, so
     * an id-based lookup reported these 18 pupils as graduates. Listing them as `graduate` would
     * set `is_graduate = 1` and create no record — they would silently leave school. The ladder
     * knows better, so they must be `promote` with UPPER BASIC 7 named as the destination.
     */
    const topClass = classes.find((row) => row.className === "MIDDLE BASIC 6");
    expect(topClass).toBeDefined();
    const top = candidates.filter((row) => row.classId === topClass?.id);
    expect(top.length).toBeGreaterThan(0);
    expect(top.every((row) => row.outcome === "promote")).toBe(true);
    expect(top.every((row) => row.nextClassName === "UPPER BASIC 7")).toBe(true);

    // Nobody in the source year is terminal any more — every ladder rung has a successor.
    expect(candidates.filter((row) => row.outcome === "graduate")).toEqual([]);
  });

  it("confirms no target year exists yet and no progression links escape their year", async () => {
    const db = await getDatabase();
    const repo = providerFor(db).getRepo(YearBootstrapRepository);

    const years = await db.select().from(smAcademicYears).where(eq(smAcademicYears.schoolId, SCHOOL_ID));
    expect(years.some((row) => (row.title ?? "").includes("2026/2027"))).toBe(false);

    expect(await repo.findCrossYearLinks(SOURCE_YEAR)).toEqual([]);
    expect(await repo.hasStructure(SOURCE_YEAR)).toBe(true);
  });
});

describe("year bootstrap — full run inside a rolled-back transaction", () => {
  it("clones structure, carries assignments, promotes pupils, and leaves no residue", async () => {
    const db = await getDatabase();

    const before = {
      years: await db.select().from(smAcademicYears),
      classes: await db.select().from(smClasses),
      sections: await db.select().from(smSections),
      pairs: await db.select().from(smClassSections),
      subjects: await db.select().from(smSubjects),
      assignments: await db.select().from(smAssignSubjects),
      examTypes: await db.select().from(smExamTypes),
      setups: await db.select().from(smExamSetups),
      categories: await db.select().from(smStudentCategories),
    };

    const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

    let observed: Record<string, number> = {};
    let idMap: Map<number, number> = new Map();

    await expect(
      db.transaction(async (tx) => {
        const repo = providerFor(db).getRepo(YearBootstrapRepository);

        const [year] = await tx
          .insert(smAcademicYears)
          .values({
            schoolId: SCHOOL_ID,
            year: "2026",
            title: "2026/2027",
            startingDate: "2026-09-01",
            endingDate: "2027-07-30",
            activeStatus: 0,
          })
          .$returningId();

        const clone = await repo.cloneStructure({
          schoolId: SCHOOL_ID,
          sourceAcademicId: SOURCE_YEAR,
          targetAcademicId: year.id,
          actorId: 1,
          tx: tx as never,
        });
        idMap = clone.classMap;

        const assignments = await repo.cloneOfferings({
          schoolId: SCHOOL_ID,
          sourceAcademicId: SOURCE_YEAR,
          targetAcademicId: year.id,
          classMap: clone.classMap,
          sectionMap: clone.sectionMap,
          subjectMap: clone.subjectMap,
          actorId: 1,
          tx: tx as never,
        });

        const seeded = await repo.seedClassProgression(year.id, tx as never);

        observed = {
          ...clone.counts,
          assignmentsCloned: assignments.cloned,
          ladderUpdated: seeded.updated,
        };

        // Assertions inside the transaction, before it disappears.
        const clonedClasses = await tx
          .select()
          .from(smClasses)
          .where(eq(smClasses.academicId, year.id));
        expect(clonedClasses.length).toBe(clone.counts.classes);

        // Every cloned next_class_id must resolve inside the NEW year — the corruption guard.
        const idsInYear = new Set(clonedClasses.map((row) => row.id));
        for (const row of clonedClasses) {
          if (row.nextClassId !== null) expect(idsInYear.has(row.nextClassId)).toBe(true);
        }
        expect(await repo.findCrossYearLinks(year.id)).toEqual([]);

        // The terminal rung has no successor; every other ladder class does.
        const top = clonedClasses.find((row) => row.className === "MIDDLE BASIC 6");
        expect(top?.nextClassId).toBeNull();

        // No cloned row may land on year 1 through a DEFAULT.
        const strayAssignments = await tx
          .select({ id: smAssignSubjects.id })
          .from(smAssignSubjects)
          .where(and(eq(smAssignSubjects.academicId, year.id), eq(smAssignSubjects.schoolId, SCHOOL_ID)));
        expect(strayAssignments.length).toBe(assignments.cloned);

        /**
         * The point of the split: the new year carries the offerings, never the teacher. A cloned
         * `teacher_id` is what made a teacher open a year holding classes they never chose — and,
         * because classes are remapped by name, the class their pupils had just left.
         */
        const carriedTeachers = await tx
          .select({ id: smAssignSubjects.id })
          .from(smAssignSubjects)
          .where(
            and(
              eq(smAssignSubjects.academicId, year.id),
              sql`${smAssignSubjects.teacherId} IS NOT NULL`
            )
          );
        expect(carriedTeachers).toEqual([]);

        /**
         * Second pass must add nothing. `seen` is seeded from the target year for exactly this; a
         * fresh local `Set` re-inserted every offering, and the schema has no unique index to stop it.
         */
        const secondPass = await repo.cloneOfferings({
          schoolId: SCHOOL_ID,
          sourceAcademicId: SOURCE_YEAR,
          targetAcademicId: year.id,
          classMap: clone.classMap,
          sectionMap: clone.sectionMap,
          subjectMap: clone.subjectMap,
          actorId: 1,
          tx: tx as never,
        });
        expect(secondPass.cloned).toBe(0);
        expect(secondPass.skipped).toBeGreaterThan(0);

        const afterSecondPass = await tx
          .select({ id: smAssignSubjects.id })
          .from(smAssignSubjects)
          .where(and(eq(smAssignSubjects.academicId, year.id), eq(smAssignSubjects.schoolId, SCHOOL_ID)));
        expect(afterSecondPass.length).toBe(assignments.cloned);

        // The scanner reads its columns from here; an empty clone means every scan sees nothing.
        const setups = await tx
          .select({ id: smExamSetups.id })
          .from(smExamSetups)
          .where(eq(smExamSetups.academicId, year.id));
        expect(setups.length).toBe(clone.counts.examSetups);
        expect(setups.length).toBeGreaterThan(0);

        throw ROLLBACK;
      })
    ).rejects.toThrow("INTENTIONAL_ROLLBACK");

    // Nothing may have survived.
    const after = {
      years: await db.select().from(smAcademicYears),
      classes: await db.select().from(smClasses),
      sections: await db.select().from(smSections),
      pairs: await db.select().from(smClassSections),
      subjects: await db.select().from(smSubjects),
      assignments: await db.select().from(smAssignSubjects),
      examTypes: await db.select().from(smExamTypes),
      setups: await db.select().from(smExamSetups),
      categories: await db.select().from(smStudentCategories),
    };

    for (const key of Object.keys(before) as (keyof typeof before)[]) {
      expect(after[key].length, `${key} must be unchanged after rollback`).toBe(before[key].length);
    }

    expect(observed.classes).toBeGreaterThan(0);
    expect(observed.sections).toBeGreaterThan(0);
    expect(observed.subjects).toBeGreaterThan(0);
    expect(observed.examSetups).toBeGreaterThan(0);
    expect(observed.assignmentsCloned).toBeGreaterThan(0);
    expect(idMap.size).toBe(observed.classes);
  }, 120_000);
});
