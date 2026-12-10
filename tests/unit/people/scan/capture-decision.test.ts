import { describe, expect, it } from "vitest";
import { decideCaptureOutcome } from "$lib/people/scan/capture-decision";

describe("decideCaptureOutcome", () => {
  it("follows a capture the server has not seen before, whatever the row looks like", () => {
    expect(decideCaptureOutcome({ duplicate: false, status: "committed" })).toBe("follow");
    expect(decideCaptureOutcome({ duplicate: false, status: "extracting" })).toBe("follow");
    expect(decideCaptureOutcome({ duplicate: false, status: null })).toBe("follow");
  });

  it("stops on a duplicate of a saved row instead of opening a review", () => {
    expect(decideCaptureOutcome({ duplicate: true, status: "committed" })).toBe("already-saved");
    expect(decideCaptureOutcome({ duplicate: true, status: "published" })).toBe("already-saved");
  });

  it("waits on a duplicate that is still being read", () => {
    expect(decideCaptureOutcome({ duplicate: true, status: "extracting" })).toBe("already-reading");
    expect(decideCaptureOutcome({ duplicate: true, status: "queued" })).toBe("already-reading");
  });

  it("opens an existing draft rather than starting a second read", () => {
    expect(decideCaptureOutcome({ duplicate: true, status: "draft" })).toBe("follow");
    expect(decideCaptureOutcome({ duplicate: true, status: "failed" })).toBe("follow");
    expect(decideCaptureOutcome({ duplicate: true, status: undefined })).toBe("follow");
  });
});
