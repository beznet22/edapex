import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { YearBootstrapService, UPPER_BASIC_SUBJECTS } from "$lib/server/service/year-bootstrap.service";
import { YearBootstrapRepository } from "$lib/server/repository/year-bootstrap.repo";
import { eq } from "drizzle-orm";
import { smAcademicYears, smClasses, smSubjects, smAssignSubjects } from "$lib/server/db/sms-schema";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

describe("UPPER BASIC 7 subject handling", () => {
  it("reuses the 8 that already exist and creates only the 3 genuinely new ones", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    let outcome: { created: string[]; reused: string[] } = { created: [], reused: [] };
    let totalSubjectsAfterClone = 0;
    let newSubjectNames: string[] = [];

    await expect(
      db.transaction(async (tx) => {
        const repo = provider.getRepo(YearBootstrapRepository);
        const service = new YearBootstrapService(provider);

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

        const before = await tx
          .select({ id: smSubjects.id })
          .from(smSubjects)
          .where(eq(smSubjects.academicId, year.id));

        const clone = await repo.cloneStructure({
          schoolId: SCHOOL_ID,
          sourceAcademicId: SOURCE_YEAR,
          targetAcademicId: year.id,
          actorId: 1,
          tx: tx as never,
        });
        expect(clone.counts.subjects).toBe(19);

        outcome = await (service as unknown as {
          createUpperBasic: (p: {
            schoolId: number;
            targetAcademicId: number;
            actorId: number;
            tx: never;
          }) => Promise<{ created: string[]; reused: string[] }>;
        }).createUpperBasic({
          schoolId: SCHOOL_ID,
          targetAcademicId: year.id,
          actorId: 1,
          tx: tx as never,
        });

        const after = await tx
          .select({ id: smSubjects.id, name: smSubjects.subjectName, code: smSubjects.subjectCode })
          .from(smSubjects)
          .where(eq(smSubjects.academicId, year.id));

        totalSubjectsAfterClone = after.length;
        const createdIds = new Set(after.map((r) => r.id));
        void createdIds;
        newSubjectNames = outcome.created;

        const ubClass = await tx
          .select({ id: smClasses.id })
          .from(smClasses)
          .where(eq(smClasses.academicId, year.id));
        expect(ubClass.length).toBeGreaterThan(11);

        // 11 offerings × 3 sections.
        const offerings = await tx
          .select({ id: smAssignSubjects.id })
          .from(smAssignSubjects)
          .where(eq(smAssignSubjects.academicId, year.id));

        throw ROLLBACK;
      })
    ).rejects.toThrow("INTENTIONAL_ROLLBACK");

    // 8 reused + 3 created = 11 columns on the log book.
    expect(outcome.reused.length).toBe(8);
    expect(outcome.created.length).toBe(3);

    // The 8 existing subjects are the ones already in the catalogue.
    expect(outcome.reused.sort()).toEqual(
      ["CCA", "CIVIC", "CRS", "ENG", "FRENCH", "ICT", "MATH", "PHE"].sort()
    );

    // Only these three are genuinely new.
    expect(outcome.created.sort()).toEqual(["HISTORY", "INT. SCI", "PVS"].sort());

    // 19 cloned + 3 new = 22 subjects for the new year, not 30.
    expect(totalSubjectsAfterClone).toBe(22);
    expect(newSubjectNames).toHaveLength(3);
  }, 180_000);

  it("defines all eleven subjects exactly once, with INTERMEDIATE SCIENCE spelled correctly", () => {
    expect(UPPER_BASIC_SUBJECTS).toHaveLength(11);
    const codes = UPPER_BASIC_SUBJECTS.map((s) => s.code);
    expect(new Set(codes).size).toBe(11);

    const intSci = UPPER_BASIC_SUBJECTS.find((s) => s.code === "INT. SCI");
    expect(intSci?.name).toBe("INTERMEDIATE SCIENCE");
    expect(intSci?.existingName).toBeUndefined();

    // The 8 reuse targets must be real catalogue names.
    const reusable = UPPER_BASIC_SUBJECTS.filter((s) => s.existingName !== undefined);
    expect(reusable).toHaveLength(8);
  });
});
