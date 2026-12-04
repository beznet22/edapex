import { describe, expect, it } from "vitest";
import { computeVideoCrop } from "$lib/people/scan/scan-crop";

/**
 * The guide is a CSS rect drawn over a `object-cover` video, so the on-screen rect has to be
 * un-scaled and un-offset before it can be used as a `drawImage` source rect. These tests pin the
 * arithmetic, because a wrong crop silently sends the model the wrong region of the page.
 */
describe("computeVideoCrop — object-cover mapping", () => {
  it("returns the guide 1:1 when the video exactly fills the container", () => {
    const crop = computeVideoCrop({
      guide: { left: 100, top: 200, width: 400, height: 566 },
      margin: 0,
      containerWidth: 800,
      containerHeight: 1000,
      videoWidth: 800,
      videoHeight: 1000,
    });

    expect(crop).toEqual({ sx: 100, sy: 200, sw: 400, sh: 566 });
  });

  it("accounts for horizontal overflow when the video is wider than the container", () => {
    // A 4:3 frame in a portrait container: the video is scaled to fill height, so the sides are
    // clipped. A guide flush with the container's left edge maps to a positive sx, not 0.
    const crop = computeVideoCrop({
      guide: { left: 0, top: 0, width: 400, height: 1000 },
      margin: 0,
      containerWidth: 400,
      containerHeight: 1000,
      videoWidth: 1600,
      videoHeight: 1000,
    });

    // scale = max(400/1600, 1000/1000) = 1; displayed 1600 wide, offset -600.
    expect(crop).toEqual({ sx: 600, sy: 0, sw: 400, sh: 1000 });
  });

  it("accounts for vertical overflow in a landscape container", () => {
    const crop = computeVideoCrop({
      guide: { left: 0, top: 0, width: 800, height: 300 },
      margin: 0,
      containerWidth: 800,
      containerHeight: 300,
      videoWidth: 800,
      videoHeight: 1200,
    });

    // scale = max(800/800, 300/1200) = 1; displayed 1200 tall, offset -450.
    expect(crop).toEqual({ sx: 0, sy: 450, sw: 800, sh: 300 });
  });

  it("scales down a high-resolution frame", () => {
    // 4K frame shown in a 400x600 container: scale 0.5 -> everything halves.
    const crop = computeVideoCrop({
      guide: { left: 100, top: 200, width: 200, height: 300 },
      margin: 0,
      containerWidth: 400,
      containerHeight: 600,
      videoWidth: 800,
      videoHeight: 1200,
    });

    expect(crop).toEqual({ sx: 200, sy: 400, sw: 400, sh: 600 });
  });

  it("clamps a guide that extends past the frame", () => {
    const crop = computeVideoCrop({
      guide: { left: -50, top: -50, width: 900, height: 1100 },
      containerWidth: 800,
      containerHeight: 1000,
      videoWidth: 800,
      videoHeight: 1000,
    });

    expect(crop).toEqual({ sx: 0, sy: 0, sw: 800, sh: 1000 });
  });

  it("expands by the default 8% margin so a slightly-too-close paper is not amputated", () => {
    const crop = computeVideoCrop({
      guide: { left: 100, top: 100, width: 400, height: 400 },
      containerWidth: 800,
      containerHeight: 800,
      videoWidth: 800,
      videoHeight: 800,
    });

    // 8% of 400 = 32 px on each side.
    expect(crop).toEqual({ sx: 68, sy: 68, sw: 464, sh: 464 });
  });

  it("honours an explicit margin", () => {
    const crop = computeVideoCrop({
      guide: { left: 100, top: 100, width: 400, height: 400 },
      margin: 0.25,
      containerWidth: 800,
      containerHeight: 800,
      videoWidth: 800,
      videoHeight: 800,
    });

    expect(crop).toEqual({ sx: 0, sy: 0, sw: 600, sh: 600 });
  });

  it("falls back to the full frame when the guide is degenerate", () => {
    for (const guide of [
      { left: 0, top: 0, width: 0, height: 0 },
      { left: 0, top: 0, width: -10, height: 100 },
      { left: Number.NaN, top: 0, width: 100, height: 100 },
    ]) {
      expect(
        computeVideoCrop({
          guide,
          containerWidth: 800,
          containerHeight: 1000,
          videoWidth: 800,
          videoHeight: 1000,
        })
      ).toBeNull();
    }
  });

  it("falls back to the full frame before the video has dimensions", () => {
    // `videoWidth` is 0 until metadata loads; cropping then would produce an empty image.
    expect(
      computeVideoCrop({
        guide: { left: 0, top: 0, width: 100, height: 100 },
        containerWidth: 800,
        containerHeight: 1000,
        videoWidth: 0,
        videoHeight: 0,
      })
    ).toBeNull();
  });

  it("rejects a crop that is a sliver of the frame", () => {
    // More likely a layout bug than a real target; capturing it would send an unreadable strip.
    expect(
      computeVideoCrop({
        guide: { left: 0, top: 0, width: 4, height: 4 },
        containerWidth: 800,
        containerHeight: 1000,
        videoWidth: 800,
        videoHeight: 1000,
      })
    ).toBeNull();
  });

  it("keeps a real A4 guide, which fills most of the frame", () => {
    // The shape actually rendered: 52vh tall, A4 ratio, centred in a phone viewport.
    const guideHeight = 0.52 * 667;
    const guideWidth = guideHeight / 1.414;
    const crop = computeVideoCrop({
      guide: {
        left: (375 - guideWidth) / 2,
        top: 120,
        width: guideWidth,
        height: guideHeight,
      },
      containerWidth: 375,
      containerHeight: 667,
      videoWidth: 1080,
      videoHeight: 1920,
    });

    expect(crop).not.toBeNull();
    expect(crop!.sw).toBeGreaterThan(0);
    expect(crop!.sh).toBeGreaterThan(0);
    // The crop must be inside the frame bounds.
    expect(crop!.sx + crop!.sw).toBeLessThanOrEqual(1080);
    expect(crop!.sy + crop!.sh).toBeLessThanOrEqual(1920);
  });
});
