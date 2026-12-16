import { describe, expect, test } from "vitest"
import { splitSignature } from "@/features/social-posts-ai/lib/signature-text"

describe("rewriting a text that ends with a signature", () => {
  test("the words go to the AI without it, and it comes back after them", () => {
    const { sign, words } = splitSignature("Hello\n\n— Shop A\n", [
      "— Shop B",
      "— Shop A",
    ])

    expect(words).toBe("Hello")
    expect(sign("Better hello")).toBe("Better hello\n\n— Shop A")
  })

  test("a text without one, or that only mentions it, is left alone", () => {
    for (const text of ["Hello", "— Shop A is open", "Hello — Shop A"]) {
      const { sign, words } = splitSignature(text, ["— Shop A"])
      expect(words).toBe(text)
      expect(sign("New")).toBe("New")
    }
  })
})
