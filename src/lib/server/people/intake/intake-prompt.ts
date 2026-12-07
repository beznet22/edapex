/**
 * Prompts for turning a pasted registration form into JSON.
 *
 * These are built as pairs: the schema's `.describe()` strings carry the per-field constraints and
 * this prose carries the shape of the task. Both are sent, and they say the same things — a
 * structured-output model attends to property descriptions more reliably than to prose, so a rule
 * that only lives in one of the two places gets missed.
 *
 * The templates admins paste are pasted from WhatsApp, so they arrive with markdown bullets, emoji
 * and "Optional:" markers still attached. The prompt is explicit that those are formatting, not
 * data.
 */

const COMMON_RULES = [
  "The text below was pasted from a registration form, often forwarded through WhatsApp.",
  "It may contain markdown bullets (*, -, •), emoji, bold markers, and labels like '(Optional)'.",
  "Those are formatting, not data — never copy them into a value.",
  "",
  "Rules:",
  "1. Return only what the text says. If a field is missing or marked Optional and left blank,",
  "   return an empty string for it. Never invent an email, phone number or name.",
  "1a. Square brackets are instructions to the person filling the form, not answers:",
  "   'Gender: [Male|Female]' or 'Guardian Name: [Required — full name]' means the field is still",
  "   blank — return an empty string. An answer is the text the filler wrote in place of the",
  "   bracket, e.g. 'Gender: Female'.",
  "2. Strip surrounding labels and punctuation from every value: 'Email: doejohn@gmail.com'",
  "   becomes 'doejohn@gmail.com'. Do not include the label in the value.",
  "3. Keep values in the language and spelling given. Do not translate, expand abbreviations, or",
  "   reformat phone numbers — the school will match them against its own records.",
  "4. Ignore the form's own title line (e.g. 'New Staff Registration Form'). It is not data.",
];

export const STAFF_INTAKE_PROMPT = [
  "You are reading a pasted staff registration form and extracting its fields.",
  "",
  ...COMMON_RULES,
  "",
  "5. `firstName` and `lastName` are separate. A form giving 'First Name: John Doe' puts 'John Doe'",
  "   in `firstName`. If it gives a full name in one field and no surname, use the last word as",
  "   `lastName` and the rest as `firstName`.",
  "6. `department`, `designation` and `role` are the words the form uses. Do not map them to other",
  "   terms or guess which one the school means — the app resolves them against the real tables.",
].join("\n");

export const STUDENT_INTAKE_PROMPT = [
  "You are reading a pasted student admission form and extracting its fields.",
  "",
  ...COMMON_RULES,
  "",
  "5. `guardianName` stays whole. The form gives one full name; do not split it.",
  "6. `assignedClass` keeps the grade number and section letter exactly as written",
  "   ('LOWERBASIC 2B' is not 'LOWER BASIC 2'). The app resolves it against the real classes.",
].join("\n");

/** Bumped when the wording changes, so a stored draft can be told apart from one we've since fixed. */
export const INTAKE_PROMPT_VERSION = 1;
