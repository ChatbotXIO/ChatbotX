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

  test("an instruction is for a rewrite only, and never with focus", () => {
    const rewrite = {
      idempotencyKey: "key-1",
      mode: "rewrite" as const,
      text: "Sale today",
    }
    const parse = (extra: Record<string, unknown>) =>
      generatePostTextRequest.safeParse({ ...rewrite, ...extra }).success

    expect(parse({ instruction: "make it longer" })).toBe(true)
    expect(parse({ instruction: "make it longer", mode: "shorten" })).toBe(
      false,
    )
    expect(parse({ focus: "opening", instruction: "make it longer" })).toBe(
      false,
    )
    expect(parse({ instruction: "x".repeat(501) })).toBe(false)
  })
})
