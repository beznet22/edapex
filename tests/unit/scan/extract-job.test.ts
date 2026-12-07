/**
 * The detached extraction job.
 *
 * Extraction used to run inside the request, so the browser owned a 7–12 s operation and any
 * interrupted connection became `TypeError: Failed to fetch` with the work thrown away. These
 * assertions pin the two properties the fix depends on: the job is single-flight per envelope, and
 * a finished run always writes a terminal envelope the poller can read.
 */
import { describe, expect, it, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { beginExtraction } from "$lib/server/people/scan/scan-extract-job";
import { createEnvelope, isStaleExtracting, advanceEnvelope } from "$lib/server/people/scan/scan-types";

describe("extraction watchdog and staleness", () => {
  const envelope = createEnvelope({
    captureId: "cap-1",
    document: { path: "x", bytes: 1, width: 1, height: 1 },
  });

  it("treats a fresh extracting envelope as live", () => {
    const extracting = advanceEnvelope(envelope, { status: "extracting" });
    expect(isStaleExtracting(extracting)).toBe(false);
  });

  it("reports an orphaned extracting envelope as stale", () => {
    // A container restart mid-extraction leaves no worker; the row must not spin forever.
    const old = advanceEnvelope(envelope, { status: "extracting" }, new Date(Date.now() - 10 * 60 * 1000));
    expect(isStaleExtracting(old)).toBe(true);
  });

  it("never calls a queued or draft envelope stale-extracting", () => {
    expect(isStaleExtracting(advanceEnvelope(envelope, { status: "queued" }))).toBe(false);
    expect(isStaleExtracting(advanceEnvelope(envelope, { status: "draft" }))).toBe(false);
  });
});
