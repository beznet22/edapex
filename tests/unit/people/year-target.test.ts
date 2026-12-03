import { describe, expect, it } from "vitest";
import {
  expectedTargetTitle,
  pickSourceYear,
  resolveTargetYear,
  startYearOf,
  type YearOption,
} from "$lib/promotions/year-target";

const year = (
  id: number,
  title: string,
  opts: { hasStructure?: boolean; isActive?: boolean } = {}
): YearOption => ({
  id,
  title,
  hasStructure: opts.hasStructure ?? true,
  isActive: opts.isActive ?? false,
});

/**
 * These pin down a model that was wrong twice.
 *
 * 1. Target must be the **active** year, not "source + 1" — activating `2026/2027` made the page
 *    demand `2027/2028`.
 * 2. Source must be found by **title year**, never by row id, or a backfilled row wins.
 */
describe("startYearOf", () => {
  it("reads the starting year from the school's title forms", () => {
    expect(startYearOf("2025/2026")).toBe(2025);
    expect(startYearOf("2026-2027")).toBe(2026);
    expect(startYearOf("2026 / 2027")).toBe(2026);
    expect(startYearOf("2026")).toBe(2026);
  });

  it("returns null when there is no year to read", () => {
    expect(startYearOf("")).toBeNull();
    expect(startYearOf(null)).toBeNull();
    expect(startYearOf("Academic Year")).toBeNull();
    expect(startYearOf("12/13")).toBeNull();
  });
});

describe("resolveTargetYear", () => {
  it("returns the active year", () => {
    const result = resolveTargetYear([
      year(1, "2024/2025"),
      year(4, "2025/2026"),
      year(68, "2026/2027", { isActive: true }),
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.year.title).toBe("2026/2027");
    expect(result.year.id).toBe(68);
  });

  it("never advances past the active year — the regression this exists for", () => {
    // 2026/2027 active must NOT produce 2027/2028.
    const result = resolveTargetYear([year(68, "2026/2027", { isActive: true })]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.year.title).toBe("2026/2027");
  });

  it("refuses when nothing is active", () => {
    const result = resolveTargetYear([year(1, "2024/2025"), year(4, "2025/2026")]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("no-active");
  });

  it("refuses when two years are active", () => {
    const result = resolveTargetYear([
      year(1, "2024/2025", { isActive: true }),
      year(4, "2025/2026", { isActive: true }),
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("multiple-active");
  });

  it("refuses an active year with no classes", () => {
    const result = resolveTargetYear([year(2, "2023/2024", { isActive: true, hasStructure: false })]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("no-structure");
  });
});

describe("pickSourceYear", () => {
  it("picks the nearest earlier year that holds pupils", () => {
    const target = year(68, "2026/2027", { isActive: true });
    const years = [year(1, "2024/2025"), year(4, "2025/2026"), target];
    const enrollment = new Map([
      [1, 231],
      [4, 663],
      [68, 0],
    ]);

    const source = pickSourceYear(target, years, enrollment);
    expect(source?.title).toBe("2025/2026");
  });

  it("ignores the target even when it holds pupils", () => {
    // Mid-rollover: some learners have already moved into the target.
    const target = year(68, "2026/2027", { isActive: true });
    const years = [year(4, "2025/2026"), target];
    const enrollment = new Map([
      [4, 100],
      [68, 25],
    ]);

    expect(pickSourceYear(target, years, enrollment)?.title).toBe("2025/2026");
  });

  it("never picks a LATER year than the target", () => {
    // A backfilled future year has pupils but must not be read as the source.
    const target = year(4, "2025/2026", { isActive: true });
    const years = [year(1, "2024/2025"), target, year(99, "2027/2028")];
    const enrollment = new Map([
      [1, 200],
      [4, 0],
      [99, 50],
    ]);

    expect(pickSourceYear(target, years, enrollment)?.title).toBe("2024/2025");
  });

  it("does not choose by row id — a backfilled older row cannot win", () => {
    /**
     * The original bug: `2023/2024` carried the highest id and was selected as the target.
     * Here it is an *earlier* year than the target, so it may legitimately be the source when it
     * holds pupils — but it must never outrank a nearer year.
     */
    const target = year(68, "2026/2027", { isActive: true });
    const years = [year(99, "2023/2024"), year(4, "2025/2026"), target];
    const enrollment = new Map([
      [99, 10],
      [4, 663],
    ]);

    expect(pickSourceYear(target, years, enrollment)?.title).toBe("2025/2026");
  });

  it("falls back to the nearest earlier year when nobody is enrolled anywhere", () => {
    const target = year(68, "2026/2027", { isActive: true });
    const years = [year(1, "2024/2025"), year(4, "2025/2026"), target];

    expect(pickSourceYear(target, years, new Map())?.title).toBe("2025/2026");
  });

  it("returns null when the target is the first year", () => {
    const target = year(1, "2025/2026", { isActive: true });
    expect(pickSourceYear(target, [target], new Map())).toBeNull();
  });
});

describe("expectedTargetTitle", () => {
  it("names the year after the source, for the create-it-first message", () => {
    expect(expectedTargetTitle("2025/2026")).toBe("2026/2027");
  });
});
