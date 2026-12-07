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
 * The copy sent out therefore carries the fillable fields with blank values and marks the official
 * ones, so the person filling it knows to leave them for the office. The prompt and the resolver
 * already treat an empty value as "not provided" rather than an error, so a form returned without
 * them still parses — the admin completes those fields in the preview.
 */

export type TemplateField = {
  /** The label as it appears in the template. */
  label: string;
  /** Written into the template right after the colon. Empty for a field to be filled. */
  value: string;
  /** Official fields are the school's to set; fillable ones belong to the person. */
  owner: "admin" | "person";
  /** Appended as `(Optional)` so a filler knows they may skip it. */
  optional?: boolean;
};

const line = (field: TemplateField): string => {
  const marker = field.optional ? " (Optional)" : "";
  const value = field.value === "" ? "" : ` ${field.value}`;
  return `${field.label}${marker}:${value}`;
};

/**
 * Built from the same field list the parser reads, so a template can never drift from the schema.
 * The order matches the WhatsApp forms the school already uses, which is why it is not alphabetical.
 */
export const STAFF_TEMPLATE_FIELDS: TemplateField[] = [
  { label: "First Name", value: "", owner: "person" },
  { label: "Last Name", value: "", owner: "person" },
  { label: "Email", value: "", owner: "person" },
  { label: "Phone", value: "", owner: "person" },
  { label: "Qualification", value: "", owner: "person", optional: true },
  { label: "Experience", value: "", owner: "person", optional: true },
  { label: "Gender", value: "", owner: "person" },
  { label: "Department", value: "", owner: "admin" },
  { label: "Designation", value: "", owner: "admin" },
  { label: "Role", value: "", owner: "admin" },
];

export const STUDENT_TEMPLATE_FIELDS: TemplateField[] = [
  { label: "First Name", value: "", owner: "person" },
  { label: "Last Name", value: "", owner: "person" },
  { label: "Gender", value: "", owner: "person" },
  { label: "Category", value: "", owner: "admin" },
  { label: "Guardian Relation", value: "", owner: "person" },
  { label: "Guardian Name", value: "", owner: "person" },
  { label: "Guardian Phone", value: "", owner: "person" },
  { label: "Guardian Email", value: "", owner: "person" },
  { label: "Assigned Class", value: "", owner: "admin" },
];

/**
 * The text an admin copies and sends.
 *
 * The "filled by the school" note is not decoration: without it people fill in the department
 * themselves, and the office has to correct a form that looked complete. Everything else stays
 * plain enough to survive a paste into WhatsApp, which strips formatting but keeps newlines.
 */
export function renderStaffTemplate(fields: TemplateField[] = STAFF_TEMPLATE_FIELDS): string {
  const adminLines = fields.filter((field) => field.owner === "admin").map(line);
  const personLines = fields.filter((field) => field.owner === "person").map(line);

  return [
    "📋 New Staff Registration Form",
    "",
    ...personLines,
    "",
    "— Filled in by the school —",
    ...adminLines,
    "",
    "Leave the last section blank. The school office completes it.",
  ].join("\n");
}

export function renderStudentTemplate(fields: TemplateField[] = STUDENT_TEMPLATE_FIELDS): string {
  const adminLines = fields.filter((field) => field.owner === "admin").map(line);
  const personLines = fields.filter((field) => field.owner === "person").map(line);

  return [
    "📋 New Student Admission Form",
    "",
    ...personLines,
    "",
    "— Filled in by the school —",
    ...adminLines,
    "",
    "Leave the last section blank. The school office completes it.",
  ].join("\n");
}

/**
 * A worked example, shown to an admin so they can see the shape before sending it.
 *
 * Uses invented names deliberately — never a real staff member or pupil from the database.
 */
export function renderStaffExample(): string {
  const filled = {
    firstName: "John",
    lastName: "Emmanuel",
    email: "doejohn@gmail.com",
    mobile: "08096041250",
    gender: "Male",
    department: "Academic",
    designation: "Class Teacher",
    role: "Teacher",
  };
  return [
    "📋 New Staff Registration Form",
    "",
    `First Name: ${filled.firstName}`,
    `Last Name: ${filled.lastName}`,
    `Email: ${filled.email}`,
    `Phone: ${filled.mobile}`,
    "Qualification (Optional):",
    "Experience (Optional):",
    `Gender: ${filled.gender}`,
    "",
    "— Filled in by the school —",
    `Department: ${filled.department}`,
    `Designation: ${filled.designation}`,
    `Role: ${filled.role}`,
  ].join("\n");
}

export function renderStudentExample(): string {
  const filled = {
    firstName: "Chiamaka",
    lastName: "Okonkwo",
    gender: "Female",
    category: "LOWER BASIC",
    guardianName: "Ngozi Okonkwo",
    guardianPhone: "+2348096041250",
    guardianEmail: "ngozi.okonkwo@gmail.com",
    assignedClass: "LOWERBASIC 2 B",
  };
  return [
    "📋 New Student Admission Form",
    "",
    `First Name: ${filled.firstName}`,
    `Last Name: ${filled.lastName}`,
    `Gender: ${filled.gender}`,
    "",
    "— Filled in by the school —",
    `Category: ${filled.category}`,
    `Assigned Class: ${filled.assignedClass}`,
    "",
    "Guardian Relation: Mother",
    `Guardian Name: ${filled.guardianName}`,
    `Guardian Phone: ${filled.guardianPhone}`,
    `Guardian Email: ${filled.guardianEmail}`,
  ].join("\n");
}
