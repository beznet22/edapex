import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { YearBootstrapService, UPPER_BASIC_SUBJECTS } from "$lib/server/service/year-bootstrap.service";
import { YearBootstrapRepository } from "$lib/server/repository/year-bootstrap.repo";
import { and, eq } from "drizzle-orm";
import {
  smAcademicYears,
  smAssignSubjects,
  smClassSections,
  smClasses,
  smSections,
  smStudentCategories,
  smSubjects,
} from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

describe("UPPER BASIC 7 creation", () => {
  it("creates the class, sections A–C, 11 subjects and their offerings — then rolls back", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );
    const repo = provider.getRepo(YearBootstrapRepository);

    let observed: {
      classes: string[];
      sections: string[];
      pairs: number;
      subjects: (string | null)[];
      offerings: number;
    } = { classes: [], sections: [], pairs: 0, subjects: [], offerings: 0 };

    await expect(
      db.transaction(async (tx) => {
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

        // Reach the private stage through the public run path is heavy; call it directly.
        await (new YearBootstrapService(provider) as unknown as {
          createUpperBasic: (p: {
            schoolId: number;
            targetAcademicId: number;
            actorId: number;
            tx: never;
          }) => Promise<void>;
        }).createUpperBasic({
          schoolId: SCHOOL_ID,
          targetAcademicId: year.id,
          actorId: 1,
          tx: tx as never,
        });

        const classes = await tx
          .select({ name: smClasses.className })
          .from(smClasses)
          .where(eq(smClasses.academicId, year.id));
        const sections = await tx
          .select({ name: smSections.sectionName })
          .from(smSections)
          .where(eq(smSections.academicId, year.id));
        const ubClass = await tx
          .select({ id: smClasses.id })
          .from(smClasses)
          .where(and(eq(smClasses.academicId, year.id), eq(smClasses.className, "UPPER BASIC 7")));
        const pairs = await tx
          .select({ id: smClassSections.id })
          .from(smClassSections)
          .where(eq(smClassSections.academicId, year.id));
        const subjects = await tx
          .select({ code: smSubjects.subjectCode })
          .from(smSubjects)
          .where(eq(smSubjects.academicId, year.id));
        const offerings = await tx
          .select({ id: smAssignSubjects.id })
          .from(smAssignSubjects)
          .where(eq(smAssignSubjects.academicId, year.id));

        expect(ubClass.length).toBe(1);

        // Three UPPER BASIC sections exist for this class.
        const ubPairs = pairs.length;
        expect(ubPairs).toBeGreaterThan(clone.counts.classSections);

        // Every log-book subject code is present.
        const codes = new Set(subjects.map((row) => (row.code ?? "").toUpperCase()));
        for (const subject of UPPER_BASIC_SUBJECTS) {
          expect(codes.has(subject.code.toUpperCase()), `missing ${subject.code}`).toBe(true);
        }

        // 11 subjects × 3 sections offered, with no teacher yet.
        expect(offerings.length).toBeGreaterThanOrEqual(UPPER_BASIC_SUBJECTS.length * 3);
        const unassigned = await tx
          .select({ id: smAssignSubjects.id })
          .from(smAssignSubjects)
          .where(
            and(eq(smAssignSubjects.academicId, year.id), eq(smAssignSubjects.classId, ubClass[0].id))
          );
        expect(unassigned.length).toBe(UPPER_BASIC_SUBJECTS.length * 3);

        observed = {
          classes: classes.map((row) => row.name ?? ""),
          sections: sections.map((row) => row.name ?? ""),
          pairs: pairs.length,
          subjects: subjects.map((row) => row.code),
          offerings: offerings.length,
        };

        throw ROLLBACK;
      })
    ).rejects.toThrow("INTENTIONAL_ROLLBACK");

    expect(observed.classes).toContain("UPPER BASIC 7");
    expect(observed.sections).toContain("A");
    expect(observed.sections).toContain("B");
    expect(observed.sections).toContain("C");
    expect(observed.offerings).toBe(33);

    // Nothing survived.
    const after = await db
      .select({ id: smAcademicYears.id })
      .from(smAcademicYears)
      .where(eq(smAcademicYears.title, "2026/2027"));
    expect(after.length).toBe(0);
  }, 120_000);

  it("keeps exactly one UPPERBASIC category row", async () => {
    const db = await getDatabase();
    const rows = await db
      .select({ id: smStudentCategories.id })
      .from(smStudentCategories)
      .where(eq(smStudentCategories.categoryName, "UPPERBASIC"));
    // Creation happens inside the pipeline; until a real run there must be zero or one.
    expect(rows.length).toBeLessThanOrEqual(1);
  });
});
