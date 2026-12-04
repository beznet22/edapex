/**
 * The pool's client-side filter, against real rows.
 *
 * This is the part that decides whether the search feels instant, and it runs in the browser — so a
 * bug here is invisible to the server tests and very visible to a teacher.
 */
import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { matchesPoolRow, poolTokens, searchTerms, slicePool } from "$lib/promotions/pool-filter";

const SCHOOL_ID = 1;

async function realPool() {
  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
  );
  const service = new ClaimService(provider);
  const all = await service.listPool({
    schoolId: SCHOOL_ID,
    targetAcademicId: 68,
    sourceAcademicId: 4,
    page: 1,
    pageSize: 200,
  });
  const rows = [...all.rows];
  for (let page = 2; rows.length < all.total; page += 1) {
    const next = await service.listPool({
      schoolId: SCHOOL_ID,
      targetAcademicId: 68,
      sourceAcademicId: 4,
      page,
      pageSize: 200,
    });
    if (next.rows.length === 0) break;
    rows.push(...next.rows);
  }
  return rows;
}

describe("pool filter", () => {
  it("splits a query into looking-insensitive terms", () => {
    expect(searchTerms("  ed   aar ")).toEqual(["ED", "AAR"]);
    expect(searchTerms("")).toEqual([]);
    expect(searchTerms("a b c d e f g")).toHaveLength(5);
  });

  it("matches every term, in any order, against the real pool", async () => {
    const rows = await realPool();
    expect(rows.length).toBeGreaterThan(500);

    const sample = rows.find((row) => row.fullName.trim().split(/\s+/).length >= 2);
    expect(sample).toBeDefined();

    const tokens = sample!.fullName.trim().split(/\s+/);
    expect(matchesPoolRow(sample!, searchTerms(tokens.join(" ")), null)).toBe(true);
    // The register lists names in varying order, so reversed tokens must find the same child.
    expect(matchesPoolRow(sample!, searchTerms([...tokens].reverse().join(" ")), null)).toBe(true);
    // A term that appears nowhere must exclude it.
    expect(matchesPoolRow(sample!, searchTerms("ZZZQQQ"), null)).toBe(false);
  });

  it("finds a pupil by admission number", async () => {
    const rows = await realPool();
    const sample = rows.find((row) => row.admissionNo !== null);
    expect(sample).toBeDefined();
    expect(matchesPoolRow(sample!, searchTerms(String(sample!.admissionNo)), null)).toBe(true);
  });

  it("filters by class across every section", async () => {
    const rows = await realPool();
    const sample = rows.find((row) => row.fromClassId !== null);
    expect(sample).toBeDefined();

    const inClass = rows.filter((row) => row.fromClassId === sample!.fromClassId);
    expect(inClass.length).toBeGreaterThan(0);
    // Every row from that class matches; nothing from another class does.
    for (const row of inClass) {
      expect(matchesPoolRow(row, [], sample!.fromClassId)).toBe(true);
    }
    const otherClass = rows.find((row) => row.fromClassId !== null && row.fromClassId !== sample!.fromClassId);
    if (otherClass) expect(matchesPoolRow(otherClass, [], sample!.fromClassId)).toBe(false);
  });

  it("narrows on the first character, and pages the result", async () => {
    const rows = await realPool();

    const oneChar = slicePool(rows, searchTerms("A"), null, 1, 25);
    expect(oneChar.total).toBeGreaterThan(0);
    expect(oneChar.total).toBeLessThan(rows.length);
    expect(oneChar.rows).toHaveLength(25);

    // Page 2 holds different rows than page 1 — the slice really moved.
    const page2 = slicePool(rows, searchTerms("A"), null, 2, 25);
    expect(page2.rows[0]?.studentId).not.toBe(oneChar.rows[0]?.studentId);
  });

  it("clamps a page that no longer exists after narrowing", async () => {
    const rows = await realPool();
    // Ask for page 20 of a one-page result: an empty list on a page that does not exist reads as a bug.
    const clamped = slicePool(rows, searchTerms("A"), null, 20, 25);
    expect(clamped.page).toBeLessThanOrEqual(Math.ceil(clamped.total / 25) || 1);
    expect(clamped.rows.length).toBeGreaterThan(0);
  });
});

describe("prefix-first ranking", () => {
  it("puts names starting with the query above ones that merely contain it", async () => {
    const rows = await realPool();
    const page = slicePool(rows, searchTerms("CHI"), null, 1, 200);

    expect(page.total).toBeGreaterThan(0);

    const first = page.rows[0];
    expect(first).toBeDefined();
    // The head of the list must be a prefix hit…
    const headTokens = poolTokens(first! as never);
    expect(headTokens.some((token) => token.startsWith("CHI"))).toBe(true);

    // …and every prefix hit must come before every substring-only hit.
    let seenSubstring = false;
    for (const row of page.rows) {
      const tokens = poolTokens(row as never);
      const isPrefix = tokens.some((token) => token.startsWith("CHI"));
      if (!isPrefix) seenSubstring = true;
      else expect(seenSubstring, "a prefix hit appeared after a substring hit").toBe(false);
    }
  }, 60_000);

  it("does not match on class name, so one letter does not return the whole school", async () => {
    const rows = await realPool();

    // Almost every class name contains "A" (BASIC, DAYCARE, NURSERY). Before the haystack dropped the
    // class, that made `A` match nearly the entire pool.
    const single = slicePool(rows, searchTerms("A"), null, 1, 2000);
    expect(single.total).toBeLessThan(rows.length);

    // A string that appears only in a class name must not match anyone.
    const byClassOnly = slicePool(rows, searchTerms("BASIC"), null, 1, 2000);
    expect(byClassOnly.total).toBe(0);
  }, 60_000);
});
