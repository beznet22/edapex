/**
 * Guards against an effect subscribing to state it assigns.
 *
 * The bug this pins: the dialog's reset effect wrote `parentCandidates` and then read it a few lines
 * later to decide the preselection. In Svelte 5 that is a dependency, so the effect re-ran on its
 * own write — and because each run assigned a fresh `[]`, the reference changed every time and it
 * never settled. Opening the dialog from the admission page froze the browser.
 *
 * A real mount is not possible in this project's node test environment, so this models the reactive
 * rule instead: an effect whose dependency set intersects its write set diverges. The fix is that the
 * write set is wrapped in `untrack`, so the intersection must be empty.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const DIALOG = "src/lib/components/people/student-create-dialog.svelte";
const source = readFileSync(DIALOG, "utf8");

/** The body of the open/reset effect. */
const effectBody = (): string => {
  const start = source.indexOf("$effect(() => {");
  expect(start, "reset effect not found").toBeGreaterThan(-1);
  // Take everything up to the `untrack(` wrapper's close, plus the effect's own close.
  const end = source.indexOf("  });", source.indexOf("    });", start));
  return source.slice(start, end + 5);
};

describe("dialog reset effect", () => {
  it("wraps its body in untrack so its writes are not its own dependencies", () => {
    const body = effectBody();
    expect(body).toContain("untrack(() => {");
  });

  it("captures open and prefill before untracking, so the reset still re-runs when they change", () => {
    const body = effectBody();
    // Tracked reads must happen outside untrack, or the dialog would never reset on a second open.
    const untrackAt = body.indexOf("untrack(() => {");
    const openRead = body.indexOf("const isOpen = open");
    const seedRead = body.indexOf("const seed = prefill");
    expect(openRead).toBeGreaterThan(-1);
    expect(seedRead).toBeGreaterThan(-1);
    expect(openRead).toBeLessThan(untrackAt);
    expect(seedRead).toBeLessThan(untrackAt);
  });

  it("does not read parentCandidates outside the untracked scope", () => {
    const body = effectBody();
    const untrackAt = body.indexOf("untrack(() => {");
    const beforeUntrack = body.slice(0, untrackAt);
    expect(beforeUntrack).not.toContain("parentCandidates");
    expect(beforeUntrack).not.toContain("parentChoice");
    expect(beforeUntrack).not.toContain("lookedUpEmail");
  });

  it("uses the captured seed rather than the prop, so no tracked read sneaks back in", () => {
    const body = effectBody();
    const untrackAt = body.indexOf("untrack(() => {");
    const inside = body.slice(untrackAt);
    expect(inside).toContain("if (seed)");
    // A bare `prefill.` inside untrack would be harmless, but `if (prefill)` re-introduces the
    // dependency shape the bug came from.
    expect(inside).not.toMatch(/\bif \(prefill\)/);
  });
});
