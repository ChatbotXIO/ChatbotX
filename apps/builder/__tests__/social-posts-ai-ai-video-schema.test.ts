// @vitest-environment node

import { describe, expect, test } from "vitest"
import {
  createMediaRequest,
  getStatusResource,
  writeVideoPromptRequest,
} from "@/features/social-posts-ai/schema"

const aiVideo = (overrides: Record<string, unknown> = {}) => ({
  confirmedCost: true,
  kind: "aiVideo",
  prompt: "Steam rises from a cup.",
  ...overrides,
})

describe("createMedia kind aiVideo", () => {
  test("defaults to 5 seconds, 9:16, with sound and no start image", () => {
    expect(createMediaRequest.parse(aiVideo())).toMatchObject({
      aspect: "9:16",
      audio: true,
      seconds: 5,
      startMediaFileId: null,
    })
  })

  test("resolution and watermark are optional overrides; only the documented resolutions pass", () => {
    const parsed = createMediaRequest.parse(aiVideo())
    expect(parsed).not.toHaveProperty("resolution")
    expect(parsed).not.toHaveProperty("watermark")
    expect(
      createMediaRequest.parse(
        aiVideo({ resolution: "1080p", watermark: true }),
      ),
    ).toMatchObject({ resolution: "1080p", watermark: true })
    for (const resolution of ["4k", "8k"]) {
      expect(
        createMediaRequest.safeParse(aiVideo({ resolution })).success,
      ).toBe(false)
    }
  })

  test("reference images are library ids and public addresses, each list capped at 30", () => {
    expect(
      createMediaRequest.parse(
        aiVideo({
          referenceImageUrls: ["https://shop.example/a.jpg"],
          referenceMediaFileIds: ["1", "2"],
        }),
      ),
    ).toMatchObject({ referenceMediaFileIds: ["1", "2"] })
    expect(
      createMediaRequest.safeParse(
        aiVideo({
          referenceMediaFileIds: Array.from(
            { length: 31 },
            (_, i) => `${i + 1}`,
          ),
        }),
      ).success,
    ).toBe(false)
  })

  test("a start image is a library id or a public address, never both", () => {
    const url = "https://shop.example/cup.jpg"
    expect(
      createMediaRequest.safeParse(aiVideo({ startImageUrl: url })).success,
    ).toBe(true)
    expect(
      createMediaRequest.safeParse(
        aiVideo({ startImageUrl: url, startMediaFileId: "123" }),
      ).success,
    ).toBe(false)
    expect(
      createMediaRequest.safeParse(aiVideo({ startImageUrl: "not a url" }))
        .success,
    ).toBe(false)
  })

  test("confirmedCost must be exactly true: missing or false is refused before any job", () => {
    expect(
      createMediaRequest.safeParse(aiVideo({ confirmedCost: false })).success,
    ).toBe(false)
    expect(
      createMediaRequest.safeParse({ kind: "aiVideo", prompt: "p" }).success,
    ).toBe(false)
  })

  test("an empty prompt and an unknown field are refused", () => {
    expect(createMediaRequest.safeParse(aiVideo({ prompt: " " })).success).toBe(
      false,
    )
    expect(createMediaRequest.safeParse(aiVideo({ price: 1 })).success).toBe(
      false,
    )
  })
})

describe("writeVideoPrompt request", () => {
  test("needs the post text; hasStartImage defaults to false", () => {
    expect(
      writeVideoPromptRequest.parse({ text: "Salted coffee" }),
    ).toMatchObject({ hasStartImage: false, text: "Salted coffee" })
    expect(writeVideoPromptRequest.safeParse({ text: "" }).success).toBe(false)
  })
})

describe("getStatus resource", () => {
  test("reports ai.aiVideo and the daily limit", () => {
    const shape = getStatusResource.shape
    expect(Object.keys(shape.ai.shape)).toContain("aiVideo")
    expect(Object.keys(shape.limits.shape)).toContain("aiVideosPerDay")
  })
})
