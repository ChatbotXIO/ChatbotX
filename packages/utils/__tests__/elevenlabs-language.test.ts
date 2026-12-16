import { describe, expect, test } from "vitest"
import { elevenLabsLanguageCode } from "../src/elevenlabs"

const CODES = ["en", "vi", "th", "pt", "zh", "ja"]

describe("elevenLabsLanguageCode", () => {
  test.each([
    ["Vietnamese", "vi"],
    ["thai", "th"],
    ["  Portuguese ", "pt"],
    ["Chinese", "zh"],
    ["Tiếng Việt", "vi"],
    ["日本語", "ja"],
    ["th", "th"],
    ["VI", "vi"],
  ])("%s -> %s", (language, code) => {
    expect(elevenLabsLanguageCode(language, CODES)).toBe(code)
  })

  test.each([
    [null],
    [undefined],
    [""],
    ["Klingon"],
    ["French"],
  ])("%s -> null (unknown, or no voice reads it)", (language) => {
    expect(elevenLabsLanguageCode(language, CODES)).toBeNull()
  })

  test("a regional code is matched by its language", () => {
    expect(elevenLabsLanguageCode("Portuguese", ["pt-BR"])).toBe("pt-BR")
  })
})
