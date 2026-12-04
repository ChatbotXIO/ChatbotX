import { describe, expect, test } from "vitest"
import {
  type FormattedTextRenderRules,
  formatTextWithRules,
  hasFormattedText,
  type InlineFormatStyle,
  type InlineSpan,
  LINE_FORMAT_SYNTAX,
  markerPairs,
  parseFormattedText,
  renderFormattedText,
  type TextBlock,
} from "../src/text-formatting"

const KEEP_ALL: FormattedTextRenderRules = {
  inline: {
    bold: { mode: "keep" },
    italic: { mode: "keep" },
    strikethrough: { mode: "keep" },
    inlineCode: { mode: "keep" },
    monospace: { mode: "keep" },
  },
  line: {
    quote: { mode: "keep" },
    bulletList: { mode: "keep" },
    numberedList: { mode: "keep" },
  },
}

const withInline = (
  inline: Partial<FormattedTextRenderRules["inline"]>,
): FormattedTextRenderRules => ({
  ...KEEP_ALL,
  inline: { ...KEEP_ALL.inline, ...inline },
})

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const HTML_RULES: FormattedTextRenderRules = {
  inline: {
    bold: { mode: "wrap", open: "<b>", close: "</b>" },
    italic: { mode: "wrap", open: "<i>", close: "</i>" },
    strikethrough: { mode: "wrap", open: "<s>", close: "</s>" },
    inlineCode: { mode: "wrap", open: "<code>", close: "</code>" },
    monospace: {
      mode: "wrap",
      open: "<code>",
      close: "</code>",
      multiline: { open: "<pre>", close: "</pre>" },
    },
  },
  line: {
    quote: { mode: "wrap", open: "<blockquote>", close: "</blockquote>" },
    bulletList: { mode: "keep" },
    numberedList: { mode: "keep" },
  },
  escape: escapeHtml,
}

const html = (source: string) =>
  renderFormattedText(parseFormattedText(source), HTML_RULES)

const spansOf = (source: string, line = 0): readonly InlineSpan[] =>
  parseFormattedText(source)[line]?.spans ?? []

/** The compact shape of a line: text as `t[styles]:text`, markers as `m:side:text`. */
const shape = (source: string, line = 0): string[] =>
  spansOf(source, line).map((span) =>
    span.kind === "text"
      ? `t[${span.styles.join(",")}]:${span.text}`
      : `m:${span.side}:${span.text}`,
  )

const sliceOf = (source: string, range: { start: number; end: number }) =>
  source.slice(range.start, range.end)

/** Rebuilds the source from nothing but the ranges: blocks joined by a line break. */
const reconstruct = (source: string, blocks: readonly TextBlock[]): string =>
  blocks
    .map((block) => {
      const prefix = block.prefix ? sliceOf(source, block.prefix.range) : ""
      const body = block.spans
        .map((span) => sliceOf(source, span.range))
        .join("")
      expect(sliceOf(source, block.range)).toBe(prefix + body)
      return prefix + body
    })
    .join("\n")

describe("syntax tables", () => {
  test("the prefix each style inserts is recognised by its own pattern", () => {
    for (const { prefixAt, pattern } of Object.values(LINE_FORMAT_SYNTAX)) {
      for (const index of [0, 1, 9, 10]) {
        expect(pattern.test(prefixAt(index))).toBe(true)
      }
    }
  })

  test("a monospace fence over several lines parses as one multiline span", () => {
    const blocks = parseFormattedText("```a\n\nb```")
    expect(blocks).toHaveLength(1)
    const markers = blocks[0]?.spans.filter((span) => span.kind === "marker")
    expect(markers?.map((m) => m.kind === "marker" && m.multiline)).toEqual([
      true,
      true,
    ])
  })
})

describe("parseFormattedText: blocks and spans", () => {
  test("marks a matched pair with its marker spans and styled content", () => {
    expect(shape("Hi *Tom*, ok")).toEqual([
      "t[]:Hi ",
      "m:open:*",
      "t[bold]:Tom",
      "m:close:*",
      "t[]:, ok",
    ])
  })

  test("reports exact UTF-16 ranges for content and each marker", () => {
    const [block] = parseFormattedText("a *bc* d")
    expect(block?.spans.map((span) => span.range)).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 3 },
      { start: 3, end: 5 },
      { start: 5, end: 6 },
      { start: 6, end: 8 },
    ])
  })

  test("nests styles outermost first", () => {
    expect(shape("*_both_*")).toEqual([
      "m:open:*",
      "m:open:_",
      "t[bold,italic]:both",
      "m:close:_",
      "m:close:*",
    ])
    expect(shape("_*both*_")).toEqual([
      "m:open:_",
      "m:open:*",
      "t[italic,bold]:both",
      "m:close:*",
      "m:close:_",
    ])
  })

  test("parses every style of one line", () => {
    const styles = new Set<InlineFormatStyle>()
    for (const span of spansOf("*a* _b_ ~c~ `d` ```e```")) {
      if (span.kind === "marker") {
        styles.add(span.style)
      }
    }
    expect([...styles].sort()).toEqual(
      ["bold", "inlineCode", "italic", "monospace", "strikethrough"].sort(),
    )
  })

  test("splits the text into one block per line, blank lines included", () => {
    const blocks = parseFormattedText("a\n\nb\n")
    expect(blocks.map((block) => block.range)).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 2 },
      { start: 3, end: 4 },
      { start: 5, end: 5 },
    ])
    expect(blocks.map((block) => block.spans.length)).toEqual([1, 0, 1, 0])
  })

  test("parses empty text as one empty block", () => {
    expect(parseFormattedText("")).toEqual([
      { range: { start: 0, end: 0 }, lineStyle: null, prefix: null, spans: [] },
    ])
  })

  test("finds the quote prefix and formats the rest of the line", () => {
    const [block] = parseFormattedText("> first *line*")
    expect(block?.lineStyle).toBe("quote")
    expect(block?.prefix).toEqual({ text: "> ", range: { start: 0, end: 2 } })
    expect(shape("> first *line*")).toEqual([
      "t[]:first ",
      "m:open:*",
      "t[bold]:line",
      "m:close:*",
    ])
  })

  test.each([
    ["- item", "bulletList", "- "],
    ["1. item", "numberedList", "1. "],
    ["12. item", "numberedList", "12. "],
    ["> item", "quote", "> "],
  ] as const)("detects the line style of %j", (source, style, prefix) => {
    const [block] = parseFormattedText(source)
    expect(block?.lineStyle).toBe(style)
    expect(block?.prefix?.text).toBe(prefix)
  })

  test.each([
    ">no space",
    "-item",
    "1.item",
    " - indented",
    "a - b",
  ])("treats %j as a plain paragraph", (source) => {
    const [block] = parseFormattedText(source)
    expect(block?.lineStyle).toBeNull()
    expect(block?.prefix).toBeNull()
  })

  test("accepts an asterisk as a bullet and keeps it as the prefix", () => {
    const [block] = parseFormattedText("* item")
    expect(block?.lineStyle).toBe("bulletList")
    expect(block?.prefix).toEqual({ text: "* ", range: { start: 0, end: 2 } })
    expect(shape("* item")).toEqual(["t[]:item"])
  })

  test("formats the content of an asterisk bullet", () => {
    expect(shape("* *bold* x")).toEqual([
      "m:open:*",
      "t[bold]:bold",
      "m:close:*",
      "t[]: x",
    ])
    expect(parseFormattedText("* *bold* x")[0]?.lineStyle).toBe("bulletList")
  })

  test.each([
    "*bold* x",
    "*",
    "*x",
    "**",
    "* ",
  ])("does not treat %j as a bullet unless it has marker and space", (source) => {
    const [block] = parseFormattedText(source)
    expect(block?.lineStyle).toBe(source === "* " ? "bulletList" : null)
  })

  test("keeps asterisk and hyphen bullets as typed under keep rules", () => {
    const source = "* a\n- b\n* *c* d"
    expect(reconstruct(source, parseFormattedText(source))).toBe(source)
    expect(renderFormattedText(parseFormattedText(source), KEEP_ALL)).toBe(
      source,
    )
  })

  test("formats inside a list item and keeps the marker as its prefix", () => {
    expect(shape("- *a* b")).toEqual([
      "m:open:*",
      "t[bold]:a",
      "m:close:*",
      "t[]: b",
    ])
  })

  test("each quote line is its own block", () => {
    const blocks = parseFormattedText("> a\n> b\nc")
    expect(blocks.map((block) => block.lineStyle)).toEqual([
      "quote",
      "quote",
      null,
    ])
  })
})

describe("parseFormattedText: source reconstruction", () => {
  test.each([
    "",
    "plain",
    "*bold* _it_ ~st~ `c` ```m```",
    "> q *x*\n- b _y_\n1. n\nafter",
    "```a\nb```\n*x*",
    "line\r\nnext *b*\r\n",
    "\n\n",
    "{{first_name}} *Hi {{name}}* {a|b}",
    "*a _b* c_",
    "😀 *😀* 👨‍👩‍👧 _👨‍👩‍👧_",
    "`*not bold*` ``` x ```",
  ])("rebuilds %j exactly from the ranges", (source) => {
    expect(reconstruct(source, parseFormattedText(source))).toBe(source)
  })

  test("rendering with keep rules writes the source back", () => {
    for (const source of [
      "*a* _b_ ~c~",
      "> q\n> r\n- l\n1. m",
      "```x\ny``` and `z`",
      "2*3*4 snake_case https://a.b/x_y_z",
    ]) {
      expect(renderFormattedText(parseFormattedText(source), KEEP_ALL)).toBe(
        source,
      )
    }
  })
})

describe("parseFormattedText: UTF-16 and emoji", () => {
  test("counts a surrogate pair as two units in ranges", () => {
    const source = "😀 *b*"
    const [block] = parseFormattedText(source)
    const open = block?.spans.find((span) => span.kind === "marker")
    expect(open?.range).toEqual({ start: 3, end: 4 })
    expect(sliceOf(source, open?.range ?? { start: 0, end: 0 })).toBe("*")
  })

  test("matches an inner pair after an emoji and an earlier pair", () => {
    expect(shape("~{a|b}_😀 x *<*_~")).toEqual([
      "m:open:~",
      "t[strikethrough]:{a|b}",
      "m:open:_",
      "t[strikethrough,italic]:😀 x ",
      "m:open:*",
      "t[strikethrough,italic,bold]:<",
      "m:close:*",
      "m:close:_",
      "m:close:~",
    ])
  })

  test("formats around an emoji next to the marker", () => {
    expect(shape("*😀*")).toEqual(["m:open:*", "t[bold]:😀", "m:close:*"])
  })

  test("keeps a ZWJ sequence whole inside styled text", () => {
    const family = "👨‍👩‍👧"
    expect(shape(`_${family} ok_`)).toEqual([
      "m:open:_",
      `t[italic]:${family} ok`,
      "m:close:_",
    ])
  })

  test("treats a letter outside the BMP as a word character", () => {
    // U+1D400 is a mathematical bold capital A: a letter, so no word edge.
    expect(shape("\u{1D400}*b*")).toEqual(["t[]:\u{1D400}*b*"])
  })

  test("formats accented and non-Latin words", () => {
    expect(shape("*Chào bạn*!")).toEqual([
      "m:open:*",
      "t[bold]:Chào bạn",
      "m:close:*",
      "t[]:!",
    ])
  })
})

describe("parseFormattedText: code", () => {
  test("a fence on one line is monospace and not multiline", () => {
    const [, , close] = spansOf("```mono```")
    expect(shape("```mono```")).toEqual([
      "m:open:```",
      "t[monospace]:mono",
      "m:close:```",
    ])
    expect(close).toMatchObject({ kind: "marker", multiline: false })
  })

  test("a fence may span lines and stays in one block", () => {
    const blocks = parseFormattedText("```a\n*b*\nc``` after\nnext")
    expect(blocks).toHaveLength(2)
    expect(shape("```a\n*b*\nc``` after\nnext")).toEqual([
      "m:open:```",
      "t[monospace]:a\n*b*\nc",
      "m:close:```",
      "t[]: after",
    ])
    expect(spansOf("```a\nb```")[0]).toMatchObject({ multiline: true })
  })

  test("the text after a multiline fence belongs to the same block", () => {
    const blocks = parseFormattedText("> ```a\nb``` tail")
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.lineStyle).toBe("quote")
  })

  test("markers inside code stay literal", () => {
    expect(shape("`*not bold* _x_`")).toEqual([
      "m:open:`",
      "t[inlineCode]:*not bold* _x_",
      "m:close:`",
    ])
  })

  test("code inside a bold pair is formatted bold and code", () => {
    expect(shape("*`x` y*")).toEqual([
      "m:open:*",
      "m:open:`",
      "t[bold,inlineCode]:x",
      "m:close:`",
      "t[bold]: y",
      "m:close:*",
    ])
  })

  test.each([
    ["``"],
    ["``````"],
    ["```"],
    ["`"],
    ["`a"],
    ["a`"],
    ["`\n`"],
  ])("leaves %j as typed with no markers", (source) => {
    expect(
      parseFormattedText(source).every((block) =>
        block.spans.every((span) => span.kind === "text"),
      ),
    ).toBe(true)
  })

  test("a single backtick pair cannot span lines", () => {
    expect(shape("`a\nb`", 0)).toEqual(["t[]:`a"])
  })

  test("fence content may hold backticks", () => {
    expect(shape("```a`b```")).toEqual([
      "m:open:```",
      "t[monospace]:a`b",
      "m:close:```",
    ])
  })

  test("a fence inside single backticks is not swallowed by them", () => {
    expect(shape("`a ```b``` c`")).toEqual([
      "t[]:`a ",
      "m:open:```",
      "t[monospace]:b",
      "m:close:```",
      "t[]: c`",
    ])
  })

  test("drops U+E000 from the text but keeps ranges inside the source", () => {
    const source = "a\uE000 *b*"
    const [block] = parseFormattedText(source)
    expect(
      block?.spans.map((span) => span.kind === "text" && span.text),
    ).toEqual(["a ", false, "b", false])
    for (const span of block?.spans ?? []) {
      expect(span.range.end).toBeLessThanOrEqual(source.length)
    }
  })

  test("a dropped U+E000 does not turn a letter edge into a word edge", () => {
    expect(shape("a\uE000*b*")).toEqual(["t[]:a*b*"])
  })
})

describe("parseFormattedText: word edges and literals", () => {
  test.each([
    "2*3*4 = 24",
    "snake_case_name",
    "https://example.com/a_b_c",
    "price * 2",
    "x * not closed",
    "x * spaced *",
    "a_b_",
    "**",
    "__",
    "~~",
    "Tom & Jerry <3",
  ])("finds no marker in %j", (source) => {
    expect(shape(source)).toEqual([`t[]:${source}`])
  })

  test("does not pair a marker across a line break inside a code fence", () => {
    const blocks = parseFormattedText("*a ```b\nc``` d*")
    expect(markerPairs(blocks).map((pair) => pair.style)).toEqual(["monospace"])
  })

  test("a pair rejected across a fence line break leaves later pairs intact", () => {
    const blocks = parseFormattedText("*a ```b\nc``` *ok*")
    expect(markerPairs(blocks).map((pair) => pair.style)).toEqual([
      "monospace",
      "bold",
    ])
    expect(html("*a ```b\nc``` *ok*")).toBe("*a <pre>b\nc</pre> <b>ok</b>")
  })

  test("a combining mark is part of the word before a marker", () => {
    // "é" typed as e + U+0301 behaves like the single character "é".
    expect(shape("e\u0301*x*")).toEqual(["t[]:e\u0301*x*"])
    expect(shape("\u00e9*x*")).toEqual(["t[]:\u00e9*x*"])
    expect(shape("*xe\u0301*")).toEqual([
      "m:open:*",
      "t[bold]:xe\u0301",
      "m:close:*",
    ])
  })

  test("does not pair a marker across a line break", () => {
    expect(
      parseFormattedText("*start\nend*").map((block) => block.spans),
    ).toEqual([
      [expect.objectContaining({ text: "*start" })],
      [expect.objectContaining({ text: "end*" })],
    ])
  })

  test("formats next to punctuation", () => {
    expect(shape("(*x*)")).toEqual([
      "t[]:(",
      "m:open:*",
      "t[bold]:x",
      "m:close:*",
      "t[]:)",
    ])
  })

  test("formats two pairs on one line", () => {
    expect(shape("*a* and *b*")).toEqual([
      "m:open:*",
      "t[bold]:a",
      "m:close:*",
      "t[]: and ",
      "m:open:*",
      "t[bold]:b",
      "m:close:*",
    ])
  })

  test("does not format content that starts or ends with a space", () => {
    expect(shape("x * a*")).toEqual(["t[]:x * a*"])
    expect(shape("*a *")).toEqual(["t[]:*a *"])
  })

  test("keeps the unmatched marker literal beside a matched pair", () => {
    expect(shape("*a* b*")).toEqual([
      "m:open:*",
      "t[bold]:a",
      "m:close:*",
      "t[]: b*",
    ])
  })
})

describe("parseFormattedText: nested, crossed and unmatched markers", () => {
  test("rejects an inner pair that crosses an outer one", () => {
    expect(shape("*a _b* c_")).toEqual([
      "m:open:*",
      "t[bold]:a _b",
      "m:close:*",
      "t[]: c_",
    ])
  })

  test("accepts a pair that lies wholly inside another", () => {
    expect(shape("*a _b_ c*")).toEqual([
      "m:open:*",
      "t[bold]:a ",
      "m:open:_",
      "t[bold,italic]:b",
      "m:close:_",
      "t[bold]: c",
      "m:close:*",
    ])
  })

  test("styles three levels deep in pass order", () => {
    expect(shape("~*_x_*~")).toEqual([
      "m:open:~",
      "m:open:*",
      "m:open:_",
      "t[strikethrough,bold,italic]:x",
      "m:close:_",
      "m:close:*",
      "m:close:~",
    ])
  })
})

describe("parseFormattedText: variables, spintax, line breaks", () => {
  test("formats around a variable", () => {
    expect(shape("*Hi {{first_name}}*")).toEqual([
      "m:open:*",
      "t[bold]:Hi {{first_name}}",
      "m:close:*",
    ])
  })

  test("underscores inside a variable name do not italicise", () => {
    expect(shape("{{first_name}} and {{last_name}}")).toEqual([
      "t[]:{{first_name}} and {{last_name}}",
    ])
  })

  test("a variable can be the whole content", () => {
    expect(shape("_{{x}}_")).toEqual([
      "m:open:_",
      "t[italic]:{{x}}",
      "m:close:_",
    ])
  })

  test("treats spintax as plain text", () => {
    expect(shape("{a|b} *c*")).toEqual([
      "t[]:{a|b} ",
      "m:open:*",
      "t[bold]:c",
      "m:close:*",
    ])
  })

  test("formats around spintax", () => {
    expect(shape("*{a|b}*")).toEqual(["m:open:*", "t[bold]:{a|b}", "m:close:*"])
  })

  test("splits only on line feeds and keeps a carriage return as text", () => {
    const blocks = parseFormattedText("*a*\r\n_b_\r\n")
    expect(blocks).toHaveLength(3)
    expect(blocks.map((block) => block.range)).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
      { start: 10, end: 10 },
    ])
    expect(shape("*a*\r\n_b_\r\n", 0)).toEqual([
      "m:open:*",
      "t[bold]:a",
      "m:close:*",
      "t[]:\r",
    ])
  })

  test("a carriage return before the closing marker is not a word character", () => {
    expect(shape("*a*\r")).toEqual([
      "m:open:*",
      "t[bold]:a",
      "m:close:*",
      "t[]:\r",
    ])
  })
})

describe("renderFormattedText", () => {
  test("wrap writes open and close tags around the content", () => {
    expect(html("Hi *Tom*, see _this_.")).toBe(
      "Hi <b>Tom</b>, see <i>this</i>.",
    )
  })

  test("wrap nests in the order of the markers", () => {
    expect(html("*_both_*")).toBe("<b><i>both</i></b>")
    expect(html("_*both*_")).toBe("<i><b>both</b></i>")
  })

  test("wrap uses the multiline tags for a fence that holds a line break", () => {
    expect(html("```line 1\nline 2```")).toBe("<pre>line 1\nline 2</pre>")
    expect(html("```mono```")).toBe("<code>mono</code>")
  })

  test("wrap falls back to open and close when no multiline tags exist", () => {
    expect(html("`a`")).toBe("<code>a</code>")
    const rules = withInline({
      monospace: { mode: "wrap", open: "[", close: "]" },
    })
    expect(renderFormattedText(parseFormattedText("```a\nb```"), rules)).toBe(
      "[a\nb]",
    )
  })

  test("escape applies to text, not to the tags it writes", () => {
    expect(html("*Tom & <Jerry>* > x")).toBe(
      "<b>Tom &amp; &lt;Jerry&gt;</b> &gt; x",
    )
  })

  test("escape applies inside code and to unmatched markers", () => {
    expect(html("`*a* <b>`")).toBe("<code>*a* &lt;b&gt;</code>")
    expect(html("a & *b")).toBe("a &amp; *b")
  })

  test("groups consecutive quote lines into one wrapped run", () => {
    expect(html("> first *line*\n> second\nafter")).toBe(
      "<blockquote>first <b>line</b>\nsecond</blockquote>\nafter",
    )
  })

  test("starts a new run after a gap", () => {
    expect(html("> a\nb\n> c")).toBe(
      "<blockquote>a</blockquote>\nb\n<blockquote>c</blockquote>",
    )
  })

  test("a quote that holds a multiline fence stays one quote line", () => {
    expect(html("> ```a\nb``` x")).toBe(
      "<blockquote><pre>a\nb</pre> x</blockquote>",
    )
  })

  test("a quote prefix with nothing after it stays as typed", () => {
    expect(html("> ")).toBe("&gt; ")
    expect(html("a\n> \n> b")).toBe("a\n&gt; \n<blockquote>b</blockquote>")
  })

  test("keep leaves list markers as typed and still formats the item", () => {
    expect(html("- *a*\n1. _b_")).toBe("- <b>a</b>\n1. <i>b</i>")
  })

  test("strip rewrites the content of a literal style once its markers go", () => {
    const rules = withInline({
      inlineCode: { mode: "strip", literal: (text) => text.toUpperCase() },
    })
    expect(renderFormattedText(parseFormattedText("a `b*c` d"), rules)).toBe(
      "a B*C d",
    )
  })

  test("strip removes the marker and keeps the content", () => {
    const rules = withInline({
      inlineCode: { mode: "strip" },
      monospace: { mode: "strip" },
    })
    expect(
      renderFormattedText(parseFormattedText("`a` and ```b\nc```"), rules),
    ).toBe("a and b\nc")
  })

  test("strip on a line style drops the prefix without wrapping", () => {
    const rules: FormattedTextRenderRules = {
      ...KEEP_ALL,
      line: { ...KEEP_ALL.line, quote: { mode: "strip" } },
    }
    expect(renderFormattedText(parseFormattedText("> a\n> b\nc"), rules)).toBe(
      "a\nb\nc",
    )
  })

  test("keep leaves bold and italic as typed", () => {
    const rules = withInline({ inlineCode: { mode: "strip" } })
    expect(renderFormattedText(parseFormattedText("*a* _b_ `c`"), rules)).toBe(
      "*a* _b_ c",
    )
  })

  test("pad puts a space outside each marker", () => {
    const rules = withInline({
      bold: { mode: "pad" },
      italic: { mode: "pad" },
      inlineCode: { mode: "pad" },
    })
    expect(renderFormattedText(parseFormattedText("*a* _b_ `c`"), rules)).toBe(
      " *a*   _b_   `c` ",
    )
  })

  test("pad leaves a pair that wraps nothing unchanged", () => {
    const rules = withInline({ bold: { mode: "pad" } })
    expect(renderFormattedText(parseFormattedText("2*3*4"), rules)).toBe(
      "2*3*4",
    )
  })

  test("passes plain text through byte for byte", () => {
    for (const source of [
      "plain",
      "",
      "a\n\nb",
      "Tom & Jerry <3",
      "{{x}} {a|b} https://a.b/x_y_z snake_case",
      "line\r\nnext",
    ]) {
      expect(renderFormattedText(parseFormattedText(source), HTML_RULES)).toBe(
        escapeHtml(source),
      )
    }
  })

  test("without an escape function text is written unchanged", () => {
    expect(
      renderFormattedText(parseFormattedText("<&> *a*"), {
        ...KEEP_ALL,
      }),
    ).toBe("<&> *a*")
  })

  test("escape also covers kept markers and prefixes", () => {
    const rules: FormattedTextRenderRules = {
      ...KEEP_ALL,
      escape: (text) => `[${text}]`,
    }
    expect(renderFormattedText(parseFormattedText("- *a*"), rules)).toBe(
      "[- ][*][a][*]",
    )
  })
})

describe("parseFormattedText: URLs, emails and variables are literal", () => {
  test.each([
    "https://x.io/_a_/b",
    "http://x.io/?x=_y_&z=*w*",
    "see https://x.io/~a~/b now",
    "https://x.io/a_b_c/*d*",
    "HTTPS://x.io/_a_/b",
    "Http://x.io/_a_/b",
    "_sales_@example.com",
    "{{_name_}}",
    "{{contact.*vip*}}",
  ])("finds no marker in %j", (source) => {
    expect(shape(source)).toEqual([`t[]:${source}`])
  })

  test("bold around a URL still formats, the URL stays one plain span", () => {
    expect(shape("*see https://a.b/x*")).toEqual([
      "m:open:*",
      "t[bold]:see https://a.b/x",
      "m:close:*",
    ])
  })

  test("a URL at the start and at the end of a line", () => {
    expect(shape("https://a.b/_x_ *hi*")).toEqual([
      "t[]:https://a.b/_x_ ",
      "m:open:*",
      "t[bold]:hi",
      "m:close:*",
    ])
    expect(shape("*hi* https://a.b/_x_")).toEqual([
      "m:open:*",
      "t[bold]:hi",
      "m:close:*",
      "t[]: https://a.b/_x_",
    ])
  })

  test.each([
    ["_sales_@example.com _hello_", "_sales_@example.com <i>hello</i>"],
    [
      "_\u{10400}_sales_@example.com _hello_",
      "_\u{10400}_sales_@example.com <i>hello</i>",
    ],
    ["_o'hare_@example.com _hello_", "_o'hare_@example.com <i>hello</i>"],
    [
      "_sales_@example.com_suffix _hello_",
      "_sales_@example.com_suffix <i>hello</i>",
    ],
    ["*a@b.com* and _c@d.io_", "<b>a@b.com</b> and <i>c@d.io</i>"],
    ["*_a@b.com_*", "<b><i>a@b.com</i></b>"],
    ["*_a@b.com_", "*_a@b.com_"],
    ["{{user}}@example.com", "{{user}}@example.com"],
  ])("an email does not take a later marker: %j", (source, expected) => {
    expect(html(source)).toBe(expected)
  })

  test("formats a marker pair right around an email", () => {
    expect(shape("_a@b.com_")).toEqual([
      "m:open:_",
      "t[italic]:a@b.com",
      "m:close:_",
    ])
  })

  test("a backtick inside a variable does not take the one of later code", () => {
    expect(shape("{{`x}} `ok`")).toEqual([
      "t[]:{{`x}} ",
      "m:open:`",
      "t[inlineCode]:ok",
      "m:close:`",
    ])
  })

  test("formats around an email and a variable", () => {
    expect(shape("_mail a_b@c.io_ *{{x_y}}*")).toEqual([
      "m:open:_",
      "t[italic]:mail a_b@c.io",
      "m:close:_",
      "t[]: ",
      "m:open:*",
      "t[bold]:{{x_y}}",
      "m:close:*",
    ])
  })

  test("a backtick ends a URL, so code opened before it still closes", () => {
    expect(shape("`https://a.b`/path")).toEqual([
      "m:open:`",
      "t[inlineCode]:https://a.b",
      "m:close:`",
      "t[]:/path",
    ])
  })

  test("a URL inside code stays inside the code span", () => {
    expect(shape("`https://a.b/_x_`")).toEqual([
      "m:open:`",
      "t[inlineCode]:https://a.b/_x_",
      "m:close:`",
    ])
  })
})

describe("markerPairs", () => {
  test("pairs each open marker with its close, nested pairs included", () => {
    const source = "*a _b_ c* ~d~"
    const pairs = markerPairs(parseFormattedText(source)).map((pair) => ({
      style: pair.style,
      open: sliceOf(source, pair.open),
      close: sliceOf(source, pair.close),
      start: pair.open.start,
      end: pair.close.end,
    }))

    expect(pairs).toEqual(
      expect.arrayContaining([
        { style: "bold", open: "*", close: "*", start: 0, end: 9 },
        { style: "italic", open: "_", close: "_", start: 3, end: 6 },
        { style: "strikethrough", open: "~", close: "~", start: 10, end: 13 },
      ]),
    )
    expect(pairs).toHaveLength(3)
  })

  test("pairs a code fence that spans lines and ignores unmatched markers", () => {
    const source = "*open\n```a\nb``` `c`"
    const pairs = markerPairs(parseFormattedText(source))

    expect(pairs.map((pair) => pair.style).sort()).toEqual([
      "inlineCode",
      "monospace",
    ])
  })
})

describe("hasFormattedText", () => {
  test.each([
    ["*bold*", true],
    ["`code`", true],
    ["> quote", true],
    ["plain", false],
    ["- a\n1. b", false],
    ["*unmatched", false],
    ["https://a.b/_x_", false],
    ["", false],
  ])("%j is %s", (source, expected) => {
    expect(hasFormattedText(parseFormattedText(source), HTML_RULES)).toBe(
      expected,
    )
  })
})

describe("formatTextWithRules", () => {
  test("returns plain text as the same string", () => {
    expect(formatTextWithRules("plain *text", KEEP_ALL)).toBe("plain *text")
  })

  test("renders a marker pair with the rules", () => {
    const strip: FormattedTextRenderRules = {
      ...KEEP_ALL,
      inline: { ...KEEP_ALL.inline, bold: { mode: "strip" } },
    }

    expect(formatTextWithRules("a *b* c", strip)).toBe("a b c")
  })
})
