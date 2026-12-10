import { EXAM_MARK_MAXIMUMS, AttributeEnum, AttributeRemark } from "$lib/constants/assessment";
import { GRADE_RANGES } from "$lib/server/service/assessment.service";
import { marksheetSchema, type Category, type MarksRecord, type Marksheet, type Rating, type SubjectAssigned } from "$lib/schema/marksheet";
import type { ScanExtraction } from "./scan-extraction-schema";
import { assessIdentity } from "./scan-identity";
import { matchSubjectCode, normaliseSubjectCode } from "./scan-subject-match";

/** What the page itself said about its owner. Evidence only, and any field may be blank. */
type PaperRead = { fullName: string | null; admissionNo: number | null; className: string | null };
import type { ScannerSubject } from "./scan-subject-match";
export { matchSubjectCode, normaliseSubjectCode } from "./scan-subject-match";
export type { ScannerSubject, SubjectMatch } from "./scan-subject-match";

export const TITLES_BY_CATEGORY: Record<Category, readonly string[]> = {
  DAYCARE: [],
  GRADEK: ["CA1", "CA2", "HW", "REPORT", "PSYCHO", "EXAM"],
  LOWERBASIC: ["MTA", "CA", "REPORT", "EXAM"],
  MIDDLEBASIC: ["MTA", "CA", "REPORT", "EXAM"],
  NURSERY: ["CA", "ORAL", "PSYCHO", "HW", "EXAM"],
  UPPERBASIC: ["MTA", "CA", "REPORT", "EXAM"],
};

/**
 * The category's mark columns with their printed maxima.
 *
 * Seeded into the extraction prompt the same way `instructions.md` does it: naming the exact columns
 * stops the model inventing one (`H/W` where the schema says `HW`) or dropping one, and the maxima
 * let it notice a mark that cannot be right before the mapper rejects the row.
 */
export const categoryColumns = (category: Category): { title: string; max: number | null }[] =>
  TITLES_BY_CATEGORY[category].map((title) => ({
    title,
    max: EXAM_MARK_MAXIMUMS[category]?.[title] ?? null,
  }));

/**
 * Uppercase, drop everything that is not alphanumeric or `/`, then **sort the slash-separated
 * segments**. This is what makes `CLL/JP` equal to `JP/CLL` — the adakole paper prints the
 * reversed form and a naive lookup silently fails (plan §5a).
 */
export const gradeFor = (score: number, category: Category): { grade: string; color: string } => {
  const ranges =
    category === "LOWERBASIC" || category === "MIDDLEBASIC" || category === "UPPERBASIC"
      ? GRADE_RANGES.GRADERS
      : GRADE_RANGES.EYFS;
  const match = ranges.find((range) => score >= range.min && score <= range.max);
  return match
    ? { grade: match.grade, color: match.color }
    : { grade: "N/A", color: "bg-gray-200" };
};

export interface ComposeInput {
  extraction: ScanExtraction;
  category: Category;
  /**
   * Already-stored attendance for this student and term. Preferring it over `0` when the page
   * prints no attendance box matters because `upsertAttendance` writes unconditionally — inventing
   * zeros there would wipe a real figure the school already recorded.
   */
  attendance?: { daysOpened: number; daysPresent: number; daysAbsent: number };
  assignedSubjects: ScannerSubject[];
  studentId: number;
  examTypeId: number;
  /** Exam setup titles for this class/section/term, when one exists. */
  examTitles?: string[] | null;
}

export interface ComposeOutput {
  records: MarksRecord[];
  subjects: SubjectAssigned[];
  ratings: Rating;
  warnings: string[];
  errors: string[];
  lowConfidence: string[];
}

/**
 * Re-keys labelled columns into `titles` order and validates each cell against
 * `EXAM_MARK_MAXIMUMS[category]`. The doc's `CA > 40` rule is wrong: CA is 10 for
 * LOWERBASIC/MIDDLEBASIC, 30 for NURSERY, and GRADEK splits it into CA1/CA2 at 20 each.
 */
/**
 * One canonical form for a mark column title.
 *
 * `sm_exam_setups` holds **both** `HW` and `H/W` for the same column — accumulated across years by
 * different admins — and the model reads whichever the page prints. Comparing raw strings meant a
 * paper printed `H/W` silently lost that column against a canonical `HW` (and vice versa), which
 * showed up as "expected column not found" plus a zeroed mark.
 *
 * Stripping non-alphanumerics makes both spellings agree. The same rule is used for subject codes
 * (`normaliseSubjectCode`), so columns and subjects behave consistently.
 */
const normaliseTitle = (title: string): string => title.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function composeRecords(input: ComposeInput): ComposeOutput {
  const { extraction, category, assignedSubjects, studentId, examTypeId } = input;
  const warnings: string[] = [];
  const errors: string[] = [];
  const lowConfidence: string[] = [];

  const allowedTitles = TITLES_BY_CATEGORY[category];
  const categoriesMax = EXAM_MARK_MAXIMUMS[category] ?? {};

  /**
   * Normalised once, then compared by key everywhere below.
   *
   * `pageTitles` keeps the paper's own spelling for display; `pageTitleKeys` is what matching uses,
   * so `H/W` on the page and `HW` in the schema are the same column.
   */
  const pageTitles = extraction.columnTitles.map((column) => column.title.toUpperCase());
  const pageTitleKeys = pageTitles.map(normaliseTitle);
  const allowedTitleKeys = allowedTitles.map(normaliseTitle);

  /**
   * `sm_exam_setups` accumulates titles across years and categories: for a LOWERBASIC class in
   * the live DB it returns 8 titles (CA, ORAL, PSYCHO, HW, EXAM, H/W, MTA, REPORT), which
   * includes NURSERY-only columns. `marksheetSchema` rejects more titles than the category
   * allows, so `titles` is the **category's canonical order** filtered to what the paper
   * actually shows — never the raw exam-setup list.
   */
  const titles = allowedTitles.filter((title) => pageTitleKeys.includes(normaliseTitle(title)));
  const paperOnly = pageTitles.filter((title) => !allowedTitleKeys.includes(normaliseTitle(title)));
  const setupTitleKeys = (input.examTitles ?? []).map(normaliseTitle);

  for (const title of paperOnly) {
    warnings.push(`Column "${title}" is not part of the ${category} mark scheme`);
  }
  for (const title of allowedTitles) {
    const key = normaliseTitle(title);
    if (!pageTitleKeys.includes(key) && setupTitleKeys.includes(key)) {
      warnings.push(`Expected column "${title}" was not found on the page`);
    }
  }
  if (titles.length === 0 && category !== "DAYCARE") {
    errors.push(`The page has no columns from the ${category} mark scheme`);
  }

  // Keyed by the canonical form, so a lookup for `HW` finds a page printed `H/W`.
  const byColumnIndex = new Map<string, number>();
  pageTitleKeys.forEach((key, index) => byColumnIndex.set(key, index));

  const records: MarksRecord[] = [];
  const seen = new Set<number>();

  for (const row of extraction.records) {
    const match = matchSubjectCode(row.subjectCode, assignedSubjects);
    if (match.warning) warnings.push(match.warning);
    if (match.subjectId === null) {
      errors.push(`Subject "${row.subjectCode}" must be selected before saving`);
    } else if (seen.has(match.subjectId)) {
      errors.push(`Subject "${row.subjectCode}" appears twice on the page`);
    } else {
      seen.add(match.subjectId);
    }

    const marks: number[] = [];
    for (const title of titles) {
      // Canonical key: the page may print `H/W` where the schema says `HW`.
      const index = byColumnIndex.get(normaliseTitle(title));
      const value = index === undefined ? null : row.marks[index] ?? null;
      marks.push(value ?? 0);

      if (value === null) {
        lowConfidence.push(`${row.subjectCode} ${title}: blank`);
        continue;
      }
      const max = categoriesMax[title];
      if (max !== undefined && value > max) {
        errors.push(`${row.subjectCode} ${title}: ${value} exceeds the maximum of ${max}`);
      }
    }

    const fullMarks = titles.map((title) => categoriesMax[title] ?? 0);
    const totalScore = Math.ceil(marks.reduce((sum, mark) => sum + mark, 0));
    const fullTotal = fullMarks.reduce((sum, max) => sum + max, 0);

    /**
     * Grade on the **percentage**, matching `AssessmentService.doProcessMarks`, which grades
     * `subjectPercentageMark(totalSubjectMarks, totalSubjectFullMarks)`. Grading the raw total
     * would award "EXCEEDING" to a 94/100 and also to a 94/140, so the review grid would show a
     * grade the persisted result does not agree with.
     */
    const percentage = fullTotal === 0 ? 0 : Math.round((totalScore / fullTotal) * 10000) / 100;
    const grade = gradeFor(percentage, category);

    /**
     * DAYCARE has no numeric marks. `AssessmentService.doProcessMarks` branches on
     * `examTitles.length === 0` and writes the narrative to `sm_result_stores.teacher_remarks`
     * with `total_marks = 0` and no `sm_mark_stores` rows. Verified against live data: every
     * DAYCARE result has `total_marks = 0.00`, a populated `teacher_remarks`, and zero mark rows.
     *
     * `recordSchema` requires `learningOutcome` to be non-empty and HTML-free, so a blank cell is
     * surfaced as an error for the teacher to fill in the grid rather than silently dropped.
     */
    if (category === "DAYCARE") {
      const outcome = (row.subjectRemark ?? "").trim();
      if (outcome === "") {
        errors.push(`${row.subjectCode}: a learning outcome is required for DAYCARE`);
      } else if (/<[^>]+>/.test(outcome)) {
        errors.push(`${row.subjectCode}: the learning outcome contains markup`);
      }

      records.push({
        studentId,
        resultId: 0,
        subjectId: match.subjectId ?? 0,
        subject: match.subjectName ?? row.subjectCode,
        subjectCode: match.subjectCode,
        objectives: null,
        titleIds: [],
        titles: [],
        markIds: [],
        marks: [],
        fullMarks: [],
        totalScore: 0,
        grade: "",
        color: undefined,
        category,
        learningOutcome: outcome,
      });
      continue;
    }

    records.push({
      studentId,
      resultId: 0,
      subjectId: match.subjectId ?? 0,
      subject: match.subjectName ?? row.subjectCode,
      subjectCode: match.subjectCode,
      objectives: null,
      titleIds: [],
      titles: [...titles],
      markIds: [],
      marks,
      fullMarks,
      totalScore,
      grade: grade.grade,
      color: grade.color,
      category,
    });
  }

  /**
   * Every subject the class is assigned must be accounted for on the page.
   *
   * A row the model never saw leaves no trace: the rows it *did* return all match, so there are no
   * errors and the draft looks complete — while a whole subject is silently missing from the report.
   * That is how a NURSERY sheet with five subjects arrived as four, with nothing to notice.
   *
   * A warning rather than an error, because the subject may legitimately not be printed on this
   * sheet. It is also a warning because `needsSecondPass` re-reads the page once when one appears,
   * which is the cheapest chance of recovering the missing row before anyone is told about it.
   */
  const extractedSubjectIds = new Set(
    records.map((record) => record.subjectId).filter((id) => id > 0)
  );
  const absent = assignedSubjects
    .filter((subject) => !extractedSubjectIds.has(subject.subjectId))
    .map((subject) => subject.subjectCode ?? subject.subjectName ?? `#${subject.subjectId}`);
  if (absent.length > 0) {
    warnings.push(`The page shows no marks for: ${absent.join(", ")}`);
  }

  const subjects: SubjectAssigned[] = records
    .filter((record) => record.subjectId > 0)
    .map((record) => ({
      subjectId: record.subjectId,
      subjectCode: record.subjectCode,
      teacherId: null,
    }));

  return {
    records,
    subjects,
    ratings: mapRatings(extraction),
    warnings: [...new Set(warnings)],
    errors: [...new Set(errors)],
    lowConfidence: [...new Set(lowConfidence)],
  };
}

/**
 * Canonical trait keys, in report order. The paper prints prose names
 * ("Adherent and independent"), the database stores these snake_case keys, and
 * `studentRatingsSchema` accepts only these keys — so the mapping has to go through this table.
 */
const TRAIT_KEYS = [
  "adherent_and_independent",
  "flexibility_and_creativity",
  "meticulous",
  "neatness",
  "self_control_and_interaction",
  "overall_progress",
] as const;

type TraitKey = (typeof TRAIT_KEYS)[number];

/**
 * Paper label → database key. Matching is loose because a photographed page renders the same
 * trait as "Self-control and interaction", "Self Control & Interaction" or "self control and
 * interaction" depending on the print run and the model's transcription.
 */
const normaliseTrait = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();

const TRAIT_BY_NORMALISED = new Map<string, TraitKey>(
  TRAIT_KEYS.map((key) => [normaliseTrait(key), key])
);

/** Aliases the printer uses that do not collapse onto the key by normalisation alone. */
const TRAIT_ALIASES: Record<string, TraitKey> = {
  "self control interaction": "self_control_and_interaction",
  "self control and interaction": "self_control_and_interaction",
  "adherent independent": "adherent_and_independent",
  "adherent and independent": "adherent_and_independent",
  "flexibility creativity": "flexibility_and_creativity",
  "flexibility and creativity": "flexibility_and_creativity",
  "overall progress": "overall_progress",
};

/**
 * Maps the page's rating box to the `Rating` array the database expects.
 *
 * Two things were wrong before: the lookup compared the paper's trait name against
 * `AttributeRemark`, which holds *scale* labels ("Poor"…"Excellent"), so it never matched and
 * every rating was silently dropped; and the emitted `attribute` was the label rather than the
 * key, which `studentRatingsSchema` rejects.
 *
 * Only traits the page actually carries are emitted. Sending all six would invent data for a
 * report that prints none, and `upsertStudentRatings` would then overwrite real values.
 */
export function mapRatings(extraction: ScanExtraction): Rating {
  const ratings: Rating = [];

  for (const rating of extraction.ratings) {
    if (rating.rate === null) continue;

    // `rate` is both the score and the key into `AttributeRemark`.
    if (!Number.isInteger(rating.rate) || rating.rate < 1 || rating.rate > 5) continue;

    const normalised = normaliseTrait(rating.attribute);
    const key = TRAIT_BY_NORMALISED.get(normalised) ?? TRAIT_ALIASES[normalised];
    if (!key) continue;

    ratings.push({
      attribute: key,
      rate: rating.rate,
      remark: AttributeRemark[rating.rate as unknown as AttributeEnum] ?? null,
      color: null,
    });
  }

  return ratings;
}

export interface MapperDbFacts {
  school: Marksheet["school"];
  student: Omit<
    Marksheet["student"],
    "category" | "daysOpened" | "daysPresent" | "daysAbsent"
  >;
  category: Category;
  /**
   * Already-stored attendance for this student and term. Preferring it over `0` when the page
   * prints no attendance box matters because `upsertAttendance` writes unconditionally — inventing
   * zeros there would wipe a real figure the school already recorded.
   */
  attendance?: { daysOpened: number; daysPresent: number; daysAbsent: number };
  assignedSubjects: ScannerSubject[];
  examTitles?: string[] | null;
}

/**
 * Composes a `Marksheet` from DB facts plus the extraction.
 *
 * Identity fields are taken from `facts.student` **unconditionally** — never from the paper.
 * A model-derived name must never reach the database: a photographed sheet is not authority over a
 * pupil's record. `upsertMarksheet` no longer writes the paper's name either — it logs a mismatch
 * and keeps the record — so `fullName` is the DB name here and the paper's name is display-only.
 *
 * `category` likewise comes from `MapperDbFacts` only. The paper prints `Category: CRECHE`, which
 * is not in `categoryEnum`; `upsertMarksheet` calls `categoryEnum.parse`, so a paper-derived value
 * would throw.
 */
export function buildMarksheet(
  extraction: ScanExtraction,
  facts: MapperDbFacts
): { marksheet: Marksheet; warnings: string[]; errors: string[]; lowConfidence: string[] } {
  const composed = composeRecords({
    extraction,
    category: facts.category,
    assignedSubjects: facts.assignedSubjects,
    studentId: facts.student.id,
    examTypeId: facts.student.examTypeId,
    examTitles: facts.examTitles,
  });

  const marksheet: Marksheet = {
    school: facts.school,
    student: {
      ...facts.student,
      category: facts.category,
      daysOpened: extraction.daysOpened ?? facts.attendance?.daysOpened ?? 0,
      daysPresent: extraction.daysPresent ?? facts.attendance?.daysPresent ?? 0,
      daysAbsent: extraction.daysAbsent ?? facts.attendance?.daysAbsent ?? 0,
    },
    subjects: composed.subjects,
    records: composed.records,
    ratings: composed.ratings,
    remark: { remark: extraction.teacherRemark },
  };

  return {
    marksheet,
    warnings: composed.warnings,
    errors: composed.errors,
    lowConfidence: composed.lowConfidence,
  };
}

export type ComposedMarksheet =
  | {
      ok: true;
      marksheet: Marksheet;
      warnings: string[];
      errors: string[];
      lowConfidence: string[];
      /** Names read off the paper, kept for the review grid only. Never persisted. */
      paperIdentity: PaperRead;
      identity: { level: "match" | "uncertain" | "mismatch"; similarity: number };
    }
  | {
      ok: false;
      reason: "SCHEMA" | "UNRESOLVED";
      message: string;
      warnings: string[];
      errors: string[];
      lowConfidence: string[];
      /**
       * The assembled rows, even though they did not validate.
       *
       * Composition fails on things a teacher can fix — an unmatched subject code, a column from
       * another class's scheme. Discarding the rows left the review grid with nothing to show, so
       * the only recovery was a re-scan that would fail the same way. This is the work in progress:
       * not a valid `Marksheet`, but editable, and the errors say what is wrong.
       */
      draftMarksheet: Marksheet | null;
      paperIdentity: PaperRead;
      identity: { level: "match" | "uncertain" | "mismatch"; similarity: number };
    };

/**
 * The single composition entry point: paper extraction -> re-key + DB-fact injection +
 * category resolution -> `marksheetSchema` validation of the **result**.
 *
 * The model never sees `marksheetSchema`; it emits the paper shape measured at 112/114. This
 * runs the transform and then validates what came out, so a composition bug fails loudly here
 * rather than at commit.
 */
export async function composeMarksheet(
  extraction: ScanExtraction,
  facts: MapperDbFacts
): Promise<ComposedMarksheet> {
  const paperIdentity = {
    fullName: extraction.student.fullName,
    admissionNo: extraction.student.admissionNo,
    className: extraction.student.className,
  };

  const built = buildMarksheet(extraction, facts);

  /**
   * The scan is student-locked, so a paper naming a different student means the wrong log book was
   * photographed. Identity always comes from the DB (never the paper), but a mismatch must be loud
   * — otherwise one child's marks are filed under another's name.
   *
   * Matching is name-led (see `scan-identity.ts`): teachers frequently misremember or omit the
   * admission number, but they do not forget whose book they are holding.
   */
  const identity = assessIdentity({
    paperName: paperIdentity.fullName ?? "",
    paperAdmissionNo: paperIdentity.admissionNo,
    dbName: facts.student.fullName,
    dbAdmissionNo: facts.student.adminNo,
  });
  if (identity.warning) built.warnings.push(identity.warning);

  if (built.errors.length > 0) {
    return {
      ok: false,
      reason: "UNRESOLVED",
      message: built.errors[0],
      warnings: built.warnings,
      errors: built.errors,
      lowConfidence: built.lowConfidence,
      draftMarksheet: built.marksheet,
      paperIdentity,
      identity: { level: identity.level, similarity: identity.similarity },
    };
  }

  const parsed = await marksheetSchema.safeParseAsync(built.marksheet);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    return {
      ok: false,
      reason: "SCHEMA",
      message: detail,
      warnings: built.warnings,
      errors: [...built.errors, detail],
      lowConfidence: built.lowConfidence,
      draftMarksheet: built.marksheet,
      paperIdentity,
      identity: { level: identity.level, similarity: identity.similarity },
    };
  }

  return {
    ok: true,
    marksheet: parsed.data,
    warnings: built.warnings,
    errors: built.errors,
    lowConfidence: built.lowConfidence,
    paperIdentity,
    identity: { level: identity.level, similarity: identity.similarity },
  };
}
