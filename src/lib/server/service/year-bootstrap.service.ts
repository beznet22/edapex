import { and, eq } from "drizzle-orm";
import {
  smAcademicYears,
  smAssignSubjects,
  smClassSections,
  smClasses,
  smSections,
  smStudentCategories,
  smSubjects,
  studentRecords,
} from "../db/sms-schema";
import type { MySQLDrizzleClient } from "../db";
import type { ScopedRepositoryProvider } from "../mastra/scoped-repository";
import { StudentRepository } from "../repository/student.repo";
import {
  YearBootstrapRepository,
  type BootstrapClassRow,
  type PreflightReport,
  type PromotionCandidate,
} from "../repository/year-bootstrap.repo";
import { buildLadderEdges, missingRungs, normalizeClassName, type LadderClassRow } from "../people/class-ladder";
import { log } from "../audit-log";

/** The one new class the 2026/2027 rollover introduces. Numbering continues at 7, not 1. */
export const UPPER_BASIC_CLASS_NAME = "UPPER BASIC 7";
export const UPPER_BASIC_SECTIONS = ["A", "B", "C"] as const;

/**
 * Compare subject codes ignoring punctuation and spacing, so `INT. SCI`, `INT SCI` and `INTSCI`
 * are one code. The catalogue is hand-maintained and spells the same subject several ways.
 */
const normalizeSubjectCode = (code: string | null | undefined): string =>
  (code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Compare names ignoring spacing, punctuation and `&`/`AND`, which the catalogue mixes freely. */
const normalizeSubjectName = (name: string | null | undefined): string =>
  (name ?? "")
    .toUpperCase()
    .replace(/&/g, "AND")
    .replace(/[^A-Z0-9]/g, "");

/**
 * UPPER BASIC 7's eleven subject columns, as printed on the log book (codes only — the paper does
 * not name them).
 *
 * `existingName` is set only when the same subject already exists elsewhere in the school's
 * catalogue, in which case the clone **reuses that row**. Subjects are not tied to a class —
 * `sm_assign_subjects` is what binds one to a class — so reusing `MATH` for UPPER BASIC 7 is
 * correct and does not affect LOWER BASIC or MIDDLE BASIC.
 *
 * `name` is used only for the four that appear nowhere in the catalogue. Those are guesses and are
 * meant to be corrected by the school.
 */
export const UPPER_BASIC_SUBJECTS: readonly {
  code: string;
  /** Reuse this catalogue row when a subject with this name already exists. */
  existingName?: string;
  /** Name to create when no existing row matches. A guess for genuinely new subjects. */
  name: string;
}[] = [
  { code: "MATH", existingName: "MATHEMATICS", name: "MATHEMATICS" },
  { code: "ENG", existingName: "ENGLISH STUDIES", name: "ENGLISH STUDIES" },
  { code: "CCA", existingName: "CULTURAL CREATIVE ART", name: "CULTURAL CREATIVE ART" },
  { code: "CRS", existingName: "CHRISTIAN RELIGIOUS STUDIES", name: "CHRISTIAN RELIGIOUS STUDIES" },
  // No integrated-science subject exists; BASIC SCIENCE and BST are different courses.
  { code: "INT. SCI", name: "INTERMEDIATE SCIENCE" },
  { code: "ICT", existingName: "INFORMATION COMMUNICATION TECHNOLOGY", name: "INFORMATION COMMUNICATION TECHNOLOGY" },
  { code: "PHE", existingName: "PHYSICAL HEALTH EDUCATION", name: "PHYSICAL HEALTH EDUCATION" },
  { code: "CIVIC", existingName: "CIVIC EDUCATION", name: "CIVIC EDUCATION" },
  { code: "FRENCH", existingName: "FRENCH", name: "FRENCH" },
  // Nothing vocational exists in the catalogue at all.
  { code: "PVS", name: "PRE-VOCATIONAL STUDIES" },
  // History has no counterpart; CIVIC EDUCATION is a different subject.
  { code: "HISTORY", name: "HISTORY" },
];

export interface RunBootstrapInput {
  schoolId: number;
  actorStaffId: number;
  sourceAcademicId: number;
  target: {
    year: string;
    title: string;
    startingDate: string;
    endingDate: string;
  };
  /**
   * `"structure-only"` builds the year and places nobody; `"promote"` also runs the ladder.
   *
   * Structure-only is the default because the school's register is authoritative for placement.
   * Running the ladder first would move pupils the register holds back — `MIDDLE BASIC 6` has 22
   * pupils in 2026/2027, but the ladder promotes them into `UPPER BASIC 7`, so a ladder run would
   * have to be undone by 22 demotions.
   */
  mode?: "structure-only" | "promote";
  /** Student ids the admin confirmed. Empty means "promote nothing" — never "promote everything". */
  selectedStudentIds: readonly number[];
  /** Student ids explicitly held back to repeat the same class. */
  repeatStudentIds: readonly number[];
  /** Create the UPPER BASIC class with sections A–C and its 11 subjects. */
  createUpperBasic: boolean;
  activate: boolean;
  /**
   * Run every stage for real, then roll the whole transaction back.
   *
   * This is not a separate code path — it exercises the clone, the promotions, the FK graph and the
   * subject matching exactly as a live run would, and proves the counts. Preflight only reads, so it
   * cannot catch a constraint violation at stage 5.
   */
  dryRun?: boolean;
}

export interface RunBootstrapResult {
  targetAcademicId: number;
  promoted: number;
  graduated: number;
  repeated: number;
  skipped: number;
  /** Pupils left untouched because they were already placed in the target year. */
  alreadyPlaced: number;
  structure: Record<string, number>;
  assignments: { cloned: number; skipped: number };
  /** Whether nothing was persisted. */
  dryRun: boolean;
  /** What the run was asked to do. `"structure-only"` never touches `student_records`. */
  mode: "structure-only" | "promote";
  /** UPPER BASIC 7 subject handling, so a guess can be corrected before a real run. */
  upperBasicSubjects: { created: string[]; reused: string[] };
}

/**
 * Thrown to force a rollback at the end of a dry run. Carries the result so the caller can report
 * real counts from a transaction that was never committed.
 */
class DryRunComplete extends Error {
  constructor(readonly result: RunBootstrapResult) {
    super("Dry run complete");
    this.name = "DryRunComplete";
  }
}

export class YearBootstrapService {
  constructor(private readonly provider: ScopedRepositoryProvider) {}

  private get repo(): YearBootstrapRepository {
    return this.provider.getRepo(YearBootstrapRepository);
  }

  private get db(): MySQLDrizzleClient {
    return this.provider.getDb();
  }

  /**
   * Read-only. Never writes, never creates the target year — the wizard shows this before the
   * admin commits, and a blocker must stop the run before any row is touched.
   */
  async preflight(params: {
    schoolId: number;
    sourceAcademicId: number;
    targetTitle: string;
    createUpperBasic?: boolean;
    mode?: "structure-only" | "promote";
  }): Promise<PreflightReport> {
    const { schoolId, sourceAcademicId, targetTitle } = params;
    const blockers: string[] = [];

    const [sourceYear] = await this.db
      .select()
      .from(smAcademicYears)
      .where(and(eq(smAcademicYears.id, sourceAcademicId), eq(smAcademicYears.schoolId, schoolId)))
      .limit(1);
    if (!sourceYear) throw new Error("Source academic year not found");

    const existingTargets = await this.db
      .select({ id: smAcademicYears.id, title: smAcademicYears.title })
      .from(smAcademicYears)
      .where(eq(smAcademicYears.schoolId, schoolId));
    const target = existingTargets.find(
      (row) => normalizeClassName(row.title) === normalizeClassName(targetTitle)
    );
    const targetYearId = target?.id ?? null;
    const targetHasStructure = targetYearId === null ? false : await this.repo.hasStructure(targetYearId);

    const sourceClasses = await this.repo.listClasses(sourceAcademicId);
    const ladderRows = sourceClasses.map((row) => ({ id: row.id, className: row.className }));
    const missing = missingRungs(ladderRows as LadderClassRow[]);
    // UPPER BASIC 7 is legitimately absent from the source year — the run creates it, so it is
    // only a blocker when the admin has turned that step off.
    const unexpected = missing.filter(
      (rung) => rung !== UPPER_BASIC_CLASS_NAME || !params.createUpperBasic
    );
    if (unexpected.length > 0) {
      blockers.push(`Classes missing from the ladder: ${unexpected.join(", ")}`);
    }

    // Duplicate current records make "which class is this pupil in" ambiguous.
    const duplicates = await this.db
      .select({ studentId: studentRecords.studentId })
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.schoolId, schoolId),
          eq(studentRecords.academicId, sourceAcademicId),
          eq(studentRecords.isDefault, 1),
          eq(studentRecords.activeStatus, 1)
        )
      );
    const seen = new Set<number>();
    const dupes = new Set<number>();
    for (const row of duplicates) {
      if (row.studentId === null) continue;
      if (seen.has(row.studentId)) dupes.add(row.studentId);
      else seen.add(row.studentId);
    }
    if (dupes.size > 0) {
      blockers.push(`${dupes.size} pupil(s) have more than one current record for the source year`);
    }

    if (targetHasStructure) {
      blockers.push(
        `${targetTitle} already has class structure — resume it instead of running a fresh bootstrap`
      );
    }

    /**
     * Successors are resolved by **name through the ladder**, never by id — class ids are per
     * academic year, so `MIDDLE BASIC 6 → UPPER BASIC 7` has to resolve from the ladder rather
     * than from 2025/2026's rows (which never contain UPPER BASIC 7).
     *
     * `targetClasses` is therefore only used to look up the *destination id*: when the target year
     * does not exist yet, the run creates it, so an empty map here is expected and every ladder
     * rung is treated as "will exist after stage 1".
     */
    const targetClasses: BootstrapClassRow[] = targetYearId === null ? [] : await this.repo.listClasses(targetYearId);
    const targetSections =
      targetYearId === null ? await this.repo.listSections(sourceAcademicId) : await this.repo.listSections(targetYearId);

    const mode = params.mode ?? "structure-only";

    /**
     * Structure-only places nobody, so the candidate scan is pure cost — and worse, showing a
     * "621 will be promoted" figure next to a button that promotes nobody is a lie. Skip the scan
     * and report zeroes; the ladder checks above still run because the clone needs a complete
     * ladder to seed `next_class_id`.
     */
    if (mode === "structure-only") {
      return {
        sourceYearId: sourceAcademicId,
        sourceYearTitle: sourceYear.title,
        targetYearId,
        targetYearTitle: targetTitle,
        targetExists: targetYearId !== null,
        targetHasStructure,
        sourceClasses,
        ladderComplete: missing.length === 0,
        missingRungs: missing,
        candidates: [],
        mode,
        counts: {
          promote: 0,
          repeat: 0,
          graduate: 0,
          withoutResults: 0,
          incompleteExams: 0,
          alreadyPlaced: 0,
          selected: 0,
        },
        blockers,
      };
    }

    const candidates = await this.repo.buildCandidates({
      schoolId,
      sourceAcademicId,
      targetAcademicId: targetYearId,
      targetClasses,
      targetSections,
    });

    /**
     * Only meaningful when the target year already exists: a destination id can then be checked.
     * When it does not exist yet the run creates it in stage 1, so `null` ids are expected here and
     * must not be reported as problems.
     */
    if (targetYearId !== null) {
      const destinationless = candidates.filter(
        (row) => row.outcome === "promote" && row.nextClassId === null
      );
      if (destinationless.length > 0) {
        const missingDests = [...new Set(destinationless.map((row) => row.nextClassName ?? "unknown"))];
        blockers.push(
          `${destinationless.length} pupil(s) have no destination class in ${targetTitle}: ${missingDests.join(", ")}`
        );
      }
    }

    /**
     * Auto-selection:
     *
     *   promote  — has both halves of the assessment pipeline, and the ladder knows the next rung
     *   repeat   — DAYCARE: carried into a fresh same-class record so its teacher has a roster,
     *              regardless of marks (DAYCARE has no mark rows by design). The teacher unchecks
     *              any child who has moved on.
     *
     * Anyone already placed in the target year is excluded — a re-run must never touch them.
     */
    const autoSelectable = candidates.filter((row) => {
      if (row.alreadyPlacedInTarget) return false;
      if (row.outcome === "repeat") return true;
      return row.examComplete && row.outcome === "promote";
    });

    return {
      sourceYearId: sourceAcademicId,
      sourceYearTitle: sourceYear.title,
      targetYearId,
      targetYearTitle: targetTitle,
      targetExists: targetYearId !== null,
      targetHasStructure,
      sourceClasses,
      ladderComplete: missing.length === 0,
      missingRungs: missing,
      candidates,
      mode,
      counts: {
        promote: candidates.filter((row) => row.outcome === "promote").length,
        repeat: candidates.filter((row) => row.outcome === "repeat").length,
        graduate: candidates.filter((row) => row.outcome === "graduate").length,
        withoutResults: candidates.filter((row) => !row.hasCommittedResults).length,
        incompleteExams: candidates.filter(
          (row) => row.hasCommittedResults && !row.examComplete
        ).length,
        alreadyPlaced: candidates.filter((row) => row.alreadyPlacedInTarget).length,
        selected: autoSelectable.length,
      },
      blockers,
    };
  }

  /**
   * The one writing call. Everything happens inside a single transaction: if any stage throws,
   * nothing is created and the source year is untouched.
   */
  async run(input: RunBootstrapInput): Promise<RunBootstrapResult> {
    const { schoolId, actorStaffId, sourceAcademicId } = input;

    return this.db.transaction(async (tx) => {
      // 1. Target year — reuse an existing row, otherwise create one inactive. Activation is a
      //    separate step so a half-built year never becomes the active one mid-run.
      const years = await tx
        .select({ id: smAcademicYears.id, title: smAcademicYears.title })
        .from(smAcademicYears)
        .where(eq(smAcademicYears.schoolId, schoolId));
      const existing = years.find(
        (row) => normalizeClassName(row.title) === normalizeClassName(input.target.title)
      );

      let targetAcademicId: number;
      let resumed = false;
      if (existing) {
        /**
         * Re-run. The bootstrap is deliberately repeatable: a second pass picks up pupils who were
         * missed without disturbing anything already done. Earlier versions threw here, which made
         * a follow-up run impossible.
         *
         * What makes the second pass safe: `cloneStructure` and `cloneAssignments` are idempotent
         * per row, and stage 5 skips any pupil who already has a current target-year record.
         */
        targetAcademicId = existing.id;
        resumed = await this.repo.hasStructure(targetAcademicId, tx as MySQLDrizzleClient);
      } else {
        const [inserted] = await tx
          .insert(smAcademicYears)
          .values({
            schoolId,
            year: input.target.year,
            title: input.target.title,
            startingDate: input.target.startingDate,
            endingDate: input.target.endingDate,
            activeStatus: 0,
            createdBy: actorStaffId,
            updatedBy: actorStaffId,
          })
          .$returningId();
        targetAcademicId = inserted.id;
      }

      // 2. Clone structure and carry assignments across.
      const clone = await this.repo.cloneStructure({
        schoolId,
        sourceAcademicId,
        targetAcademicId,
        actorId: actorStaffId,
        tx: tx as MySQLDrizzleClient,
      });

      const assignments = await this.repo.cloneAssignments({
        schoolId,
        sourceAcademicId,
        targetAcademicId,
        classMap: clone.classMap,
        sectionMap: clone.sectionMap,
        subjectMap: clone.subjectMap,
        actorId: actorStaffId,
        tx: tx as MySQLDrizzleClient,
      });

      // 3. UPPER BASIC 7 — the forward-only class the school adds this year. Skipped entirely if
      //    a previous run already created it, so a re-run cannot duplicate the class or its
      //    offerings.
      let upperBasicSubjects: { created: string[]; reused: string[] } = { created: [], reused: [] };
      const existingTargetClasses = await this.repo.listClasses(
        targetAcademicId,
        tx as MySQLDrizzleClient
      );
      const upperBasicExists = existingTargetClasses.some(
        (row) => normalizeClassName(row.className) === UPPER_BASIC_CLASS_NAME
      );
      if (input.createUpperBasic && !upperBasicExists) {
        upperBasicSubjects = await this.createUpperBasic({
          schoolId,
          targetAcademicId,
          actorId: actorStaffId,
          tx: tx as MySQLDrizzleClient,
        });
      }

      // 4. Ladder must be seeded on the target year *before* promotions resolve, because
      //    `next_class_id` is read from there.
      await this.repo.seedClassProgression(targetAcademicId, tx as MySQLDrizzleClient);

      // 5. Promote / graduate / repeat, one pupil at a time through the existing transaction.
      //
      //    Structure-only runs skip this stage entirely: placement is decided per learner on
      //    the Students tab as teachers claim pupils. Building the structure first and
      //    placing pupils second also means a wrong placement is a single-row fix, not a demotion
      //    after a ladder-wide sweep.
      const placeStudents = input.mode !== "structure-only";
      const studentRepo = this.provider.getRepo(StudentRepository);
      const targetClasses = await this.repo.listClasses(targetAcademicId, tx as MySQLDrizzleClient);
      const targetSections = await this.repo.listSections(targetAcademicId, tx as MySQLDrizzleClient);
      const sectionByName = new Map<string, number>();
      for (const section of targetSections) {
        const name = normalizeClassName(section.sectionName);
        if (name !== "" && !sectionByName.has(name)) sectionByName.set(name, section.id);
      }

      const targetByName = new Map<string, BootstrapClassRow>();
      for (const row of targetClasses) {
        const name = normalizeClassName(row.className);
        if (name !== "" && !targetByName.has(name)) targetByName.set(name, row);
      }

      const selected = placeStudents ? new Set(input.selectedStudentIds) : new Set<number>();
      const repeat = placeStudents ? new Set(input.repeatStudentIds) : new Set<number>();

      const candidates = placeStudents
        ? await this.repo.buildCandidates({
            schoolId,
            sourceAcademicId,
            targetAcademicId,
            targetClasses,
            targetSections,
            tx: tx as MySQLDrizzleClient,
          })
        : [];
      const candidateById = new Map<number, PromotionCandidate>(
        candidates.map((row) => [row.studentId, row])
      );

      let promoted = 0;
      let graduated = 0;
      let repeated = 0;
      let skipped = 0;
      let alreadyPlaced = 0;

      for (const studentId of new Set([...selected, ...repeat])) {
        const candidate = candidateById.get(studentId);
        if (!candidate) {
          skipped += 1;
          continue;
        }

        /**
         * Re-run safety: a pupil who already has a current record in the target year is left
         * exactly as they are. This is what lets the bootstrap be run again for stragglers without
         * disturbing placements already made — correcting a wrong one stays a manual demotion.
         */
        if (candidate.alreadyPlacedInTarget) {
          alreadyPlaced += 1;
          continue;
        }

        // Repeaters (DAYCARE by policy, or a teacher's hold-back) keep the same class name.
        if (repeat.has(studentId) || candidate.outcome === "repeat") {
          const sameClass = targetByName.get(normalizeClassName(candidate.className));
          const sectionId = sectionByName.get(normalizeClassName(candidate.sectionName));
          if (!sameClass || !sectionId) {
            skipped += 1;
            continue;
          }
          await studentRepo.promoteStudent({
            studentId,
            classId: sameClass.id,
            sectionId,
            sessionId: targetAcademicId,
            fromAcademicId: sourceAcademicId,
            resultStatus: "REPEATED",
            tx: tx as MySQLDrizzleClient,
          });
          repeated += 1;
          continue;
        }

        // Graduate: flip the flags on the current record, create nothing.
        if (candidate.outcome === "graduate") {
          await tx
            .update(studentRecords)
            .set({ isDefault: 0, isPromote: 1, isGraduate: 1 })
            .where(
              and(
                eq(studentRecords.studentId, studentId),
                eq(studentRecords.academicId, sourceAcademicId),
                eq(studentRecords.isDefault, 1)
              )
            );
          graduated += 1;
          continue;
        }

        const destinationName = normalizeClassName(candidate.nextClassName);
        const destination = targetByName.get(destinationName);
        const sectionId = sectionByName.get(normalizeClassName(candidate.sectionName));
        if (!destination || !sectionId) {
          skipped += 1;
          continue;
        }

        await studentRepo.promoteStudent({
          studentId,
          classId: destination.id,
          sectionId,
          sessionId: targetAcademicId,
          fromAcademicId: sourceAcademicId,
          resultStatus: "PASSED",
          tx: tx as MySQLDrizzleClient,
        });
        promoted += 1;
      }

      // 6. UPPER BASIC needs its category row, or every scan of a pupil in it throws in
      //    `toCategory`. Category rows are read without an academic filter, so keep the name unique.
      await this.ensureUpperBasicCategory({ schoolId, targetAcademicId, tx: tx as MySQLDrizzleClient });

      // 7. Activate last — the year only becomes current once its data is complete.
      if (input.activate) {
        await tx
          .update(smAcademicYears)
          .set({ activeStatus: 0 })
          .where(eq(smAcademicYears.schoolId, schoolId));
        await tx
          .update(smAcademicYears)
          .set({ activeStatus: 1 })
          .where(and(eq(smAcademicYears.id, targetAcademicId), eq(smAcademicYears.schoolId, schoolId)));
      }

      const result: RunBootstrapResult = {
        targetAcademicId,
        promoted,
        graduated,
        repeated,
        skipped,
        alreadyPlaced,
        structure: { ...clone.counts },
        assignments,
        dryRun: input.dryRun === true,
        mode: input.mode ?? "structure-only",
        upperBasicSubjects,
      };

      /**
       * Dry run: every stage above ran for real, so the counts are trustworthy and any constraint
       * violation would already have thrown. Throwing here rolls the whole transaction back — the
       * caller catches it and reports the result. Skip the audit entry, because nothing happened.
       */
      if (input.dryRun === true) {
        throw new DryRunComplete(result);
      }

      await log({
        schoolId,
        actorStaffId,
        action: "create",
        entityType: "academicYearBootstrap",
        entityId: targetAcademicId,
        before: { sourceAcademicId, sourceTitle: years },
        after: {
          targetYear: input.target.title,
          ...result,
          upperBasic: input.createUpperBasic,
          activated: input.activate,
        },
      });

      return result;
    }).catch((error: unknown) => {
      // A dry run "fails" on purpose. Anything else is a genuine error and must propagate.
      if (error instanceof DryRunComplete) return error.result;
      throw error;
    });
  }

  /** The UPPER BASIC class with sections A–C and its 11 subjects, all in the target year. */
  private async createUpperBasic(params: {
    schoolId: number;
    targetAcademicId: number;
    actorId: number;
    tx: MySQLDrizzleClient;
  }): Promise<{ created: string[]; reused: string[] }> {
    const { schoolId, targetAcademicId, actorId, tx } = params;

    const [classInsert] = await tx
      .insert(smClasses)
      .values({
        className: UPPER_BASIC_CLASS_NAME,
        activeStatus: 1,
        schoolId,
        academicId: targetAcademicId,
        createdBy: actorId,
        updatedBy: actorId,
      })
      .$returningId();

    for (const sectionName of UPPER_BASIC_SECTIONS) {
      const [sectionInsert] = await tx
        .insert(smSections)
        .values({
          sectionName,
          activeStatus: 1,
          schoolId,
          academicId: targetAcademicId,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .$returningId();
      await tx.insert(smClassSections).values({
        classId: classInsert.id,
        sectionId: sectionInsert.id,
        activeStatus: 1,
        schoolId,
        academicId: targetAcademicId,
      });
    }

    /**
     * The clone in stage 1 copies the *source* year's subjects. Most of the log book's eleven
     * columns are those same subjects under a different code spelling, so they are reused rather
     * than duplicated. Only the subjects that appear nowhere in the catalogue are created.
     *
     * Matching order matters:
     *   1. by `existingName` — the authoritative "this subject already exists" signal
     *   2. by normalised code — catches a catalogue row whose name was spelled differently
     *   3. otherwise create, using the guessed name
     */
    const existing = await tx
      .select({ id: smSubjects.id, code: smSubjects.subjectCode, name: smSubjects.subjectName })
      .from(smSubjects)
      .where(eq(smSubjects.academicId, targetAcademicId));

    const byCode = new Map<string, number>();
    const byName = new Map<string, number>();
    for (const row of existing) {
      const code = normalizeSubjectCode(row.code);
      if (code !== "" && !byCode.has(code)) byCode.set(code, row.id);
      const name = normalizeSubjectName(row.name);
      if (name !== "" && !byName.has(name)) byName.set(name, row.id);
    }

    const subjectIds: number[] = [];
    const created: string[] = [];
    const reused: string[] = [];
    for (const subject of UPPER_BASIC_SUBJECTS) {
      const nameKey = normalizeSubjectName(subject.existingName);
      const byExistingName = nameKey === "" ? undefined : byName.get(nameKey);
      const bySubjectCode = byCode.get(normalizeSubjectCode(subject.code));
      const found = byExistingName ?? bySubjectCode;

      if (found !== undefined) {
        reused.push(subject.code);
        subjectIds.push(found);
        continue;
      }

      const [inserted] = await tx
        .insert(smSubjects)
        .values({
          subjectName: subject.name,
          subjectCode: subject.code,
          subjectType: "T",
          activeStatus: 1,
          schoolId,
          academicId: targetAcademicId,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .$returningId();
      byCode.set(normalizeSubjectCode(subject.code), inserted.id);
      byName.set(normalizeSubjectName(subject.name), inserted.id);
      created.push(subject.code);
      subjectIds.push(inserted.id);
    }

    // Create the offerings so teachers can be assigned. `teacher_id` stays NULL — an offering.
    for (const sectionName of UPPER_BASIC_SECTIONS) {
      const [section] = await tx
        .select({ id: smSections.id })
        .from(smSections)
        .where(
          and(
            eq(smSections.academicId, targetAcademicId),
            eq(smSections.sectionName, sectionName)
          )
        )
        .limit(1);
      if (!section) continue;
      for (const subjectId of subjectIds) {
        await tx.insert(smAssignSubjects).values({
          teacherId: null,
          classId: classInsert.id,
          sectionId: section.id,
          subjectId,
          activeStatus: 1,
          schoolId,
          academicId: targetAcademicId,
          createdBy: actorId,
          updatedBy: actorId,
        });
      }
    }

    return { created, reused };
  }

  /** One global category row — readers ignore `academic_id`, so the name must stay unique. */
  private async ensureUpperBasicCategory(params: {
    schoolId: number;
    targetAcademicId: number;
    tx: MySQLDrizzleClient;
  }): Promise<void> {
    const { schoolId, targetAcademicId, tx } = params;
    const [existing] = await tx
      .select({ id: smStudentCategories.id })
      .from(smStudentCategories)
      .where(eq(smStudentCategories.categoryName, "UPPERBASIC"))
      .limit(1);
    if (existing) return;

    await tx.insert(smStudentCategories).values({
      categoryName: "UPPERBASIC",
      schoolId,
      academicId: targetAcademicId,
    });
  }
}
