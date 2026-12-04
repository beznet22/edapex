/**
 * The SQL ranking rule, against the real database.
 *
 * `search-rank.ts` is shared by four tabs. A ranking bug there is invisible in a typecheck and
 * obvious to a user, so the ordering itself is pinned here rather than trusted.
 */
import { describe, expect, it } from "vitest";
import { and, asc, like, or, sql } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import {
  MATCH_PREFIX,
  MATCH_SUBSTRING,
  escapeLike,
  searchRank,
} from "$lib/server/people/search-rank";
import { smStaffs, smStudents } from "$lib/server/db/sms-schema";

describe("escapeLike", () => {
  it("neutralises wildcards so a typed % does not match everything", () => {
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("a_b")).toBe("a\\_b");
    expect(escapeLike("back\\slash")).toBe("back\\\\slash");
  });
});

describe("searchRank — real data", () => {
  it("ranks a name starting with the query above one that merely contains it", async () => {
    const db = await getDatabase();
    const rank = searchRank("chi", { name: smStudents.fullName });

    const rows = await db
      .select({ fullName: smStudents.fullName, rank: sql<number>`${rank}` })
      .from(smStudents)
      .where(like(smStudents.fullName, "%chi%"))
      .orderBy(sql`${rank} ASC`, asc(smStudents.fullName))
      .limit(200);

    expect(rows.length).toBeGreaterThan(0);

    // Measured on the real data: 55 pupils have a name token starting CHI, 29 only contain it.
    const prefix = rows.filter((row) => Number(row.rank) === MATCH_PREFIX);
    const substring = rows.filter((row) => Number(row.rank) === MATCH_SUBSTRING);
    expect(prefix.length).toBeGreaterThan(0);
    expect(substring.length).toBeGreaterThan(0);

    // Everything in the prefix band really does start a word with it.
    for (const row of prefix) {
      const tokens = (row.fullName ?? "").toUpperCase().split(/\s+/);
      expect(tokens.some((token) => token.startsWith("CHI"))).toBe(true);
    }

    // And the bands do not interleave: the last prefix hit precedes the first substring hit.
    const lastPrefixIndex = rows.findLastIndex((row) => Number(row.rank) === MATCH_PREFIX);
    const firstSubstringIndex = rows.findIndex((row) => Number(row.rank) === MATCH_SUBSTRING);
    expect(lastPrefixIndex).toBeLessThan(firstSubstringIndex);
  }, 60_000);

  it("matches a later word too, because the register lists names in both orders", async () => {
    const db = await getDatabase();
    const rank = searchRank("chi", { name: smStudents.fullName });

    // `OYARE CHIAMAKA` must rank as a prefix hit even though the query is not in the first token.
    const rows = await db
      .select({ fullName: smStudents.fullName, rank: sql<number>`${rank}` })
      .from(smStudents)
      .where(like(smStudents.fullName, "% chi%"))
      .orderBy(sql`${rank} ASC`)
      .limit(50);

    if (rows.length > 0) {
      expect(rows.every((row) => Number(row.rank) === MATCH_PREFIX)).toBe(true);
    }
  }, 60_000);

  it("ranks admission numbers and never drops a substring match", async () => {
    const db = await getDatabase();
    const rank = searchRank("104", { name: smStudents.fullName, alsoMatch: [smStudents.admissionNo] });

    const rows = await db
      .select({ fullName: smStudents.fullName, admissionNo: smStudents.admissionNo, rank: sql<number>`${rank}` })
      .from(smStudents)
      .where(or(like(smStudents.fullName, "%104%"), like(smStudents.admissionNo, "%104%")))
      .orderBy(sql`${rank} ASC`, asc(smStudents.fullName))
      .limit(100);

    expect(rows.length).toBeGreaterThan(0);
    // Nothing is filtered out: every row is either a prefix or a substring hit, never "none".
    for (const row of rows) {
      expect([MATCH_PREFIX, MATCH_SUBSTRING]).toContain(Number(row.rank));
    }
  }, 60_000);

  it("returns rank 0 for an empty query so it is a no-op", async () => {
    const db = await getDatabase();
    const rank = searchRank("   ", { name: smStaffs.fullName });

    const rows = await db
      .select({ rank: sql<number>`${rank}` })
      .from(smStaffs)
      .where(and(sql`1 = 1`))
      .limit(5);

    expect(rows.every((row) => Number(row.rank) === 0)).toBe(true);
  }, 60_000);
});
