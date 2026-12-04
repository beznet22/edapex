import { and, eq, sql } from "drizzle-orm";
import type { ScopedRepositoryProvider } from "../mastra/scoped-repository";
import type { MySQLDrizzleClient } from "../repository/base.repo";
import { smStudentCategories, smStudents, studentRecords } from "../db/sms-schema";
import { StudentRepository } from "../repository/student.repo";
import { ClaimService } from "./claim.service";
import type { RegisterRow } from "./register-parse";

/**
 * Admitting a pupil from the register: create them, enrol them, and link their guardian.
 *
 * Deliberately narrow. This handles **new** pupils only — a returning pupil is claimed on the Students
 * tab, because claiming is a promotion and promotion already owns the vacate-then-admit transaction.
 * Folding both into one service would mean two ways to write an enrolment.
 *
 * Parent linkage is not implemented here, because `createStudentIfNotExists` already does it: it
 * resolves an existing `sm_parents` row by sibling admission number first, then by guardian email, and
 * only creates one when neither matches. Passing the sibling's admission number is what makes that
 * resolution reliable — 58 guardian emails in this school cover more than one parent record, so an
 * email alone can attach a child to the wrong family.
 */

/** Why an admission row cannot be submitted yet. */
export type AdmissionBlocker =
  | "existing-pupil"
  | "ambiguous-parent"
  | "no-class"
  | "already-admitted";

export interface AdmissionCandidate {
  line: number;
  fullName: string;
  firstName: string;
  lastName: string;
  admissionNo: number | null;
  className: string;
  sectionName: string | null;
  guardianName: string;
  guardianEmail: string;
  guardianRelation: string;
  parentMatch: RegisterRow["parentMatch"];
  siblingNames: string;
  /** Already in `sm_students`, so nothing to do. */
  admitted: boolean;
  /** Non-null when this row must not be submitted as-is. */
  blocker: AdmissionBlocker | null;
}

export class AdmissionService {
  constructor(private readonly provider: ScopedRepositoryProvider) {}

  private get db(): MySQLDrizzleClient {
    return this.provider.getDb();
  }

  private get students(): StudentRepository {
    return this.provider.getRepo(StudentRepository);
  }

  /**
   * Narrow the register to pupils who are not yet on file, and flag the ones needing a decision.
   *
   * "Already admitted" is derived, not stored: a row is done when a pupil with that name and date of
   * birth exists. That means a clerk who admits 60 of 116 and closes the tab comes back to the
   * remaining 56 automatically, with no work-in-progress table to keep in step.
   */
  async listCandidates(params: {
    schoolId: number;
    rows: readonly RegisterRow[];
  }): Promise<AdmissionCandidate[]> {
    if (params.rows.length === 0) return [];

    const existing = await this.db
      .select({
        fullName: smStudents.fullName,
        dateOfBirth: smStudents.dateOfBirth,
      })
      .from(smStudents)
      .where(eq(smStudents.schoolId, params.schoolId));

    // Name + date is the pair that identifies a pupil. A name alone is not enough: the register has
    // repeated names, and two children can genuinely share one.
    const existingKeys = new Set(
      existing.map((row) => `${key(row.fullName)}|${row.dateOfBirth ?? ""}`)
    );
    const existingNames = new Set(existing.map((row) => key(row.fullName)));

    return params.rows.map((row) => {
      const admitted =
        existingKeys.has(`${key(row.fullName)}|${row.dateOfBirth ?? ""}`) ||
        // Without a readable date, fall back to the name alone but keep it as a soft match: it is
        // still an existing child, and admitting would duplicate them.
        (row.dateOfBirth === null && existingNames.has(key(row.fullName)));

      let blocker: AdmissionBlocker | null = null;
      if (admitted) blocker = "already-admitted";
      else if (row.conflict === "existing-pupil") blocker = "existing-pupil";
      else if (row.className === "") blocker = "no-class";

      return {
        line: row.line,
        fullName: row.fullName,
        firstName: row.firstName,
        lastName: row.lastName,
        admissionNo: null,
        className: row.className,
        sectionName: row.sectionName,
        guardianName: row.guardianName,
        guardianEmail: row.guardianEmail,
        guardianRelation: row.guardianRelation,
        parentMatch: row.parentMatch,
        siblingNames: row.siblingNames,
        admitted,
        blocker,
      };
    });
  }

  /**
   * Admit one pupil into one class.
   *
   * The class must already exist in the target year — it comes from the register's `assignedClass`,
   * resolved against the real class list, so a typo cannot create a phantom class.
   *
   * `siblingAdmissionNo` is passed through when the export identified exactly one sibling. That is
   * what lets `createStudentIfNotExists` attach the child to an existing parent record rather than
   * minting a duplicate family.
   */
  async admit(params: {
    schoolId: number;
    row: RegisterRow;
    classId: number;
    sectionId: number;
    academicId: number;
    /** Set when the clerk has confirmed an existing-pupil name clash is a different child. */
    confirmedDistinct?: boolean;
    /**
     * Join the caller's transaction.
     *
     * `createStudentIfNotExists` commits on its own connection when this is absent, so a caller that
     * wraps `admit` in `db.transaction` and rolls back would leave the pupil committed. In production
     * the page admits one child per request and omits this; tests and any future batch pass it.
     */
    tx?: MySQLDrizzleClient;
  }): Promise<{ studentId: number; admissionNo: number | null }> {
    if (params.row.conflict === "existing-pupil" && !params.confirmedDistinct) {
      throw new Error(
        "A pupil with this name is already enrolled. Confirm they are a different child before admitting."
      );
    }

    // Both references are **required** by `createStudentIfNotExists`, not nullable. Failing here with a
    // specific message is far better than letting a null reach the insert and surface as a foreign-key
    // error the clerk cannot interpret.
    const categoryId = await this.resolveCategoryId(params.row.category);
    if (categoryId === null) {
      throw new Error(
        `The register says "${params.row.category}", which is not a category on file. Add it before admitting.`
      );
    }

    const genderId = params.row.gender === null
      ? null
      : await this.students.resolveGenderId(params.row.gender);
    if (genderId === null) {
      throw new Error(
        params.row.gender === null
          ? "The register does not say whether this pupil is male or female."
          : `"${params.row.gender}" is not a gender option on file.`
      );
    }

    const created = await this.students.createStudentIfNotExists({
      schoolId: params.schoolId,
      firstName: params.row.firstName,
      lastName: params.row.lastName,
      dateOfBirth: params.row.dateOfBirth ?? undefined,
      classId: params.classId,
      sectionId: params.sectionId,
      academicId: params.academicId,
      genderId,
      studentCategoryId: categoryId,
      guardianRelation: params.row.guardianRelation,
      guardiansName: params.row.guardianName,
      guardiansMobile: params.row.guardianPhone,
      guardiansEmail: params.row.guardianEmail,
      // Passed only when the export found exactly one sibling. With several, the clerk picks, and
      // `createStudentIfNotExists` falls back to matching the guardian email.
      siblingAdmissionNo: params.row.siblingAdmissionNo ?? undefined,
      tx: params.tx,
    });

    // No enrolment insert here. `createStudentIfNotExists` already writes the target-year
    // `student_records` row (student.repo.ts:360) inside its own transaction. A second insert produced
    // `ER_DUP_ENTRY` on `uniq_default_per_year` — the guardrail catching a mistake in this service.
    return { studentId: created.id, admissionNo: created.admissionNo ?? null };
  }

  /** The category id for a register category name, or null when the school has no such category. */
  private async resolveCategoryId(name: string): Promise<number | null> {
    const [row] = await this.db
      .select({ id: smStudentCategories.id })
      .from(smStudentCategories)
      .where(eq(smStudentCategories.categoryName, name))
      .limit(1);
    return row?.id ?? null;
  }

  /** Pupils already enrolled in a year, so the page can show progress without a staging table. */
  async countAdmitted(params: { schoolId: number; academicId: number }): Promise<number> {
    const [row] = await this.db
      .select({ total: sql<number>`COUNT(*)` })
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.schoolId, params.schoolId),
          eq(studentRecords.academicId, params.academicId),
          eq(studentRecords.isDefault, 1)
        )
      );
    return Number(row?.total ?? 0);
  }

  /** The claim service, for the year resolution both pages share. */
  get years(): ClaimService {
    return new ClaimService(this.provider);
  }
}

/** Upper-case and collapse, so `Smith  Zohara` and `SMITH ZOHARA` compare equal. */
function key(name: string | null): string {
  return (name ?? "").toUpperCase().replace(/\s+/g, " ").trim();
}
