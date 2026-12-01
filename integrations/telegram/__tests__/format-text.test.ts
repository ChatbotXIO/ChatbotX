import { describe, expect, test } from "vitest"
import { formatTelegramText } from "../src/lib/format-text"

const html = (text: string) => ({ text, parseMode: "HTML" })

describe("formatTelegramText", () => {
  test.each([
    ["*bold*", "<b>bold</b>"],
    ["_italic_", "<i>italic</i>"],
    ["~strike~", "<s>strike</s>"],
    ["`code`", "<code>code</code>"],
    ["```mono```", "<code>mono</code>"],
    ["```line 1\nline 2```", "<pre>line 1\nline 2</pre>"],
    ["Hi *Tom*, see _this_.", "Hi <b>Tom</b>, see <i>this</i>."],
    ["*_both_*", "<b><i>both</i></b>"],
    ["_*both*_", "<i><b>both</b></i>"],
    ["*a* and *b*", "<b>a</b> and <b>b</b>"],
    ["(*x*)", "(<b>x</b>)"],
    ["*Chào bạn*!", "<b>Chào bạn</b>!"],
  ])("formats %j", (input, expected) => {
    expect(formatTelegramText(input)).toEqual(html(expected))
  })

  test("escapes every HTML character once formatting is present", () => {
    expect(formatTelegramText("*Sale* <50% & more > less")).toEqual(
      html("<b>Sale</b> &lt;50% &amp; more &gt; less"),
    )
    expect(formatTelegramText("*Tom & <Jerry>*")).toEqual(
      html("<b>Tom &amp; &lt;Jerry&gt;</b>"),
    )
  })

  test("leaves markers inside code literal and escaped", () => {
    expect(formatTelegramText("`*not bold* <b>`")).toEqual(
      html("<code>*not bold* &lt;b&gt;</code>"),
    )
  })

  test("groups consecutive quote lines into one blockquote", () => {
    expect(formatTelegramText("> first *line*\n> second\nafter")).toEqual(
      html("<blockquote>first <b>line</b>\nsecond</blockquote>\nafter"),
    )
  })

  test.each([
    "Tom & Jerry <3",
    "2*3*4 = 24",
    "snake_case_name",
    "https://example.com/a_b_c",
    "price * 2",
    "* not closed",
    "* spaced *",
    "a_b_",
    ">no space quote",
    "**",
    "",
  ])("sends %j unchanged with no parse mode", (input) => {
    expect(formatTelegramText(input)).toEqual({ text: input })
  })

  test("does not format a marker pair that crosses a line break", () => {
    expect(formatTelegramText("*start\nend*")).toEqual({
      text: "*start\nend*",
    })
  })

  test("keeps crossed markers literal instead of building broken HTML", () => {
    const result = formatTelegramText("*a _b* c_")
    expect(result).toEqual(html("<b>a _b</b> c_"))
  })
})
