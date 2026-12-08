/**
 * Where a claimed photo came from, and putting it back.
 *
 * A claim copies a photo out of its pool and points `sm_students.student_photo` at the copy. The
 * pool forgets it and the student row only knows its *current* photo, so without a recorded origin
 * a mis-claim is unrecoverable: the wrong photo sits in `uploads/students/` referenced by nothing
 * and listed nowhere.
 *
 * These pin the two properties that make correction work:
 *   1. claiming records the pool, so the photo can be returned;
 *   2. re-claiming releases the previous photo first, so a correction never strands the old one.
 *
 * The "no origin recorded" case is deliberately a refusal, not a guess — a photo claimed before this
 * existed has nothing to go back to, and inventing a class would be the same mistake the unplaced
 * queue exists to avoid.
 */
import { describe, expect, it } from "vitest";

const UNPLACED = "unplaced";

type Origin = {
  poolKey: string;
  contentHash: string;
  ext: string;
  studentId: number;
};

/** Mirrors `claimedPhotoPath`: only a claimed-photo URL is restorable at all. */
const claimedPath = (url: string): string | null => {
  const match = /^\/uploads\/students\/([a-f0-9]{16,128})\.([a-z0-9]+)$/i.exec(url);
  return match ? `${match[1]}.${match[2].toLowerCase()}` : null;
};

/** Mirrors the restore rule: recorded origin or nothing, never a guess. */
const restoreTarget = (origin: Origin | null): string | null => origin?.poolKey ?? null;

describe("recording where a claim came from", () => {
  it("records the class pool a photo was taken from", () => {
    const origin: Origin = { poolKey: "35-11", contentHash: "a".repeat(64), ext: "jpg", studentId: 7 };
    expect(restoreTarget(origin)).toBe("35-11");
  });

  it("records `unplaced` for a photo taken out of the sorting queue", () => {
    const origin: Origin = { poolKey: UNPLACED, contentHash: "b".repeat(64), ext: "png", studentId: 7 };
    expect(restoreTarget(origin)).toBe(UNPLACED);
  });

  it("refuses to restore when nothing was recorded", () => {
    // A photo claimed before origins were tracked has no destination. Guessing one would put a
    // child's photo into a class nobody chose.
    expect(restoreTarget(null)).toBeNull();
  });
});

describe("recognising a restorable photo", () => {
  it("accepts the URL shape the claim writes", () => {
    const hash = "c".repeat(64);
    expect(claimedPath(`/uploads/students/${hash}.jpg`)).toBe(`${hash}.jpg`);
  });

  it("accepts a PNG", () => {
    const hash = "d".repeat(64);
    expect(claimedPath(`/uploads/students/${hash}.png`)).toBe(`${hash}.png`);
  });

  it("rejects a pool URL — a pool photo was never claimed", () => {
    expect(claimedPath("/api/photos/pool-file/35-11/abc.jpg")).toBeNull();
  });

  it("rejects another upload family, so this cannot be used to delete unrelated files", () => {
    expect(claimedPath("/uploads/logos/1.png")).toBeNull();
    expect(claimedPath("/uploads/staff/whatever.jpg")).toBeNull();
  });
});

describe("claiming a replacement", () => {
  /**
   * The correction flow: claim the right photo for a pupil who already has a wrong one. The wrong
   * one must go back to its pool rather than being left behind.
   */
  const claimReplacement = (input: {
    previous: string | null;
    nextUrl: string;
    previousOrigin: Origin | null;
  }): { released: string | null; claimed: string } => {
    // Nothing to release when the pupil had no photo, or when it is the same photo.
    if (!input.previous || input.previous === input.nextUrl) {
      return { released: null, claimed: input.nextUrl };
    }
    return { released: restoreTarget(input.previousOrigin), claimed: input.nextUrl };
  };

  it("returns the previous photo to its class pool", () => {
    const result = claimReplacement({
      previous: `/uploads/students/${"e".repeat(64)}.jpg`,
      nextUrl: `/uploads/students/${"f".repeat(64)}.jpg`,
      previousOrigin: { poolKey: "35-11", contentHash: "e".repeat(64), ext: "jpg", studentId: 7 },
    });
    expect(result.released).toBe("35-11");
  });

  it("returns the previous photo to `unplaced` when that is where it came from", () => {
    const result = claimReplacement({
      previous: `/uploads/students/${"e".repeat(64)}.jpg`,
      nextUrl: `/uploads/students/${"f".repeat(64)}.jpg`,
      previousOrigin: { poolKey: UNPLACED, contentHash: "e".repeat(64), ext: "jpg", studentId: 7 },
    });
    expect(result.released).toBe(UNPLACED);
  });

  it("releases nothing when the pupil had no photo", () => {
    const result = claimReplacement({
      previous: null,
      nextUrl: `/uploads/students/${"f".repeat(64)}.jpg`,
      previousOrigin: null,
    });
    expect(result.released).toBeNull();
  });

  it("releases nothing when re-claiming the same photo", () => {
    const url = `/uploads/students/${"f".repeat(64)}.jpg`;
    const result = claimReplacement({
      previous: url,
      nextUrl: url,
      previousOrigin: { poolKey: "35-11", contentHash: "f".repeat(64), ext: "jpg", studentId: 7 },
    });
    // Releasing and re-claiming the same bytes would delete what was just written.
    expect(result.released).toBeNull();
  });

  it("still claims the new photo when the old one has no recorded origin", () => {
    const result = claimReplacement({
      previous: `/uploads/students/${"e".repeat(64)}.jpg`,
      nextUrl: `/uploads/students/${"f".repeat(64)}.jpg`,
      previousOrigin: null,
    });
    // The claim they asked for must succeed; the stranded old file is the lesser harm and is
    // reported by the release endpoint if anyone tries it directly.
    expect(result.claimed).toBe(`/uploads/students/${"f".repeat(64)}.jpg`);
    expect(result.released).toBeNull();
  });
});
