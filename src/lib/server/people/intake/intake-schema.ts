import { z } from "zod";

/**
 * The shape a pasted registration form is turned into.
 *
 * These `.describe()` strings are not documentation — Zod 4 emits them into the JSON Schema handed
 * to DeepSeek, so every word here is prompt surface. The same rule as the scan extraction schema
 * applies: short, imperative, and worded the same way as the prose in the user turn.
 *
 * **Fields are plain strings, never ids.** The model reads a form that says "Class Teacher"; it has
 * no idea that designation 8 is the row. Everything is resolved against the live tables afterwards,
 * and anything unresolved is handed back to the admin to fix in the preview. Asking the model for a
 * `classId` would be asking it to invent one.
 */

const trimmed = z.string().trim();

export const staffIntakeSchema = z.object({
  firstName: trimmed.min(1).describe("Staff member's first name. Split 'John Doe Emmanuel' across the name fields, do not put the whole name in one."),
  lastName: trimmed.min(1).describe("Staff member's last name or surname"),
  email: trimmed.describe("Email address exactly as written. Never invent one."),
  mobile: trimmed.describe("Phone number as written, digits and any leading + or 0. Empty string when the form leaves it blank."),
  gender: trimmed.describe("Gender as written: Male or Female"),
  department: trimmed.describe("Department name as written, e.g. Academic, Administration, IT. Empty string when blank."),
  designation: trimmed.describe("Designation or job title as written, e.g. Class Teacher, Principal, Admin. Empty string when blank."),
  role: trimmed.describe("Role as written, e.g. Teacher, Admin, Super admin. Empty string when blank."),
  qualification: trimmed.describe("Qualification as written. Empty string when blank or the field says Optional."),
  experience: trimmed.describe("Experience as written. Empty string when blank or the field says Optional."),
});

export const studentIntakeSchema = z.object({
  firstName: trimmed.min(1).describe("Pupil's first name"),
  lastName: trimmed.min(1).describe("Pupil's last name or surname"),
  gender: trimmed.describe("Gender as written: Male or Female"),
  category: trimmed.describe(
    "Student category exactly as written, e.g. DAYCARE, NURSERY, GRADEK, LOWER BASIC, MIDDLE BASIC, UPPER BASIC"
  ),
  guardianRelation: trimmed.describe("Guardian's relationship to the pupil: Father, Mother or Other. Empty string when not stated."),
  guardianName: trimmed.describe("Guardian's full name as written, kept whole — do not split it into first and last"),
  guardianPhone: trimmed.describe("Guardian phone number as written, including any country code. Empty string when blank."),
  guardianEmail: trimmed.describe("Guardian email exactly as written. Never invent one."),
  assignedClass: trimmed.describe(
    "Class as written, e.g. 'LOWERBASIC 2B', 'NURSERY 1A', 'MIDDLE BASIC 4 A'. Keep the grade number and the " +
      "section letter when the form gives them."
  ),
});

export type StaffIntake = z.infer<typeof staffIntakeSchema>;
export type StudentIntake = z.infer<typeof studentIntakeSchema>;

/** DeepSeek `text.format.schema` / Gemini `responseSchema`, emitted by Zod 4. */
export const staffIntakeJsonSchema = z.toJSONSchema(staffIntakeSchema, {
  target: "draft-7",
  io: "output",
  unrepresentable: "any",
});

export const studentIntakeJsonSchema = z.toJSONSchema(studentIntakeSchema, {
  target: "draft-7",
  io: "output",
  unrepresentable: "any",
});

/** A value the model read, resolved against the live tables. */
export type IntakeResolution<T> =
  | { kind: "resolved"; value: T; label: string }
  | { kind: "unresolved"; reason: string; candidates: string[] };

export type StaffIntakePreview = {
  raw: StaffIntake;
  designation: IntakeResolution<number>;
  department: IntakeResolution<number>;
  role: IntakeResolution<number>;
  gender: IntakeResolution<number>;
  /** Blocking problems the admin must fix before the record can be written. */
  errors: string[];
};

export type StudentIntakePreview = {
  raw: StudentIntake;
  class: IntakeResolution<{ classId: number; sectionId: number }>;
  category: IntakeResolution<number>;
  gender: IntakeResolution<number>;
  guardianRelation: "father" | "mother" | "other";
  errors: string[];
};
