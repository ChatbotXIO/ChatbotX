import { describe, expect, test } from "vitest"
import {
  socialPostAiStudioPatchSchema,
  socialPostAiStudioSchema,
} from "../src/post-ai-studio"

describe("aiStudio sources", () => {
  test("only http(s) links are stored", () => {
    const ok = (url: string) =>
      socialPostAiStudioSchema.safeParse({ sources: [{ title: "x", url }] })
        .success
    expect(ok("https://a.vn")).toBe(true)
    expect(ok("http://a.vn")).toBe(true)
    expect(ok("javascript:alert(1)")).toBe(false)
    expect(ok("data:text/html,x")).toBe(false)
  })

  test("a patch cannot set them: the server writes them with the draft", () => {
    expect(
      socialPostAiStudioPatchSchema.safeParse({
        sources: [{ title: "x", url: "https://a.vn" }],
      }).success,
    ).toBe(false)
  })
})
