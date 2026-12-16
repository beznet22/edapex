import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import {
  canRecapture,
  canReExtract,
  isVerified,
} from "$lib/server/people/scan/scan-status";
import { SCAN_STATUSES } from "$lib/server/people/scan/scan-types";

/**
 * Regression tests for defects found in the 2026-11-25 review pass. Each one shipped and was only
 * caught by reading the code, so they are pinned here.
 */

describe("regression: extract must never overwrite a verified marksheet", () => {
  // Found: `extract` had no status guard, so calling it on a `committed` row replaced the
  // teacher's verified marksheet with an unreviewed `draft`.
  it("refuses to re-extract after a teacher has committed", () => {
    expect(canReExtract("committed")).toBe(false);
  });

  it("refuses to re-extract after publish", () => {
    expect(canReExtract("published")).toBe(false);
  });

  it("still allows re-extract while the row is not verified", () => {
    expect(canReExtract("queued")).toBe(true);
    expect(canReExtract("extracting")).toBe(true);
    expect(canReExtract("draft")).toBe(true);
    expect(canReExtract("failed")).toBe(true);
  });

  it("covers every status exactly once", () => {
    const verified = SCAN_STATUSES.filter((status) => !canReExtract(status));
    expect(verified).toEqual(["committed", "published"]);
  });
});

describe("regression: capture must not reset a verified row to queued", () => {
  // Found: `capture` replaced `metadata` unconditionally, dropping a committed marksheet back to
  // `queued` and discarding the teacher's edits.
  it("allows a new capture on a committed row", () => {
    /**
     * `committed` is the teacher's own verified draft, unpublished — no parent has seen it. The row
     * actions have always offered `Re-scan` for it (the badge reads "Uploaded"), so refusing here
     * left a badly-read sheet with no way to redo it.
     */
    expect(canRecapture("committed")).toBe(true);
  });

  it("refuses a new capture on a published row", () => {
    expect(canRecapture("published")).toBe(false);
  });

  it("allows the first capture when there is no row yet", () => {
    expect(canRecapture(null)).toBe(true);
    expect(canRecapture("not_uploaded")).toBe(true);
  });

  it("allows Re-scan over a draft, a failure, or a stale capture", () => {
    expect(canRecapture("draft")).toBe(true);
    expect(canRecapture("failed")).toBe(true);
    expect(canRecapture("queued")).toBe(true);
    expect(canRecapture("extracting")).toBe(true);
  });
});

describe("regression: batch publish must not pad with the first student's class", () => {
  // Found: `publishScans` built a single publisher from `loadScanFacts(eligible[0])` and reused it
  // for the whole batch. The publisher reads `tenant.classId`/`sectionId` when padding a
  // marksheet, so every row after the first would be padded with the wrong class's subjects.
  it("groups eligible students by class/section instead of using eligible[0]", async () => {
    const source = await readFile("src/lib/server/people/scan/scan-publish.ts", "utf8");

    expect(source).toContain("byClass");
    expect(source).toContain("facts.classId");
    expect(source).toMatch(/group\.classId/);
    // The old shape must be gone: one facts load feeding one tenant for the whole batch.
    expect(source).not.toMatch(/loadScanFacts\(\{\s*studentId: eligible\[0\]/);
  });

  it("builds one publisher per class inside the loop", async () => {
    const source = await readFile("src/lib/server/people/scan/scan-publish.ts", "utf8");
    const loopAt = source.indexOf("for (const group of byClass.values())");
    const createAt = source.indexOf("createAssessmentPublisherServiceForRequest", loopAt);

    expect(loopAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(loopAt);
  });

  it("still refuses to publish a draft, but allows re-publishing a published row", async () => {
    const source = await readFile("src/lib/server/people/scan/scan-publish.ts", "utf8");
    expect(source).toContain('new Set(["committed", "published"])');
    expect(source).not.toContain('envelope.status === "published"');
  });
});

describe("regression: offline queue stores the compressed frame", () => {
  // Found: the queue stored the raw capture (~1–2 MB) rather than the 1600 px JPEG (~220 KB),
  // which would exhaust the IndexedDB budget after a handful of pages.
  it("compresses before enqueueing", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    const offlineAt = source.indexOf("!navigator.onLine");
    const compressAt = source.indexOf("compressScan(file)", offlineAt);
    const enqueueAt = source.indexOf("enqueueCapture", offlineAt);

    expect(offlineAt).toBeGreaterThan(-1);
    expect(compressAt).toBeGreaterThan(offlineAt);
    expect(enqueueAt).toBeGreaterThan(compressAt);
    expect(source).toContain("blob: compressedOffline.file");
  });
});

describe("regression: the viewfinder hands its video element to the parent", () => {
  // Found: the child bound `<video>` to a private prop and never returned it, so the parent's
  // `video` stayed null and the camera never attached. Pinned because a unit test cannot mount
  // a camera, and this was invisible until it ran on a device.
  it("binds the element to the bindable prop, not a private copy", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/scan-viewfinder.svelte",
      "utf8"
    );

    expect(source).toContain("$bindable");
    expect(source).toContain("bind:this={video}");
    expect(source).not.toContain("bind:this={videoEl}");
  });

  it("attaches the stream itself once it owns the element", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/scan-viewfinder.svelte",
      "utf8"
    );
    expect(source).toContain("srcObject = stream");
  });

  it("is bound by the scanner page", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    expect(source).toContain("bind:video");
    expect(source).toContain("{stream}");
  });
});

describe("isVerified", () => {
  it("names exactly the two human-decided states", () => {
    expect(isVerified("committed")).toBe(true);
    expect(isVerified("published")).toBe(true);
    for (const status of ["queued", "extracting", "draft", "failed", "not_uploaded"] as const) {
      expect(isVerified(status)).toBe(false);
    }
  });
});

describe("regression: leaving the scanner keeps the selected class", () => {
  // Found on a real device: closing the camera returned to `/people?tab=students`, dropping
  // `classId`/`sectionId`. With more than one allowed class the loader's policy is `"single"`,
  // which cannot resolve without a requested class — so admins got "Choose a class" again.
  it("returns to the roster with class, section and exam preserved", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    const helper = source.slice(source.indexOf("function backToRoster"));

    expect(helper).toContain('params.set("classId"');
    expect(helper).toContain('params.set("sectionId"');
    expect(helper).toContain('params.set("exam"');
  });

  it("no longer navigates to the bare students tab", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    expect(source).not.toContain('goto("/people?tab=students")');
  });

  it("uses the server-resolved class, so a direct scan URL still returns sensibly", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    expect(source).toContain("data.student.classId");
    expect(source).toContain("data.student.sectionId");
  });
});

describe("regression: the scanner opens on the student that was tapped", () => {
  // Found on staging: clicking a pupil showed the first row of the class instead, because
  // `activeIndex` was hardcoded to 0 and the URL's student id was never consulted.
  it("seeds the active index from the clicked student, not roster[0]", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );

    expect(source).toContain("indexOfStudent");
    expect(source).toContain("data.student.id");
    // The old shape resolved the student purely from index 0.
    expect(source).not.toMatch(/const student = \$derived\(roster\[activeIndex\] \?\? data\.roster\[0\]\);/);
  });

  it("falls back to the clicked student when the roster omits them", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    expect(source).toContain("?? data.student");
  });
});

describe("regression: both roster layouts expose the same actions", () => {
  // Found from a screenshot: consolidating the menus left the desktop row with no way to open
  // the student dialog at all, and pushed the mobile overflow to the far edge of the card.
  it("passes onEdit in the desktop row and the mobile card", async () => {
    const source = await readFile("src/lib/components/people/students-tab.svelte", "utf8");

    const row = source.slice(source.indexOf("{#snippet row("), source.indexOf("{#snippet card("));
    const card = source.slice(source.indexOf("{#snippet card("));

    expect(row).toContain("onEdit=");
    expect(card).toContain("onEdit=");
  });

  it("keeps the primary action and its overflow in one cluster on mobile", async () => {
    const source = await readFile("src/lib/components/people/students-tab.svelte", "utf8");
    const card = source.slice(source.indexOf("{#snippet card("));

    // `justify-between` pushed the button and the 3-dot to opposite edges, so they read as two
    // unrelated controls rather than one action plus its menu.
    expect(card).not.toContain('class="mt-3 flex items-center justify-between gap-2"');
    expect(card).toContain('class="mt-3 flex items-center gap-2"');
  });
});

describe("View Mark — correcting an already-saved marksheet", () => {
  // Spec §4A labels the Uploaded primary action "View Mark (Edit)". Re-saving is therefore
  // allowed from `committed`, but never from `published`: a result a parent has received must go
  // through Edit & Re-publish so the PDF is re-sent.
  it("allows re-commit from committed, draft and failed", async () => {
    const { canCommitFrom } = await import("$lib/server/people/scan/scan-status");
    expect(canCommitFrom("committed")).toBe(true);
    expect(canCommitFrom("draft")).toBe(true);
    expect(canCommitFrom("failed")).toBe(true);
  });

  it("refuses re-commit from published, queued and extracting", async () => {
    const { canCommitFrom } = await import("$lib/server/people/scan/scan-status");
    for (const status of ["published", "queued", "extracting", "not_uploaded"] as const) {
      expect(canCommitFrom(status)).toBe(false);
    }
  });

  it("commits through the shared predicate rather than an inline status check", async () => {
    const source = await readFile("src/lib/server/people/scan/scan-commit.ts", "utf8");
    expect(source).toContain("canCommitFrom");
    expect(source).not.toMatch(/current\.status !== "draft" && current\.status !== "failed"/);
  });

  it("renders the review and PDF sheets on the roster page", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/+page.svelte",
      "utf8"
    );
    // Both were previously unreferenced: handleReview set state that nothing rendered.
    expect(source).toMatch(/<MarksReviewSheet/);
    expect(source).toMatch(/<PdfPreviewSheet/);
  });

  it("routes View Result to the PDF viewer, not the edit grid", async () => {
    const source = await readFile(
      "src/lib/components/people/students-tab.svelte",
      "utf8"
    );
    expect(source).toContain("onViewResult={() => onviewresult(entry)}");
    expect(source).not.toContain("onViewResult={() => onreview(entry)}");
  });
});

describe("draft route falls back to committed results", () => {
  // 647 of 648 students with marks predate this feature and have no `teacher_remarks.metadata`.
  // Reading only the envelope left `View Mark` showing "No draft marks" for almost the whole
  // school. The route now falls back to `getStudentResult`.
  it("reads the envelope first and the result stores second", async () => {
    const source = await readFile("src/routes/api/people/marks/draft/+server.ts", "utf8");

    const envelopeAt = source.indexOf("readScanEnvelope");
    const fallbackAt = source.indexOf("getStudentResult");
    expect(envelopeAt).toBeGreaterThan(-1);
    expect(fallbackAt).toBeGreaterThan(envelopeAt);
  });

  it("marks published results read-only", async () => {
    const source = await readFile("src/routes/api/people/marks/draft/+server.ts", "utf8");
    expect(source).toContain("readOnly: envelope.status === \"published\"");
  });
});

describe("review sheet refuses to open on a row with nothing to show", () => {
  it("guards not_uploaded before opening", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/+page.svelte",
      "utf8"
    );
    const review = source.slice(source.indexOf("async function handleReview"));
    const guardAt = review.indexOf('status === "not_uploaded"');
    const openAt = review.indexOf("reviewOpen = true");

    expect(guardAt).toBeGreaterThan(-1);
    expect(openAt).toBeGreaterThan(guardAt);
  });

  it("closes the sheet when the payload has no marksheet", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/+page.svelte",
      "utf8"
    );
    expect(source).toContain("if (!reviewMarkSheet)");
    expect(source).toContain("No marks found for this student");
  });
});

describe("published rows are read-only in the grid", () => {
  it("disables every editing surface", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/marks-review-sheet.svelte",
      "utf8"
    );
    expect(source).toContain("readOnly");
    expect(source).toContain("disabled={readOnly}");
    expect(source).toContain("!readOnly");
  });
});

describe("review grid shows the whole report, not just the marks table", () => {
  // Attendance and ratings are printed on the page and persisted by `upsertMarksheet`, but the
  // grid rendered neither — a teacher could confirm a sheet having never seen the figures that go
  // to the parent.
  it("renders attendance and ratings sections", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/marks-review-sheet.svelte",
      "utf8"
    );
    expect(source).toContain("days-opened");
    expect(source).toContain("days-present");
    expect(source).toContain("days-absent");
    expect(source).toContain("Character ratings");
    expect(source).toContain("updateRating");
  });

  it("keeps rating inputs on the 1-5 scale so commit validation cannot fail", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/marks-review-sheet.svelte",
      "utf8"
    );
    expect(source).toContain("parsed >= 1 && parsed <= 5");
  });
});

describe("mapRatings maps printed prose to database keys", () => {
  // It previously looked the trait name up in `AttributeRemark`, which holds the scale labels
  // ("Poor".."Excellent"), so nothing ever matched and all ratings were dropped.
  it("emits snake_case keys, not scale labels", async () => {
    const { mapRatings } = await import("$lib/server/people/scan/scan-mapper");
    const ratings = mapRatings({
      ratings: [{ attribute: "Self-control and interaction", rate: 4 }],
    } as never);
    expect(ratings).toEqual([
      { attribute: "self_control_and_interaction", rate: 4, remark: "Very Good", color: null },
    ]);
  });
});

describe("attendance is never invented", () => {
  // `upsertAttendance` writes unconditionally, so `?? 0` on a page with no attendance box would
  // wipe a figure the school already recorded.
  it("falls back to stored attendance instead of zero", async () => {
    const source = await readFile("src/lib/server/people/scan/scan-mapper.ts", "utf8");
    expect(source).toContain("facts.attendance?.daysOpened ?? 0");
    expect(source).toContain("facts.attendance?.daysPresent ?? 0");
    expect(source).toContain("facts.attendance?.daysAbsent ?? 0");
  });
});

describe("review grid follows the printed report's order", () => {
  it("puts ratings after the marks and before the remark", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/marks-review-sheet.svelte",
      "utf8"
    );
    const at = (needle: string) => source.indexOf(needle);

    expect(at('id="days-opened"')).toBeGreaterThan(-1);
    expect(at('id="days-opened"')).toBeLessThan(at("<table"));
    expect(at("<table")).toBeLessThan(at("Character ratings"));
    expect(at("Character ratings")).toBeLessThan(at('id="scan-remark"'));
  });
});

describe("people KPI cards are desktop-only", () => {
  // Aggregate counts with no per-row action: on a phone they push the first student below the
  // fold, which is exactly what "the table is lost in view" described.
  it("hides them below md", async () => {
    const source = await readFile("src/lib/components/people/people-kpis.svelte", "utf8");
    expect(source).toContain("hidden");
    expect(source).toContain("md:grid");
  });
});

describe("capture crops to the guide", () => {
  it("draws the measured crop, not the whole frame", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    expect(source).toContain("measureGuideCrop");
    expect(source).toContain("drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height)");
    // The unscaled full-frame draw survives only as the documented fallback.
    const draws = source.match(/drawImage\(video[^)]*\)/g) ?? [];
    expect(draws.some((call) => call.includes("crop.sx"))).toBe(true);
    expect(draws.filter((call) => call.trim() === "drawImage(video, 0, 0)")).toHaveLength(1);
  });

  it("falls back to the full frame when the guide cannot be measured", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    expect(source).toContain("else context.drawImage(video, 0, 0);");
  });

  it("binds the guide element so the crop uses the drawn rect", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/scan-viewfinder.svelte",
      "utf8"
    );
    expect(source).toContain("bind:this={guide}");
  });
});

describe("camera status has a single slot", () => {
  it("no longer renders a second fixed overlay over the shutter", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    // The old block was `fixed inset-x-0 bottom-0 z-[60]`, which stacked on the shutter row.
    expect(source).not.toContain("bottom-0 z-[60]");
  });

  it("lets an error win the status slot instead of being replaced by a hint", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/scan-viewfinder.svelte",
      "utf8"
    );
    const derived = source.slice(source.indexOf("const statusText"));
    expect(derived.indexOf("if (errorMessage) return errorMessage")).toBeLessThan(
      derived.indexOf("return hint")
    );
  });
});

describe("camera reports the capture pipeline as it happens", () => {
  it("sets each phase before the await it describes", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );

    // The bug: `Extracting…` was set *after* the capture request, so the slowest step (upload)
    // showed nothing and the pill kept showing framing advice past the shutter.
    const uploading = source.indexOf('phase = "uploading"');
    const captureFetch = source.indexOf('fetch("/api/people/marks/capture"');
    const extracting = source.indexOf('phase = "extracting"');
    const extractFetch = source.indexOf('fetch("/api/people/marks/extract"');

    expect(uploading).toBeGreaterThan(-1);
    expect(uploading).toBeLessThan(captureFetch);
    expect(extracting).toBeGreaterThan(-1);
    expect(extracting).toBeLessThan(extractFetch);
  });

  it("has no leftover status string state", async () => {
    const source = await readFile(
      "src/routes/(chat)/people/scan/[studentId]/+page.svelte",
      "utf8"
    );
    expect(source).not.toContain("statusLine");
  });

  it("shows the phase instead of the framing hint once busy", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/scan-viewfinder.svelte",
      "utf8"
    );
    const derived = source.slice(source.indexOf("const statusText"));
    // phaseLabel must be consulted before hint, or stale advice survives the capture.
    expect(derived.indexOf("phaseLabel")).toBeLessThan(derived.indexOf("return hint"));
  });

  it("blocks a second capture while the pipeline runs", async () => {
    const source = await readFile(
      "src/lib/components/people/scan/scan-viewfinder.svelte",
      "utf8"
    );
    expect(source).toContain("disabled={busy}");
    expect(source).toContain("const busy = $derived(phase !== \"idle\" || capturing)");
  });
});

describe("paper identity survives to review", () => {
  // The grid has a mismatch banner keyed on `paperName`, but identity is DB-only and the paper's
  // reading was discarded at extract time — so the banner could never fire for a photographed
  // page. It is now stored in the envelope as evidence, never as an identity source.
  it("persists the paper reading alongside the match verdict", async () => {
    // The draft is assembled by the background job now, not the route: the route only starts it.
    const source = await readFile("src/lib/server/people/scan/scan-extract-job.ts", "utf8");
    expect(source).toContain("paperIdentity: {");
    expect(source).toContain("level: finalCheck.identity.level");
    expect(source).toContain("similarity: finalCheck.identity.similarity");
  });

  it("returns it from the draft route", async () => {
    const source = await readFile("src/routes/api/people/marks/draft/+server.ts", "utf8");
    expect(source).toContain("paperIdentity: envelope.paperIdentity ?? null");
  });

  it("keeps envelopes written before the field existed parseable", async () => {
    const { parseEnvelope, serializeEnvelope, createEnvelope } = await import(
      "$lib/server/people/scan/scan-types"
    );
    const envelope = createEnvelope({
      captureId: "cap-1",
      document: { path: "a.jpg", bytes: 10, width: 100, height: 140 },
    });

    // An old envelope is the serialized form with the key absent.
    const legacy = { ...envelope } as Record<string, unknown>;
    delete legacy.paperIdentity;
    expect(parseEnvelope(JSON.stringify(legacy))?.paperIdentity ?? null).toBeNull();

    // And a new one round-trips.
    const withPaper = { ...envelope, paperIdentity: {
      fullName: "AMIRA KANYITOR", admissionNo: 521, className: "2B",
      level: "match" as const, similarity: 1,
    } };
    expect(parseEnvelope(serializeEnvelope(withPaper))?.paperIdentity?.fullName).toBe("AMIRA KANYITOR");
  });
});
