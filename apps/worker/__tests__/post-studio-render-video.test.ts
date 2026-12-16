import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { renderVideo } from "../src/post-studio/video/render-video"

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0
/** A flat 1080x1920 PNG made by ffmpeg itself (the worker has no canvas of its own). */
const frame = (color: string, size = "1080x1920"): Buffer =>
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=${size}`,
    "-frames:v",
    "1",
    "-f",
    "image2pipe",
    "-c:v",
    "png",
    "-",
  ])
/** A stub voice-over: a sine tone of `seconds`, as an MP3. */
const voice = (seconds: number): Buffer =>
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:duration=${seconds}`,
    "-f",
    "mp3",
    "-",
  ])
const probeOf = (video: Buffer) => {
  const dir = mkdtempSync(join(tmpdir(), "probe-"))
  const file = join(dir, "v.mp4")
  writeFileSync(file, video)
  const probe = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      file,
    ]).toString(),
  )
  const stream = (type: string) =>
    probe.streams.find((s: { codec_type: string }) => s.codec_type === type)
  return {
    audio: stream("audio"),
    seconds: Number(probe.format.duration),
    video: stream("video"),
  }
}
const leftovers = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith("post-video-"))

describe.skipIf(!hasFfmpeg)("renderVideo (needs ffmpeg)", () => {
  test("3 scenes make a 1080x1920 MP4 with a video and an audio track, and leave no temp folder", async () => {
    const before = leftovers().length
    const scenes = ["red", "green", "blue"].map((color, i) => ({
      frame: frame(color),
      text: "a".repeat(30 + i),
      audio: null,
    }))

    const { video, seconds } = await renderVideo({
      scenes,
      ffmpegPath: "ffmpeg",
      signal: new AbortController().signal,
    })

    const dir = mkdtempSync(join(tmpdir(), "probe-"))
    const file = join(dir, "v.mp4")
    writeFileSync(file, video)
    const probe = JSON.parse(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        file,
      ]).toString(),
    )
    const kinds = probe.streams.map((s: { codec_type: string }) => s.codec_type)
    const video0 = probe.streams.find(
      (s: { codec_type: string }) => s.codec_type === "video",
    )
    expect(kinds).toEqual(expect.arrayContaining(["video", "audio"]))
    expect([video0.width, video0.height]).toEqual([1080, 1920])
    expect(Math.abs(Number(probe.format.duration) - seconds)).toBeLessThan(0.3)
    expect(leftovers().length).toBe(before)
  }, 60_000)

  test("a render that times out is an expected videoRenderFailed, not a raw TimeoutError, and cleans up", async () => {
    const before = leftovers().length

    await expect(
      renderVideo({
        scenes: Array.from({ length: 6 }, () => ({
          frame: frame("gray"),
          text: "a".repeat(120),
          audio: null,
        })),
        ffmpegPath: "ffmpeg",
        signal: new AbortController().signal,
        timeoutMs: 1,
      }),
    ).rejects.toMatchObject({ code: "videoRenderFailed" })
    expect(leftovers().length).toBe(before)
  }, 60_000)

  test("aborting midway stops ffmpeg and deletes the temp folder", async () => {
    const before = leftovers().length
    const controller = new AbortController()
    const running = renderVideo({
      scenes: Array.from({ length: 6 }, () => ({
        frame: frame("gray"),
        text: "a".repeat(120),
        audio: null,
      })),
      ffmpegPath: "ffmpeg",
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 150)

    await expect(running).rejects.toBeDefined()
    expect(leftovers().length).toBe(before)
    expect(existsSync(tmpdir())).toBe(true)
  }, 60_000)

  test.each([
    ["1:1", "1080x1080"],
    ["4:5", "1080x1350"],
  ] as const)(
    "a %s slideshow with voice-overs and fades keeps the voice length (smoke)",
    async (aspect, size) => {
      const scenes = [
        { audio: voice(2), color: "red" },
        { audio: voice(3), color: "green" },
        { audio: voice(2.5), color: "blue" },
      ].map(({ audio, color }) => ({
        audio,
        frame: frame(color, size),
        plainFrame: frame("white", size),
        text: "Cà phê muối mặn mà",
      }))

      const { video, seconds } = await renderVideo({
        aspect,
        ffmpegPath: "ffmpeg",
        scenes,
        signal: new AbortController().signal,
      })

      const probe = probeOf(video)
      expect(`${probe.video.width}x${probe.video.height}`).toBe(size)
      expect(probe.audio).toBeDefined()
      // Fades overlap the pictures, never the voice: the length is the sum of the scenes.
      expect(Math.abs(probe.seconds - seconds)).toBeLessThan(0.3)
    },
    60_000,
  )

  test("a silent slideshow with fades and one without them are equally long", async () => {
    const scenes = ["red", "green", "blue"].map((color) => ({
      audio: null,
      frame: frame(color),
      text: "a".repeat(30),
    }))
    const render = (transitions: boolean) =>
      renderVideo({
        ffmpegPath: "ffmpeg",
        scenes,
        signal: new AbortController().signal,
        transitions,
      })

    const [faded, cut] = await Promise.all([render(true), render(false)])

    expect(faded.seconds).toBe(cut.seconds)
    expect(
      Math.abs(probeOf(faded.video).seconds - probeOf(cut.video).seconds),
    ).toBeLessThan(0.15)
  }, 60_000)
})
