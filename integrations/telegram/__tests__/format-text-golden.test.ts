import { describe, expect, test } from "vitest"
import { formatTelegramText } from "../src/lib/format-text"

// Frozen output of formatTelegramText before it moved onto the shared parser.
// A string is HTML sent with parseMode "HTML"; an object is text sent as typed.
const GOLDEN: [input: string, expected: string | { text: string }][] = [
  ["a < b > c & d", { text: "a < b > c & d" }],
  ["&amp; *x* &lt;", "&amp;amp; <b>x</b> &amp;lt;"],
  ["\uE000 *a*", " <b>a</b>"],
  ["a\uE000*b*", { text: "a\uE000*b*" }],
  ["`x` \uE0000\uE000 *y*", "<code>x</code> 0 <b>y</b>"],
  ["\uE0000\uE000", { text: "\uE0000\uE000" }],
  ["> a\nb\n> c", "<blockquote>a</blockquote>\nb\n<blockquote>c</blockquote>"],
  ["`https://a.b`/path", "<code>https://a.b</code>/path"],
  ["_sales_@example.com _hello_", "_sales_@example.com <i>hello</i>"],
  ["_a@b.com_", "<i>a@b.com</i>"],
  ["`https://a.b`x", "<code>https://a.b</code>x"],
  [
    "> *a*\n> _b_\n> ~c~",
    "<blockquote><b>a</b>\n<i>b</i>\n<s>c</s></blockquote>",
  ],
  ["> ```a\nb``` x", "<blockquote><pre>a\nb</pre> x</blockquote>"],
  [">no space", { text: ">no space" }],
  ["- item", { text: "- item" }],
  ["- *a* b", "- <b>a</b> b"],
  ["* item", { text: "* item" }],
  ["* *bold* x", "* <b>bold</b> x"],
  ["1. item", { text: "1. item" }],
  ["1. _b_", "1. <i>b</i>"],
  ["12. ~s~", "12. <s>s</s>"],
  ["- a\n- b\n1. c", { text: "- a\n- b\n1. c" }],
  ["* a\n* b", { text: "* a\n* b" }],
  ["*bold* x", "<b>bold</b> x"],
  ["``", { text: "``" }],
  ["```", { text: "```" }],
  ["``````", { text: "``````" }],
  ["`a", { text: "`a" }],
  ["a`", { text: "a`" }],
  ["```a\n*b*\nc``` after", "<pre>a\n*b*\nc</pre> after"],
  ["```\ncode\n```", "<pre>\ncode\n</pre>"],
  ["```a`b```", "<code>a`b</code>"],
  ["`a`\n`b`", "<code>a</code>\n<code>b</code>"],
  ["*`x` y*", "<b><code>x</code> y</b>"],
  ["~*_x_*~", "<s><b><i>x</i></b></s>"],
  ["*a _b_ c*", "<b>a <i>b</i> c</b>"],
  ["*a* b*", "<b>a</b> b*"],
  ["__", { text: "__" }],
  ["~~", { text: "~~" }],
  ["*{{first_name}}*", "<b>{{first_name}}</b>"],
  ["*Hi {{first_name}}*", "<b>Hi {{first_name}}</b>"],
  [
    "{{first_name}} and {{last_name}}",
    { text: "{{first_name}} and {{last_name}}" },
  ],
  ["_{{x}}_", "<i>{{x}}</i>"],
  ["{a|b} *c*", "{a|b} <b>c</b>"],
  ["*{a|b}*", "<b>{a|b}</b>"],
  ["*😀*", "<b>😀</b>"],
  ["😀 *b*", "😀 <b>b</b>"],
  ["_👨\u200d👩\u200d👧 ok_", "<i>👨\u200d👩\u200d👧 ok</i>"],
  ["*a*\r\n_b_\r\n", "<b>a</b>\r\n<i>b</i>\r\n"],
  ["line1\r\n> q\r\nline3", "line1\r\n<blockquote>q\r</blockquote>\nline3"],
  ["*a*\n\n_b_\n", "<b>a</b>\n\n<i>b</i>\n"],
  ["plain text\nsecond line", { text: "plain text\nsecond line" }],
]

describe("formatTelegramText golden output", () => {
  test.each(GOLDEN)("formats %j", (input, expected) => {
    expect(formatTelegramText(input)).toEqual(
      typeof expected === "string"
        ? { text: expected, parseMode: "HTML" }
        : expected,
    )
  })
})

describe("formatTelegramText inside nested code", () => {
  // The previous converter cut the fence out first and then let the single
  // backticks swallow its placeholder, printing a raw private-use character.
  // The shared parser leaves the unpaired backticks as typed and formats the
  // fence.
  test("formats a fence that sits between single backticks", () => {
    expect(formatTelegramText("`a ```b``` c`")).toEqual({
      text: "`a <code>b</code> c`",
      parseMode: "HTML",
    })
  })
})
