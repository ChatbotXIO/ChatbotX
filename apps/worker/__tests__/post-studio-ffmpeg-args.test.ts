import { describe, expect, test } from "vitest"
import { buildFfmpegArgs } from "../src/post-studio/video/ffmpeg-args"

const scene = (index: number, seconds = 3, audio = false) => ({
  framePath: `/tmp/job/frame-${index}.png`,
  seconds,
  audioPath: audio ? `/tmp/job/voice-${index}.mp3` : null,
})
const count = (args: string[], flag: string) =>
  args.filter((arg) => arg === flag).length

describe("buildFfmpegArgs", () => {
  test("writes an H.264 yuv420p, 30 fps, faststart MP4", () => {
    const args = buildFfmpegArgs({
      scenes: [scene(0), scene(1), scene(2)],
      outPath: "/tmp/job/out.mp4",
    })

    expect(args).toEqual(
      expect.arrayContaining([
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
      ]),
    )
    expect(args[args.indexOf("-r") + 1]).toBe("30")
    expect(args.at(-1)).toBe("/tmp/job/out.mp4")
  })

  test("has one input per scene, plus one per voice-over", () => {
    expect(
      count(
        buildFfmpegArgs({
          scenes: [scene(0), scene(1), scene(2)],
          outPath: "/tmp/job/out.mp4",
        }),
        "-i",
      ),
    ).toBe(3)
    expect(
      count(
        buildFfmpegArgs({
          scenes: [scene(0, 3, true), scene(1, 3, true), scene(2)],
          outPath: "/tmp/job/out.mp4",
        }),
        "-i",
      ),
    ).toBe(5)
  })

  test("more than 60 seconds in total throws videoTooLong", () => {
    expect(() =>
      buildFfmpegArgs({
        scenes: Array.from({ length: 7 }, (_, i) => scene(i, 10)),
        outPath: "/tmp/job/out.mp4",
      }),
    ).toThrow(expect.objectContaining({ code: "videoTooLong" }))
  })

  test("a path that is not absolute is refused, so no value can read as an option or a protocol", () => {
    expect(() =>
      buildFfmpegArgs({
        scenes: [{ framePath: "-evil.png", seconds: 3, audioPath: null }],
        outPath: "/tmp/job/out.mp4",
      }),
    ).toThrow(expect.objectContaining({ code: "videoRenderFailed" }))
  })

  const graph = (args: string[]) => args[args.indexOf("-filter_complex") + 1]
  const base = { outPath: "/tmp/job/out.mp4" }

  test.each([
    ["9:16", "1080:1920"],
    ["1:1", "1080:1080"],
    ["4:5", "1080:1350"],
  ] as const)("the %s format scales every scene to %s", (aspect, size) => {
    const filters = graph(
      buildFfmpegArgs({ ...base, aspect, scenes: [scene(0), scene(1)] }),
    )

    expect(filters.match(/scale=(\d+:\d+)/g)).toEqual([
      `scale=${size}`,
      `scale=${size}`,
    ])
  })

  test("defaults to the vertical 1080x1920 format", () => {
    expect(
      graph(buildFfmpegArgs({ ...base, scenes: [scene(0), scene(1)] })),
    ).toContain("scale=1080:1920")
  })

  test("crossfades scenes: each fade starts 0.4 s before the next voice, and the audio is only joined", () => {
    const filters = graph(
      buildFfmpegArgs({
        ...base,
        scenes: [scene(0, 3), scene(1, 4), scene(2, 3)],
      }),
    )

    expect(filters).toContain(
      "xfade=transition=fade:duration=0.400:offset=2.600",
    )
    expect(filters).toContain(
      "xfade=transition=fade:duration=0.400:offset=6.600",
    )
    expect(filters).not.toContain("acrossfade")
    expect(filters).toContain("concat=n=3:v=0:a=1[a]")
  })

  test("pictures after the first are shown one fade longer, so the total length is the sum of the scenes", () => {
    const args = buildFfmpegArgs({
      ...base,
      scenes: [scene(0, 3), scene(1, 4)],
    })

    const lengths = args.flatMap((arg, i) =>
      arg === "-t" ? [args[i + 1]] : [],
    )
    expect(lengths).toEqual(["3.000", "4.400"])
  })

  test("transitions: false cuts between scenes", () => {
    const filters = graph(
      buildFfmpegArgs({
        ...base,
        scenes: [scene(0), scene(1)],
        transitions: false,
      }),
    )

    expect(filters).not.toContain("xfade")
    expect(filters).toContain("concat=n=2:v=1:a=0[v]")
  })

  test("a voice-over sped up to fit its scene gets atempo before the trim; one at its own pace gets none", () => {
    const filter = (audioTempo?: number) => {
      const args = buildFfmpegArgs({
        outPath: "/tmp/job/out.mp4",
        scenes: [{ ...scene(0, 10, true), audioTempo }],
      })
      return args[args.indexOf("-filter_complex") + 1] ?? ""
    }

    expect(filter(1.25)).toContain("[1:a]atempo=1.2500,aresample=")
    expect(filter(1)).not.toContain("atempo")
    expect(filter()).not.toContain("atempo")
  })

  test("a single scene needs no fade", () => {
    expect(
      graph(buildFfmpegArgs({ ...base, scenes: [scene(0)] })),
    ).not.toContain("xfade")
  })

  test("a caption shows over the plain picture only while the voice speaks, after the fade-in", () => {
    const scenes = [
      scene(0, 3, true),
      {
        ...scene(1, 4, true),
        caption: { framePath: "/tmp/job/cap-1.png", voiceSeconds: 3.6 },
      },
    ]

    const args = buildFfmpegArgs({ ...base, scenes })

    expect(graph(args)).toContain("overlay=enable='between(t,0.400,4.000)'")
    expect(args).toContain("/tmp/job/cap-1.png")
  })

  test("a caption path must be absolute", () => {
    expect(() =>
      buildFfmpegArgs({
        ...base,
        scenes: [
          { ...scene(0), caption: { framePath: "cap.png", voiceSeconds: 1 } },
        ],
      }),
    ).toThrow(expect.objectContaining({ code: "videoRenderFailed" }))
  })
})
