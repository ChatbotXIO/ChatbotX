import { describe, expect, test } from "vitest"
import { generatePostTextRequest } from "../src/features/social-posts-ai/schema"

describe("firstComment request guards", () => {
  const base = {
    idempotencyKey: "k",
    mode: "firstComment" as const,
    text: "Salted coffee is back",
  }

  test("a plain first-comment request is valid", () => {
    expect(generatePostTextRequest.safeParse(base).success).toBe(true)
  })

  test.each([
    { perNetwork: true },
    { callToAction: true },
    { callToActionText: "Book now" },
  ])("is refused together with %o", (extra) => {
    expect(
      generatePostTextRequest.safeParse({ ...base, ...extra }).success,
    ).toBe(false)
  })
})
