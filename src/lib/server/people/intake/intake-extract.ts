import { extractStructured } from "../extraction/provider-client";
import { STAFF_INTAKE_PROMPT, STUDENT_INTAKE_PROMPT } from "./intake-prompt";
import {
  staffIntakeJsonSchema,
  staffIntakeSchema,
  studentIntakeJsonSchema,
  studentIntakeSchema,
  type StaffIntake,
  type StudentIntake,
} from "./intake-schema";

/**
 * Pasted text → structured JSON.
 *
 * The transport is the shared provider client, the same one the marks scan uses: same endpoint,
 * same model, same retry policy, same single fallback to Gemini for unreachable-or-rate-limited
 * only. Nothing about the provider is configured here — the difference from a capture is just that
 * the user turn carries text instead of an image.
 */

export type IntakeExtraction<T> = {
  data: T;
  provider: "deepseek" | "gemini";
  model: string;
  durationMs: number;
};

export const extractStaffIntake = (pasted: string): Promise<IntakeExtraction<StaffIntake>> =>
  extractStructured({
    request: {
      prompt: STAFF_INTAKE_PROMPT,
      schemaName: "staff_intake",
      jsonSchema: staffIntakeJsonSchema,
      text: pasted,
      maxOutputTokens: 1200,
    },
    schema: staffIntakeSchema,
  });

export const extractStudentIntake = (pasted: string): Promise<IntakeExtraction<StudentIntake>> =>
  extractStructured({
    request: {
      prompt: STUDENT_INTAKE_PROMPT,
      schemaName: "student_intake",
      jsonSchema: studentIntakeJsonSchema,
      text: pasted,
      maxOutputTokens: 1200,
    },
    schema: studentIntakeSchema,
  });
