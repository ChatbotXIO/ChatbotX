import { textFormatStyles } from "@chatbotx.io/utils/text-formatting"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { ChannelFormattedText } from "@/components/channel-formatted-text"
import { FormattedText } from "@/components/formatted-text"

const PATTERN_0 = /<\/span>plain$/
const PATTERN_1 = /[*_~`]/
const PATTERN_2 = /^- <strong[^>]*>one<\/strong>$/
const PATTERN_3 = /^a\n\n<strong/

const MULTILINE_CODE_PATTERN = /<code class="[^"]*\binline-block\b/

const NESTED_PATTERN = /<strong[^>]*><em[^>]*>both<\/em><\/strong>/

const allStyles = textFormatStyles.options

const html = (
  text: string,
  styles: readonly (typeof allStyles)[number][] = allStyles,
) => renderToStaticMarkup(<FormattedText styles={styles} text={text} />)

describe("FormattedText", () => {
  test.each([
    ["*bold*", "<strong"],
    ["_italic_", "<em"],
    ["~gone~", "<s "],
    ["`code`", "<code"],
    ["```fence```", "<code"],
  ])("renders %s as an element and drops its markers", (text, tag) => {
    const out = html(text)
    expect(out).toContain(tag)
    expect(out).not.toMatch(PATTERN_1)
  })

  test("renders only the given styles and keeps the rest as typed", () => {
    const out = html("*bold* and _italic_", ["italic"])
    expect(out).toContain("*bold*")
    expect(out).toContain("<em")
    expect(out).not.toContain("<strong")
    expect(out).not.toContain("_italic_")
  })

  test("returns the text unchanged when no style is rendered", () => {
    expect(html("*bold* > x\n- a", [])).toBe("*bold* &gt; x\n- a")
  })

  test("nests styles that wrap each other", () => {
    expect(html("*_both_*")).toMatch(NESTED_PATTERN)
  })

  test("renders a quote line with a border and without its prefix", () => {
    const out = html("> quoted\nplain")
    expect(out).toContain("border-s-2")
    expect(out).toContain("quoted")
    expect(out).not.toContain("&gt;")
    // The block element ends its own line, so no extra line break follows.
    expect(out).toMatch(PATTERN_0)
  })

  test("keeps the blank line between two quotes", () => {
    const out = html("> a\n\n> b")
    expect(out.match(/border-s-2/g)).toHaveLength(2)
    expect(out).toContain("</span>\n<span")
  })

  test("a quote prefix with nothing after it stays as typed", () => {
    const out = html("a\n> ")
    expect(out).toBe("a\n&gt; ")
  })

  test("keeps a quote prefix when quote is not rendered", () => {
    const out = html("> quoted", ["bold"])
    expect(out).toContain("&gt; quoted")
    expect(out).not.toContain("border-s-2")
  })

  test("keeps the prefix of list lines", () => {
    expect(html("- one\n2. two")).toBe("- one\n2. two")
  })

  test("formats inside a list line while keeping its prefix", () => {
    expect(html("- *one*")).toMatch(PATTERN_2)
  })

  test("keeps a multiline fence in one code element", () => {
    const out = html("```a\nb```\nafter")
    expect(out.match(/<code/g)).toHaveLength(1)
    expect(out).toContain("a\nb")
    // A fence over several lines shows as a box, not as inline code.
    expect(out).toMatch(MULTILINE_CODE_PATTERN)
    expect(out).toContain("</code>\nafter")
  })

  test("leaves URLs and variables untouched", () => {
    const text = "see https://a.b/x_y_z and {{first_name}} snake_case_name"
    expect(html(text)).toBe(text)
  })

  test("keeps line breaks, including blank lines", () => {
    expect(html("a\n\n*b*")).toMatch(PATTERN_3)
  })

  test("escapes markup instead of injecting it", () => {
    const out = html("*<img src=x onerror=alert(1)>*")
    expect(out).not.toContain("<img")
    expect(out).toContain("&lt;img")
  })

  test("keeps unmatched markers as typed", () => {
    expect(html("2*3*4 and *open")).toBe("2*3*4 and *open")
  })
})

describe("ChannelFormattedText", () => {
  const channelHtml = (channel: string | undefined, text: string) =>
    renderToStaticMarkup(<ChannelFormattedText channel={channel} text={text} />)

  test("a channel that renders some styles formats only those", () => {
    const out = channelHtml("line", "*bold* _italic_ ~gone~")

    expect(out).toContain("<strong")
    expect(out).toContain("<em")
    expect(out).not.toContain("<s ")
    expect(out).toContain("~gone~")
  })

  test("a channel that does not nest styles shows only the outer one", () => {
    // Every character stays bold, the inner `_` included, as Messenger shows it.
    expect(channelHtml("messenger", "*_both_*")).toBe(
      ["_", "both", "_"]
        .map((text) => `<strong class="font-bold">${text}</strong>`)
        .join(""),
    )
    expect(channelHtml("messenger", "_a *b* c_")).not.toContain("<strong")
    expect(channelHtml("whatsapp", "*_both_*")).toMatch(NESTED_PATTERN)
  })

  test("a channel shows the markers it removes the way it sends them", () => {
    expect(
      channelHtml("messenger", "`code` ```mono```\n> quoted *b*\n- item"),
    ).toBe('code mono\nquoted <strong class="font-bold">b</strong>\n- item')
  })

  test("each channel renders its own styles (quote on WhatsApp, not LINE)", () => {
    expect(channelHtml("whatsapp", "> q")).toContain("border-s-2")
    expect(channelHtml("line", "> q")).toBe("q")
    expect(channelHtml("messenger", "~gone~")).toContain("<s ")
  })

  test("a channel without formatting shows the text as typed", () => {
    expect(channelHtml("zalo", "*bold* _italic_")).toBe("*bold* _italic_")
  })

  test.each([
    ["omnichannel", "omnichannel"],
    ["no channel", undefined],
  ])("%s shows only the styles every formatting channel renders", (_label, channel) => {
    const out = channelHtml(channel, "~gone~ *bold* `code`")

    expect(out).toContain("<strong")
    expect(out).not.toContain("<s ")
    expect(out).toContain("~gone~")
    expect(out).toContain("`code`")
  })
})
