import { postAiLimits } from "@chatbotx.io/utils/post-ai-limits"
import { afterEach, describe, expect, test, vi } from "vitest"

describe("postAiLimits", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test("without settings it gives the defaults the guard has always used", () => {
    expect(postAiLimits()).toEqual({
      aiSeriesMax: 10,
      aiVideosPerDay: 10,
      maxScenes: 6,
      maxVideoSeconds: 60,
      perDay: 500,
      perMinute: 30,
    })
  })

  test("reads each variable from the environment", () => {
    vi.stubEnv("POST_AI_MAX_PER_MINUTE", "5")
    vi.stubEnv("POST_AI_MAX_PER_DAY", "40")
    vi.stubEnv("POST_AI_VIDEOS_PER_DAY", "0")
    vi.stubEnv("POST_STUDIO_MAX_VIDEO_SECONDS", "40")
    vi.stubEnv("POST_STUDIO_MAX_SCENES", "4")

    expect(postAiLimits()).toEqual({
      aiSeriesMax: 10,
      aiVideosPerDay: 0,
      maxScenes: 4,
      maxVideoSeconds: 40,
      perDay: 40,
      perMinute: 5,
    })
  })

  test.each([
    ["POST_AI_MAX_PER_MINUTE", "0"],
    ["POST_AI_MAX_PER_MINUTE", "121"],
    ["POST_AI_MAX_PER_DAY", "5001"],
    ["POST_AI_VIDEOS_PER_DAY", "-1"],
    ["POST_AI_VIDEOS_PER_DAY", "101"],
    ["POST_STUDIO_MAX_VIDEO_SECONDS", "29"],
    ["POST_STUDIO_MAX_VIDEO_SECONDS", "121"],
    ["POST_STUDIO_MAX_SCENES", "2"],
    ["POST_STUDIO_MAX_SCENES", "13"],
    ["POST_AI_MAX_PER_MINUTE", "many"],
  ])("%s=%s is refused instead of clamped", (name, value) => {
    vi.stubEnv(name, value)

    expect(() => postAiLimits()).toThrow(name)
  })

  test("an empty value counts as unset", () => {
    vi.stubEnv("POST_AI_MAX_PER_MINUTE", "")

    expect(postAiLimits().perMinute).toBe(30)
  })
})
