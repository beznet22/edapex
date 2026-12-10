/**
 * What to do with a capture the server has already seen.
 *
 * The capture endpoint answers `202 Accepted` both when it starts something and when it recognises a
 * `captureId` it already holds, so the status code cannot tell the two apart. The sheet used to open
 * on either, then poll a capture that would never produce a new draft — 100 seconds of waiting for an
 * "already saved" row, on a re-scan the teacher believed they had just started.
 */
export type CaptureOutcome =
  /** A new capture: run it, then review it. */
  | "follow"
  /** The same capture as a row that is already verified. Nothing to wait for. */
  | "already-saved"
  /** The same capture, still being read. Follow it rather than asking again. */
  | "already-reading";

export function decideCaptureOutcome(input: {
  duplicate: boolean;
  status: string | null | undefined;
}): CaptureOutcome {
  if (!input.duplicate) return "follow";

  if (input.status === "committed" || input.status === "published") return "already-saved";
  if (input.status === "queued" || input.status === "extracting") return "already-reading";

  // A draft or a failure is reviewable as it stands: open the sheet on the existing capture.
  return "follow";
}
