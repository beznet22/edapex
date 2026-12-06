import { z } from "zod";

/**
 * Paper-shaped extraction schema.
 *
 * Deliberately NOT `marksheetSchema`: that requires `school`, 17 `student` fields, `token`,
 * `sessionYear`, `ratings` and `subjectId`s — none of which appear on a photographed log book.
 * Asking the model for them invites invention. This schema covers only what ink can answer.
 *
 * `category` is omitted on purpose. The paper prints `Category: CRECHE`, but `CRECHE` is not in
 * `categoryEnum`, and the DB is the only correct source (see plan §5a).
 *
 * **These `.describe()` strings are not documentation — they are sent to the model.** Zod 4 emits
 * them into the JSON Schema handed to DeepSeek (`text.format.schema`) and Gemini
 * (`responseSchema`), so every word here is prompt surface. They are kept short and imperative:
 * a structured-output model attends to the property description more reliably than to prose in the
 * user turn, so the load-bearing constraint belongs in both, worded the same way.
 */

const integer = z.number().int();

export const scanStudentSchema = z.object({
  fullName: z.string().min(1).describe("Student name exactly as handwritten or printed on the page"),
  admissionNo: integer
    .positive()
    .describe("Admission number printed on the page, digits only. Best reading when unclear."),
  className: z.string().min(1).describe("Class name as printed, e.g. 'NURSERY 1A', 'LOWER BASIC 2B'"),
});

export const scanColumnSchema = z.object({
  title: z
    .string()
    .min(1)
    .describe(
      "Printed mark column header, left to right, e.g. 'MTA', 'H/W', 'CA', 'PSYCHO', 'ORAL', 'EXAM'. " +
        "Exclude the subject-column header itself."
    ),
  maxMark: integer
    .positive()
    .nullable()
    .describe("Printed maximum for this column, null when no maximum is printed"),
});

export const scanRecordSchema = z.object({
  subjectCode: z
    .string()
    .min(1)
    .describe(
      "Subject code exactly as printed in the leftmost column, preserving every slash: " +
        "'KUW/EAD', 'CLL/JP', 'PSED/PD', 'PSRN/QR', 'BASIC SCIENCE'. The slash is part of the code — " +
        "'KUW/EAD' must never be returned as 'KUWEAD'."
    ),
  marks: z
    .array(integer.nonnegative().nullable())
    .describe(
      "Exactly one entry per columnTitles entry, in the same order — 5 columns means 5 marks. " +
        "Null when the cell is blank, illegible or struck through; never 0 as a stand-in."
    ),
  subjectRemark: z
    .string()
    .nullable()
    .describe(
      "Free-text cell beside this subject, verbatim. On DAYCARE sheets this is the learning-outcome " +
        "narrative; on graded sheets a short remark. Null when the cell is blank."
    ),
});

export const scanRatingSchema = z.object({
  attribute: z.string().min(1).describe("Trait name as printed, e.g. 'Punctuality'"),
  rate: integer
    .nullable()
    .describe("Printed rating 1-5, null when the trait is printed but unrated — do not guess"),
});

export const scanExtractionSchema = z.object({
  student: scanStudentSchema,
  daysOpened: integer
    .nonnegative()
    .nullable()
    .describe("Days the term was open, from the attendance box; null when not printed"),
  daysPresent: integer
    .nonnegative()
    .nullable()
    .describe("Days the student attended, from the attendance box; null when not printed"),
  daysAbsent: integer
    .nonnegative()
    .nullable()
    .describe("Days the student was absent, from the attendance box; null when not printed"),
  columnTitles: z
    .array(scanColumnSchema)
    .min(1)
    .describe("Every mark column header, left to right, in page order"),
  records: z
    .array(scanRecordSchema)
    .min(1)
    .describe(
      "One entry per subject row, top to bottom. Never merge two rows. Never include a printed total " +
        "or average row."
    ),
  ratings: z
    .array(scanRatingSchema)
    .describe("Trait ratings when the page has a filled rating box; otherwise []"),
  teacherRemark: z
    .string()
    .nullable()
    .describe("The teacher's handwritten remark verbatim; null when the box is empty"),
  pageConfidence: z
    .enum(["high", "medium", "low"])
    .describe("How legible the page was; 'low' when any cell, name or code required guessing"),
});

export type ScanExtraction = z.infer<typeof scanExtractionSchema>;
export type ScanExtractionStudent = z.infer<typeof scanStudentSchema>;
export type ScanExtractionRecord = z.infer<typeof scanRecordSchema>;
export type ScanExtractionColumn = z.infer<typeof scanColumnSchema>;

export const SCAN_EXTRACTION_NAME = "learner_log_book_extraction";

/** DeepSeek `text.format.schema` / Gemini `responseSchema`. Zod 4 emits JSON Schema directly. */
export const scanExtractionJsonSchema = z.toJSONSchema(scanExtractionSchema, {
  target: "draft-7",
  io: "output",
  unrepresentable: "any",
});

export const parseScanExtraction = (raw: unknown): ScanExtraction | null => {
  const result = scanExtractionSchema.safeParse(raw);
  return result.success ? result.data : null;
};

/** Cell count used for the per-cell maximum check and for attempt-diff scoring. */
export const countExtractionCells = (extraction: ScanExtraction): number =>
  extraction.records.reduce((total, record) => total + record.marks.length, 0);

/**
 * Positional contract check. The model must return exactly one mark per column; anything else
 * means the row was misread and the draft must be flagged rather than silently truncated.
 */
export const findPositionalErrors = (extraction: ScanExtraction): string[] => {
  const expected = extraction.columnTitles.length;
  const errors: string[] = [];
  for (const record of extraction.records) {
    if (record.marks.length !== expected) {
      errors.push(
        `${record.subjectCode}: expected ${expected} marks, received ${record.marks.length}`
      );
    }
  }
  return errors;
};
