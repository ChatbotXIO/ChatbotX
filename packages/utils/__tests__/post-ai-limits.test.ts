// @vitest-environment node
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test, vi } from "vitest"
import {
  isSlideshowVideoEnabled,
  parsePostAiLimits,
  postAiLimits,
  postAiLimitsEnvShape,
} from "../src/post-ai-limits"

const PAIR_ERROR = /POST_STUDIO_MAX_SCENES.*POST_STUDIO_MAX_VIDEO_SECONDS/
const ROOT = join(import.meta.dirname, "../../..")
const read = (path: string) => readFileSync(join(ROOT, path), "utf8")

describe("parsePostAiLimits", () => {
  test("an empty environment gives the defaults", () => {
    expect(parsePostAiLimits({})).toEqual({
      aiSeriesMax: 10,
      aiVideosPerDay: 10,
      maxScenes: 6,
      maxVideoSeconds: 60,
      perDay: 500,
      perMinute: 30,
    })
  })

  test("a pair of video limits that cannot both hold is refused", () => {
    // 7 voiced scenes of up to 10 s need 70 s.
    expect(() =>
      parsePostAiLimits({
        POST_STUDIO_MAX_SCENES: "7",
        POST_STUDIO_MAX_VIDEO_SECONDS: "60",
      }),
    ).toThrow(PAIR_ERROR)
    expect(
      parsePostAiLimits({
        POST_STUDIO_MAX_SCENES: "7",
        POST_STUDIO_MAX_VIDEO_SECONDS: "70",
      }).maxScenes,
    ).toBe(7)
  })

  test("postAiLimits parses once and follows a changed variable", () => {
    const before = postAiLimits()
    expect(postAiLimits()).toBe(before)

    vi.stubEnv("POST_AI_MAX_PER_MINUTE", "7")
    expect(postAiLimits().perMinute).toBe(7)
    vi.unstubAllEnvs()
    expect(postAiLimits().perMinute).toBe(30)
  })

  test("every bound is inclusive and one past it is refused", () => {
    const bounds: [string, number, number][] = [
      ["POST_AI_MAX_PER_MINUTE", 1, 120],
      ["POST_AI_MAX_PER_DAY", 1, 5000],
      ["POST_AI_VIDEOS_PER_DAY", 0, 100],
      ["POST_AI_SERIES_MAX", 1, 50],
      ["POST_STUDIO_MAX_VIDEO_SECONDS", 30, 120],
      ["POST_STUDIO_MAX_SCENES", 3, 12],
    ]
    for (const [name, min, max] of bounds) {
      // Room for the pair: the fewest scenes with the longest video, so only
      // the variable under test sets a limit of its own.
      const room = {
        POST_STUDIO_MAX_SCENES: "3",
        POST_STUDIO_MAX_VIDEO_SECONDS: "120",
      }
      expect(() =>
        parsePostAiLimits({ ...room, [name]: String(min) }),
      ).not.toThrow()
      expect(() =>
        parsePostAiLimits({ ...room, [name]: String(max) }),
      ).not.toThrow()
      expect(() => parsePostAiLimits({ [name]: String(min - 1) })).toThrow(name)
      expect(() => parsePostAiLimits({ [name]: String(max + 1) })).toThrow(name)
    }
  })

  test("a fraction is refused", () => {
    expect(() => parsePostAiLimits({ POST_AI_MAX_PER_DAY: "10.5" })).toThrow()
  })
})

describe("where the limits are validated at startup", () => {
  test.each([
    "apps/builder/src/env.ts",
    "apps/worker/src/env.ts",
  ])("%s spreads the shared shape", (file) => {
    expect(read(file)).toContain("...postAiLimitsEnvShape")
  })

  test("the pair of video limits is checked at server start, not in the builder env that ships to clients", () => {
    expect(read("apps/builder/src/instrumentation.ts")).toContain(
      "postAiLimits()",
    )
    expect(read("apps/builder/src/env.ts")).not.toContain("postAiLimits()")
    expect(read("apps/worker/src/env.ts")).toContain("postAiLimits()")
  })

  test("slideshow videos are off unless POST_STUDIO_SLIDESHOW_ENABLED is true", () => {
    vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "")
    expect(isSlideshowVideoEnabled()).toBe(false)
    vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "true")
    expect(isSlideshowVideoEnabled()).toBe(true)
    vi.unstubAllEnvs()
  })

  test(".env.example documents every variable", () => {
    const example = read(".env.example")

    for (const name of Object.keys(postAiLimitsEnvShape)) {
      expect(example).toContain(`# ${name}=`)
    }
  })
})
