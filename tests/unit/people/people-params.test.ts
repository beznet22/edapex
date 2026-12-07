import { describe, expect, it } from "vitest";
import {
  buildPeopleUrl,
  PAGE_SIZES,
  parseIdList,
  parsePeopleParams,
  resolveTab,
} from "$lib/server/people/people-params";
import type { PeopleFilters, PeopleTab } from "$lib/server/people/people-types";

function parse(query: string, canManage = true) {
  return parsePeopleParams({
    searchParams: new URLSearchParams(query),
    canManage,
  });
}

/**
 * `PeopleFilters` is a union of four tab shapes and the fields are not shared, so reading
 * `filters.includeInactive` without narrowing is a type error — deliberately, because the roster
 * never has `allYears` and the pool never has `status`. Tests that only care about one tab narrow
 * through this helper instead of casting.
 */
function parseTab<T extends PeopleTab>(query: string, tab: T, canManage = true) {
  const filters = parse(query, canManage);
  if (filters.tab !== tab) throw new Error(`expected tab ${tab}, got ${filters.tab}`);
  return filters as Extract<PeopleFilters, { tab: T }>;
}

describe("parsePeopleParams — defaults", () => {
  it("defaults admins to the staff tab", () => {
    const filters = parse("");
    expect(filters).toMatchObject({
      tab: "staff",
      q: "",
      status: "all",
      sort: "name",
      dir: "asc",
      page: 1,
      pageSize: 25,
      includeInactive: false,
      allYears: false,
      onboarding: false,
    });
  });

  it("defaults teachers to the roster tab, and lets them open the pool and parents", () => {
    // `staff` stays admin-only: there is no teacher-facing reason to browse colleagues.
    expect(parse("tab=staff", false).tab).toBe("roster");
    // Parents are a teacher's own: the query restricts them to their roster's pupils.
    expect(parse("tab=parents", false).tab).toBe("parents");
    // The pool is a teacher's own tab, so asking for it works.
    expect(parse("tab=students", false).tab).toBe("students");
    expect(parse("tab=duplicates", true).tab).toBe("staff");
  });

  it("exposes the allowed page sizes", () => {
    expect(PAGE_SIZES).toEqual([25, 50, 100]);
  });

  it("resolves tab names, and teachers land on the roster rather than the pool", () => {
    expect(resolveTab("parents", true)).toBe("parents");
    expect(resolveTab("duplicates", true)).toBe("staff");
    // `roster` replaced the old `students` key. A teacher's *landing* tab is their class roll, but
    // asking for the pool explicitly must work — claiming is their job.
    expect(resolveTab(null, false)).toBe("roster");
    expect(resolveTab("roster", false)).toBe("roster");
    // Both tabs are reachable for a teacher; neither is admin-only.
    expect(resolveTab("students", true)).toBe("students");
    // And a teacher reaches the pool by asking for it.
    expect(resolveTab("students", false)).toBe("students");
  });
});

describe("parsePeopleParams — normalization", () => {
  it("keeps a single character, trims, and truncates at 100", () => {
    // A live filter must narrow on the first keystroke. Discarding one-character queries made the
    // server return an empty query, which cleared the box under the typist.
    expect(parse("q=a").q).toBe("a");
    expect(parse("q=%20%20ab%20%20").q).toBe("ab");
    expect(parse(`q=${"x".repeat(150)}`).q).toHaveLength(100);
    expect(parse("q=%20%20%20").q).toBe("");
  });

  it("clamps page and pageSize", () => {
    expect(parse("page=0").page).toBe(1);
    expect(parse("page=-4").page).toBe(1);
    expect(parse("page=abc").page).toBe(1);
    expect(parse("page=3").page).toBe(3);
    expect(parse("pageSize=30").pageSize).toBe(25);
    expect(parse("pageSize=100").pageSize).toBe(100);
    expect(parse("pageSize=50").pageSize).toBe(50);
  });

  it("falls back on unknown status, sort and direction values", () => {
    const staff = parse("tab=staff&status=duplicate&sort=email&dir=sideways");
    expect(staff).toMatchObject({ status: "all", sort: "name", dir: "asc" });

    const parents = parse("tab=parents&status=duplicate&sort=email");
    expect(parents).toMatchObject({ status: "duplicate", sort: "email" });
  });

  it("accepts only the literal true for includeInactive", () => {
    expect(parseTab("tab=staff&includeInactive=true", "staff").includeInactive).toBe(true);
    expect(parseTab("tab=staff&includeInactive=1", "staff").includeInactive).toBe(false);
  });

  it("ignores allYears entirely — the header's year selector is the only year control", () => {
    /**
     * The per-tab toggle was how a wrong year filter stayed invisible: the list silently widened to
     * every year and said so in small print. Scoping is derived from the pupil's enrolment now, so a
     * stray `allYears` in an old link must not re-open the whole school.
     */
    expect(parseTab("tab=parents&allYears=true", "parents").allYears).toBe(false);
    expect(parseTab("tab=staff&allYears=true", "staff").allYears).toBe(false);
  });

  it("reads class and section ids for the roster and rejects invalid values", () => {
    expect(parseTab("tab=roster&classId=7&sectionId=9", "roster", false)).toMatchObject({
      classId: 7,
      sectionId: 9,
    });
    expect(parseTab("tab=roster&classId=-7&sectionId=0", "roster", false)).toMatchObject({
      classId: null,
      sectionId: null,
    });
    expect(parseTab("tab=roster&classId=abc", "roster", false).classId).toBeNull();
  });

  it("reads the pool's origin class, which is a different query key from the roster's", () => {
    // `fromClassId` means "where the pupil is now"; `classId` means "where they are". Sharing one key
    // would silently point the pool filter at the target year.
    expect(parseTab("tab=students&fromClassId=7", "students", false)).toMatchObject({
      tab: "students",
      fromClassId: 7,
    });
    expect(parseTab("tab=students&fromClassId=-7", "students", false).fromClassId).toBeNull();
    // The pool has no section filter: it narrows by class across every section. An old link carrying
    // `fromSectionId` is ignored rather than reintroducing a narrowing that does not exist.
    expect(parseTab("tab=students&fromClassId=7&fromSectionId=9", "students", false))
      .not.toHaveProperty("fromSectionId");
    // A roster key on the pool URL is ignored: the pool has no `classId`, so it cannot be smuggled in
    // to mean something else.
    expect(parseTab("tab=students&classId=7", "students", false)).not.toHaveProperty("classId");
  });

  it("ignores class ids on the staff and parents tabs", () => {
    expect(parse("tab=staff&classId=7&sectionId=9")).toMatchObject({
      classId: null,
      sectionId: null,
    });
    expect(parse("tab=parents&classId=7&sectionId=9")).toMatchObject({
      classId: null,
      sectionId: null,
    });
  });

  it("reads the onboarding hint", () => {
    expect(parse("onboarding=1").onboarding).toBe(true);
    expect(parse("onboarding=true").onboarding).toBe(true);
    expect(parse("onboarding=0").onboarding).toBe(false);
  });
});

describe("buildPeopleUrl", () => {
  const base = new URL("https://school.test/people");

  it("resets the page when a filter changes", () => {
    const current = new URL("https://school.test/people?tab=staff&page=4&q=ada");
    const next = buildPeopleUrl(current, { status: "linked" });
    expect(next).not.toContain("page=");
    expect(next).toContain("q=ada");
    expect(next).toContain("status=linked");

    const parsed = parsePeopleParams({
      searchParams: new URL(next, "https://school.test").searchParams,
      canManage: true,
    });
    expect(parsed.page).toBe(1);
  });

  it("keeps the page when only the page changes", () => {
    const next = buildPeopleUrl(base, { page: 3 });
    expect(next).toContain("page=3");
  });

  it("drops default values from the URL", () => {
    const current = new URL(
      "https://school.test/people?q=ada&status=all&dir=asc&pageSize=25&includeInactive=false"
    );
    const next = buildPeopleUrl(current, {
      q: "",
      status: "all",
      dir: "asc",
      pageSize: 25,
      includeInactive: false,
    });
    expect(next).toBe("/people");
  });

  it("writes a single-character query, so live search narrows immediately", () => {
    const current = new URL("https://school.test/people?q=ada");
    expect(buildPeopleUrl(current, { q: "a" })).toBe("/people?q=a");
    expect(buildPeopleUrl(current, { q: "  a  " })).toBe("/people?q=a");
    expect(buildPeopleUrl(current, { q: "ab" })).toBe("/people?q=ab");
    // Whitespace alone clears it rather than storing an empty-looking filter.
    expect(buildPeopleUrl(current, { q: "   " })).toBe("/people");
  });

  it("preserves the onboarding hint while switching tabs", () => {
    const current = new URL("https://school.test/people?onboarding=1");
    const next = buildPeopleUrl(current, { tab: "students" });
    expect(next).toContain("onboarding=1");
    expect(next).toContain("tab=students");
  });

  it("does not write an allYears scope into the URL", () => {
    // The toggle is gone, so the tab's URL is just the tab — no year scope to round-trip.
    expect(buildPeopleUrl(new URL("https://school.test/people?tab=parents"), {})).toBe(
      "/people?tab=parents"
    );
    expect(parseTab("tab=parents&allYears=true", "parents").allYears).toBe(false);
  });

  it("round-trips parsed filters", () => {
    const built = buildPeopleUrl(base, {
      tab: "parents",
      q: "ada",
      pageSize: 50,
      allYears: true,
      page: 3,
    });
    const parsed = parsePeopleParams({
      searchParams: new URL(built, "https://school.test").searchParams,
      canManage: true,
    });
    expect(parsed).toMatchObject({
      tab: "parents",
      q: "ada",
      pageSize: 50,
      allYears: false,
      page: 3,
    });
  });
});

describe("parseIdList", () => {
  it("dedupes, drops invalid values and caps the list", () => {
    expect(parseIdList("1,2,2,-3,x,0,4")).toEqual([1, 2, 4]);
    expect(parseIdList(null)).toEqual([]);
    expect(parseIdList("")).toEqual([]);
  });

  it("caps at 50 ids by default and honours a smaller cap", () => {
    const many = Array.from({ length: 60 }, (_, index) => index + 1).join(",");
    expect(parseIdList(many)).toHaveLength(50);
    expect(parseIdList(many, 5)).toEqual([1, 2, 3, 4, 5]);
  });
});
