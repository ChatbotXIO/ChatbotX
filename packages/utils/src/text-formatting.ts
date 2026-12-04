/**
 * Message text formatting in WhatsApp syntax: the one syntax authors type on
 * every channel. This file owns the syntax tables, a parser that turns a whole
 * text into blocks with UTF-16 source ranges, and a channel-agnostic renderer
 * driven by a per-style rule map. Which channel uses which rules lives with
 * the channel, never here.
 *
 * Pure TypeScript with no Node imports, so the builder's Edge bundle can reach
 * it.
 */
import { z } from "zod"

export const inlineFormatStyles = [
  "bold",
  "italic",
  "strikethrough",
  "inlineCode",
  "monospace",
] as const
export type InlineFormatStyle = (typeof inlineFormatStyles)[number]

export const lineFormatStyles = ["quote", "bulletList", "numberedList"] as const
export type LineFormatStyle = (typeof lineFormatStyles)[number]

export const textFormatStyles = z.enum([
  ...inlineFormatStyles,
  ...lineFormatStyles,
])
export type TextFormatStyle = z.infer<typeof textFormatStyles>

interface InlineFormatSyntax {
  /** Code: found first, never formatted inside, and may span lines. */
  literalContent: boolean
  /** The text typed before and after the formatted content. */
  marker: string
  /** One pair may enclose several lines, so the editor wraps them as one. */
  spansLines: boolean
}

interface LineFormatSyntax {
  /** Matches the prefix already at the start of a line. */
  pattern: RegExp
  /**
   * What the editor writes at the start of a line to apply the style;
   * `lineIndex` counts from 0 over the lines being styled together.
   */
  prefixAt: (lineIndex: number) => string
}

export const INLINE_FORMAT_SYNTAX: Record<
  InlineFormatStyle,
  InlineFormatSyntax
> = {
  bold: { marker: "*", literalContent: false, spansLines: false },
  italic: { marker: "_", literalContent: false, spansLines: false },
  strikethrough: { marker: "~", literalContent: false, spansLines: false },
  inlineCode: { marker: "`", literalContent: true, spansLines: false },
  monospace: { marker: "```", literalContent: true, spansLines: true },
}

export const LINE_FORMAT_SYNTAX: Record<LineFormatStyle, LineFormatSyntax> = {
  quote: { prefixAt: () => "> ", pattern: /^> / },
  bulletList: { prefixAt: () => "- ", pattern: /^[-*] / },
  numberedList: {
    prefixAt: (lineIndex) => `${lineIndex + 1}. `,
    pattern: /^\d+\. /,
  },
}

export interface SourceRange {
  /** Exclusive. */
  end: number
  /** UTF-16 offset into the parsed source. */
  start: number
}

interface TextSpan {
  kind: "text"
  range: SourceRange
  /** Every style wrapping this text, outermost first. */
  styles: readonly InlineFormatStyle[]
  text: string
}

interface MarkerSpan {
  kind: "marker"
  /** True when the text between this pair of markers holds a line break. */
  multiline: boolean
  range: SourceRange
  side: "open" | "close"
  style: InlineFormatStyle
  text: string
}

export type InlineSpan = TextSpan | MarkerSpan

interface BlockPrefix {
  range: SourceRange
  text: string
}

export interface MarkerPair {
  close: SourceRange
  open: SourceRange
  style: InlineFormatStyle
}

/** One source line; a code fence that spans lines stays inside one block. */
export interface TextBlock {
  lineStyle: LineFormatStyle | null
  /** Set exactly when `lineStyle` is. */
  prefix: BlockPrefix | null
  range: SourceRange
  spans: readonly InlineSpan[]
}

/** Every matched marker pair of the blocks, with the range of each marker. */
export const markerPairs = (blocks: readonly TextBlock[]): MarkerPair[] => {
  const pairs: MarkerPair[] = []
  for (const block of blocks) {
    const open: MarkerSpan[] = []
    for (const span of block.spans) {
      if (span.kind !== "marker") {
        continue
      }
      if (span.side === "open") {
        open.push(span)
        continue
      }
      const opener = open.pop()
      if (opener) {
        pairs.push({
          style: opener.style,
          open: opener.range,
          close: span.range,
        })
      }
    }
  }
  return pairs
}

// Stands in for text that must not be parsed: code already found, and markers
// already matched by an earlier pass. U+E000 is dropped from the input first
// (as the Telegram converter always did), so it cannot occur in real text.
const SENTINEL = "\uE000"

const escapeRegExp = (text: string): string =>
  text.replace(/[$()*+.?[\\\]^{|}/]/g, "\\$&")

const fenceMarker = escapeRegExp(INLINE_FORMAT_SYNTAX.monospace.marker)
const spanMarker = escapeRegExp(INLINE_FORMAT_SYNTAX.inlineCode.marker)

// Fences first, then single backticks over what is left.
const CODE_PATTERNS: readonly {
  style: InlineFormatStyle
  pattern: RegExp
}[] = [
  {
    style: "monospace",
    pattern: new RegExp(`${fenceMarker}[\\s\\S]+?${fenceMarker}`, "g"),
  },
  {
    style: "inlineCode",
    pattern: new RegExp(
      `${spanMarker}[^${spanMarker}\\n${SENTINEL}]+${spanMarker}`,
      "g",
    ),
  },
]

// A URL ends at a backtick, which a URL cannot hold unencoded, so
// `` `https://a.b`/x `` is code, and before trailing marker or sentence
// characters, so `*see https://a.b/x*` still formats. A `{{variable}}` stays whole so its
// value is inserted as is.
const URL_PATTERN = /https?:\/\/[^\s`]*[^\s*_~`.,;:!?)\]]/giu
const VARIABLE_PATTERN = /\{\{[^{}\n]*\}\}/gu

// An email is found from its `@`, so the scan stays linear on long text. Its
// local part holds at most 64 of the characters an address may hold, but a
// backtick, which opens code. A leading marker is part of the address, as in
// `_sales_@x.com`, unless the same marker closes at a word edge right after
// it, as in `_a@b.com_`: that pair formats the address.
const EMAIL_LOCAL_PART_MAX_LENGTH = 64
const EMAIL_LOCAL_PART = /[\p{L}\p{N}\p{M}!#$%&'*+/=?^_{|}~.-]+$/u
const EMAIL_DOMAIN = /[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/uy

// Letters, digits and combining marks: a marker beside one is not at a word
// edge, so `é*x*` stays as typed whether `é` is typed as one or two characters.
const WORD_CHARACTER = "\\p{L}\\p{N}\\p{M}"

// A marker formats only at a word edge: `2*3*4`, `snake_case_name` and
// `https://a.b/x_y_z` keep their characters. Groups: 1 = char before the
// opening marker (or empty), 2 = content.
const buildPairPattern = (marker: string): RegExp => {
  const escaped = escapeRegExp(marker)
  return new RegExp(
    `(^|[^${WORD_CHARACTER}])${escaped}(?=[^\\s${escaped}])([^\\n]*?[^\\s${escaped}])${escaped}(?=$|[^${WORD_CHARACTER}])`,
    "gmu",
  )
}

// Passes run in this order, which decides which style wraps which.
const PAIR_PATTERNS = inlineFormatStyles
  .filter((style) => !INLINE_FORMAT_SYNTAX[style].literalContent)
  .map((style) => ({
    style,
    pattern: buildPairPattern(INLINE_FORMAT_SYNTAX[style].marker),
  }))

const PAIR_MARKERS = new Set(
  PAIR_PATTERNS.map(({ style }) => INLINE_FORMAT_SYNTAX[style].marker),
)

const STARTS_WITH_WORD_CHARACTER = new RegExp(`^[${WORD_CHARACTER}]`, "u")

/** True when a marker beside `char` (one code point) is not at a word edge. */
export const isWordCharacter = (char: string): boolean =>
  STARTS_WITH_WORD_CHARACTER.test(char)

/** True when a marker at `offset` could close a pair: no word follows it. */
const canCloseAt = (text: string, offset: number): boolean =>
  !STARTS_WITH_WORD_CHARACTER.test(text.slice(offset + 1, offset + 3))

interface MatchedPair {
  close: number
  /** Offsets in the line content of the opening and closing marker. */
  open: number
  style: InlineFormatStyle
}

interface CodeSpan {
  end: number
  /** Offsets in the working text, markers included. */
  start: number
  style: InlineFormatStyle
}

interface MarkerToken {
  end: number
  multiline: boolean
  side: "open" | "close"
  start: number
  style: InlineFormatStyle
}

/** The opening and closing marker tokens of a `style` pair. */
const markerTokens = (
  style: InlineFormatStyle,
  open: number,
  close: number,
  multiline: boolean,
): MarkerToken[] => {
  const length = INLINE_FORMAT_SYNTAX[style].marker.length
  return [
    { style, side: "open", start: open, end: open + length, multiline },
    { style, side: "close", start: close, end: close + length, multiline },
  ]
}

const maskRange = (text: string, start: number, end: number): string =>
  text.slice(0, start) + SENTINEL.repeat(end - start) + text.slice(end)

const patternRanges = (text: string, pattern: RegExp): SourceRange[] =>
  [...text.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }))

const emailRanges = (text: string): SourceRange[] =>
  [...text.matchAll(/@/g)].flatMap(({ index: at }) => {
    const before = text.slice(Math.max(0, at - EMAIL_LOCAL_PART_MAX_LENGTH), at)
    const start = at - (EMAIL_LOCAL_PART.exec(before)?.[0].length ?? 0)
    EMAIL_DOMAIN.lastIndex = at + 1
    const domain = EMAIL_DOMAIN.exec(text)
    const end = EMAIL_DOMAIN.lastIndex
    const localStart = start + enclosingMarkerLength(text, start, end)
    return localStart < at && domain ? [{ start: localStart, end }] : []
  })

const PAIR_MARKER_RUN = new RegExp(
  `[${[...PAIR_MARKERS].map(escapeRegExp).join("")}]*`,
  "y",
)

const markerRunAt = (text: string, offset: number): string => {
  PAIR_MARKER_RUN.lastIndex = offset
  return PAIR_MARKER_RUN.exec(text)?.[0] ?? ""
}

/**
 * How many markers lead an email without being part of it: the outermost ones
 * that open pairs closing, mirrored, right after the email at a word edge, as
 * in `*_a@b.com_*`. Inner markers without a partner belong to the address.
 */
const enclosingMarkerLength = (
  text: string,
  start: number,
  end: number,
): number => {
  const opening = markerRunAt(text, start)
  const closing = markerRunAt(text, end)
  for (
    let length = Math.min(opening.length, closing.length);
    length > 0;
    length--
  ) {
    const isMirrored =
      [...opening.slice(0, length)].reverse().join("") ===
      closing.slice(0, length)
    if (isMirrored && canCloseAt(text, end + length - 1)) {
      return length
    }
  }
  return 0
}

/** URLs, emails and `{{variables}}` in `text`: no marker, code included, goes inside. */
export const protectedRanges = (text: string): SourceRange[] => [
  ...patternRanges(text, URL_PATTERN),
  ...emailRanges(text),
  ...patternRanges(text, VARIABLE_PATTERN),
]

// Stands in for a backtick inside a variable while code is searched, so it
// can neither open nor close code, nor swallow the backtick of later code.
const PROTECTED_BACKTICK = "\uE001"

// Stands in for a letter of masked protected text, so a marker right beside
// the text meets a word edge exactly where it would in the original.
const WORD_STAND_IN = "a"

/** Masks the range, keeping which of its characters are word characters. */
const maskKeepingWordEdges = (
  text: string,
  start: number,
  end: number,
): string =>
  text.slice(0, start) +
  text
    .slice(start, end)
    .replace(/[\s\S]/gu, (char) =>
      (isWordCharacter(char) ? WORD_STAND_IN : SENTINEL).repeat(char.length),
    ) +
  text.slice(end)

/**
 * Masks code spans, then protected text. A backtick inside protected text is
 * a plain character, while protected text inside code stays code.
 */
const extractCode = (
  work: string,
): { masked: string; codeSpans: CodeSpan[] } => {
  const protectedText = protectedRanges(work)
  let masked = protectedText.reduce(
    (text, { start, end }) =>
      text.slice(0, start) +
      text.slice(start, end).replaceAll("`", PROTECTED_BACKTICK) +
      text.slice(end),
    work,
  )
  const codeSpans: CodeSpan[] = []
  for (const { style, pattern } of CODE_PATTERNS) {
    const found = [...masked.matchAll(pattern)].map((match) => ({
      style,
      start: match.index,
      end: match.index + match[0].length,
    }))
    for (const span of found) {
      masked = maskRange(masked, span.start, span.end)
    }
    codeSpans.push(...found)
  }
  const outsideCode = protectedText.filter(
    (range) =>
      !codeSpans.some(
        (code) => code.start < range.end && range.start < code.end,
      ),
  )
  for (const range of outsideCode) {
    masked = maskKeepingWordEdges(masked, range.start, range.end)
  }
  return { masked, codeSpans }
}

/** Balanced means no earlier pair is cut by this content (a crossed pair). */
const isBalanced = (
  pairs: readonly MatchedPair[],
  contentStart: number,
  contentEnd: number,
): boolean => {
  const inside = (offset: number) =>
    offset >= contentStart && offset < contentEnd
  return pairs.every((pair) => inside(pair.open) === inside(pair.close))
}

const findPairs = (content: string): MatchedPair[] => {
  const pairs: MatchedPair[] = []
  for (const { style, pattern } of PAIR_PATTERNS) {
    const markerLength = INLINE_FORMAT_SYNTAX[style].marker.length
    // Pairs from earlier passes only: matches of this pass cannot cross.
    const earlier = [...pairs]
    // Markers matched by earlier passes no longer count as marker characters.
    const chars = content.split("")
    for (const pair of earlier) {
      chars[pair.open] = SENTINEL
      chars[pair.close] = SENTINEL
    }
    for (const match of chars.join("").matchAll(pattern)) {
      const open = match.index + (match[1] ?? "").length
      const close = open + markerLength + (match[2] ?? "").length
      if (isBalanced(earlier, open + markerLength, close)) {
        pairs.push({ style, open, close })
      }
    }
  }
  return pairs
}

/**
 * Parses the whole text, one block per line. Code is found first (a fence may
 * span lines), then each line's line prefix, then its word-edge marker pairs.
 * A marker without a partner stays inside a text span as typed.
 */
export const parseFormattedText = (source: string): TextBlock[] => {
  // `toSource[i]` is where working-text character `i` sits in `source`.
  const toSource: number[] = []
  let work = ""
  for (let index = 0; index < source.length; index++) {
    const char = source.charAt(index)
    if (char !== SENTINEL) {
      toSource.push(index)
      work += char
    }
  }
  toSource.push(source.length)

  const toRange = (start: number, end: number): SourceRange => {
    const from = toSource[start] ?? source.length
    return {
      start: from,
      end: end > start ? (toSource[end - 1] ?? source.length) + 1 : from,
    }
  }

  const { masked, codeSpans } = extractCode(work)

  const parseLine = (line: string, lineStart: number): TextBlock => {
    let lineStyle: LineFormatStyle | null = null
    let prefixLength = 0
    for (const style of lineFormatStyles) {
      const matched = LINE_FORMAT_SYNTAX[style].pattern.exec(line)
      if (matched) {
        lineStyle = style
        prefixLength = matched[0].length
        break
      }
    }

    const contentStart = lineStart + prefixLength
    const contentEnd = lineStart + line.length
    // A line break hidden in a masked code fence is put back, so no pair
    // spans it and no candidate across it takes a marker from a later pair.
    const content = line
      .slice(prefixLength)
      .split("")
      .map((char, index) =>
        work.charAt(contentStart + index) === "\n" ? "\n" : char,
      )
      .join("")

    const tokens: MarkerToken[] = []
    for (const pair of findPairs(content)) {
      tokens.push(
        ...markerTokens(
          pair.style,
          contentStart + pair.open,
          contentStart + pair.close,
          false,
        ),
      )
    }
    for (const code of codeSpans) {
      if (code.start < contentStart || code.end > contentEnd) {
        continue
      }
      const length = INLINE_FORMAT_SYNTAX[code.style].marker.length
      tokens.push(
        ...markerTokens(
          code.style,
          code.start,
          code.end - length,
          work.slice(code.start, code.end).includes("\n"),
        ),
      )
    }
    tokens.sort((a, b) => a.start - b.start)

    const spans: InlineSpan[] = []
    const active: InlineFormatStyle[] = []
    let cursor = contentStart
    const pushText = (end: number) => {
      if (end > cursor) {
        spans.push({
          kind: "text",
          text: work.slice(cursor, end),
          range: toRange(cursor, end),
          styles: [...active],
        })
      }
    }
    for (const token of tokens) {
      pushText(token.start)
      spans.push({
        kind: "marker",
        style: token.style,
        side: token.side,
        text: work.slice(token.start, token.end),
        range: toRange(token.start, token.end),
        multiline: token.multiline,
      })
      if (token.side === "open") {
        active.push(token.style)
      } else {
        active.pop()
      }
      cursor = token.end
    }
    pushText(contentEnd)

    return {
      range: toRange(lineStart, contentEnd),
      lineStyle,
      prefix: lineStyle
        ? {
            text: work.slice(lineStart, contentStart),
            range: toRange(lineStart, contentStart),
          }
        : null,
      spans,
    }
  }

  const blocks: TextBlock[] = []
  let lineStart = 0
  for (const line of masked.split("\n")) {
    blocks.push(parseLine(line, lineStart))
    lineStart += line.length + 1
  }
  return blocks
}

interface WrapRenderRule {
  close: string
  mode: "wrap"
  /** Used instead of open/close when the wrapped text holds a line break. */
  multiline?: { open: string; close: string }
  open: string
}

interface KeepRenderRule {
  mode: "keep"
}

interface StripRenderRule {
  /**
   * Rewrites the content once its markers are gone, for a channel that would
   * otherwise format it (code content is literal, so its own markers must not
   * turn into formatting).
   */
  literal?: (text: string) => string
  mode: "strip"
}

/** Keeps the marker and puts a space on its outer side. */
interface PadRenderRule {
  mode: "pad"
}

type InlineRenderRule =
  | WrapRenderRule
  | KeepRenderRule
  | StripRenderRule
  | PadRenderRule

/** A wrapped run of consecutive lines of one style gets one open/close. */
type LineRenderRule = WrapRenderRule | KeepRenderRule | StripRenderRule

export interface FormattedTextRenderRules {
  /** Applied to all text the renderer writes; defaults to leaving it as is. */
  escape?: (text: string) => string
  inline: Record<InlineFormatStyle, InlineRenderRule>
  line: Record<LineFormatStyle, LineRenderRule>
}

const renderMarker = (
  span: MarkerSpan,
  rule: InlineRenderRule,
  escapeText: (text: string) => string,
): string => {
  switch (rule.mode) {
    case "wrap": {
      const tags = (span.multiline && rule.multiline) || rule
      return span.side === "open" ? tags.open : tags.close
    }
    case "keep":
      return escapeText(span.text)
    case "pad":
      return span.side === "open"
        ? ` ${escapeText(span.text)}`
        : `${escapeText(span.text)} `
    default:
      // strip
      return ""
  }
}

/**
 * The line style a channel renders for the block: none for a prefix with
 * nothing after it, so a lone `> ` stays as typed instead of becoming an empty
 * quote (an empty message on a channel that drops the prefix).
 */
export const renderedLineStyle = (block: TextBlock): LineFormatStyle | null =>
  block.lineStyle &&
  block.spans.some((span) => span.kind === "marker" || span.text.trim() !== "")
    ? block.lineStyle
    : null

/**
 * True when rendering can change the text: a marker pair or a line the rules
 * do not keep as typed. A channel returns its input untouched otherwise, which
 * keeps plain text byte-identical (the parser drops U+E000 and rejoins lines).
 */
export const hasFormattedText = (
  blocks: readonly TextBlock[],
  rules: FormattedTextRenderRules,
): boolean =>
  blocks.some((block) => {
    const lineStyle = renderedLineStyle(block)
    return (
      (lineStyle !== null && rules.line[lineStyle].mode !== "keep") ||
      block.spans.some((span) => span.kind === "marker")
    )
  })

export const renderFormattedText = (
  blocks: readonly TextBlock[],
  rules: FormattedTextRenderRules,
): string => {
  const escapeText = rules.escape ?? ((text: string) => text)

  const renderLine = (block: TextBlock): string => {
    const lineStyle = renderedLineStyle(block)
    const prefix = block.prefix
      ? renderPrefix(block.prefix, lineStyle && rules.line[lineStyle])
      : ""
    const body = block.spans
      .map((span) =>
        span.kind === "text"
          ? escapeText(literalText(span))
          : renderMarker(span, rules.inline[span.style], escapeText),
      )
      .join("")
    return prefix + body
  }

  // Text inside a stripped style that keeps its content literal.
  const literalText = (span: TextSpan): string =>
    span.styles.reduce((text, style) => {
      const rule = rules.inline[style]
      return rule.mode === "strip" && rule.literal ? rule.literal(text) : text
    }, span.text)

  // A prefix the channel does not render as a style stays as typed.
  const renderPrefix = (
    prefix: BlockPrefix,
    rule: LineRenderRule | null,
  ): string => (!rule || rule.mode === "keep" ? escapeText(prefix.text) : "")

  const pieces: string[] = []
  let runStyle: LineFormatStyle | null = null
  let runLines: string[] = []
  const flushRun = () => {
    if (runStyle) {
      const rule = rules.line[runStyle]
      if (rule.mode === "wrap") {
        pieces.push(`${rule.open}${runLines.join("\n")}${rule.close}`)
      }
    }
    runStyle = null
    runLines = []
  }

  for (const block of blocks) {
    const line = renderLine(block)
    const lineStyle = renderedLineStyle(block)
    const rule = lineStyle ? rules.line[lineStyle] : null
    if (lineStyle && rule?.mode === "wrap") {
      if (runStyle !== lineStyle) {
        flushRun()
        runStyle = lineStyle
      }
      runLines.push(line)
      continue
    }
    flushRun()
    pieces.push(line)
  }
  flushRun()

  return pieces.join("\n")
}

/**
 * Agent-facing description of the syntax, appended to the `.describe()` of every
 * flow field that supports it. Mirrors `INLINE_FORMAT_SYNTAX` and
 * `LINE_FORMAT_SYNTAX` above.
 */
export const TEXT_FORMATTING_DESCRIPTION =
  "Supports WhatsApp-style formatting: `*bold*`, `_italic_`, `~strike~`, `` `code` ``, ` ```monospace``` `, a `> ` quote line, `- ` or `* ` bullet lines, `1. ` numbered lines. URLs are never formatted. Rendering depends on the channel; a channel that does not support a style sends it as typed or as plain text. Per-channel support: `capabilities.get` → `flowSpec.textFormattingByChannel` or `flowSpec.selectedChannelPolicy.textFormatting`."

/**
 * Parses `source` and renders it with `rules`; text with no marker pair or
 * line the rules change is returned as the same string.
 */
export const formatTextWithRules = (
  source: string,
  rules: FormattedTextRenderRules,
): string => {
  const blocks = parseFormattedText(source)
  return hasFormattedText(blocks, rules)
    ? renderFormattedText(blocks, rules)
    : source
}
