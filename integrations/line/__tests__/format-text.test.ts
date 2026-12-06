import { describe, expect, test } from "vitest"
import { formatLineText } from "../src/lib/format-text"

describe("formatLineText: formatted text", () => {
  test("adds spaces around bold markers", () => {
    expect(formatLineText("*bold*")).toBe(" *bold* ")
  })

  test("adds spaces around italic markers", () => {
    expect(formatLineText("_italic_")).toBe(" _italic_ ")
  })

  test("adds spaces around code markers", () => {
    expect(formatLineText("`code`")).toBe(" `code` ")
  })

  test("pads each marker on its outer side, as the renderer does mid-sentence", () => {
    expect(formatLineText("a *b* c")).toBe("a  *b*  c")
  })

  test("pads nested formatting", () => {
    expect(formatLineText("*bold _both_*")).toBe(" *bold  _both_ * ")
  })

  test("a fence over several lines is ` ```` , the content and ` ```` ", () => {
    expect(formatLineText("```\ncode here\n```")).toBe(" ```\ncode here\n``` ")
  })

  test("a fence on one line is a code span to markdown, so it is padded code", () => {
    expect(formatLineText("```code here```")).toBe(" `code here` ")
  })

  test("removes the quote prefix and keeps the quoted text", () => {
    expect(formatLineText("> quoted *text*\nafter")).toBe(
      "quoted  *text* \nafter",
    )
  })

  test("leaves strikethrough as typed", () => {
    expect(formatLineText("~strike~ and *b*")).toBe("~strike~ and  *b* ")
  })

  test("keeps list prefixes", () => {
    expect(formatLineText("- one *a*\n1. two\n* three")).toBe(
      "- one  *a* \n1. two\n* three",
    )
  })

  test("keeps every line break, including runs of them", () => {
    const rendered = formatLineText("*a*\nb\n\n\n\nc")
    expect(rendered).toBe(" *a* \nb\n\n\n\nc")
  })
})

describe("formatLineText: text that must not change", () => {
  test.each([
    ["empty", ""],
    ["plain", "Hello there"],
    ["CRLF line breaks", "a\r\nb\r\n"],
    ["private-use character", "ab"],
    ["variables", "Hi {{first_name}}, order {{order.id}}"],
    ["variables with underscores", "{{first_name_x}} and {{b_c_d}}"],
    ["snake_case", "use snake_case_name here"],
    ["URL with underscores", "https://example.com/a_b_c/d_e?x=y_z_w"],
    ["arithmetic", "2*3*4"],
    ["unmatched markers", "*open and _open and `open"],
    ["list prefixes only", "- a\n* b\n1. c"],
  ])("%s is returned unchanged", (_name, text) => {
    expect(formatLineText(text)).toBe(text)
  })

  test("a URL with marker characters survives, formatting outside it still pads", () => {
    expect(
      formatLineText("https://x.io/_a_/b?x=_y_ then *bold* https://a.b/*c*"),
    ).toBe("https://x.io/_a_/b?x=_y_ then  *bold*  https://a.b/*c*")
    expect(formatLineText("*see https://a.b/x*")).toBe(" *see https://a.b/x* ")
  })

  test("formats around a variable without touching it", () => {
    expect(formatLineText("*Hi {{first_name}}*")).toBe(" *Hi {{first_name}}* ")
  })
})

describe("formatLineText: URLs", () => {
  test.each([
    "HTTPS://example.com/_x_/file",
    "Https://example.com/_x_/file",
  ])("keeps %s literal", (url) => {
    expect(formatLineText(url)).toBe(url)
  })
})
