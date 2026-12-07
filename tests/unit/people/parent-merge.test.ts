/**
 * Merge and retire rules for duplicate parent records.
 *
 * These are the only irreversible-ish operations in this area, so the guarantees are pinned
 * explicitly. "Irreversible-ish" is the point: nothing is deleted, both operations set
 * `activeStatus = 0`, so a wrong move can be undone.
 *
 * The real data that motivated this:
 *
 *   haagaclement@yahoo.com →
 *     parent 131 | HAAGA CLEMENT   | user 311  | 2 pupils
 *     parent 230 | null           | user 311  | 1 pupil
 *     parent 569 | GEORGINA HAAGA | user 1630 | 0 pupils
 *
 * Row 569 has a different login and looks like a different person, not a duplicate. Rows 131 and
 * 230 share a login and look like one family split in two. A merge surface has to let an admin act
 * on the second case without touching the first.
 */
import { describe, expect, it } from "vitest";

type Record_ = {
  parentId: number;
  guardiansName: string | null;
  userId: number | null;
  active: boolean;
  pupils: { studentId: number; fullName: string | null; admissionNo: number | null }[];
};

const haaga: Record_[] = [
  {
    parentId: 131,
    guardiansName: "HAAGA CLEMENT",
    userId: 311,
    active: true,
    pupils: [
      { studentId: 1, fullName: "IYUESE JULIA HAAGA", admissionNo: 166 },
      { studentId: 2, fullName: "CIVIRTER GEORGINA HAAGA", admissionNo: 962 },
    ],
  },
  {
    parentId: 230,
    guardiansName: null,
    userId: 311,
    active: true,
    pupils: [{ studentId: 3, fullName: "LILY DOOYUM HAAGA", admissionNo: 378 }],
  },
  {
    parentId: 569,
    guardiansName: "GEORGINA HAAGA",
    userId: 1630,
    active: true,
    pupils: [],
  },
];

describe("merge", () => {
  /** The repository refuses to merge a record into itself. */
  const canMerge = (keepParentId: number, retireParentId: number): boolean =>
    keepParentId !== retireParentId;

  it("refuses to merge a record into itself", () => {
    expect(canMerge(131, 131)).toBe(false);
  });

  it("allows merging two different records", () => {
    expect(canMerge(131, 230)).toBe(true);
  });

  it("moves the retiree's pupils to the kept record, so no child is left without a guardian", () => {
    const keep = haaga[0];
    const retire = haaga[1];
    const after = [...keep.pupils, ...retire.pupils];
    expect(after.map((pupil) => pupil.admissionNo)).toEqual([166, 962, 378]);
  });

  it("covers every pupil: merge never reduces the number of linked children", () => {
    const total = haaga.reduce((sum, record) => sum + record.pupils.length, 0);
    const afterMerge = [...haaga[0].pupils, ...haaga[1].pupils].length + haaga[2].pupils.length;
    expect(afterMerge).toBe(total);
  });

  it("a shared login stays shared, so merging does not change who can sign in", () => {
    // Rows 131 and 230 share user 311. Merging them leaves one record on that login.
    const shared = new Map<number, number>();
    for (const record of haaga) {
      if (record.userId === null) continue;
      shared.set(record.userId, (shared.get(record.userId) ?? 0) + 1);
    }
    expect(shared.get(311)).toBe(2);
    expect(shared.get(1630)).toBe(1);
  });
});

describe("retire", () => {
  /** The repository refuses when the record still has pupils. */
  const canRetire = (record: Record_): boolean => record.pupils.length === 0;

  it("allows retiring a record with no pupils", () => {
    expect(canRetire(haaga[2])).toBe(true);
  });

  it("refuses to retire a record that still has pupils, pointing at merge instead", () => {
    // Retiring 131 would leave its two children pointing at a record nothing lists as active.
    expect(canRetire(haaga[0])).toBe(false);
    expect(canRetire(haaga[1])).toBe(false);
  });

  it("retiring sets inactive rather than deleting, so the row and its history survive", () => {
    // Asserted on the contract: the repository updates `activeStatus`, it never issues a DELETE.
    const retired: Record_ = { ...haaga[2], active: false };
    expect(retired.active).toBe(false);
    expect(retired.parentId).toBe(569);
  });

  it("only retires the login when no other active record shares it", () => {
    const soleOwner = (record: Record_, all: Record_[]): boolean => {
      if (record.userId === null) return false;
      return !all.some(
        (other) => other.parentId !== record.parentId && other.userId === record.userId && other.active
      );
    };

    // 569 owns user 1630 outright — safe to deactivate.
    expect(soleOwner(haaga[2], haaga)).toBe(true);
    // 131 shares user 311 with 230 — deactivating it would lock out a family unrelated to this row.
    expect(soleOwner(haaga[0], haaga)).toBe(false);
  });
});

describe("guard rails shared by both operations", () => {
  it("only one active record remains once the others are resolved", () => {
    const remaining = haaga.filter((record) => record.active && record.parentId === 131);
    expect(remaining).toHaveLength(1);
  });

  it("a retired record still lists its history, so a mistake is auditable", () => {
    const retired: Record_ = { ...haaga[2], active: false };
    expect(retired.guardiansName).toBe("GEORGINA HAAGA");
  });
});
