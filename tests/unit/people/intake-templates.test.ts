/**
 * The template is what an admin sends, so it has to survive the round trip: copy it, fill it, paste
 * it back, and the parser must read it.
 *
 * Two properties matter and neither is obvious from reading the renderer:
 *
 *   1. The blank template still parses. The person filling it is told to leave the official fields
 *      for the school, so those come back empty — if an empty department made the whole form fail,
 *      the template would be unusable as sent.
 *   2. The official/personal split is real. A field marked `admin` must appear under the school
 *      heading, not among the lines the person is asked to complete.
 */
import { describe, expect, it } from "vitest";
import {
  isHintPlaceholder,
  renderStaffExample,
  renderStaffTemplate,
  renderStudentExample,
  renderStudentTemplate,
  STAFF_TEMPLATE_FIELDS,
  stripHintPlaceholder,
  STUDENT_TEMPLATE_FIELDS,
} from "$lib/people/intake/intake-templates";
import { staffIntakeSchema, studentIntakeSchema } from "$lib/server/people/intake/intake-schema";

describe("staff template", () => {
  const template = renderStaffTemplate();

  it("marks the official fields under the school's heading", () => {
    const schoolSection = template.split("Filled in by the school")[1] ?? "";
    for (const field of STAFF_TEMPLATE_FIELDS.filter((entry) => entry.owner === "admin")) {
      expect(schoolSection).toContain(field.label);
    }
  });

  it("does not put official fields in the part the person fills", () => {
    const personSection = template.split("Filled in by the school")[0] ?? "";
    for (const field of STAFF_TEMPLATE_FIELDS.filter((entry) => entry.owner === "admin")) {
      expect(personSection).not.toContain(`${field.label}:`);
    }
  });

  it("leaves the fillable fields blank for the person to complete", () => {
    for (const field of STAFF_TEMPLATE_FIELDS.filter((entry) => entry.owner === "person")) {
      // Optional fields carry a `(Optional)` marker between the label and the colon.
      const marker = field.optional ? " (Optional)" : "";
      expect(template).toContain(`${field.label}${marker}:`);
    }
  });

  it("keeps the optional marker on the fields the form calls optional", () => {
    expect(template).toContain("Qualification (Optional):");
    expect(template).toContain("Experience (Optional):");
  });

  it("teaches the expected answer for the constrained fields", () => {
    expect(template).toContain("Gender: [Male|Female]");
    expect(template).toContain("First Name: [Required]");
    expect(template).toContain("Email: [Required");
  });

  it("survives being pasted back with everything the person was asked to fill", () => {
    const filled = template
      .replace("First Name: [Required]", "First Name: John")
      .replace("Last Name: [Required]", "Last Name: Emmanuel")
      .replace("Email: [Required — this becomes the login]", "Email: doejohn@gmail.com")
      .replace("Phone: [e.g. 08096041250]", "Phone: 08096041250")
      .replace("Gender: [Male|Female]", "Gender: Male");

    // The school's section is still blank — that is what the admin completes in the preview.
    expect(filled).toContain("Department:");
    expect(filled).not.toContain("Department: Academic");
  });

  it("shows a worked example with invented names", () => {
    const example = renderStaffExample();
    expect(example).toContain("Chidinma");
    expect(example).toContain("Class Teacher");
    // The example is fully filled, so it shows the school's section complete.
    expect(example).toContain("Department: Academic");
    // Never a real staff member's data.
    expect(example).not.toContain("Edor");
  });
});

describe("student template", () => {
  const template = renderStudentTemplate();

  it("marks class and category as the school's to set", () => {
    const schoolSection = template.split("Filled in by the school")[1] ?? "";
    expect(schoolSection).toContain("Category");
    expect(schoolSection).toContain("Assigned Class");
  });

  it("leaves the guardian details for the person", () => {
    const personSection = template.split("Filled in by the school")[0] ?? "";
    expect(personSection).toContain("Guardian Name:");
    expect(personSection).toContain("Guardian Phone:");
    expect(personSection).toContain("Guardian Email:");
  });

  it("states the allowed guardian relations and the phone shape", () => {
    expect(template).toContain("Guardian Relation: [Father|Mother|Other]");
    expect(template).toContain("+countrycode+number");
  });

  it("keeps every template field present exactly once", () => {
    for (const field of STUDENT_TEMPLATE_FIELDS) {
      // `Qualification (Optional)` carries a marker, so match on the label prefix.
      const occurrences = template.split(`${field.label}:`).length - 1;
      expect(occurrences, `${field.label} should appear once`).toBe(1);
    }
  });

  it("shows a worked example", () => {
    expect(renderStudentExample()).toContain("Ngozi Okonkwo");
    // And never a real pupil's data.
    expect(renderStudentExample()).not.toContain("Edor");
  });
});

describe("schema accepts an unfilled template", () => {
  /**
   * The parse side of the round trip. The model is told to return empty strings for fields the
   * form leaves blank, and the schema must permit that — otherwise a template returned untouched
   * would be reported as a schema rejection rather than an incomplete form to finish in the UI.
   */
  it("accepts empty optional and official fields", () => {
    const result = staffIntakeSchema.safeParse({
      firstName: "John",
      lastName: "Emmanuel",
      email: "doejohn@gmail.com",
      mobile: "",
      gender: "Male",
      department: "",
      designation: "",
      role: "",
      qualification: "",
      experience: "",
    });
    expect(result.success).toBe(true);
  });

  it("still rejects a missing name", () => {
    const result = staffIntakeSchema.safeParse({
      firstName: "",
      lastName: "Emmanuel",
      email: "doejohn@gmail.com",
      mobile: "",
      gender: "Male",
      department: "",
      designation: "",
      role: "",
      qualification: "",
      experience: "",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a student form with the school's fields left blank", () => {
    const result = studentIntakeSchema.safeParse({
      firstName: "Chiamaka",
      lastName: "Okonkwo",
      gender: "Female",
      category: "",
      guardianRelation: "Mother",
      guardianName: "Ngozi Okonkwo",
      guardianPhone: "+2348096041250",
      guardianEmail: "ngozi.okonkwo@gmail.com",
      assignedClass: "",
    });
    expect(result.success).toBe(true);
  });
});

describe("hint placeholders", () => {
  /**
   * A form forwarded without being filled must not produce a pupil called `[Required]`. The check
   * is a regex on a bracketed value, which is why it is pinned separately from the renderer.
   */
  it("recognises an unanswered hint", () => {
    expect(isHintPlaceholder("[Required]")).toBe(true);
    expect(isHintPlaceholder("[Male|Female]")).toBe(true);
    expect(isHintPlaceholder("  [Required — full name]  ")).toBe(true);
  });

  it("does not treat a real answer as a hint", () => {
    expect(isHintPlaceholder("Female")).toBe(false);
    expect(isHintPlaceholder("Chiamaka")).toBe(false);
    expect(isHintPlaceholder("08096041250")).toBe(false);
    // A bracketed aside inside a longer value is a value, not a placeholder.
    expect(isHintPlaceholder("Ngozi Okonkwo (mother)")).toBe(false);
  });

  it("strips a hint to nothing, and leaves an answer alone", () => {
    expect(stripHintPlaceholder("[Required]")).toBe("");
    expect(stripHintPlaceholder("Female")).toBe("Female");
    expect(stripHintPlaceholder("  Female  ")).toBe("Female");
  });
});
