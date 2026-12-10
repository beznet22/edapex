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
      "Mark column header, left to right. Excludes the subject column header."
    ),
  maxMark: integer
    .positive()
    .nullable()
    .describe("Printed maximum, else null"),
});

export const scanRecordSchema = z.object({
  subjectCode: z
    .string()
    .min(1)
    .describe(
      "Code exactly as printed, every slash preserved"
    ),
  marks: z
    .array(integer.nonnegative().nullable())
    .describe(
      "One per columnTitle, same order. Blank/null, never 0"
    ),
  subjectRemark: z
    .string()
    .nullable()
    .describe(
      "Free text beside the subject, verbatim, else null"
    ),
});

export const scanRatingSchema = z.object({
  attribute: z.string().min(1).describe("Trait name as printed"),
  rate: integer
    .nullable()
    .describe("1-5, null when not rated"),
});

export const scanExtractionSchema = z.object({
  student: scanStudentSchema,
  daysOpened: integer
    .nonnegative()
    .nullable()
    .describe("From the attendance box, else null"),
  daysPresent: integer
    .nonnegative()
    .nullable()
    .describe("Attended, else null"),
  daysAbsent: integer
    .nonnegative()
    .nullable()
    .describe("Absent, else null"),
  columnTitles: z
    .array(scanColumnSchema)
    .min(1)
    .describe("Every mark column header, in page order"),
  records: z
    .array(scanRecordSchema)
    .min(1)
    .describe(
      "One per subject row, top to bottom. No total row."
    ),
  ratings: z
    .array(scanRatingSchema)
    .describe("Filled ratings, else []"),
  teacherRemark: z
    .string()
    .nullable()
    .describe("Remark verbatim, else null"),
  pageConfidence: z
    .enum(["high", "medium", "low"])
    .describe("low when anything required guessing"),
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

/**
 * Why the shape was rejected, for the server log.
 *
 * `parseScanExtraction` answers null and the scan fails with "Provider output failed schema
 * validation" — true, and useless: the reply is gone by the time anyone investigates. This is called
 * only after the parse has already failed, so it costs nothing on the happy path.
 */
export const describeScanExtractionIssues = (raw: unknown): string => {
  const result = scanExtractionSchema.safeParse(raw);
  if (result.success) return "";
  return result.error.issues
    .slice(0, 6)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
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
