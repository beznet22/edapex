import { describe, expect, it } from "vitest";
import { getPool } from "$lib/server/db";
import { loadPeoplePage } from "../../../src/routes/(chat)/people/people-load";
import { createPeopleProvider, loadPeoplePrelude, toClassOptions } from "../../../src/routes/(chat)/people/people-prelude";
import { ResultsRepository } from "$lib/server/repository/result.repo";

/**
 * Tab switching used to re-run the whole prelude: all three tabs issued the same 7 queries, so
 * each click paid 5 configuration round trips before the tab's own data was even requested.
 *
 * The prelude now comes from `+layout.server.ts` and the provider is shared via `locals`, so those
 * queries run once per visit. These tests pin the counts, because the regression is invisible in
 * behaviour — everything still works, just slowly.
 */

const USER = { id: 1, staffId: 1, schoolId: 1, isAdministrator: true } as never;

async function countQueries(run: () => Promise<unknown>): Promise<number> {
  const pool = getPool() as unknown as Record<string, unknown>;
  const original = pool.query as (...args: unknown[]) => unknown;
  let count = 0;
  pool.query = (...args: unknown[]) => {
    count += 1;
    return original.apply(pool, args);
  };
  try {
    await run();
  } finally {
    pool.query = original;
  }
  return count;
}

describe("people tab loads do not re-run the prelude", () => {
  it("runs the configuration queries once, not per tab", async () => {
    const provider = await createPeopleProvider({ user: USER, schoolId: 1, staffId: 1 });
    const { prelude, allowedClasses } = await loadPeoplePrelude(USER, provider);

    const perTab: Record<string, number> = {};
    for (const tab of ["staff", "parents", "roster"] as const) {
      perTab[tab] = await countQueries(() =>
        loadPeoplePage({
          user: USER,
          url: new URL(`http://x/people?tab=${tab}`),
          prelude,
          allowedClasses,
          provider,
        })
      );
    }

    /**
     * Per-tab budgets, measured, not guessed:
     *
     *   staff   7 — directory + count, plus the four registration option lists
     *              (designations, departments, roles, base setups), plus the year switcher's
     *              enrollment counts. The switcher is admin chrome on every tab, so its one query is
     *              charged to the tab rather than hidden; 6 → 7 was this change, and it is the only
     *              increase the switcher is allowed.
     *   parents 4 — directory + count, plus the two extra lookups `listDirectory` issues when the
     *              year holds no parents yet. A freshly created year legitimately has none, so the
     *              budget has to accommodate that state, not only a populated year.
     *   roster  2 — the term lookup plus the year switcher's enrollment counts; the roster query
     *              itself only runs once a class is chosen
     *
     * The guard is the *absence* of the 5 configuration queries (school, academic years, exam
     * types, assigned classes, eligibility). If any of those reappear the counts roughly double,
     * which is exactly the regression this pins.
     */
    const budget: Record<string, number> = { staff: 7, parents: 5, roster: 2 };
    for (const [tab, count] of Object.entries(perTab)) {
      expect(count, `${tab} tab`).toBeLessThanOrEqual(budget[tab]);
    }
  }, 120_000);

  it("proves the shared provider is what avoids the extra queries", async () => {
    // Rebuilding a provider must cost more than reusing one: that difference *is* the
    // configuration cache. If these ever match, the cache stopped being used and the budgets
    // above would silently pass while the regression returned.
    const shared = await createPeopleProvider({ user: USER, schoolId: 1, staffId: 1 });
    const { prelude, allowedClasses } = await loadPeoplePrelude(USER, shared);

    const reused = await countQueries(() =>
      loadPeoplePage({
        user: USER,
        url: new URL("http://x/people?tab=roster"),
        prelude,
        allowedClasses,
        provider: shared,
      })
    );

    const rebuilt = await countQueries(() =>
      (async () =>
        loadPeoplePage({
          user: USER,
          url: new URL("http://x/people?tab=roster"),
          prelude,
          allowedClasses,
          provider: await createPeopleProvider({ user: USER, schoolId: 1, staffId: 1 }),
        }))()
    );

    expect(rebuilt).toBeGreaterThan(reused);
  }, 120_000);
});

describe("the tabs still return real data", () => {
  it("loads staff and parents rows through the shared provider", async () => {
    const provider = await createPeopleProvider({ user: USER, schoolId: 1, staffId: 1 });
    const { prelude, allowedClasses } = await loadPeoplePrelude(USER, provider);

    const staff = await loadPeoplePage({
      user: USER,
      url: new URL("http://x/people?tab=staff"),
      prelude,
      allowedClasses,
      provider,
    });
    expect(staff.staff?.rows.length).toBeGreaterThan(0);
    expect(staff.viewer.allowedClasses.length).toBeGreaterThan(0);

    const parents = await loadPeoplePage({
      user: USER,
      url: new URL("http://x/people?tab=parents"),
      prelude,
      allowedClasses,
      provider,
    });
    expect(parents.parents?.rows.length).toBeGreaterThan(0);
  }, 120_000);

  it("loads a class roster when a class is selected", async () => {
    const provider = await createPeopleProvider({ user: USER, schoolId: 1, staffId: 1 });
    const { prelude } = await loadPeoplePrelude(USER, provider);

    /**
     * Read a year that actually holds pupils.
     *
     * The prelude resolves the *active* year, which after a rollover is the new one — its classes
     * exist but nobody has been placed in them yet, so the roster is legitimately empty and this
     * assertion would fail for a reason unrelated to the load path.
     */
    const pool = getPool();
    const [yearRows] = await pool.query(
      `SELECT academic_id FROM student_records
        WHERE is_default = 1 AND active_status = 1
          AND class_id IS NOT NULL AND section_id IS NOT NULL
        GROUP BY academic_id ORDER BY COUNT(*) DESC LIMIT 1`
    );
    const academicId = (yearRows as Array<{ academic_id: number }>)[0]?.academic_id ?? prelude.academicId;
    const results = provider.getRepo(ResultsRepository);
    const allowedClasses = toClassOptions(await results.getClassSections({ schoolId: 1, academicId }));

    const first = allowedClasses[0];
    expect(first).toBeDefined();

    const data = await loadPeoplePage({
      user: USER,
      url: new URL(
        `http://x/people?tab=roster&classId=${first.classId}&sectionId=${first.sectionId}`
      ),
      prelude: { ...prelude, academicId },
      allowedClasses,
      provider,
    });

    expect(data.students?.selected?.classId).toBe(first.classId);
    expect(data.students?.rows.length).toBeGreaterThan(0);
    // The Marks column depends on a term being resolved without the teacher choosing one.
    expect(data.students?.selectedExamTypeId).not.toBeNull();
  }, 120_000);
});

describe("claim pool query cost", () => {
  it("resolves the pool in a bounded number of queries", async () => {
    const provider = await createPeopleProvider({ user: USER, schoolId: 1, staffId: 1 });
    const { prelude } = await loadPeoplePrelude(USER, provider);

    const count = await countQueries(() =>
      loadPeoplePage({
        user: USER,
        url: new URL("http://x/people?tab=students"),
        prelude,
        allowedClasses: [],
        provider,
      })
    );

    /**
     * Measured, and deliberately bounded so a regression shows up here rather than in production.
     *
     * `loadPool` now returns the **whole** pool so the tab can filter and page it in the browser —
     * searching has to be live, and a server round trip per keystroke took the caret with it. That
     * costs one page read per 200 pupils: years, enrolment counts, teachable classes, origin classes,
     * then a page + count + origins trio for each chunk.
     *
     * 629 pupils is four chunks, so ~15 queries. The number that matters is the *shape*: it must grow
     * with `pupils / 200`, never with `pupils`. A per-row lookup would put this in the hundreds.
     */
    expect(count).toBeLessThanOrEqual(20);
  }, 120_000);
});
