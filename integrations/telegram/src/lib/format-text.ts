/**
 * Turns message text written in WhatsApp's formatting syntax — the one syntax
 * authors use across every channel — into Telegram HTML: bold, italic,
 * strikethrough, inline code, code blocks, and lines starting with "> ".
 *
 * Safety comes from the order of work: every character of the text is
 * HTML-escaped first, and the only tags in the result are the ones built
 * here, always properly nested. So a contact name like "Tom & Jerry" or a
 * price like "<50%" can never make Telegram reject the message, and a marker
 * without a partner simply stays as typed.
 */

export type TelegramFormattedText = {
  text: string
  /** Set only when the text holds formatting; plain text is sent as-is. */
  parseMode?: "HTML"
}

// A private-use character marks where a cut-out code span goes back in.
const PLACEHOLDER_EDGE = ""
const CODE_BLOCK_PATTERN = /```([\s\S]+?)```/g
const INLINE_CODE_PATTERN = /`([^`\n]+)`/g
const PLACEHOLDER_PATTERN = /(\d+)/g
const QUOTE_LINE_PATTERN = /^> /
const OWN_TAG_PATTERN = /<(\/?)(b|i|s|code|pre|blockquote)>/g
const HAS_OWN_TAG_PATTERN = /<(?:b|i|s|code|pre|blockquote)>/

// WhatsApp treats a marker as formatting only at a word edge: `2*3*4`,
// `snake_case_name` and `https://a.b/x_y_z` keep their characters.
const INLINE_MARKERS = [
  { marker: "\\*", tag: "b" },
  { marker: "_", tag: "i" },
  { marker: "~", tag: "s" },
] as const

const buildMarkerPattern = (marker: string): RegExp =>
  new RegExp(
    `(^|[^\\p{L}\\p{N}])${marker}(?=[^\\s${marker}])([^\\n]*?[^\\s${marker}])${marker}(?=$|[^\\p{L}\\p{N}])`,
    "gmu",
  )

const MARKER_PATTERNS = INLINE_MARKERS.map(({ marker, tag }) => ({
  pattern: buildMarkerPattern(marker),
  tag,
}))

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

/** True when every tag built here inside `html` is closed in order. */
const hasBalancedTags = (html: string): boolean => {
  const openTags: string[] = []
  for (const match of html.matchAll(OWN_TAG_PATTERN)) {
    const [, closing, tag] = match
    if (!closing) {
      openTags.push(tag)
    } else if (openTags.pop() !== tag) {
      return false
    }
  }
  return openTags.length === 0
}

const applyInlineMarkers = (escapedLine: string): string =>
  MARKER_PATTERNS.reduce(
    (line, { pattern, tag }) =>
      line.replace(pattern, (whole, before: string, content: string) =>
        hasBalancedTags(content)
          ? `${before}<${tag}>${content}</${tag}>`
          : whole,
      ),
    escapedLine,
  )

const formatLines = (text: string): string => {
  const output: string[] = []
  let quoteLines: string[] = []

  const flushQuote = () => {
    if (quoteLines.length > 0) {
      output.push(`<blockquote>${quoteLines.join("\n")}</blockquote>`)
      quoteLines = []
    }
  }

  for (const line of text.split("\n")) {
    if (QUOTE_LINE_PATTERN.test(line)) {
      quoteLines.push(
        applyInlineMarkers(escapeHtml(line.replace(QUOTE_LINE_PATTERN, ""))),
      )
      continue
    }
    flushQuote()
    output.push(applyInlineMarkers(escapeHtml(line)))
  }
  flushQuote()

  return output.join("\n")
}

export const formatTelegramText = (rawText: string): TelegramFormattedText => {
  // Code is cut out first so markers inside it stay literal; the placeholder
  // edge character cannot occur in the text, as it is stripped here.
  const codeSpans: string[] = []
  const keepCode = (html: string) => {
    codeSpans.push(html)
    return `${PLACEHOLDER_EDGE}${codeSpans.length - 1}${PLACEHOLDER_EDGE}`
  }

  const withoutCode = rawText
    .replaceAll(PLACEHOLDER_EDGE, "")
    .replace(CODE_BLOCK_PATTERN, (_whole, code: string) =>
      code.includes("\n")
        ? keepCode(`<pre>${escapeHtml(code)}</pre>`)
        : keepCode(`<code>${escapeHtml(code)}</code>`),
    )
    .replace(INLINE_CODE_PATTERN, (_whole, code: string) =>
      keepCode(`<code>${escapeHtml(code)}</code>`),
    )

  const html = formatLines(withoutCode).replace(
    PLACEHOLDER_PATTERN,
    (_whole, index: string) => codeSpans[Number(index)] ?? "",
  )

  return HAS_OWN_TAG_PATTERN.test(html)
    ? { text: html, parseMode: "HTML" }
    : { text: rawText }
}
