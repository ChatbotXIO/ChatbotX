import { describe, expect, test } from "vitest"
import {
  firstSentenceOf,
  repeatsPrevious,
  replaceFirstSentence,
  restAfterFirstSentence,
} from "../src/server/services/post-studio/prompt-blocks"

describe("replaceFirstSentence", () => {
  test.each([
    [
      "vi",
      "Cà phê muối ngon lắm. Giá 30k nhé!",
      "Thử ngay hôm nay!",
      "Thử ngay hôm nay! Giá 30k nhé!",
    ],
    ["en", "We open today. Come by!", "Big news!", "Big news! Come by!"],
    ["zh", "新店开业。欢迎光临。", "今天开张！", "今天开张！欢迎光临。"],
    [
      "ja",
      "新店オープン。ぜひお越しください。",
      "本日開店です。",
      "本日開店です。ぜひお越しください。",
    ],
    [
      "emoji",
      "Sale today 🎉! Visit us.",
      "Hot deal 🔥!",
      "Hot deal 🔥! Visit us.",
    ],
  ])("%s: the new opening goes in front of the unchanged rest", (_name, text, opening, expected) => {
    expect(replaceFirstSentence(text, opening)).toBe(expected)
  })

  test("a line break ends the opening and stays", () => {
    expect(
      replaceFirstSentence("Old line\nSecond line. More.", "New line"),
    ).toBe("New line\nSecond line. More.")
  })

  test("a text with no sentence end is one opening", () => {
    expect(replaceFirstSentence("no end here", "Fresh start")).toBe(
      "Fresh start",
    )
  })

  test("only the first sentence of the model answer is used", () => {
    expect(
      replaceFirstSentence(
        "Old. Rest stays.",
        "New one. And a second. And a third.",
      ),
    ).toBe("New one. Rest stays.")
  })

  test("abbreviations and numbers are not sentence ends", () => {
    expect(restAfterFirstSentence("Quán ở Q. 1, TP. HCM. Ghé nhé!")).toBe(
      "Ghé nhé!",
    )
    expect(firstSentenceOf("Mr. Lee mở quán. Ghé nhé!")).toBe(
      "Mr. Lee mở quán.",
    )
    expect(firstSentenceOf("1. Cà phê muối. 2. Trà đào.")).toBe(
      "1. Cà phê muối.",
    )
  })

  test("a short lowercase word before the full stop still ends a sentence", () => {
    expect(firstSentenceOf("Ghé quán nhé ạ. Ngon lắm.")).toBe("Ghé quán nhé ạ.")
  })

  test("the same opening is found in text with no space after the full stop", () => {
    expect(
      repeatsPrevious(["新店开业。欢迎光临。"], ["新店开业。别的内容。"]),
    ).toBe(true)
  })
})
