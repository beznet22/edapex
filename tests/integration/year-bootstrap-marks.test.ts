import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { YearBootstrapRepository } from "$lib/server/repository/year-bootstrap.repo";

const SOURCE_YEAR = 4;
const SCHOOL_ID = 1;

describe("candidates — marks requirement against the live 2025/2026 data", () => {
  it("requires marks as well as results, exempting only marks-less categories", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );
    const repo = provider.getRepo(YearBootstrapRepository);

    const classes = await repo.listClasses(SOURCE_YEAR);
    const sections = await repo.listSections(SOURCE_YEAR);
    const candidates = await repo.buildCandidates({
      schoolId: SCHOOL_ID,
      sourceAcademicId: SOURCE_YEAR,
      targetAcademicId: null,
      targetClasses: classes,
      targetSections: sections,
    });

    expect(candidates.length).toBeGreaterThan(0);

    // MARK-BEARING pupils with results but no marks must not be examComplete.
    const resultsNoMarks = candidates.filter(
      (row) => row.hasCommittedResults && !row.hasMarks && !row.repeatsByPolicy
    );
    for (const row of resultsNoMarks) {
      expect(row.examComplete, `${row.studentName} has no marks`).toBe(false);
    }

    // DAYCARE with results is examComplete even without marks — the marks half is waived.
    const daycareWithResults = candidates.filter(
      (row) => row.repeatsByPolicy && row.hasCommittedResults
    );
    expect(daycareWithResults.length).toBeGreaterThan(0);
    for (const row of daycareWithResults) {
      expect(row.examComplete, `${row.studentName} is DAYCARE`).toBe(true);
    }

    // DAYCARE repeats rather than promoting, and is carried forward regardless of marks.
    for (const row of daycareWithResults) {
      expect(row.repeatsByPolicy).toBe(true);
      expect(row.outcome).toBe("repeat");
    }

    // Auto-selection = 621 ladder promotions plus the DAYCARE pupils that repeat.
    const autoSelectable = candidates.filter(
      (row) =>
        !row.alreadyPlacedInTarget &&
        (row.outcome === "repeat" || (row.examComplete && row.outcome === "promote"))
    );
    const daycareRepeats = candidates.filter((row) => row.outcome === "repeat").length;
    expect(autoSelectable.length).toBe(621 + daycareRepeats);

    // Nobody without a result row ever qualifies.
    for (const row of candidates) {
      if (!row.hasCommittedResults) expect(row.examComplete).toBe(false);
    }
  }, 120_000);
});
