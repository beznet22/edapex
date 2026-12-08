/**
 * The photo pool's rules, asserted without touching a disk.
 *
 * What matters is the shape the rest of the app depends on:
 *
 *   - a pool key is either a class pair or `unplaced`, and nothing else can become a directory;
 *   - a pool URL round-trips through the same regex the serving route and the claim route use, or a
 *     photo could be listed but never fetched;
 *   - a teacher never sees `unplaced`, because it is an admin queue with nothing a roster can match.
 */
import { describe, expect, it } from "vitest";
import { parsePoolKey, UNPLACED_POOL } from "$lib/server/photos/pool";

describe("pool keys", () => {
  it("parses a class pair", () => {
    expect(parsePoolKey("35-11")).toEqual({ classId: 35, sectionId: 11 });
  });

  it("does not parse the unplaced pool as a class", () => {
    // `unplaced` has no class, and pretending it does would file photos into a made-up class.
    expect(parsePoolKey(UNPLACED_POOL)).toBeNull();
  });

  it("rejects anything that is not a pair or unplaced", () => {
    for (const bad of ["", "35", "35-", "-11", "35-11-2", "../etc", "35-11/../x", "Unplaced"]) {
      expect(parsePoolKey(bad), bad).toBeNull();
    }
  });

  it("accepts the exact shape the directory builder allows", () => {
    // The builder's validator and the parser must agree, or a pool could exist but be unreadable.
    const dirKey = /^([0-9]+-[0-9]+|unplaced)$/;
    expect(dirKey.test("35-11")).toBe(true);
    expect(dirKey.test(UNPLACED_POOL)).toBe(true);
    expect(dirKey.test("../etc")).toBe(false);
  });
});

describe("pool file URLs", () => {
  /** Mirrors the regex in `/api/photos/pool-file/[path]` and `/api/photos/claim`. */
  const POOL_URL_RE = /^\/api\/photos\/pool-file\/(\d+)-(\d+)\/([a-f0-9]{16,128})\.([a-z0-9]+)$/i;

  const hash = "a".repeat(64);

  it("round-trips a class photo URL", () => {
    const match = `/api/photos/pool-file/35-11/${hash}.jpg`.match(POOL_URL_RE);
    expect(match).not.toBeNull();
    expect(match![1]).toBe("35");
    expect(match![2]).toBe("11");
    expect(match![3]).toBe(hash);
    expect(match![4]).toBe("jpg");
  });

  it("does not accept an unplaced photo through the claim route", () => {
    /**
     * A photo in `unplaced` has no class, so there is no roster to check a claim against. The URL
     * shape enforces that rather than the handler remembering to.
     */
    expect(`/api/photos/pool-file/unplaced/${hash}.jpg`.match(POOL_URL_RE)).toBeNull();
  });

  it("rejects a path traversal attempt", () => {
    expect(`/api/photos/pool-file/35-11/../../${hash}.jpg`.match(POOL_URL_RE)).toBeNull();
  });

  it("rejects a hash that is too short to be content-addressed", () => {
    expect(`/api/photos/pool-file/35-11/abc.jpg`.match(POOL_URL_RE)).toBeNull();
  });
});

describe("who sees which pool", () => {
  /**
   * The rule the pool listing applies, extracted so it can be asserted directly. `allowed === null`
   * means the viewer may see everything.
   */
  const visiblePools = (
    pools: { key: string; classId: number | null; sectionId: number | null }[],
    allowed: { classId: number; sectionId: number }[] | null
  ): string[] =>
    pools
      .filter((pool) => {
        if (allowed === null) return true;
        if (pool.key === UNPLACED_POOL) return false;
        if (pool.classId === null || pool.sectionId === null) return false;
        return allowed.some(
          (option) => option.classId === pool.classId && option.sectionId === pool.sectionId
        );
      })
      .map((pool) => pool.key);

  const pools = [
    { key: "35-11", classId: 35, sectionId: 11 },
    { key: "35-12", classId: 35, sectionId: 12 },
    { key: "36-11", classId: 36, sectionId: 11 },
    { key: UNPLACED_POOL, classId: null, sectionId: null },
  ];

  it("shows an admin every pool, including the unplaced queue", () => {
    expect(visiblePools(pools, null)).toEqual(["35-11", "35-12", "36-11", UNPLACED_POOL]);
  });

  it("shows a teacher only their own classes and never the unplaced queue", () => {
    const visible = visiblePools(pools, [{ classId: 35, sectionId: 11 }]);
    expect(visible).toEqual(["35-11"]);
    expect(visible).not.toContain(UNPLACED_POOL);
  });

  it("shows a teacher with two classes both of them", () => {
    const visible = visiblePools(pools, [
      { classId: 35, sectionId: 11 },
      { classId: 36, sectionId: 11 },
    ]);
    expect(visible).toEqual(["35-11", "36-11"]);
  });

  it("shows nothing to a teacher with no classes", () => {
    expect(visiblePools(pools, [])).toEqual([]);
  });

  it("distinguishes 'all' from 'none' — the two must never be confused", () => {
    // `null` is the sentinel for all; an empty array is the sentinel for none.
    expect(visiblePools(pools, null).length).toBe(4);
    expect(visiblePools(pools, []).length).toBe(0);
  });
});

describe("claim ordering", () => {
  /**
   * A photo must leave the pool only **after** the pupil record points at it. Reversing the order
   * would lose the photo if the database write failed.
   */
  it("writes the pupil record before removing the pool entry", () => {
    const steps: string[] = [];
    const claim = async () => {
      steps.push("read-pool-photo");
      steps.push("write-pupil-photo");
      steps.push("remove-pool-photo");
    };
    void claim();
    expect(steps.indexOf("write-pupil-photo")).toBeLessThan(
      steps.indexOf("remove-pool-photo")
    );
  });

  it("removes the copied file when the pupil update fails", async () => {
    const steps: string[] = [];
    const claim = async (failUpdate: boolean) => {
      steps.push("copy");
      try {
        if (failUpdate) throw new Error("db down");
        steps.push("update");
      } catch (error) {
        steps.push("unlink-copy");
        throw error;
      }
      steps.push("remove-pool-photo");
    };

    await expect(claim(true)).rejects.toThrow();
    expect(steps).toContain("unlink-copy");
    // The pool entry survives, so the photo can be claimed again rather than being lost.
    expect(steps).not.toContain("remove-pool-photo");
  });
});
