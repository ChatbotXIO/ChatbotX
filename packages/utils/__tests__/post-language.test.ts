import { describe, expect, test } from "vitest"
import {
  detectRequestedLanguage,
  languageCodeOfName,
  postLanguageCode,
  resolvePostLanguage,
} from "../src/post-language"

describe("detectRequestedLanguage", () => {
  test.each([
    ["viết bài giới thiệu cà phê in English", "en"],
    ["Write a post into Thai please", "th"],
    ["write it in Brazilian Portuguese", "pt-BR"],
    ["đăng bài bằng tiếng Thái tối nay", "th"],
    ["viết sang tiếng Nhật giúp mình", "ja"],
    ["bằng tiếng Bồ Đào Nha", "pt"],
    ["Bằng Tiếng Anh", "en"],
  ])("%s -> %s", (text, code) => {
    expect(detectRequestedLanguage(text)).toBe(code)
  })

  test.each([
    "giới thiệu cà phê muối, còn in stock",
    "we ship in Japan",
    "khuyến mãi tiếng chuông",
    "",
  ])("names no language: %s", (text) => {
    expect(detectRequestedLanguage(text)).toBeNull()
  })
})

describe("languageCodeOfName", () => {
  test.each([
    ["Vietnamese", "vi"],
    ["Tiếng Việt", "vi"],
    ["thai", "th"],
    ["日本語", "ja"],
    ["pt-br", "pt-BR"],
  ])("%s -> %s", (name, code) => {
    expect(languageCodeOfName(name)).toBe(code)
  })

  test("an unknown name or a made-up code is null", () => {
    expect(languageCodeOfName("Klingon")).toBeNull()
    expect(languageCodeOfName("xx")).toBeNull()
    expect(languageCodeOfName(null)).toBeNull()
  })
})

describe("resolvePostLanguage", () => {
  const page = { language: "Vietnamese" }

  test("an explicit language wins over the seller's words and the page", () => {
    expect(
      resolvePostLanguage({
        explicit: "ja",
        profile: page,
        sellerText: "viết in English",
      }),
    ).toEqual({ code: "ja", name: "Japanese", source: "post" })
  })

  test("without one, a language the seller's words ask for", () => {
    expect(
      resolvePostLanguage({ profile: page, sellerText: "bằng tiếng Thái" }),
    ).toEqual({ code: "th", name: "Thai", source: "post" })
  })

  test("otherwise the page's language, with its code when known", () => {
    expect(
      resolvePostLanguage({ profile: page, sellerText: "cà phê" }),
    ).toEqual({ code: "vi", name: "Vietnamese", source: "page" })
  })

  test("null when neither is known", () => {
    expect(resolvePostLanguage({ profile: { language: null } })).toBeNull()
  })
})

describe("postLanguageCode", () => {
  test("takes BCP-47 codes and refuses anything else", () => {
    expect(postLanguageCode.safeParse("pt-BR").success).toBe(true)
    expect(postLanguageCode.safeParse("zh-Hant").success).toBe(true)
    expect(postLanguageCode.safeParse("Japanese").success).toBe(false)
    expect(postLanguageCode.safeParse("en-").success).toBe(false)
  })
})
