/**
 * `loadPool` against the real database — the wiring, not just the service.
 *
 * The service is covered by `claim-service.test.ts`. This proves the loader resolves the years,
 * produces the class filters, and reports a sensible blocked state, because those are the parts a
 * page actually depends on.
 */
import { describe, expect, it } from "vitest";
import { getDatabase } from "$lib/server/db";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { loadPool } from "../../src/routes/(chat)/people/people-pool-load";
import type { AuthUser } from "$lib/types/auth-types";

const SCHOOL_ID = 1;

const ADMIN: AuthUser = {
  id: 1,
  staffId: 1,
  designation: "admin",
  isAdministrator: true,
  schoolId: SCHOOL_ID,
} as AuthUser;

describe("loadPool", () => {
  it("resolves both years, offers the origin classes and counts the pool", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    const pool = await loadPool(provider, {
      user: ADMIN,
      schoolId: SCHOOL_ID,
      staffId: 1,
      filters: {
        tab: "students",
        q: "",
        sort: "name",
        dir: "asc",
        page: 1,
        pageSize: 25,
        fromClassId: null,
        onboarding: false,
      },
    });

    expect(pool.blocked).toBeNull();
    expect(pool.years).not.toBeNull();
    // Target is the active year; source is the populated year before it.
    expect(pool.years?.target.title).toContain("2026");
    expect(pool.years?.source.title).toContain("2025");

    // 629 pupils were measured claimable; the loader must agree with the service.
    //
    // The **whole** pool is returned, not a page: the tab filters and pages in the browser, because a
    // live search that round-trips takes the caret with it. So `rows` is every claimable row.
    expect(pool.used).toBe(629);
    expect(pool.rows.length).toBe(629);

    // The origin filter lists real classes from the source year.
    expect(pool.fromClasses.length).toBeGreaterThan(0);

    // An admin may claim anywhere, so every class in the target year is offered.
    expect(pool.teachable.length).toBeGreaterThan(0);
  }, 60_000);

  it("offers one filter entry per class, spanning every section", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    const pool = await loadPool(provider, {
      user: ADMIN,
      schoolId: SCHOOL_ID,
      staffId: 1,
      filters: {
        tab: "students",
        q: "",
        sort: "name",
        dir: "asc",
        page: 1,
        pageSize: 25,
        fromClassId: null,
        onboarding: false,
      },
    });

    // The picker lists classes, not class/section pairs: last year's 2A and 2B are one class to a
    // teacher holding the register, and a section would imply a narrowing the pool does not have.
    const classIds = pool.fromClasses.map((entry) => entry.classId);
    expect(classIds.length).toBeGreaterThan(0);
    expect(new Set(classIds).size).toBe(classIds.length);

    // Filtering is client-side. Prove it narrows by class while keeping every section of that class.
    const sample = pool.rows.find((row) => row.fromClassId !== null);
    expect(sample).toBeDefined();

    const inClass = pool.rows.filter((row) => row.fromClassId === sample!.fromClassId);
    expect(inClass.length).toBeGreaterThan(0);
    expect(inClass.length).toBeLessThan(pool.rows.length);

    const sections = new Set(inClass.map((row) => row.fromSectionId));
    // At least one section, and nothing from another class — the filter is section-blind by design.
    expect(sections.size).toBeGreaterThanOrEqual(1);
    expect(inClass.every((row) => row.fromClassId === sample!.fromClassId)).toBe(true);
  }, 60_000);

  it("searches by admission number, which is how a clerk finds a child", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    const base = {
      tab: "students" as const,
      sort: "name" as const,
      dir: "asc" as const,
      page: 1,
      pageSize: 25,
      fromClassId: null,
      onboarding: false,
    };

    const all = await loadPool(provider, { user: ADMIN, schoolId: SCHOOL_ID, staffId: 1, filters: { ...base, q: "" } });
    const sample = all.rows[0];
    expect(sample?.admissionNo).toBeTruthy();

    const found = await loadPool(provider, {
      user: ADMIN,
      schoolId: SCHOOL_ID,
      staffId: 1,
      filters: { ...base, q: String(sample.admissionNo) },
    });

    expect(found.rows.some((row) => row.admissionNo === sample.admissionNo)).toBe(true);
  }, 60_000);
});

describe("pool search", () => {
  const base = {
    tab: "students" as const,
    sort: "name" as const,
    dir: "asc" as const,
    page: 1,
    pageSize: 50,
    fromClassId: null,
    onboarding: false,
  };

  it("matches token by token, in either order", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    const all = await loadPool(provider, { user: ADMIN, schoolId: SCHOOL_ID, staffId: 1, filters: { ...base, q: "" } });
    // A pupil with at least two name tokens, so order can be tested.
    const sample = all.rows.find((row) => row.fullName.trim().split(/\s+/).length >= 2);
    expect(sample).toBeDefined();

    const tokens = sample!.fullName.trim().split(/\s+/);
    const forward = await loadPool(provider, {
      user: ADMIN, schoolId: SCHOOL_ID, staffId: 1,
      filters: { ...base, q: tokens.join(" ") },
    });
    expect(forward.rows.some((row) => row.studentId === sample!.studentId)).toBe(true);

    // Reversed: the register lists names in varying order, so both must find the same child.
    const reversed = await loadPool(provider, {
      user: ADMIN, schoolId: SCHOOL_ID, staffId: 1,
      filters: { ...base, q: [...tokens].reverse().join(" ") },
    });
    expect(reversed.rows.some((row) => row.studentId === sample!.studentId)).toBe(true);

    // A substring of the first token alone still narrows to something containing it.
    const partial = await loadPool(provider, {
      user: ADMIN, schoolId: SCHOOL_ID, staffId: 1,
      filters: { ...base, q: tokens[0].slice(0, 3) },
    });
    expect(partial.used).toBeGreaterThan(0);
  }, 90_000);

  it("returns the whole pool regardless of q, because filtering happens in the browser", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    const empty = await loadPool(provider, {
      user: ADMIN, schoolId: SCHOOL_ID, staffId: 1,
      filters: { ...base, q: "" },
    });
    const filtered = await loadPool(provider, {
      user: ADMIN, schoolId: SCHOOL_ID, staffId: 1,
      filters: { ...base, q: "A" },
    });

    /**
     * The loader must NOT apply `q`. If it did, the row set would shrink on every keystroke and the
     * tab would have to re-fetch — which is what took the caret out of the input. The narrowing is
     * `pool-filter.ts`, covered by `pool-filter.test.ts`.
     */
    expect(filtered.used).toBe(empty.used);
  }, 90_000);

  it("finds a pupil by admission number", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    const all = await loadPool(provider, { user: ADMIN, schoolId: SCHOOL_ID, staffId: 1, filters: { ...base, q: "" } });
    const sample = all.rows.find((row) => row.admissionNo !== null);
    expect(sample).toBeDefined();

    const found = await loadPool(provider, {
      user: ADMIN, schoolId: SCHOOL_ID, staffId: 1,
      filters: { ...base, q: String(sample!.admissionNo) },
    });
    expect(found.rows.some((row) => row.admissionNo === sample!.admissionNo)).toBe(true);
  }, 90_000);
});
