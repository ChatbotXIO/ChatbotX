import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  ffmpegHasZscale,
  normalizeVideoFile,
} from "../src/media-normalize/normalize-video"
import {
  isFastStart,
  probeVideoFile,
  runFfprobe,
  UnreadableMediaError,
} from "../src/media-normalize/probe"

// Real ffmpeg on tiny generated files; skipped where ffmpeg is not installed.
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg"
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe"
const hasTools =
  spawnSync(FFMPEG, ["-version"]).status === 0 &&
  spawnSync(FFPROBE, ["-version"]).status === 0
const hasX265 =
  hasTools &&
  spawnSync(FFMPEG, ["-hide_banner", "-encoders"])
    .stdout.toString()
    .includes("libx265")

let dir = ""
const gen = (name: string, args: string[]) => {
  execFileSync(FFMPEG, ["-loglevel", "error", "-y", ...args, join(dir, name)])
  return join(dir, name)
}
const lavfi = (spec: string) => ["-f", "lavfi", "-i", spec]
const run = (input: string) =>
  normalizeVideoFile({
    canToneMap: false,
    ffmpegPath: FFMPEG,
    ffprobePath: FFPROBE,
    input,
    timeoutMs: () => 60_000,
    workDir: dir,
  })

test("an ffmpeg that cannot list its filters is no answer (a throw), not a 'no'", async () => {
  await expect(
    ffmpegHasZscale(
      join(tmpdir(), "no-such-ffmpeg"),
      AbortSignal.timeout(5000),
    ),
  ).rejects.toThrow("ffmpeg could not list its filters")
})

test("only ffprobe exiting with its own error blames the file; a program that cannot run is retried", async () => {
  // `false` exits 1 by itself; a program that cannot start is not the file's fault.
  await expect(runFfprobe("false", "mov", "/x.mp4")).rejects.toBeInstanceOf(
    UnreadableMediaError,
  )
  await expect(
    runFfprobe("/no/such/ffprobe", "mov", "/x.mp4"),
  ).rejects.not.toBeInstanceOf(UnreadableMediaError)
})

describe.skipIf(!hasTools)("normalizeVideoFile with real ffmpeg", () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "normalize-test-"))
  })
  afterAll(() => rmSync(dir, { force: true, recursive: true }))

  test.skipIf(!hasX265)(
    "converts HEVC to h264 yuv420p with moov first",
    async () => {
      const input = gen("hevc.mp4", [
        ...lavfi("testsrc2=size=640x360:rate=30:duration=2"),
        ...lavfi("sine=duration=2"),
        "-c:v",
        "libx265",
        "-tag:v",
        "hvc1",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
      ])
      const result = await run(input)
      expect(result.action).toBe("converted")
      if (result.action !== "converted") {
        return
      }
      expect(result.probe.video).toMatchObject({
        codec: "h264",
        pixFmt: "yuv420p",
      })
      expect(result.probe.audio).toMatchObject({
        codec: "aac",
        sampleRate: 48_000,
        channels: 2,
      })
      expect(await isFastStart(result.output)).toBe(true)
    },
  )

  test("makes a variable frame rate constant", async () => {
    const input = gen("vfr.mp4", [
      ...lavfi("testsrc2=size=640x360:rate=30:duration=4"),
      "-vf",
      "select='lt(mod(n,7),4)',setpts=N/(25*TB)+sin(N)*0.01/TB",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-fps_mode",
      "vfr",
    ])
    const before = await probeVideoFile(FFPROBE, input, {
      demuxer: "mov",
      isMp4: true,
    })
    const result = await run(input)
    expect(before.video?.rFps).not.toBeCloseTo(before.video?.avgFps ?? 0, 0)
    expect(result.action).toBe("converted")
    if (result.action !== "converted") {
      return
    }
    expect(result.probe.video?.rFps).toBeCloseTo(
      result.probe.video?.avgFps ?? 0,
      1,
    )
    expect(result.probe.video?.avgFps).toBeGreaterThanOrEqual(24)
  })

  test("brings 120 fps down to 30", async () => {
    const input = gen("fps120.mp4", [
      ...lavfi("testsrc2=size=640x360:rate=120:duration=2"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
    ])
    const result = await run(input)
    expect(result.action).toBe("converted")
    if (result.action !== "converted") {
      return
    }
    expect(result.probe.video?.avgFps).toBeCloseTo(30, 0)
  })

  test("applies the rotation and fits 1920 on the long side", async () => {
    const src = gen("rot_src.mp4", [
      ...lavfi("testsrc2=size=3840x2160:rate=30:duration=1"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
    ])
    const rotated = join(dir, "rot.mp4")
    execFileSync(FFMPEG, [
      "-loglevel",
      "error",
      "-y",
      "-display_rotation",
      "90",
      "-i",
      src,
      "-c",
      "copy",
      rotated,
    ])
    const result = await run(rotated)
    expect(result.action).toBe("converted")
    if (result.action !== "converted") {
      return
    }
    expect(result.probe.video).toMatchObject({
      height: 1920,
      rotation: 0,
      width: 1080,
    })
  })

  test("a square source is cut to 1080x1080, keeping the short side within 1080", async () => {
    const input = gen("square.mp4", [
      ...lavfi("testsrc2=size=2000x2000:rate=30:duration=1"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
    ])
    const result = await run(input)
    expect(result.action).toBe("converted")
    if (result.action !== "converted") {
      return
    }
    expect(result.probe.video).toMatchObject({ height: 1080, width: 1080 })
  })

  test("never upscales: a 720p HEVC source stays 1280x720", async () => {
    const input = gen("hevc720.mp4", [
      ...lavfi("testsrc2=size=1280x720:rate=30:duration=2"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv444p",
    ])
    const result = await run(input)
    expect(result.action).toBe("converted")
    if (result.action !== "converted") {
      return
    }
    expect(result.probe.video).toMatchObject({
      height: 720,
      pixFmt: "yuv420p",
      width: 1280,
    })
  })

  test("remuxes a .mov of compliant streams without re-encoding", async () => {
    const mp4 = gen("ok.mp4", [
      ...lavfi("testsrc2=size=640x360:rate=30:duration=2"),
      ...lavfi("sine=duration=2"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "44100",
      "-ac",
      "2",
    ])
    const mov = join(dir, "clip.mov")
    execFileSync(FFMPEG, [
      "-loglevel",
      "error",
      "-y",
      "-i",
      mp4,
      "-c",
      "copy",
      "-f",
      "mov",
      mov,
    ])
    const result = await run(mov)
    expect(result.action).toBe("converted")
    if (result.action !== "converted") {
      return
    }
    expect(result.probe.video?.codec).toBe("h264")
    expect(await isFastStart(result.output)).toBe(true)
    expect(result.probe.isMp4Container).toBe(true)
  })

  test("skips a compliant fast-start mp4", async () => {
    const input = gen("fast.mp4", [
      ...lavfi("testsrc2=size=640x360:rate=30:duration=2"),
      ...lavfi("sine=duration=2"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "44100",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
    ])
    expect((await run(input)).action).toBe("skip")
  })

  test("refuses a file with no video stream", async () => {
    const input = gen("audio.m4a", [...lavfi("sine=duration=1"), "-c:a", "aac"])
    expect(await run(input)).toEqual({
      action: "refuse",
      reason: "noVideoStream",
    })
  })

  test("refuses a playlist renamed .mp4 before ffmpeg reads it", async () => {
    const secret = join(dir, "secret.txt")
    writeFileSync(secret, "top secret")
    const path = join(dir, "playlist.mp4")
    writeFileSync(
      path,
      `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile://${secret}\n#EXT-X-ENDLIST\n`,
    )
    expect(await run(path)).toEqual({ action: "refuse", reason: "unreadable" })
  })

  test("refuses a binary that is not a video container", async () => {
    const path = join(dir, "junk.mp4")
    writeFileSync(path, readFileSync(process.execPath).subarray(0, 1000))
    expect(await run(path)).toEqual({ action: "refuse", reason: "unreadable" })
  })
})
