<script lang="ts">
  import { goto } from "$app/navigation";
  import { toast } from "svelte-sonner";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { Alert, AlertDescription } from "$lib/components/ui/alert";
  import { Spinner } from "$lib/components/ui/spinner";
  import ScanViewfinder from "$lib/components/people/scan/scan-viewfinder.svelte";
  import MarksReviewSheet from "$lib/components/people/scan/marks-review-sheet.svelte";
  import {
    assessCapturedPage,
    assessQuality,
    frameDelta,
    isSteady,
    sampleFrame,
    toLuma,
    STEADY_HOLD_MS,
    type QualityResult,
  } from "$lib/people/scan/capture-quality";
  import { scanLog } from "$lib/people/scan/scan-log";
  import { compressScan } from "$lib/people/scan/scan-compress";
  import { computeVideoCrop } from "$lib/people/scan/scan-crop";
  import {
    advanceFeedback,
    captureFeedback,
    primeAudioFeedback,
  } from "$lib/people/scan/capture-feedback";
  import { canUseTorch, setTorch } from "$lib/people/scan/torch";
  import { createQueuedCaptureId, enqueueCapture } from "$lib/people/scan/scan-queue";
  import { decideCaptureOutcome } from "$lib/people/scan/capture-decision";
  import type { Marksheet } from "$lib/schema/marksheet";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();

  let video = $state<HTMLVideoElement | null>(null);
  let stream = $state<MediaStream | null>(null);
  let track = $state<MediaStreamTrack | null>(null);
  let torchOn = $state(false);
  let torchAvailable = $state(false);
  let auto = $state(false);
  let quality = $state<QualityResult | null>(null);
  let capturing = $state(false);
  let countdown = $state<number | null>(null);
  let errorMessage = $state<string | null>(null);
  /**
   * The capture pipeline, one visible phase at a time. Set *before* each await, not after, so the
   * pill reflects the slow step instead of lagging behind it — the upload was previously silent
   * and the pill still showed framing advice after the shutter had fired.
   *
   * `preparing` covers crop + compress together: both are client-side and finish in under ~400 ms,
   * so showing them separately would flicker faster than it can be read.
   */
  type ScanPhase = "idle" | "preparing" | "uploading" | "extracting" | "offline";
  let phase = $state<ScanPhase>("idle");
  let guide = $state<HTMLElement | null>(null);
  /**
   * After a capture the teacher lands in the review grid for THAT student, on top of the camera.
   * Nothing advances automatically: closing the drawer returns to the viewfinder, where Prev/Next
   * is the teacher's own decision.
   */
  let reviewOpen = $state(false);
  let reviewMarksheet = $state<Marksheet | null>(null);
  let reviewWarnings = $state<string[]>([]);
  let reviewErrors = $state<string[]>([]);
  let reviewImageUrl = $state<string | null>(null);
  let reviewSaving = $state(false);
  let reviewLoading = $state(false);
  let reviewStudentId = $state<number | null>(null);
  let reviewCaptureId = $state<string | null>(null);
  let activeIndex = $state(0);

  const roster = $derived(data.roster);

  /**
   * Start on the student that was actually tapped, not the first row of the class.
   *
   * The URL carries the student id (that is what `Upload Mark` links to) and the server has already
   * resolved it into `data.student`, but the page ignored both and always opened on `roster[0]`.
   * Clicking a pupil therefore showed a different child's name, and a capture would have been filed
   * against the wrong student.
   */
  function indexOfStudent(studentId: number): number {
    const index = data.roster.findIndex((row) => row.id === studentId);
    return index >= 0 ? index : 0;
  }

  $effect(() => {
    const target = indexOfStudent(data.student.id);
    if (target !== activeIndex) activeIndex = target;
  });

  const student = $derived(roster[activeIndex] ?? data.roster[0] ?? data.student);

  /**
   * Return to the exact roster the teacher came from. Dropping `classId`/`sectionId` sent admins
   * back to "Choose a class": with more than one allowed class the loader's policy is `"single"`,
   * which cannot resolve without a requested class. The class/section come from the server load,
   * not the query string, so opening the scanner directly still returns somewhere sensible.
   */
  function backToRoster(): void {
    const params = new URLSearchParams({ tab: "students" });
    if (data.student.classId !== null) params.set("classId", String(data.student.classId));
    if (data.student.sectionId !== null) params.set("sectionId", String(data.student.sectionId));
    if (data.examTypeId !== null) params.set("exam", String(data.examTypeId));
    void goto(`/people?${params.toString()}`);
  }

  let rafId: number | null = null;
  let previousLuma: Uint8ClampedArray | null = null;
  let steadySince: number | null = null;
  let galleryInput = $state<HTMLInputElement | null>(null);

  const studentLine = $derived(
    student ? `${student.fullName} · ADM ${student.admissionNo}` : "No student"
  );

  /**
   * True when the last `getUserMedia` call was refused, so the viewfinder can offer a retry.
   *
   * Kept separate from `errorMessage` because that slot also carries capture and upload failures,
   * where "Try camera again" would be the wrong advice.
   */
  let cameraFailed = $state(false);

  async function startCamera(): Promise<void> {
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
        audio: false,
      });
      cameraFailed = false;
      stream = media;
      track = media.getVideoTracks()[0] ?? null;
      torchAvailable = canUseTorch(track);
      // The viewfinder attaches the stream once it owns the element; nothing to do here.
      startQualityLoop();
    } catch (cause) {
      cameraFailed = true;
      errorMessage =
        cause instanceof Error && cause.name === "NotAllowedError"
          ? "Camera access is blocked. Tap Try camera again and allow it, or import a photo from the gallery."
          : "The camera could not be started. Tap Try camera again, or import a photo from the gallery.";
    }
  }

  /**
   * Retry from a tap.
   *
   * iOS Safari refuses `getUserMedia` without a user gesture until permission has been granted for
   * *this origin* — so the automatic attempt on mount fails on a first visit, and the page offered no
   * way back. The tap is the mechanism, not a nicety. It also recovers after someone changes the
   * browser's site settings without reloading.
   */
  async function retryCamera(): Promise<void> {
    errorMessage = null;
    cameraFailed = false;
    await startCamera();
  }

  function stopCamera(): void {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
    stream?.getTracks().forEach((mediaTrack) => mediaTrack.stop());
    stream = null;
    track = null;
  }

  function startQualityLoop(): void {
    const tick = (): void => {
      if (!video || video.readyState < 2) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const frame = sampleFrame(video);
      if (frame) {
        quality = assessQuality(frame);
        const luma = toLuma(frame);

        if (previousLuma && isSteady(frameDelta(previousLuma, luma))) {
          steadySince ??= performance.now();
          if (auto && quality.verdict === "good" && !capturing) {
            const held = performance.now() - steadySince;
            if (held >= STEADY_HOLD_MS) {
              steadySince = null;
              void capture();
            } else {
              countdown = Math.ceil((STEADY_HOLD_MS - held) / 1000);
            }
          }
        } else {
          steadySince = null;
          countdown = null;
        }
        previousLuma = luma;
      }

      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  async function toggleTorch(): Promise<void> {
    if (!track || !torchAvailable) return;
    const next = await setTorch(track, !torchOn);
    if (next === null) {
      torchAvailable = false;
      return;
    }
    torchOn = next;
  }

  /** Sends the JPEG, then asks the server to extract. Both steps are separate by design. */
  async function uploadAndExtract(file: File): Promise<void> {
    if (!student || data.examTypeId === null) return;
    const targetStudentId = student.id;

    // Offline: hold the JPEG locally and let the banner replay it. The queued capture uses a
    // pre-generated id so the replay is idempotent even if this device comes back online while the
    // same capture is somehow also sent.
    //
    // Compress *before* enqueueing: a raw 12 MP frame is 1–2 MB and would blow the 5 MB IndexedDB
    // budget after a handful of pages, whereas the 1600 px JPEG is ~220 KB.
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      phase = "preparing";
      const compressedOffline = await compressScan(file);
      await enqueueCapture({
        captureId: createQueuedCaptureId(),
        studentId: student.id,
        examTypeId: data.examTypeId,
        classId: data.student.classId ?? 0,
        sectionId: data.student.sectionId ?? 0,
        studentName: student.fullName,
        blob: compressedOffline.file,
        createdAt: Date.now(),
      });
      toast.info(`Saved ${student.fullName} offline — it will sync when you are back online`);
      phase = "offline";
      return;
    }

    phase = "preparing";
    const compressed = await compressScan(file);

    /**
     * The shutter already fired, so this is the last cheap moment to refuse a photo.
     *
     * A frame with the page pushed into a corner passes brightness and blur, then spends two model
     * calls on a picture that cannot produce a saveable draft — the teacher waits, reads nonsense and
     * re-shoots anyway. Checking the stored photo, not the preview, is what makes it reliable: the
     * preview frame is not the one uploaded.
     */
    const captured = await assessCaptured(file);
    if (!captured.ok) {
      phase = "idle";
      scanLog.warn("capture: rejected", {
        studentId: student.id,
        verdict: captured.verdict,
        sharpness: Math.round(captured.sharpness),
        coverage: Number(captured.coverage.toFixed(3)),
        centreInk: Number(captured.centreInk.toFixed(3)),
      });
      toast.error(captured.message);
      return;
    }
    const form = new FormData();
    form.set("file", compressed.file);
    form.set("studentId", String(student.id));
    form.set("examTypeId", String(data.examTypeId));
    form.set("classId", String(data.student.classId ?? 0));
    form.set("sectionId", String(data.student.sectionId ?? 0));
    form.set("source", "camera");

    phase = "uploading";
    const captureStarted = Date.now();
    scanLog.info("capture: upload start", {
      studentId: student.id,
      examTypeId: data.examTypeId,
      bytes: compressed.file.size,
      originalBytes: file.size,
      type: compressed.file.type,
      online: navigator.onLine,
    });

    let captureResponse: Response;
    try {
      captureResponse = await fetch("/api/people/marks/capture", {
        method: "POST",
        body: form,
      });
    } catch (cause) {
      /*
       * "Failed to fetch" is the browser's own message for a request that never completed: DNS,
       * a dropped connection, the server restarting mid-upload, or an aborted body. It says nothing
       * about which, so log what we do know before rethrowing something a person can act on.
       */
      scanLog.error("capture: network error", {
        studentId: student.id,
        bytes: compressed.file.size,
        online: navigator.onLine,
        elapsedMs: Date.now() - captureStarted,
        error: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
      });
      throw new Error(
        navigator.onLine
          ? "The upload could not reach the server. Check your connection and try again."
          : "You are offline. The photo was not sent."
      );
    }

    scanLog.info("capture: response", {
      status: captureResponse.status,
      elapsedMs: Date.now() - captureStarted,
    });
    if (!captureResponse.ok) {
      const body = await captureResponse.text().catch(() => "");
      scanLog.error("capture: rejected", {
        status: captureResponse.status,
        body: body.slice(0, 500),
      });
      let message = "The capture could not be saved";
      try {
        message = (JSON.parse(body) as { error?: string }).error ?? message;
      } catch {
        // Non-JSON body: the status and the logged slice are the useful part.
      }
      throw new Error(message);
    }
    const {
      captureId,
      duplicate,
      status: existingStatus,
    } = (await captureResponse.json()) as {
      captureId: string;
      duplicate?: boolean;
      status?: string;
    };

    /**
     * A duplicate is not a new read.
     *
     * The server answers `202` both for "started" and for "I already hold this capture", so the sheet
     * opened and waited on a capture that would never produce a fresh draft. Opening the review is
     * only right when the existing capture has something to review.
     */
    const outcome = decideCaptureOutcome({ duplicate: duplicate === true, status: existingStatus });
    if (outcome === "already-saved") {
      phase = "idle";
      scanLog.warn("capture: duplicate of a saved row", {
        studentId: student.id,
        captureId,
        status: existingStatus,
      });
      toast.info(
        existingStatus === "published"
          ? "That sheet is already published. Use Edit & Re-publish from the roster to change it."
          : "That sheet is already saved. Use Edit & Re-publish from the roster to change it."
      );
      return;
    }
    if (outcome === "already-reading") {
      scanLog.info("capture: duplicate still being read", { studentId: student.id, captureId });
      toast.info("That photo is still being read — waiting for it.");
      phase = "extracting";
      await openReview(student.id, captureId);
      return;
    }

    phase = "extracting";
    const extractStarted = Date.now();
    scanLog.info("extract: start", { studentId: student.id, captureId });

    let extractResponse: Response;
    try {
      extractResponse = await fetch("/api/people/marks/extract", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ studentId: student.id, examTypeId: data.examTypeId, captureId }),
      });
    } catch (cause) {
      // Starting the job is a single fast call now, so a network error here means the request
      // never reached the server at all — not that it timed out waiting for the model.
      scanLog.error("extract: network error", {
        studentId: student.id,
        captureId,
        online: navigator.onLine,
        elapsedMs: Date.now() - extractStarted,
        error: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
      });
      throw new Error(
        navigator.onLine
          ? "Extraction could not be started. Check your connection and try again."
          : "You are offline. The scan was saved but not started."
      );
    }

    const extracted = (await extractResponse.json().catch(() => ({}))) as {
      status?: string;
      failure?: { message?: string; code?: string };
    };
    scanLog.info("extract: response", {
      status: extractResponse.status,
      state: extracted.status,
      elapsedMs: Date.now() - extractStarted,
    });

    /**
     * 202 means the server took the job and is running it in the background; the sheet fills from
     * the `/draft` poll below. Any other non-OK status is a real refusal (409 already running,
     * 402 spend cap, 404 capture gone) and is reported now rather than after a long poll.
     */
    const accepted = extractResponse.status === 202 || extracted.status === "extracting";
    if (!accepted && (!extractResponse.ok || extracted.status === "failed")) {
      scanLog.error("extract: refused", {
        status: extractResponse.status,
        failure: extracted.failure,
      });
      throw new Error(extracted.failure?.message ?? "Extraction could not be started");
    }

    // No "ready" phase: the review sheet covers the camera within a frame, so a success state
    // would never be legible. Reset only once the sheet is up.
    phase = "idle";
    // The capture id is how the poll tells *our* envelope from the one already on the row.
    await openReview(targetStudentId, captureId);
  }

  /**
   * Slides the review grid in over the camera for one student.
   *
   * Opens immediately with a skeleton — extraction is still running in most cases, and a blank
   * sheet would look broken. Polls until the draft lands, then fills the grid. The camera stays
   * mounted underneath, so closing returns to a live viewfinder rather than a cold start.
   */
  /**
   * The block the teacher copies when a scan goes wrong.
   *
   * Everything needed to identify the run without asking a follow-up question: who, which paper,
   * which capture, what the server said, and when. The capture id is what ties it to a server log.
   */
  const reviewDiagnostic = $derived(
    [
      "Scan problem report",
      `Student: ${data.student.fullName ?? "unknown"} (ADM ${data.student.admissionNo ?? "?"}, id ${data.student.id})`,
      `Exam type: ${data.examTypeId ?? "?"} · Class: ${data.student.classId ?? "?"}/${data.student.sectionId ?? "?"}`,
      `Status: ${reviewLoading ? "loading" : reviewErrors.length > 0 ? "failed" : "no draft"}`,
      `Capture: ${reviewCaptureId ?? "none"}`,
      `When: ${new Date().toISOString()}`,
      `Page: ${typeof location === "undefined" ? "" : location.href}`,
      reviewErrors.length > 0 ? `Errors: ${reviewErrors.join(" | ")}` : "Errors: none",
      reviewWarnings.length > 0 ? `Warnings: ${reviewWarnings.join(" | ")}` : "Warnings: none",
      `Device: ${typeof navigator === "undefined" ? "" : navigator.userAgent}`,
    ].join("\n")
  );

  /** Runs the capture gate over the photo that will actually be uploaded. */
  async function assessCaptured(file: Blob) {
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return assessCapturedPage(null);
      context.drawImage(bitmap, 0, 0);
      return assessCapturedPage(sampleFrame(canvas));
    } finally {
      bitmap.close();
    }
  }

  async function openReview(studentId: number, expectedCaptureId?: string): Promise<void> {
    if (data.examTypeId === null) return;
    reviewStudentId = studentId;
    reviewMarksheet = null;
    reviewWarnings = [];
    reviewErrors = [];
    reviewImageUrl = null;
    reviewLoading = true;
    reviewOpen = true;
    reviewCaptureId = expectedCaptureId ?? null;

    /**
     * Outlast the server's 90 s watchdog, so the sheet never gives up on a run that is still
     * alive. The old 45 s was tuned for an in-request extraction; with the work detached the
     * client is the one doing the waiting.
     */
    const deadline = Date.now() + 100_000;
    const pollStarted = Date.now();
    let attempt = 0;

    while (Date.now() < deadline) {
      attempt += 1;
      const payload = await fetchDraft(studentId);
      scanLog.info("extract: poll", {
        studentId,
        attempt,
        state: payload?.status ?? "unreachable",
        elapsedMs: Date.now() - pollStarted,
      });
      if (payload === null) {
        scanLog.warn("extract: poll failed — /draft did not answer", {
          studentId,
          attempt,
          elapsedMs: Date.now() - pollStarted,
        });
        break;
      }

      /**
       * Ignore an envelope that is not ours.
       *
       * A re-scan is a new capture, so until the server replaces the row the envelope still holds the
       * *previous* result — and if that result was `committed`, the loop used to give up on it
       * immediately, showing "already saved" for a capture that was still being written. Comparing
       * capture ids is the only way to tell "the old row" from "our new one"; without one (opened
       * from the roster) every envelope is ours by definition. An envelope with no id at all is the
       * legacy committed fallback, which is never ours — the server stopped pretending otherwise.
       */
      const ours = expectedCaptureId === undefined || payload.captureId === expectedCaptureId;
      if (!ours) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }

      /**
       * A `draft` is terminal whether or not it carries a marksheet.
       *
       * `marksheet` is null when composition rejected the extraction — an unmatched subject, a
       * column that belongs to another class's scheme. That is a finished, reviewable state: the
       * teacher needs to see the errors and fix the rows. Waiting for a non-null marksheet spun
       * here for the full 100 s and then reported a timeout for a draft that had been ready the
       * whole time.
       */
      if (payload.status === "draft") {
        reviewMarksheet = payload.marksheet ?? null;
        reviewWarnings = payload.warnings ?? [];
        reviewErrors = payload.errors ?? [];
        reviewImageUrl = payload.imageUrl ?? null;
        reviewLoading = false;
        return;
      }

      /**
       * A row that is already saved is terminal too — it will never become a draft.
       *
       * `/draft` answers with the envelope's own status, and `committed` means the marks were
       * verified earlier. Polling it spun for the full 100 s and then reported a timeout, which is
       * both wrong and expensive: the teacher re-scanned, the capture was refused as a duplicate of
       * the same committed row, and the sheet waited on a draft that was never coming.
       */
      if (
        payload.status === "committed" ||
        payload.status === "published" ||
        payload.status === "not_uploaded"
      ) {
        scanLog.warn("extract: poll hit a terminal status", {
          studentId,
          attempt,
          status: payload.status,
          elapsedMs: Date.now() - pollStarted,
        });
        reviewMarksheet = null;
        reviewErrors =
          payload.status === "published"
            ? [
                "This student's result has already been published. Use Edit & Re-publish from the roster to change it.",
              ]
            : [
                "This student's marks are already saved. Open them from the roster, or use Edit & Re-publish.",
              ];
        reviewLoading = false;
        return;
      }

      // `failed` is terminal — stop polling and show the reason.
      if (payload.status === "failed") {
        scanLog.error("extract: failed", {
          studentId,
          attempt,
          elapsedMs: Date.now() - pollStarted,
          failure: payload.failure,
        });
        reviewErrors = [
          payload.failure?.message ?? "Extraction failed. Re-scan or retry this student.",
        ];
        reviewLoading = false;
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, 1200));
    }

    scanLog.warn("extract: poll timed out", {
      studentId,
      attempts: attempt,
      elapsedMs: Date.now() - pollStarted,
    });
    reviewErrors = ["Extraction is taking longer than expected. You can review it from the roster."];
    reviewLoading = false;
  }

  async function fetchDraft(studentId: number): Promise<{
    status?: string;
    marksheet?: Marksheet | null;
    warnings?: string[];
    errors?: string[];
    imageUrl?: string | null;
    failure?: { message?: string };
    /** Which capture this envelope describes — the poll compares it with the one it just made. */
    captureId?: string;
  } | null> {
    if (data.examTypeId === null) return null;
    try {
      const response = await fetch(
        `/api/people/marks/draft?student=${studentId}&exam=${data.examTypeId}`,
        { headers: { accept: "application/json" } }
      );
      if (!response.ok) return null;
      return (await response.json()) as {
        status?: string;
        marksheet?: Marksheet | null;
        warnings?: string[];
        errors?: string[];
        imageUrl?: string | null;
        failure?: { message?: string };
        captureId?: string;
      };
    } catch {
      return null;
    }
  }

  /** Next student with nothing saved yet, wrapping past the end. -1 when the class is done. */
  function nextUngradedIndex(from: number): number {
    for (let offset = 1; offset <= roster.length; offset += 1) {
      const index = (from + offset) % roster.length;
      const row = roster[index];
      if (row && (row.status === "not_uploaded" || row.status === "failed" || row.status === "draft")) {
        return index;
      }
    }
    return -1;
  }

  async function saveReview(marksheet: Marksheet): Promise<void> {
    if (reviewStudentId === null || data.examTypeId === null) return;
    reviewSaving = true;
    try {
      const response = await fetch("/api/people/marks/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          studentId: reviewStudentId,
          examTypeId: data.examTypeId,
          marksheet,
        }),
      });
      if (!response.ok) {
        const failure = (await response.json().catch(() => ({}))) as { error?: string };
        reviewErrors = [failure.error ?? "Could not save these marks"];
        return;
      }
      const savedName = reviewMarksheet?.student.fullName ?? "marks";
      toast.success(`Saved ${savedName}`);
      reviewOpen = false;

      // Verified → move to the next student who still needs marks.
      const next = nextUngradedIndex(activeIndex);
      if (next >= 0) activeIndex = next;
      else toast.info("Every student in this class has been scanned");
    } finally {
      reviewSaving = false;
    }
  }

  /**
   * Measures the on-screen A4 guide and converts it to video pixels. Returns `null` when either
   * element is missing or the numbers are unusable, which makes `capture` fall back to the full
   * frame.
   */
  function measureGuideCrop(
    target: HTMLVideoElement,
    guideEl: HTMLElement | null
  ): { sx: number; sy: number; sw: number; sh: number } | null {
    if (!guideEl) return null;
    const videoRect = target.getBoundingClientRect();
    const guideRect = guideEl.getBoundingClientRect();

    return computeVideoCrop({
      guide: {
        left: guideRect.left - videoRect.left,
        top: guideRect.top - videoRect.top,
        width: guideRect.width,
        height: guideRect.height,
      },
      containerWidth: videoRect.width,
      containerHeight: videoRect.height,
      videoWidth: target.videoWidth,
      videoHeight: target.videoHeight,
    });
  }

  async function capture(): Promise<void> {
    if (!video || capturing) return;
    primeAudioFeedback();
    capturing = true;
    errorMessage = null;
    countdown = null;
    phase = "idle";

    try {
      /**
       * Capture the guide rect, not the whole frame.
       *
       * Measured gain on the paper itself is ~1.2x linear (1.4x area) for a 1080p-class track and
       * up to 1.9x linear (3.7x area) for a 12 MP one — the crop only helps where the frame has
       * more pixels than the 1600 px cap, since compression is downscale-only.
       *
       * The larger win is what is *removed*: in a portrait container `object-cover` clips most of
       * a landscape track, and the paper occupies a fraction of what remains. Cropping sends 15%
       * of the pixels at 1080p, so the model sees the page and little else.
       *
       * Falls back to the full frame when the guide cannot be measured, so a layout failure
       * degrades to the previous behaviour rather than capturing nothing.
       */
      const crop = measureGuideCrop(video, guide);
      const width = crop?.sw ?? video.videoWidth;
      const height = crop?.sh ?? video.videoHeight;

      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("The camera frame could not be read");
      if (crop) context.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
      else context.drawImage(video, 0, 0);
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
      const file = new File([blob], "scan.jpg", { type: "image/jpeg" });

      captureFeedback();
      await uploadAndExtract(file);
      // No auto-advance. The review drawer is open in front of the camera; the teacher closes it
      // when they are done, then moves on with Prev/Next or the next row.
      advanceFeedback();
    } catch (cause) {
      errorMessage = cause instanceof Error ? cause.message : "Capture failed";
    } finally {
      capturing = false;
      phase = "idle";
    }
  }

  async function onGallery(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    capturing = true;
    errorMessage = null;
    phase = "idle";
    try {
      await uploadAndExtract(file);
    } catch (cause) {
      errorMessage = cause instanceof Error ? cause.message : "Upload failed";
    } finally {
      capturing = false;
      phase = "idle";
    }
  }

  $effect(() => {
    void startCamera();
    return () => stopCamera();
  });
</script>

<svelte:head>
  <title>Scan marks · {studentLine}</title>
</svelte:head>

<ScanViewfinder
  bind:guide
  bind:video
  {stream}
  {torchOn}
  {torchAvailable}
  {auto}
  {capturing}
  {countdown}
  quality={quality?.verdict ?? "unknown"}
  hint={quality?.message ?? ""}
  errorMessage={errorMessage ?? ""}
  {cameraFailed}
  onretrycamera={() => void retryCamera()}
  {phase}
  {studentLine}
  hasPrev={activeIndex > 0}
  hasNext={activeIndex < roster.length - 1}
  onclose={backToRoster}
  onshutter={() => void capture()}
  ongallery={() => galleryInput?.click()}
  ontoggleTorch={() => void toggleTorch()}
  onToggleAuto={() => {
    primeAudioFeedback();
    auto = !auto;
  }}
  onPrev={() => {
    if (activeIndex > 0) activeIndex -= 1;
  }}
  onNext={() => {
    if (activeIndex < roster.length - 1) activeIndex += 1;
  }}
/>

<Input
  bind:ref={galleryInput}
  type="file"
  accept="image/*"
  class="sr-only"
  aria-hidden="true"
  tabindex={-1}
  onchange={(event) => void onGallery(event)}
/>

<MarksReviewSheet
  bind:open={reviewOpen}
  marksheet={reviewMarksheet}
  loading={reviewLoading}
  status={reviewLoading ? "extracting" : "draft"}
  imageUrl={reviewImageUrl}
  warnings={reviewWarnings}
  errors={reviewErrors}
  diagnostic={reviewDiagnostic}
  busy={reviewSaving}
  onsave={(marksheet) => void saveReview(marksheet)}
  onrescan={() => {
    reviewOpen = false;
    void capture();
  }}
  onclose={() => {
    // Draft is kept server-side; the teacher is simply back on the camera.
    reviewMarksheet = null;
    reviewErrors = [];
    reviewWarnings = [];
  }}
/>


