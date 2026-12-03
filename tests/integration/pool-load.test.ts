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
        fromSectionId: null,
        onboarding: false,
      },
    });

    expect(pool.blocked).toBeNull();
    expect(pool.years).not.toBeNull();
    // Target is the active year; source is the populated year before it.
    expect(pool.years?.target.title).toContain("2026");
    expect(pool.years?.source.title).toContain("2025");

    // 629 pupils were measured claimable; the loader must agree with the service.
    expect(pool.total).toBe(629);
    expect(pool.rows.length).toBe(25);

    // The origin filter lists real classes from the source year.
    expect(pool.fromClasses.length).toBeGreaterThan(0);

    // An admin may claim anywhere, so every class in the target year is offered.
    expect(pool.teachable.length).toBeGreaterThan(0);
  }, 60_000);

  it("filters the pool by the class pupils came from", async () => {
    const db = await getDatabase();
    const provider = new ScopedRepositoryProvider(
      db,
      createTenantContext({ schoolId: SCHOOL_ID, staffId: 1 })
    );

    const all = await loadPool(provider, {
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
        fromSectionId: null,
        onboarding: false,
      },
    });

    const option = all.fromClasses[0];
    expect(option).toBeDefined();

    const filtered = await loadPool(provider, {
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
        fromClassId: option.classId,
        fromSectionId: option.sectionId,
        onboarding: false,
      },
    });

    expect(filtered.total).toBeGreaterThan(0);
    expect(filtered.total).toBeLessThan(all.total);
    expect(filtered.fromSelected?.classId).toBe(option.classId);
    // Every row really did come from that class.
    for (const row of filtered.rows) {
      expect(row.fromClassId).toBe(option.classId);
      expect(row.fromSectionId).toBe(option.sectionId);
    }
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
      fromSectionId: null,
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
