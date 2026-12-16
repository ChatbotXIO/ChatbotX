// @vitest-environment node

import { readAiStudio } from "@chatbotx.io/utils/post-ai-studio"
import { describe, expect, test } from "vitest"
import { updateSocialPostAiStudioRequest } from "../src/features/social-posts/schema"

const guided = (text: string) => ({
  savedAt: 1,
  state: {
    destinationIds: ["d1"],
    furthestStep: 2,
    idea: null,
    media: [],
    missingFacts: [],
    opening: null,
    openings: [],
    step: 2,
    time: null,
    variants: [{ provider: "facebook", text }],
  },
})

describe("the AI studio request", () => {
  test("a key that is not part of the state is refused", () => {
    const parsed = updateSocialPostAiStudioRequest.safeParse({
      id: "5",
      surprise: true,
    })

    expect(parsed.success).toBe(false)
  })

  test("a huge text or list is refused by the schema, before the size is measured", () => {
    expect(
      updateSocialPostAiStudioRequest.safeParse({
        guided: guided("x".repeat(100_000)),
        id: "5",
      }).success,
    ).toBe(false)
    expect(
      updateSocialPostAiStudioRequest.safeParse({
        guided: {
          ...guided("hi"),
          state: { ...guided("hi").state, openings: new Array(1000).fill("a") },
        },
        id: "5",
      }).success,
    ).toBe(false)
  })

  test("a normal guided state, a removal and a conditional removal are accepted", () => {
    for (const body of [
      { guided: guided("Hi"), id: "5" },
      { guided: null, id: "5" },
      { expectGuidedSavedAt: 1, guided: null, id: "5" },
      { carouselJobId: "12", id: "5", videoJobId: null },
    ]) {
      expect(updateSocialPostAiStudioRequest.safeParse(body).success).toBe(true)
    }
  })
})

describe("readAiStudio", () => {
  test("drops only the key that does not parse", () => {
    expect(
      readAiStudio({ guided: { savedAt: "x" }, productId: "9", prompt: 3 }),
    ).toEqual({ productId: "9" })
  })

  test("nothing readable is null", () => {
    expect(readAiStudio({ prompt: 3 })).toBeNull()
    expect(readAiStudio(null)).toBeNull()
  })
})
