/**
 * The fillable templates admins send out.
 *
 * A template has two kinds of field and the distinction is the point of this module:
 *
 * - **Official** — set by the school. An admin picks these (designation, department, role, class,
 *   category). A staff member or parent filling the form has no way to know them, and guessing is
 *   how a Class Teacher ends up in the wrong department.
 * - **Fillable** — the personal details only the person themselves knows (names, contact, gender,
 *   guardian details).
 *
 * Each field also carries a **hint** in square brackets — `Gender: [Male|Female]`. A bare list of
 * labels says nothing about the expected shape, and a free-text gender or a phone number without a
 * country code comes back unusable. The hint is guidance, not data: a value still wrapped in
 * brackets counts as unanswered, so a form forwarded without edits is read as empty rather than as
 * a pupil called "Required".
 */

export type TemplateField = {
  /** The label as it appears in the template. */
  label: string;
  /** Written right after the colon for a worked example. Empty for a blank field. */
  value: string;
  /** Official fields are the school's to set; fillable ones belong to the person. */
  owner: "admin" | "person";
  /** Appended as `(Optional)` so a filler knows they may skip it. */
  optional?: boolean;
  /** Bracket guidance in the blank template. An instruction, never a value. */
  hint?: string;
};

/**
 * A value that is still its own hint, e.g. `[Required]` or `[Male|Female]`.
 *
 * Someone will forward the template without filling it. Without this check the model reads
 * `First Name: [Required]` as the name "Required", and the admin is invited to confirm a pupil
 * called `[Required]` — a failure that looks like success.
 */
export const isHintPlaceholder = (value: string): boolean => /^\s*\[[^\]]*\]\s*$/.test(value);

/** Drops a hint the filler never replaced. */
export const stripHintPlaceholder = (value: string): string =>
  isHintPlaceholder(value) ? "" : value.trim();

const line = (field: TemplateField): string => {
  const marker = field.optional ? " (Optional)" : "";
  if (field.value !== "") return `${field.label}${marker}: ${field.value}`;
  return `${field.label}${marker}:${field.hint ? ` [${field.hint}]` : ""}`;
};

/**
 * Order matches the WhatsApp forms the school already uses, which is why it is not alphabetical.
 * The hints use the same words as the dropdowns (`Male|Female`, the category list), so an answer
 * can be resolved against the real rows without interpretation.
 */
export const STAFF_TEMPLATE_FIELDS: TemplateField[] = [
  { label: "First Name", value: "", owner: "person", hint: "Required" },
  { label: "Last Name", value: "", owner: "person", hint: "Required" },
  { label: "Email", value: "", owner: "person", hint: "Required — this becomes the login" },
  { label: "Phone", value: "", owner: "person", hint: "e.g. 08096041250" },
  { label: "Qualification", value: "", owner: "person", optional: true, hint: "e.g. B.Ed English" },
  { label: "Experience", value: "", owner: "person", optional: true, hint: "e.g. 4 years" },
  { label: "Gender", value: "", owner: "person", hint: "Male|Female" },
  { label: "Department", value: "", owner: "admin", hint: "the school sets this" },
  { label: "Designation", value: "", owner: "admin", hint: "the school sets this" },
  { label: "Role", value: "", owner: "admin", hint: "the school sets this" },
];

export const STUDENT_TEMPLATE_FIELDS: TemplateField[] = [
  { label: "First Name", value: "", owner: "person", hint: "Required" },
  { label: "Last Name", value: "", owner: "person", hint: "Required" },
  { label: "Gender", value: "", owner: "person", hint: "Male|Female" },
  { label: "Guardian Relation", value: "", owner: "person", hint: "Father|Mother|Other" },
  { label: "Guardian Name", value: "", owner: "person", hint: "Required — full name" },
  {
    label: "Guardian Phone",
    value: "",
    owner: "person",
    hint: "+countrycode+number, e.g. +2348096041250",
  },
  { label: "Guardian Email", value: "", owner: "person", hint: "Required" },
  {
    label: "Category",
    value: "",
    owner: "admin",
    hint: "DAYCARE, NURSERY, GRADEK, LOWER BASIC, MIDDLE BASIC, UPPER BASIC",
  },
  { label: "Assigned Class", value: "", owner: "admin", hint: "e.g. LOWER BASIC 2 B" },
];

/**
 * The text an admin copies and sends.
 *
 * The "filled by the school" note is not decoration: without it people fill the department in
 * themselves and the office has to correct a form that looked complete. Everything else stays plain
 * enough to survive a paste into WhatsApp, which strips formatting but keeps newlines.
 */
function render(fields: TemplateField[], title: string): string {
  const adminLines = fields.filter((field) => field.owner === "admin").map(line);
  const personLines = fields.filter((field) => field.owner === "person").map(line);

  return [
    title,
    "",
    ...personLines,
    "",
    "— Filled in by the school —",
    ...adminLines,
    "",
    "Replace each [bracket] with your answer, then send this back. Leave the last section blank —",
    "the school office completes it.",
  ].join("\n");
}

export const renderStaffTemplate = (fields: TemplateField[] = STAFF_TEMPLATE_FIELDS): string =>
  render(fields, "📋 New Staff Registration Form");

export const renderStudentTemplate = (fields: TemplateField[] = STUDENT_TEMPLATE_FIELDS): string =>
  render(fields, "📋 New Student Admission Form");

/**
 * A worked example, shown to an admin so they can see the shape before sending it.
 *
 * Invented names deliberately — never a real staff member or pupil from the database. Fully filled,
 * including the school's section, so it also shows what a completed form looks like.
 */
export const renderStaffExample = (): string =>
  [
    "📋 New Staff Registration Form",
    "",
    "First Name: Chidinma",
    "Last Name: Okeke",
    "Email: chidinma.okeke@gmail.com",
    "Phone: 08033445566",
    "Qualification (Optional): B.Ed English",
    "Experience (Optional): 4 years",
    "Gender: Female",
    "",
    "— Filled in by the school —",
    "Department: Academic",
    "Designation: Class Teacher",
    "Role: Teacher",
  ].join("\n");

export const renderStudentExample = (): string =>
  [
    "📋 New Student Admission Form",
    "",
    "First Name: Chiamaka",
    "Last Name: Okonkwo",
    "Gender: Female",
    "Guardian Relation: Mother",
    "Guardian Name: Ngozi Okonkwo",
    "Guardian Phone: +2348096041250",
    "Guardian Email: ngozi.okonkwo@gmail.com",
    "",
    "— Filled in by the school —",
    "Category: LOWER BASIC",
    "Assigned Class: LOWER BASIC 2 B",
  ].join("\n");
