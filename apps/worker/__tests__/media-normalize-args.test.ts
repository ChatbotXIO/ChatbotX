import { describe, expect, test } from "vitest"
import {
  buildProbeArgs,
  buildRemuxArgs,
  buildTranscodeArgs,
} from "../src/media-normalize/ffmpeg-args"
import { buildFfmpegArgs } from "../src/post-studio/video/ffmpeg-args"

const beforeInput = (args: string[]) => args.slice(0, args.indexOf("-i"))

describe("media-normalize ffmpeg args", () => {
  test.each([
    [
      "transcode",
      buildTranscodeArgs({
        demuxer: "mov",
        fps: 30,
        hdr: false,
        input: "/t/in",
        output: "/t/out.mp4",
        size: { height: 1080, width: 1920 },
      }),
    ],
    [
      "remux",
      buildRemuxArgs({ demuxer: "mov", input: "/t/in", output: "/t/out.mp4" }),
    ],
  ])("%s reads only local files with the checked demuxer", (_name, args) => {
    const head = beforeInput(args)
    expect(head).toEqual(
      expect.arrayContaining([
        "-nostdin",
        "-protocol_whitelist",
        "file",
        "-f",
        "mov",
      ]),
    )
    expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("file")
  })

  test("probe forces the demuxer and local files", () => {
    const args = buildProbeArgs("matroska", "/t/in")
    expect(args.slice(0, 4)).toEqual([
      "-protocol_whitelist",
      "file",
      "-f",
      "matroska",
    ])
    expect(args.at(-1)).toBe("/t/in")
  })

  test("transcode: h264 high yuv420p, constant fps, closed GOP of 2 s, faststart, aac 48k stereo", () => {
    const args = buildTranscodeArgs({
      demuxer: "mov",
      fps: 30,
      hdr: false,
      input: "i",
      output: "o",
      size: { height: 1080, width: 1920 },
    })
    const joined = args.join(" ")
    expect(joined).toContain(
      "-c:v libx264 -preset veryfast -profile:v high -crf 23 -maxrate 8M -bufsize 16M -g 60 -sc_threshold 0",
    )
    expect(joined).toContain("-pix_fmt yuv420p")
    expect(joined).toContain("-c:a aac -b:a 128k -ar 48000 -ac 2")
    expect(joined).toContain("-movflags +faststart")
    // One thread everywhere: decoder (before -i), filters and encoder.
    expect(joined.split(" -i ")[0]).toContain("-filter_threads 1 -threads 1")
    expect(joined.split(" -i ")[1]).toContain("-threads 1")
    expect(args[args.indexOf("-vf") + 1]).toContain("scale=1920:1080,fps=30")
    expect(args[args.indexOf("-vf") + 1]).not.toContain("zscale")
  })

  test("HDR tone-maps the picture already scaled down, not the 4K source", () => {
    const args = buildTranscodeArgs({
      demuxer: "mov",
      fps: 30,
      hdr: true,
      input: "i",
      output: "o",
      size: { height: 1080, width: 1920 },
    })
    const vf = args[args.indexOf("-vf") + 1] ?? ""
    expect(vf.startsWith("scale=1920:1080,zscale=")).toBe(true)
  })

  test("the slideshow render also reads only local files", () => {
    const args = buildFfmpegArgs({
      outPath: "/t/o.mp4",
      scenes: [{ audioPath: "/t/a.mp3", framePath: "/t/f.png", seconds: 3 }],
    })
    const inputs = args.filter((arg) => arg === "-i").length
    expect(args.filter((arg) => arg === "-protocol_whitelist")).toHaveLength(
      inputs,
    )
  })
})
