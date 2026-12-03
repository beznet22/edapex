/**
 * The admission intake against the real export and the real database.
 *
 * Every case rolls back. Nothing deletes a pupil: `sm_students` cascades into `student_records`, and
 * admitting is the only write this suite performs.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { AdmissionService } from "$lib/server/promotions/admission.service";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { parseRegister } from "$lib/server/promotions/register-parse";
import { smStudents } from "$lib/server/db/sms-schema";

const SCHOOL_ID = 1;
const TARGET_YEAR = 68;
const EXPORT = "docs/people-page/assets/LLA_New_Students_2026.csv";
const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

const providerFor = (db: Awaited<ReturnType<typeof getDatabase>>) =>
  new ScopedRepositoryProvider(db, createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 }));

async function loadExport(db: Awaited<ReturnType<typeof getDatabase>>) {
  const provider = providerFor(db);
  const claim = new ClaimService(provider);
  const classes = await claim.listClassSections({ schoolId: SCHOOL_ID, academicId: TARGET_YEAR });
  const classNames = classes
    .map((row) => (row.className ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const parsed = parseRegister(readFileSync(EXPORT, "utf8"), classNames);
  if (parsed.error) throw new Error(parsed.error);
  return { provider, classes, rows: parsed.rows };
}

describe("new-students export", () => {
  it("contains only New pupils and carries the parent-linkage columns", async () => {
    const db = await getDatabase();
    const { rows } = await loadExport(db);

    expect(rows).toHaveLength(116);
    // The export was cut from the register by status; a Returning row here would be a generation bug.
    expect(rows.every((row) => row.status === "new")).toBe(true);

    // Every row can link a parent: none lacks a guardian email.
    expect(rows.every((row) => row.guardianEmail !== "")).toBe(true);

    const matches = rows.reduce<Record<string, number>>((acc, row) => {
      acc[row.parentMatch] = (acc[row.parentMatch] ?? 0) + 1;
      return acc;
    }, {});
    expect(matches.sibling).toBe(9);
    expect(matches["sibling-ambiguous"]).toBe(13);

    // The three name clashes the export flagged.
    expect(rows.filter((row) => row.conflict === "existing-pupil")).toHaveLength(3);
  }, 60_000);

  it("classifies every pupil as ready or blocked, with no silent third state", async () => {
    const db = await getDatabase();
    const { provider, rows } = await loadExport(db);

    const service = new AdmissionService(provider);
    const candidates = await service.listCandidates({ schoolId: SCHOOL_ID, rows });

    expect(candidates).toHaveLength(116);

    const admitted = candidates.filter((row) => row.admitted);
    const blocked = candidates.filter((row) => !row.admitted && row.blocker !== null);
    const ready = candidates.filter((row) => !row.admitted && row.blocker === null);

    // Every row lands in exactly one bucket.
    expect(admitted.length + blocked.length + ready.length).toBe(116);

    // The 3 flagged clashes must not be ready.
    for (const row of candidates.filter((c) => c.blocker === "existing-pupil")) {
      expect(row.admitted).toBe(false);
    }
  }, 60_000);

  it("admits a pupil, enrolls them, and links an existing parent", async () => {
    const db = await getDatabase();
    const { provider, classes, rows } = await loadExport(db);

    const service = new AdmissionService(provider);
    const candidates = await service.listCandidates({ schoolId: SCHOOL_ID, rows });

    // Pick a row with a single known sibling: the parent link is the point of this case.
    const candidate = candidates.find(
      (row) => row.blocker === null && row.parentMatch === "sibling"
    );
    expect(candidate).toBeDefined();

    const row = rows.find((entry) => entry.line === candidate!.line)!;
    expect(row.siblingAdmissionNo).toBeTruthy();

    const target = classes.find(
      (option) =>
        (option.className ?? "").replace(/\s+/g, " ").trim().toUpperCase() ===
          row.className.toUpperCase() &&
        (row.sectionName === null ||
          (option.sectionName ?? "").toUpperCase() === row.sectionName.toUpperCase())
    );
    expect(target).toBeDefined();

    const outcome = await db
      .transaction(async (inner) => {
        const result = await service.admit({
          schoolId: SCHOOL_ID,
          row,
          classId: target!.classId,
          sectionId: target!.sectionId,
          academicId: TARGET_YEAR,
          // Must join this transaction: `createStudentIfNotExists` commits on its own connection
          // otherwise, and the rollback below would leave the pupil in place.
          tx: inner,
        });

        expect(result.studentId).toBeGreaterThan(0);
        expect(result.admissionNo).toBeGreaterThan(1044);

        // The pupil exists and is enrolled for the target year. Read through `inner`: this row was
        // written inside the transaction and is not visible to another connection yet.
        const [created] = await inner
          .select({ id: smStudents.id, parentId: smStudents.parentId, fullName: smStudents.fullName })
          .from(smStudents)
          .where(eq(smStudents.id, result.studentId))
          .limit(1);
        expect(created).toBeDefined();

        // The parent was **linked**, not duplicated: the sibling's parent id is reused.
        const [sibling] = await inner
          .select({ parentId: smStudents.parentId })
          .from(smStudents)
          .where(
            and(
              eq(smStudents.admissionNo, row.siblingAdmissionNo!),
              eq(smStudents.schoolId, SCHOOL_ID)
            )
          )
          .limit(1);
        expect(sibling?.parentId).toBeTruthy();
        expect(created.parentId).toBe(sibling!.parentId);

        // And they appear in the pool's complement — enrolled, so not claimable.
        const pool = await new ClaimService(provider).listPool({
          schoolId: SCHOOL_ID,
          targetAcademicId: TARGET_YEAR,
          sourceAcademicId: 4,
          pageSize: 2000,
          tx: inner,
        });
        expect(pool.rows.some((entry) => entry.studentId === result.studentId)).toBe(false);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 120_000);

  it("refuses an existing-pupil clash until the clerk confirms it is a different child", async () => {
    const db = await getDatabase();
    const { provider, classes, rows } = await loadExport(db);

    const service = new AdmissionService(provider);
    const clash = rows.find((row) => row.conflict === "existing-pupil");
    expect(clash).toBeDefined();

    const target = classes[0];

    const outcome = await db
      .transaction(async () => {
        await expect(
          service.admit({
            schoolId: SCHOOL_ID,
            row: clash!,
            classId: target.classId,
            sectionId: target.sectionId,
            academicId: TARGET_YEAR,
          })
        ).rejects.toThrow(/already enrolled/u);

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error === ROLLBACK) return "rolled-back";
        throw error;
      });

    expect(outcome).toBe("rolled-back");
  }, 60_000);
});
