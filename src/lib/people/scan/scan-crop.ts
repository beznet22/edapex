/**
 * Maps the on-screen A4 guide to a region of the camera's video frame.
 *
 * The `<video>` is laid out with `object-cover`, so the intrinsic frame is scaled up until it
 * covers the element and the overflow is clipped, centred. A CSS rect drawn over the element
 * therefore does **not** correspond to the same pixel rect in the video: it has to be un-scaled
 * and un-offset first.
 *
 * Capturing only this rect is the single largest accuracy gain available, because it spends the
 * whole upload budget on the page instead of mostly on the desk, hand and laptop around it.
 * Everything here is pure so the mapping can be verified without a camera.
 */

export interface GuideRect {
  /** CSS pixels, relative to the video element's top-left corner. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface VideoCrop {
  /** Source rect in intrinsic video pixels, for `drawImage`. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface CropInput {
  guide: GuideRect;
  /**
   * Outward margin as a fraction of the guide's size, default 8%.
   *
   * The guide is a framing *aid*, not a hard mask. A teacher who photographs slightly too close
   * will have the paper overflow the box, and a tight crop would silently amputate the right-hand
   * EXAM column — far worse than sending a marginally larger image. The margin keeps that
   * forgiving while still discarding the desk around the page.
   */
  margin?: number;
  /** The video element's rendered size in CSS pixels. */
  containerWidth: number;
  containerHeight: number;
  /** `video.videoWidth` / `video.videoHeight`. */
  videoWidth: number;
  videoHeight: number;
}

/**
 * Returns the visible guide as a video-pixel rect, or `null` when the guide is unusable.
 *
 * `null` means "capture the full frame". That is the honest fallback: a degenerate guide or a
 * video that has not produced dimensions yet must not silently produce a 0×0 capture.
 */
export function computeVideoCrop(input: CropInput): VideoCrop | null {
  const { guide, containerWidth, containerHeight, videoWidth, videoHeight } = input;
  const margin = input.margin ?? 0.08;

  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }

  if (
    !Number.isFinite(guide.left) ||
    !Number.isFinite(guide.top) ||
    !Number.isFinite(guide.width) ||
    !Number.isFinite(guide.height) ||
    guide.width <= 0 ||
    guide.height <= 0
  ) {
    return null;
  }

  // `object-cover`: scale by the larger ratio so both axes are covered, then centre the overflow.
  const scale = Math.max(containerWidth / videoWidth, containerHeight / videoHeight);
  const displayedWidth = videoWidth * scale;
  const displayedHeight = videoHeight * scale;
  const offsetX = (containerWidth - displayedWidth) / 2;
  const offsetY = (containerHeight - displayedHeight) / 2;

  // CSS guide -> video pixels, expanded by the margin on every side.
  const padX = guide.width * margin;
  const padY = guide.height * margin;

  const sx = (guide.left - padX - offsetX) / scale;
  const sy = (guide.top - padY - offsetY) / scale;
  const sw = (guide.width + padX * 2) / scale;
  const sh = (guide.height + padY * 2) / scale;

  // Clamp to the frame; the guide can extend past it when the paper is framed at the edge.
  const left = Math.max(0, Math.min(sx, videoWidth));
  const top = Math.max(0, Math.min(sy, videoHeight));
  const right = Math.max(0, Math.min(sx + sw, videoWidth));
  const bottom = Math.max(0, Math.min(sy + sh, videoHeight));

  const width = right - left;
  const height = bottom - top;

  // Under ~2% of the frame the crop is more likely a layout bug than a real target; capturing it
  // would hand the model an unreadable sliver.
  if (width < videoWidth * 0.02 || height < videoHeight * 0.02) return null;

  return {
    sx: Math.round(left),
    sy: Math.round(top),
    sw: Math.round(width),
    sh: Math.round(height),
  };
}
