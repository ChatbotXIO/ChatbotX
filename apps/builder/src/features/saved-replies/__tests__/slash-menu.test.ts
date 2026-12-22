import { describe, expect, test } from "vitest"
import { findSlashToken, matchSavedReplies } from "../slash-menu"

const tokenAtEnd = (text: string) => findSlashToken(text, text.length)

describe("findSlashToken", () => {
  test.each([
    ["/", { start: 0, end: 1, keyword: "" }],
    ["/onl", { start: 0, end: 4, keyword: "onl" }],
    ["/học phí", { start: 0, end: 8, keyword: "học phí" }],
    ["chào /onl", { start: 5, end: 9, keyword: "onl" }],
    ["/a /b", { start: 3, end: 5, keyword: "b" }],
    ["dòng 1\n/onl", { start: 7, end: 11, keyword: "onl" }],
  ])("finds the token in %j", (text, token) => {
    expect(tokenAtEnd(text)).toEqual(token)
  })

  test.each([
    "",
    "onl",
    "19/1",
    "anh/chị",
    "https://chatbotx.io/onl",
    "a / b",
    "/onl\nxin chào",
  ])("finds none in %j", (text) => {
    expect(tokenAtEnd(text)).toBeNull()
  })

  test("keeps the whole word when the caret moves inside it", () => {
    const token = { start: 5, end: 12, keyword: "online" }
    expect(findSlashToken("chào /online nhé", 12)).toEqual(token)
    expect(findSlashToken("chào /online nhé", 9)).toEqual(token)
    expect(findSlashToken("chào /online nhé", 5)).toBeNull()
  })

  test("reads nothing after the caret's word", () => {
    expect(findSlashToken("chào /onl nhé", 9)).toEqual({
      start: 5,
      end: 9,
      keyword: "onl",
    })
    expect(findSlashToken("chào /onl", 3)).toBeNull()
  })
})

describe("matchSavedReplies accents", () => {
  const match = (shortcuts: string[], keyword: string) =>
    matchSavedReplies(
      shortcuts.map((shortcut) => ({ shortcut })),
      keyword,
    ).map(({ shortcut }) => shortcut)

  test("matches with or without accents on either side", () => {
    expect(match(["camon"], "cảmơn")).toEqual(["camon"])
    expect(match(["học phí", "/địachỉ"], "hoc")).toEqual(["học phí"])
    expect(match(["học phí", "/địachỉ"], "dia")).toEqual(["/địachỉ"])
  })

  test("ranks the same accents above a match that ignores them", () => {
    expect(match(["mã", "ma"], "ma")).toEqual(["ma", "mã"])
  })
})
