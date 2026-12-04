import {
  INLINE_FORMAT_SYNTAX,
  type InlineFormatStyle,
  inlineFormatStyles,
  isWordCharacter,
  LINE_FORMAT_SYNTAX,
  type LineFormatStyle,
  lineFormatStyles,
  type MarkerPair,
  markerPairs,
  parseFormattedText,
  protectedRanges,
  type SourceRange,
  type TextBlock,
  type TextFormatStyle,
  textFormatStyles,
} from "@chatbotx.io/utils/text-formatting"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { TextSelection, type Transaction } from "@tiptap/pm/state"
import {
  type Editor,
  Extension,
  getTextSerializersFromSchema,
} from "@tiptap/react"
import { createTextFormattingDecorations } from "./decorations"
import {
  buildSourceMap,
  type SourceMap,
  type TextSerializers,
} from "./source-map"

/** Keys for the styles that have one; the toolbar tooltips read this too. */
export const TEXT_FORMAT_SHORTCUTS: Partial<Record<TextFormatStyle, string>> = {
  bold: "Mod-b",
  italic: "Mod-i",
  strikethrough: "Mod-Shift-x",
  inlineCode: "Mod-e",
}

export const isInlineFormatStyle = (
  style: TextFormatStyle,
): style is InlineFormatStyle => style in INLINE_FORMAT_SYNTAX

/** Replaces `[start, end)` of the source with `insert`. */
interface SourceEdit {
  end: number
  insert: string
  start: number
}

interface TextFormatPlan {
  /** Where the caret lands (a new-source offset) instead of the mapped selection. */
  caret: number | null
  /** Non-overlapping and ascending. */
  edits: SourceEdit[]
}

/** Where an inline style would apply, for the two ways a style wraps lines. */
interface SelectionSegments {
  /** One range per line; for the styles that cannot cross a line break. */
  perLine: SourceRange[]
  /** One range over every selected line; for the styles that span lines. */
  spanning: SourceRange[]
}

interface FormatContext {
  blocks: TextBlock[]
  from: number
  /** Every matched marker pair, grouped by style. */
  pairs: Record<InlineFormatStyle, MarkerPair[]>
  /** URLs, emails and variables: styled whole, never inside. */
  protectedText: SourceRange[]
  segments: SelectionSegments
  source: string
  to: number
}

const WHITESPACE = /\s/

const groupPairsByStyle = (
  blocks: readonly TextBlock[],
): Record<InlineFormatStyle, MarkerPair[]> => {
  const grouped: Record<InlineFormatStyle, MarkerPair[]> = {
    bold: [],
    italic: [],
    strikethrough: [],
    inlineCode: [],
    monospace: [],
  }
  for (const pair of markerPairs(blocks)) {
    grouped[pair.style].push(pair)
  }
  return grouped
}

const segmentsFor = (
  context: Pick<FormatContext, "segments">,
  style: InlineFormatStyle,
): SourceRange[] =>
  INLINE_FORMAT_SYNTAX[style].spansLines
    ? context.segments.spanning
    : context.segments.perLine

/**
 * The tightest pair of the style that holds the whole segment, markers
 * included. A caret (empty segment) is inside only between the markers: before
 * the opening or after the closing marker it is outside.
 */
const pairAround = (
  pairs: readonly MarkerPair[],
  segment: SourceRange,
): MarkerPair | null =>
  pairs
    .filter((pair) =>
      segment.start === segment.end
        ? pair.open.end <= segment.start && segment.start <= pair.close.start
        : pair.open.start <= segment.start && segment.end <= pair.close.end,
    )
    .reduce<MarkerPair | null>(
      (tightest, pair) =>
        !tightest || pair.open.start > tightest.open.start ? pair : tightest,
      null,
    )

/**
 * Ranges a marker may never be put inside: every marker, a code span with its
 * markers (its content is literal), and URLs, emails and variables.
 */
const unbreakableRanges = ({
  blocks,
  pairs,
  protectedText,
}: Pick<
  FormatContext,
  "blocks" | "pairs" | "protectedText"
>): SourceRange[] => {
  const markers = blocks.flatMap((block) =>
    block.spans.flatMap((span) => (span.kind === "marker" ? [span.range] : [])),
  )
  const codeSpans = inlineFormatStyles
    .filter((style) => INLINE_FORMAT_SYNTAX[style].literalContent)
    .flatMap((style) =>
      pairs[style].map((pair) => ({
        start: pair.open.start,
        end: pair.close.end,
      })),
    )
  return [...markers, ...codeSpans, ...protectedText]
}

/** Moves an edge that falls inside an unbreakable range out to its boundary. */
const snapOutward = (
  ranges: readonly SourceRange[],
  start: number,
  end: number,
): SourceRange => ({
  start: Math.min(
    start,
    ...ranges
      .filter((r) => r.start < start && start < r.end)
      .map((r) => r.start),
  ),
  end: Math.max(
    end,
    ...ranges.filter((r) => r.start < end && end < r.end).map((r) => r.end),
  ),
})

/** Sorts segments and joins identical or overlapping ones. */
const mergeSegments = (segments: readonly SourceRange[]): SourceRange[] => {
  const merged: SourceRange[] = []
  for (const segment of [...segments].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  )) {
    const previous = merged.at(-1)
    if (previous && segment.start < previous.end) {
      previous.end = Math.max(previous.end, segment.end)
    } else {
      merged.push({ ...segment })
    }
  }
  return merged
}

/**
 * Where an inline style would apply: the caret itself when nothing is
 * selected, otherwise each non-blank line of the selection, trimmed of edge
 * whitespace (a marker only formats beside a non-space) and kept after a
 * line prefix such as `- `.
 */
const selectionSegments = (
  context: Omit<FormatContext, "segments">,
): SelectionSegments => {
  const { source, from, to, blocks } = context
  if (from === to) {
    const caret = [{ start: from, end: to }]
    return { perLine: caret, spanning: caret }
  }
  const segments: SourceRange[] = []
  const unbreakable = unbreakableRanges(context)
  let lineStart = source.lastIndexOf("\n", from - 1) + 1
  while (lineStart <= to) {
    const newline = source.indexOf("\n", lineStart)
    const lineEnd = newline === -1 ? source.length : newline
    const prefixEnd =
      blocks.find((block) => block.range.start === lineStart)?.prefix?.range
        .end ?? lineStart
    const { start, end } = trimRange(source, {
      start: Math.max(from, lineStart, prefixEnd),
      end: Math.min(to, lineEnd),
    })
    if (start < end) {
      segments.push(snapOutward(unbreakable, start, end))
    }
    if (newline === -1) {
      break
    }
    lineStart = newline + 1
  }
  const merged = mergeSegments(segments)
  const first = merged[0]
  const last = merged.at(-1)
  return {
    // A marker pair cannot cross a line break, so a segment widened over a
    // multi-line fence is left unstyled.
    perLine: merged.filter(
      (segment) => !source.slice(segment.start, segment.end).includes("\n"),
    ),
    spanning: first && last ? [{ start: first.start, end: last.end }] : [],
  }
}

/**
 * A selection ending at a line's column 0, or starting at a line's end, does
 * not reach that line; a caret touches the line it is on.
 */
const selectedBlocks = ({ blocks, from, to }: FormatContext): TextBlock[] =>
  blocks.filter((block) =>
    from === to
      ? block.range.start <= to && block.range.end >= from
      : block.range.start < to && block.range.end > from,
  )

/** The segment widened, until stable, to include every pair it intersects. */
const expandOverPairs = (
  pairs: readonly MarkerPair[],
  segment: SourceRange,
): SourceRange => {
  const overhanging = pairs.find(
    (pair) =>
      pair.open.start < segment.end &&
      segment.start < pair.close.end &&
      (pair.open.start < segment.start || segment.end < pair.close.end),
  )
  return overhanging
    ? expandOverPairs(pairs, {
        start: Math.min(segment.start, overhanging.open.start),
        end: Math.max(segment.end, overhanging.close.end),
      })
    : segment
}

/**
 * The pieces of a segment left after cutting out the markers of other-style
 * pairs that straddle its edge, so a new pair never crosses one of them.
 */
const splitAtStraddlingMarkers = (
  source: string,
  otherPairs: readonly MarkerPair[],
  segment: SourceRange,
): SourceRange[] => {
  const isInside = (range: SourceRange) =>
    segment.start <= range.start && range.end <= segment.end
  const cuts = otherPairs
    .flatMap((pair) => {
      const inside = [pair.open, pair.close].filter(isInside)
      return inside.length === 1 ? inside : []
    })
    .sort((a, b) => a.start - b.start)
  const edges = [
    segment.start,
    ...cuts.flatMap((cut) => [cut.start, cut.end]),
    segment.end,
  ]
  return Array.from({ length: edges.length / 2 }, (_, i) => ({
    start: edges[2 * i] as number,
    end: edges[2 * i + 1] as number,
  }))
    .map((piece) => trimRange(source, piece))
    .filter((piece) => piece.start < piece.end)
}

const trimRange = (source: string, range: SourceRange): SourceRange => {
  let { start, end } = range
  while (start < end && WHITESPACE.test(source.charAt(start))) {
    start++
  }
  while (end > start && WHITESPACE.test(source.charAt(end - 1))) {
    end--
  }
  return { start, end }
}

/** The word characters at the start of `codePoints`, joined. */
const leadingWord = (codePoints: readonly string[]): string => {
  const end = codePoints.findIndex((char) => !isWordCharacter(char))
  return codePoints.slice(0, end === -1 ? codePoints.length : end).join("")
}

/**
 * The segment grown to whole words. A marker inside a word is typed as is, so
 * a style that needs word edges applies to every word the caret or the
 * selection touches, as a rich text editor styles the word at the caret.
 * Words are read by code point, so a letter outside the BMP counts whole.
 */
const toWordEdges = (source: string, segment: SourceRange): SourceRange => ({
  start:
    segment.start -
    leadingWord([...source.slice(0, segment.start)].reverse()).length,
  end: segment.end + leadingWord([...source.slice(segment.end)]).length,
})

/**
 * The segment grown over whole URLs, emails and variables and, for a style
 * that needs word edges, over whole words, until neither grows it further: a
 * token can sit right next to a word, as in `a{{name}}b`.
 */
const widenSegment = (
  context: FormatContext,
  segment: SourceRange,
  isLiteral: boolean,
): SourceRange => {
  const words = isLiteral ? segment : toWordEdges(context.source, segment)
  const widened = snapOutward(context.protectedText, words.start, words.end)
  return widened.start === segment.start && widened.end === segment.end
    ? segment
    : widenSegment(context, widened, isLiteral)
}

/** True when `offset` is at the start or the end of a source line. */
const isLineEdge = (source: string, offset: number, side: -1 | 0): boolean => {
  const char = source.charAt(offset + side)
  return char === "" || char === "\n"
}

/**
 * Removing a code block typed on lines of its own also removes those lines,
 * so the content keeps its place instead of sitting between empty lines.
 */
const pairRemovalEdits = (source: string, pair: MarkerPair): SourceEdit[] => {
  const isOnOwnLines =
    INLINE_FORMAT_SYNTAX[pair.style].spansLines &&
    isLineEdge(source, pair.open.start, -1) &&
    isLineEdge(source, pair.close.end, 0) &&
    source.charAt(pair.open.end) === "\n" &&
    source.charAt(pair.close.start - 1) === "\n" &&
    pair.open.end < pair.close.start - 1
  const lineBreak = isOnOwnLines ? 1 : 0
  return [
    { start: pair.open.start, end: pair.open.end + lineBreak, insert: "" },
    { start: pair.close.start - lineBreak, end: pair.close.end, insert: "" },
  ]
}

const planInline = (
  context: FormatContext,
  style: InlineFormatStyle,
): TextFormatPlan | null => {
  const { literalContent, marker } = INLINE_FORMAT_SYNTAX[style]
  const segments = segmentsFor(context, style).map((segment) =>
    widenSegment(context, segment, literalContent),
  )
  if (segments.length === 0) {
    return null
  }
  const pairs = context.pairs[style]
  const matches = segments.map((segment) => pairAround(pairs, segment))
  const isCaret = context.from === context.to

  const [caretMatch] = matches
  if (isCaret && caretMatch && caretMatch.close.start === context.to) {
    // The caret is at the end of the styled text: typing on ends the style.
    return { edits: [], caret: caretMatch.close.end }
  }

  if (matches.every((match): match is MarkerPair => match !== null)) {
    const unique = new Map(
      matches.map((match) => [match.open.start, match] as const),
    )
    const edits = [...unique.values()].flatMap((pair) =>
      pairRemovalEdits(context.source, pair),
    )
    return { edits: edits.sort((a, b) => a.start - b.start), caret: null }
  }

  const [only] = segments
  if (only && isCaret && only.start === only.end) {
    return {
      edits: [{ start: only.start, end: only.end, insert: marker + marker }],
      caret: only.start + marker.length,
    }
  }
  // A segment grows over every pair of this style it touches, and those
  // pairs are dropped, so the one new pair never closes early or half-covers
  // an old one. Code content is literal, so code also drops every other pair
  // it encloses, as a code mark excludes the other marks.
  const otherPairs = inlineFormatStyles
    .filter((other) => other !== style)
    .flatMap((other) => context.pairs[other])
  const absorbable = literalContent ? [...pairs, ...otherPairs] : pairs
  const edits = segments.flatMap((segment, index) => {
    if (matches[index]) {
      return []
    }
    const target = expandOverPairs(pairs, segment)
    const absorbed = absorbable
      .filter(
        (pair) =>
          target.start <= pair.open.start && pair.close.end <= target.end,
      )
      .flatMap((pair) => [
        { ...pair.open, insert: "" },
        { ...pair.close, insert: "" },
      ])
    const wraps = splitAtStraddlingMarkers(
      context.source,
      otherPairs,
      target,
    ).flatMap((piece) => [
      { start: piece.start, end: piece.start, insert: marker },
      { start: piece.end, end: piece.end, insert: marker },
    ])
    return [...wraps, ...absorbed]
  })
  return {
    edits: edits.sort((a, b) => a.start - b.start || a.end - b.end),
    // The caret's word is wrapped: typing on stays inside the new pair.
    caret: isCaret ? context.from + marker.length : null,
  }
}

const hasContent = (source: string, block: TextBlock): boolean =>
  source
    .slice(block.prefix?.range.end ?? block.range.start, block.range.end)
    .trim() !== ""

/**
 * The lines a line style applies to: the selected ones, without the blank
 * lines when several are selected.
 */
const styledLineBlocks = (context: FormatContext): TextBlock[] => {
  const selected = selectedBlocks(context)
  return selected.length > 1
    ? selected.filter((block) => hasContent(context.source, block))
    : selected
}

const planLine = (
  context: FormatContext,
  style: LineFormatStyle,
): TextFormatPlan | null => {
  const blocks = styledLineBlocks(context)
  if (blocks.length === 0) {
    return null
  }
  const { prefixAt } = LINE_FORMAT_SYNTAX[style]
  const isApplied = blocks.every((block) => block.lineStyle === style)
  const first = context.blocks.indexOf(blocks[0] as TextBlock)
  const last = context.blocks.indexOf(blocks.at(-1) as TextBlock)

  // Applying rewrites every selected line. As a rich text editor joins a new
  // list to the list right above it, numbering goes on from that list.
  const startNumber = isApplied ? 0 : listNumber(context.blocks[first - 1])
  const edits = blocks.flatMap((block, index) =>
    prefixEdits(block, isApplied ? "" : prefixAt(startNumber + index)),
  )
  // The numbered lines right below go on counting, or count from 1 again
  // when the lines above them leave the list.
  const isListChanged =
    style === "numberedList" ||
    blocks.some((block) => block.lineStyle === "numberedList")
  const isNumbered = style === "numberedList" && !isApplied
  const renumbered = isListChanged
    ? renumberList(
        context.blocks.slice(last + 1),
        isNumbered ? startNumber + blocks.length : 0,
      )
    : []
  return { edits: [...edits, ...renumbered], caret: null }
}

/** The number a numbered line shows, or 0 for any other line. */
const listNumber = (block: TextBlock | undefined): number =>
  block?.lineStyle === "numberedList" && block.prefix
    ? Number.parseInt(block.prefix.text, 10)
    : 0

/** The edit that gives the line `prefix` (empty to remove), replacing any it has. */
const prefixEdits = (block: TextBlock, prefix: string): SourceEdit[] =>
  (block.prefix?.text ?? "") === prefix
    ? []
    : [
        {
          start: block.range.start,
          end: block.prefix?.range.end ?? block.range.start,
          insert: prefix,
        },
      ]

/** Numbers the numbered lines at the top of `blocks` from `start` + 1. */
const renumberList = (
  blocks: readonly TextBlock[],
  start: number,
): SourceEdit[] => {
  const listEnd = blocks.findIndex(
    (block) => block.lineStyle !== "numberedList",
  )
  return blocks
    .slice(0, listEnd === -1 ? blocks.length : listEnd)
    .flatMap((block, index) =>
      prefixEdits(
        block,
        LINE_FORMAT_SYNTAX.numberedList.prefixAt(start + index),
      ),
    )
}

const buildContext = (
  doc: ProseMirrorNode,
  serializers: TextSerializers,
  selection: { from: number; to: number },
): { context: FormatContext; map: SourceMap } => {
  const map = buildSourceMap(doc, serializers)
  const blocks = parseFormattedText(map.source)
  const base = {
    source: map.source,
    blocks,
    pairs: groupPairsByStyle(blocks),
    protectedText: protectedRanges(map.source),
    from: map.offsetAt(selection.from),
    to: map.offsetAt(selection.to),
  }
  return { map, context: { ...base, segments: selectionSegments(base) } }
}

const planFormat = (
  context: FormatContext,
  style: TextFormatStyle,
): TextFormatPlan | null =>
  isInlineFormatStyle(style)
    ? planInline(context, style)
    : planLine(context, style)

/** Applies the edits last to first so earlier offsets stay valid. */
const applyPlan = (
  transaction: Transaction,
  map: SourceMap,
  plan: TextFormatPlan,
  selection: { from: number; to: number },
  serializers: TextSerializers,
) => {
  const stepsBefore = transaction.steps.length
  for (const edit of [...plan.edits].reverse()) {
    const from = map.positionAt(edit.start)
    const to = map.positionAt(edit.end)
    // `delete` never grows the range: a line holding only its prefix keeps
    // its paragraph.
    if (edit.insert) {
      transaction.insertText(edit.insert, from, to)
    } else {
      transaction.delete(from, to)
    }
  }
  const doc = transaction.doc
  const mapping = transaction.mapping.slice(stepsBefore)
  const caret =
    plan.caret === null
      ? null
      : buildSourceMap(doc, serializers).positionAt(plan.caret)
  // A caret stays a caret after what was inserted at it; a range keeps its
  // content selected.
  const isCaret = selection.from === selection.to
  const from = caret ?? mapping.map(selection.from, 1)
  const to = caret ?? (isCaret ? from : mapping.map(selection.to, -1))
  transaction.setSelection(
    TextSelection.create(doc, Math.min(from, to), Math.max(from, to)),
  )
}

const isInlineActive = (
  context: FormatContext,
  style: InlineFormatStyle,
): boolean => {
  const segments = segmentsFor(context, style)
  const pairs = context.pairs[style]
  return (
    segments.length > 0 &&
    segments.every((segment) => pairAround(pairs, segment))
  )
}

const applyEditsToSource = (
  source: string,
  edits: readonly SourceEdit[],
): string =>
  [...edits]
    .reverse()
    .reduce(
      (text, edit) =>
        text.slice(0, edit.start) + edit.insert + text.slice(edit.end),
      source,
    )

/** Where an offset lands after the edits; a bias of 1 goes after an insert at it. */
const mapOffset = (
  edits: readonly SourceEdit[],
  offset: number,
  bias: 1 | -1,
): number =>
  edits.reduce((mapped, edit) => {
    const isBefore =
      edit.end < offset ||
      (edit.end === offset && (edit.start < edit.end || bias === 1))
    return isBefore
      ? mapped + edit.insert.length - (edit.end - edit.start)
      : mapped
  }, offset)

/** True when all non-blank text between `from` and `to` has the style. */
const isStyledOver = (
  source: string,
  blocks: readonly TextBlock[],
  style: InlineFormatStyle,
  from: number,
  to: number,
): boolean =>
  blocks
    .flatMap((block) => block.spans)
    .every((span) => {
      if (span.kind !== "text") {
        return true
      }
      const start = Math.max(from, span.range.start)
      const end = Math.min(to, span.range.end)
      return (
        start >= end ||
        source.slice(start, end).trim() === "" ||
        span.styles.includes(style)
      )
    })

const pairKey = (style: InlineFormatStyle, start: number, end: number) =>
  `${style}:${start}:${end}`

/** True when an edit deletes or splits some of the range's characters. */
const editTouches = (edit: SourceEdit, range: SourceRange): boolean =>
  edit.start < range.end && edit.end > range.start

/**
 * Where each pair of the styles ends up after the edits, as style and span.
 * A pair whose marker characters an edit touches is destroyed and left out.
 */
const mappedPairKeys = (
  context: FormatContext,
  edits: readonly SourceEdit[],
  styles: readonly InlineFormatStyle[],
): string[] =>
  styles.flatMap((style) =>
    context.pairs[style]
      .filter(
        (pair) =>
          !edits.some(
            (edit) =>
              editTouches(edit, pair.open) || editTouches(edit, pair.close),
          ),
      )
      .map((pair) =>
        pairKey(
          style,
          mapOffset(edits, pair.open.start, 1),
          mapOffset(edits, pair.close.end, -1),
        ),
      ),
  )

const countLinesWithStyle = (
  blocks: readonly TextBlock[],
  style: LineFormatStyle,
): number => blocks.filter((block) => block.lineStyle === style).length

/**
 * A plan is applied only if re-parsing the result shows every other style's
 * pairs exactly where they were (none moved, destroyed or new; for an inline
 * style, also the same number of lines per line style), and the plan did what
 * was asked of its own style: wrapped the selection or removed a pair.
 * Otherwise the command does nothing.
 */
const isSafePlan = (
  context: FormatContext,
  style: TextFormatStyle,
  plan: TextFormatPlan,
): boolean => {
  if (plan.edits.length === 0) {
    return true
  }
  const source = applyEditsToSource(context.source, plan.edits)
  const blocks = parseFormattedText(source)
  const pairs = groupPairsByStyle(blocks)
  const otherStyles = inlineFormatStyles.filter((other) => other !== style)
  const expected = mappedPairKeys(context, plan.edits, otherStyles)
  const actual = otherStyles.flatMap((other) =>
    pairs[other].map((pair) => pairKey(other, pair.open.start, pair.close.end)),
  )
  const keepsOtherInline =
    expected.length === actual.length &&
    expected.every((key) => actual.includes(key))
  // A line style legitimately replaces another one on the lines it targets.
  const keepsOtherLines =
    !isInlineFormatStyle(style) ||
    lineFormatStyles.every(
      (other) =>
        countLinesWithStyle(blocks, other) ===
        countLinesWithStyle(context.blocks, other),
    )
  if (!(keepsOtherInline && keepsOtherLines)) {
    return false
  }
  if (!isInlineFormatStyle(style)) {
    return true
  }
  if (isInlineActive(context, style)) {
    return pairs[style].length < context.pairs[style].length
  }
  if (context.from === context.to) {
    return true
  }
  return isStyledOver(
    source,
    blocks,
    style,
    mapOffset(plan.edits, context.from, 1),
    mapOffset(plan.edits, context.to, -1),
  )
}

/** Styles in effect at the editor's selection, read from the parser. */
export const getActiveTextFormatStyles = (
  editor: Editor,
): TextFormatStyle[] => {
  const { doc, selection } = editor.state
  const { context } = buildContext(
    doc,
    getTextSerializersFromSchema(editor.schema),
    selection,
  )
  const blocks = styledLineBlocks(context)

  const inline = inlineFormatStyles.filter((style) =>
    isInlineActive(context, style),
  )
  const line = lineFormatStyles.filter(
    (style) =>
      blocks.length > 0 && blocks.every((block) => block.lineStyle === style),
  )
  return [...inline, ...line]
}

/**
 * Wraps, unwraps or prefixes the editor's selection in the style's syntax.
 * Returns false, changing nothing, when the editor is read-only or the style
 * has nowhere to apply.
 */
export const applyTextFormat = (
  editor: Editor,
  style: TextFormatStyle,
): boolean => {
  if (!editor.isEditable) {
    return false
  }
  const transaction = editor.state.tr
  const selection = {
    from: transaction.selection.from,
    to: transaction.selection.to,
  }
  const serializers = getTextSerializersFromSchema(editor.schema)
  const { context, map } = buildContext(transaction.doc, serializers, selection)
  const plan = planFormat(context, style)
  const touchesAtom = plan?.edits.some(
    (edit) => map.isInsideAtom(edit.start) || map.isInsideAtom(edit.end),
  )
  if (
    !plan ||
    (plan.edits.length === 0 && plan.caret === null) ||
    touchesAtom ||
    !isSafePlan(context, style, plan)
  ) {
    return false
  }
  applyPlan(transaction, map, plan, selection, serializers)
  editor.view.dispatch(transaction)
  return true
}

export const TextFormatting = Extension.create({
  name: "textFormatting",

  addKeyboardShortcuts() {
    return Object.fromEntries(
      textFormatStyles.options.flatMap((style) => {
        const key = TEXT_FORMAT_SHORTCUTS[style]
        return key ? [[key, () => applyTextFormat(this.editor, style)]] : []
      }),
    )
  },

  addProseMirrorPlugins() {
    return [
      createTextFormattingDecorations(
        getTextSerializersFromSchema(this.editor.schema),
      ),
    ]
  },
})
