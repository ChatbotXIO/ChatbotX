import { describe, expect, test } from "vitest"
import {
  decideImage,
  decideVideo,
  targetFps,
  targetVideoSize,
  type VideoProbe,
} from "../src/media-normalize/rules"

const good: VideoProbe = {
  audio: { channels: 2, codec: "aac", sampleRate: 48_000 },
  durationMs: 10_000,
  fastStartMp4: true,
  isMp4Container: true,
  size: 5_000_000,
  video: {
    avgFps: 30,
    codec: "h264",
    colorTransfer: "bt709",
    height: 1920,
    pixFmt: "yuv420p",
    rFps: 30,
    rotation: 0,
    width: 1080,
  },
}
const withVideo = (
  video: Partial<NonNullable<VideoProbe["video"]>>,
): VideoProbe => ({
  ...good,
  video: { ...(good.video as NonNullable<VideoProbe["video"]>), ...video },
})
const decide = (probe: VideoProbe, canToneMap = true) =>
  decideVideo(probe, { canToneMap })

describe("decideVideo", () => {
  test("skips a file that already meets every rule", () => {
    expect(decide(good)).toEqual({ action: "skip" })
  })
  test("no audio is fine", () => {
    expect(decide({ ...good, audio: null })).toEqual({ action: "skip" })
  })
  test.each([
    ["not fast start", { ...good, fastStartMp4: false }],
    ["not an mp4", { ...good, isMp4Container: false }],
  ])("remuxes when only the container is wrong (%s)", (_n, probe) => {
    expect(decide(probe)).toEqual({ action: "remux" })
  })
  test.each([
    ["hevc", withVideo({ codec: "hevc" })],
    ["10-bit", withVideo({ pixFmt: "yuv420p10le" })],
    ["yuv444", withVideo({ pixFmt: "yuv444p" })],
    ["too slow", withVideo({ avgFps: 23, rFps: 23 })],
    ["too fast", withVideo({ avgFps: 61, rFps: 61 })],
    ["variable rate", withVideo({ avgFps: 30, rFps: 60 })],
    ["wider than 1920", withVideo({ height: 1080, width: 2560 })],
    ["square over 1080", withVideo({ height: 1920, width: 1920 })],
    ["short side over 1080", withVideo({ height: 1920, width: 1440 })],
    [
      "mp3 audio",
      { ...good, audio: { channels: 2, codec: "mp3", sampleRate: 44_100 } },
    ],
    [
      "96 kHz audio",
      { ...good, audio: { channels: 2, codec: "aac", sampleRate: 96_000 } },
    ],
    [
      "5.1 audio",
      { ...good, audio: { channels: 6, codec: "aac", sampleRate: 48_000 } },
    ],
  ])("transcodes: %s", (_n, probe) => {
    expect(decide(probe)).toEqual({ action: "transcode", hdr: false })
  })
  test("rotation is applied before the size check", () => {
    // Coded 1920x1080 turned 90 degrees is 1080x1920: it fits.
    expect(
      decide(withVideo({ height: 1080, rotation: 90, width: 1920 })),
    ).toEqual({ action: "skip" })
    // Coded 1080x2400 is 2400 long whatever the rotation.
    expect(decide(withVideo({ height: 2400, width: 1080 })).action).toBe(
      "transcode",
    )
  })
  test("exactly 15 minutes is allowed", () => {
    expect(decide({ ...good, durationMs: 15 * 60_000 })).toEqual({
      action: "skip",
    })
  })
  test("HDR is tone-mapped when zscale exists, refused when it does not", () => {
    const hdr = withVideo({ colorTransfer: "smpte2084" })
    expect(decide(hdr, true)).toEqual({ action: "transcode", hdr: true })
    expect(decide(hdr, false)).toEqual({
      action: "refuse",
      reason: "hdrUnsupported",
    })
    expect(
      decide(withVideo({ colorTransfer: "arib-std-b67" }), false).action,
    ).toBe("refuse")
  })
  test("refuses no video stream, over 1 GiB and over 15 minutes", () => {
    expect(decide({ ...good, video: null })).toEqual({
      action: "refuse",
      reason: "noVideoStream",
    })
    expect(decide({ ...good, size: 1024 ** 3 + 1 })).toEqual({
      action: "refuse",
      reason: "tooLarge",
    })
    expect(decide({ ...good, durationMs: 15 * 60_000 + 1 })).toEqual({
      action: "refuse",
      reason: "tooLong",
    })
  })
})

describe("targetFps", () => {
  test.each([
    [29.97, 30],
    [24, 24],
    [15, 24],
    [25, 25],
    [60, 60],
    [120, 30],
    [0, 30],
  ])("%s fps becomes %s", (source, expected) => {
    expect(targetFps(source)).toBe(expected)
  })
})

describe("decideImage", () => {
  const jpeg = {
    hasTransparency: false,
    height: 1000,
    mimeType: "image/jpeg",
    size: 500_000,
    width: 1000,
  }
  test("skips a small jpeg and a small png", () => {
    expect(decideImage(jpeg)).toEqual({ action: "skip" })
    expect(
      decideImage({ ...jpeg, mimeType: "image/png", size: 900_000 }),
    ).toEqual({ action: "skip" })
  })
  test.each([
    ["over 4 MB", { ...jpeg, size: 4 * 1024 * 1024 + 1 }],
    ["wider than 1440", { ...jpeg, width: 2000 }],
    ["taller than 1440", { ...jpeg, height: 2000 }],
    ["webp", { ...jpeg, mimeType: "image/webp" }],
    [
      "png over 1 MB",
      { ...jpeg, mimeType: "image/png", size: 1024 * 1024 + 1 },
    ],
  ])("transcodes: %s", (_n, facts) => {
    expect(decideImage(facts)).toMatchObject({
      action: "transcode",
      keepPng: false,
    })
  })
  test("keeps PNG only for real transparency within 1 MB", () => {
    const png = { ...jpeg, hasTransparency: true, mimeType: "image/png" }
    expect(decideImage({ ...png, width: 2000, size: 900_000 })).toEqual({
      action: "transcode",
      keepPng: true,
    })
    expect(decideImage({ ...png, size: 2_000_000 })).toEqual({
      action: "transcode",
      keepPng: false,
    })
  })
})

describe("targetVideoSize", () => {
  test.each([
    [
      { height: 2000, width: 2000 },
      { height: 1080, width: 1080 },
    ],
    [
      { height: 2160, width: 3840 },
      { height: 1080, width: 1920 },
    ],
    [
      { height: 3840, width: 2160 },
      { height: 1920, width: 1080 },
    ],
    [
      { height: 1920, width: 1080 },
      { height: 1920, width: 1080 },
    ],
    [
      { height: 720, width: 1280 },
      { height: 720, width: 1280 },
    ],
    [
      { height: 721, width: 1281 },
      { height: 720, width: 1280 },
    ],
  ])("%j becomes %j", (source, expected) => {
    expect(targetVideoSize(source)).toEqual(expected)
  })
})
