import { describe, expect, it } from "vitest";
import { REPORT_JSON_ENDPOINT_ENABLED } from "$lib/constants/assessment";

/**
 * The year parameter on the shared read path.
 *
 * `getStudentById` / `getStudentResult` resolve a pupil's placement for the active year by default,
 * and that default is what publishing, the parent result link and the PDF route all depend on. These
 * tests pin the *shape* of the change: an optional parameter that is absent unless a caller asks
 * for a historical year, so the default path cannot drift.
 *
 * The SQL itself is exercised against the dev database rather than mocked here — a fake `db` would
 * only prove the mock. What is asserted here is the contract the endpoints rely on.
 */
describe("academic year parameter contract", () => {
  it("stays optional on getStudentResult, so existing callers are untouched", async () => {
    const { readFileSync } = await import("node:fs");
    const service = readFileSync("src/lib/server/service/assessment.service.ts", "utf8");
    const signature = service.slice(service.indexOf("async getStudentResult"));
    expect(signature).toContain("academicId?: number");
    // The default path must still be the active year.
    expect(signature).toContain("getStudentById(id, isAdminNo, academicId)");
    expect(signature).toContain("getStudentById(id, undefined, academicId)");
  });

  it("keeps the isDefault condition for the active year only", async () => {
    const { readFileSync } = await import("node:fs");
    const repo = readFileSync("src/lib/server/repository/student.repo.ts", "utf8");
    expect(repo).toContain(
      "...(academicId === undefined ? [eq(studentRecords.isDefault, 1)] : [])"
    );
    // And the class roster query, which enumerates that year.
    expect(repo.match(/\.\.\.\(academicId === undefined \? \[eq\(studentRecords\.isDefault/g)?.length).toBe(2);
  });

  it("forwards one resolved year to the assignment lookup, keeping it year-consistent", async () => {
    const { readFileSync } = await import("node:fs");
    const service = readFileSync("src/lib/server/service/assessment.service.ts", "utf8");
    // The subjects list must be read for the same year as the marks, or a historical sheet would
    // carry today's assignments against last year's records.
    expect(service).toContain("getAssignedSubjects(\n      studentData.classId || 0,");
    expect(service).toContain("academicId\n    );");
  });
});

describe("report JSON endpoint gate", () => {
  it("is a boolean constant, not an env lookup", () => {
    expect(typeof REPORT_JSON_ENDPOINT_ENABLED).toBe("boolean");
  });

  it("reads `dev` from the constants file, so the mode decides", async () => {
    const { readFileSync } = await import("node:fs");
    const constants = readFileSync("src/lib/constants/assessment.ts", "utf8");
    expect(constants).toContain('import { dev } from "$app/environment"');
    expect(constants).toContain("REPORT_JSON_ENDPOINT_ENABLED: boolean = dev");
    // The expression itself must not fall back to NODE_ENV, which is often unset in the built server.
    const declaration = constants.slice(constants.indexOf("REPORT_JSON_ENDPOINT_ENABLED"));
    expect(declaration.split("\n")[0]).not.toContain("process.env");
  });
});
