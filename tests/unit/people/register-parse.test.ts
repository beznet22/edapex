import { describe, expect, it } from "vitest";
import {
  collapse,
  parseRegister,
  parseRegisterDate,
  REGISTER_COLUMNS,
  splitAssignedClass,
} from "$lib/server/promotions/register-parse";

/** The real class names of the 2026/2027 year, as the clone creates them. */
const CLASS_NAMES = [
  "DAYCARE",
  "CRECHE",
  "NURSERY 1",
  "NURSERY 2",
  "GRADE K",
  "LOWER BASIC 1",
  "LOWER BASIC 2",
  "LOWER BASIC 3",
  "MIDDLE BASIC 4",
  "MIDDLE BASIC 5",
  "MIDDLE BASIC 6",
  "UPPER BASIC 7",
];

function csv(rows: string[][]): string {
  return [REGISTER_COLUMNS as unknown as string[], ...rows]
    .map((row) => row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(","))
    .join("\n");
}

function row(overrides: Partial<Record<(typeof REGISTER_COLUMNS)[number], string>> = {}): string[] {
  const base: Record<string, string> = {
    "S/N": "1",
    lastName: "Doe",
    firstName: "John",
    gender: "Male",
    "Date of Birth": "05-Jun-2018",
    category: "LOWER BASIC",
    assignedClass: "LOWER BASIC 1A",
    guardianRelation: "Father",
    guardianName: "James Doe",
    guardianPhone: "08000000000",
    guardianEmail: "james@example.test",
    Status: "Returning",
    "Guardian's NIN": "N/A",
    "Learner's NIN": "N/A",
  };
  return REGISTER_COLUMNS.map((column) => overrides[column] ?? base[column] ?? "");
}

describe("parseRegisterDate", () => {
  it("reads every shape the register actually contains", () => {
    // Distribution measured from the real file: 592 / 49 / 14 / 6 / 4 / 3 / 3 / 1 …
    expect(parseRegisterDate("30-Aug-2025")).toBe("2025-08-30");
    expect(parseRegisterDate("5-Aug-2025")).toBe("2025-08-05");
    expect(parseRegisterDate("30-08-2025")).toBe("2025-08-30");
    expect(parseRegisterDate("5/06/2025")).toBe("2025-06-05");
    expect(parseRegisterDate("30/08/25")).toBe("2025-08-30");
    expect(parseRegisterDate("5/6/25")).toBe("2025-06-05");
    expect(parseRegisterDate("05/09/2019")).toBe("2019-09-05");
  });

  it("treats numeric dates as day-first", () => {
    // The school writes 5/06/2025 for 5 June. Reading month-first would make this 6 May.
    expect(parseRegisterDate("5/06/2025")).toBe("2025-06-05");
    expect(parseRegisterDate("12/01/2020")).toBe("2020-01-12");
  });

  it("returns null for blanks, N/A and impossible dates", () => {
    expect(parseRegisterDate("N/A")).toBeNull();
    expect(parseRegisterDate("n/a")).toBeNull();
    expect(parseRegisterDate("")).toBeNull();
    expect(parseRegisterDate("   ")).toBeNull();
    expect(parseRegisterDate("31-Feb-2020")).toBeNull();
    expect(parseRegisterDate("45/13/2020")).toBeNull();
  });

  it("accepts an ordinal suffix, which appears once in the real file", () => {
    // `5th-Sept-2019` is the single ordinal date in the school's export.
    expect(parseRegisterDate("5th-Sept-2019")).toBe("2019-09-05");
    expect(parseRegisterDate("1st-Jan-2020")).toBe("2020-01-01");
    expect(parseRegisterDate("22nd-Mar-2021")).toBe("2021-03-22");
  });

  it("accepts September spelled either way", () => {
    expect(parseRegisterDate("1-Sep-2020")).toBe("2020-09-01");
    expect(parseRegisterDate("1-Sept-2020")).toBe("2020-09-01");
  });
});

describe("splitAssignedClass", () => {
  it("splits a class with a section letter", () => {
    expect(splitAssignedClass("LOWER BASIC 1A", CLASS_NAMES)).toEqual({
      className: "LOWER BASIC 1",
      sectionName: "A",
    });
    expect(splitAssignedClass("NURSERY 1B", CLASS_NAMES)).toEqual({
      className: "NURSERY 1",
      sectionName: "B",
    });
    expect(splitAssignedClass("GRADE KA", CLASS_NAMES)).toEqual({
      className: "GRADE K",
      sectionName: "A",
    });
  });

  it("keeps MIDDLE BASIC 6 whole instead of reading 6 as a section", () => {
    expect(splitAssignedClass("MIDDLE BASIC 6", CLASS_NAMES)).toEqual({
      className: "MIDDLE BASIC 6",
      sectionName: null,
    });
  });

  it("handles single-section classes", () => {
    expect(splitAssignedClass("DAYCARE", CLASS_NAMES)).toEqual({
      className: "DAYCARE",
      sectionName: null,
    });
    expect(splitAssignedClass("UPPER BASIC 7", CLASS_NAMES)).toEqual({
      className: "UPPER BASIC 7",
      sectionName: null,
    });
  });

  it("does not confuse MIDDLE BASIC 5 with MIDDLE BASIC 50", () => {
    // Longest-prefix matching must prefer the whole class name.
    const names = [...CLASS_NAMES, "MIDDLE BASIC 50"];
    expect(splitAssignedClass("MIDDLE BASIC 5A", names)).toEqual({
      className: "MIDDLE BASIC 5",
      sectionName: "A",
    });
  });

  it("collapses the padding the register and the database both contain", () => {
    expect(splitAssignedClass("MIDDLE  BASIC 4C", CLASS_NAMES)).toEqual({
      className: "MIDDLE BASIC 4",
      sectionName: "C",
    });
    expect(splitAssignedClass("NURSERY  2A", CLASS_NAMES)).toEqual({
      className: "NURSERY 2",
      sectionName: "A",
    });
  });

  it("returns null for something that is not a class", () => {
    expect(splitAssignedClass("NURSERY 9Z", CLASS_NAMES)).toBeNull();
    expect(splitAssignedClass("", CLASS_NAMES)).toBeNull();
  });
});

describe("parseRegister", () => {
  it("parses a well-formed file", () => {
    const result = parseRegister(csv([row()]), CLASS_NAMES);
    expect(result.error).toBeNull();
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      firstName: "John",
      lastName: "Doe",
      fullName: "DOE JOHN",
      dateOfBirth: "2018-06-05",
      className: "LOWER BASIC 1",
      sectionName: "A",
      status: "returning",
      category: "LOWERBASIC",
      guardianRelation: "father",
    });
  });

  it("strips a UTF-8 BOM so the first header survives", () => {
    const withBom = `\uFEFF${csv([row()])}`;
    const result = parseRegister(withBom, CLASS_NAMES);
    expect(result.error).toBeNull();
    expect(result.rows).toHaveLength(1);
  });

  it("keeps a guardian name containing a comma intact", () => {
    // The in-repo single-line `parseCsvLine` would split this row into the wrong columns.
    const result = parseRegister(
      csv([row({ guardianName: "Doe, James (Uncle)" })]),
      CLASS_NAMES
    );
    expect(result.error).toBeNull();
    expect(result.rows[0].guardianName).toBe("Doe, James (Uncle)");
    expect(result.rows[0].firstName).toBe("John");
  });

  it("normalises status case", () => {
    const result = parseRegister(
      csv([row({ Status: "returning" }), row({ "S/N": "2", Status: "New" })]),
      CLASS_NAMES
    );
    expect(result.rows.map((r) => r.status)).toEqual(["returning", "new"]);
  });

  it("marks Status N/A as unknown but keeps the row", () => {
    const result = parseRegister(csv([row({ Status: "N/A" })]), CLASS_NAMES);
    expect(result.rows[0].status).toBe("unknown");
    expect(result.rows[0].statusRaw).toBe("N/A");
    expect(result.warnings.some((w) => w.message.includes("Unknown status"))).toBe(true);
  });

  it("maps register category names onto the database vocabulary", () => {
    const cases: [string, string][] = [
      ["DAYCARE", "DAYCARE"],
      ["CRECHE", "NURSERY"],
      ["NURSERY", "NURSERY"],
      ["GRADEK", "GRADEK"],
      ["LOWER BASIC", "LOWERBASIC"],
      ["MIDDLE BASIC", "MIDDLEBASIC"],
      ["UPPER BASIC", "UPPERBASIC"],
    ];
    for (const [raw, expected] of cases) {
      const result = parseRegister(csv([row({ category: raw })]), CLASS_NAMES);
      expect(result.rows[0].category, raw).toBe(expected);
    }
  });

  it("warns instead of dropping a row whose class does not exist", () => {
    const result = parseRegister(csv([row({ assignedClass: "LOWER BASIC 9Z" })]), CLASS_NAMES);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].className).toBe("");
    expect(result.warnings.some((w) => w.message.includes("Could not match"))).toBe(true);
  });

  it("warns instead of dropping a row with an unreadable date", () => {
    const result = parseRegister(csv([row({ "Date of Birth": "N/A" })]), CLASS_NAMES);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].dateOfBirth).toBeNull();
    expect(result.warnings.some((w) => w.message.includes("Unreadable date"))).toBe(true);
  });

  it("rejects a file missing a required column", () => {
    const broken = csv([row()]).replace("assignedClass", "class_name");
    const result = parseRegister(broken, CLASS_NAMES);
    expect(result.error).toContain("assignedClass");
    expect(result.rows).toHaveLength(0);
  });

  it("reports the file line so a warning can be pointed at", () => {
    const result = parseRegister(
      csv([row(), row({ "S/N": "2", "Date of Birth": "N/A" })]),
      CLASS_NAMES
    );
    // First data row is line 2 (line 1 is the header), second is line 3.
    expect(result.warnings[0].line).toBe(3);
  });

  it("skips a row with no name at all", () => {
    const result = parseRegister(
      csv([row({ firstName: "", lastName: "" }), row({ "S/N": "2" })]),
      CLASS_NAMES
    );
    expect(result.rows).toHaveLength(1);
    expect(result.warnings.some((w) => w.message.includes("no name"))).toBe(true);
  });
});

describe("collapse", () => {
  it("matches the double spaces the database and register both use", () => {
    expect(collapse("MIDDLE  BASIC  4")).toBe("MIDDLE BASIC 4");
    expect(collapse("  NURSERY  1 ")).toBe("NURSERY 1");
  });
});
