import {
  type InlineFormatStyle,
  parseFormattedText,
} from "@chatbotx.io/utils/text-formatting"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import {
  buildSourceMap,
  type SourceMap,
  type TextSerializers,
} from "./source-map"

/** One CSS class per inline style, defined in `tiptap-editor.css`. */
const INLINE_STYLE_CLASSES: Record<InlineFormatStyle, string> = {
  bold: "tf-bold",
  italic: "tf-italic",
  strikethrough: "tf-strikethrough",
  inlineCode: "tf-inline-code",
  monospace: "tf-monospace",
}

/** Only a quote restyles the line body; list lines just dim their prefix. */
const QUOTE_BODY_CLASS = "tf-quote"

const TEXT_FORMAT_MARKER_CLASS = "tf-marker"

const decorate = (
  decorations: Decoration[],
  map: SourceMap,
  range: { start: number; end: number },
  className: string,
  includeAtoms: boolean,
) => {
  for (const { from, to } of map.documentRanges(range.start, range.end, {
    includeAtoms,
  })) {
    decorations.push(Decoration.inline(from, to, { class: className }))
  }
}

/**
 * Styles the content and dims the markers. Parsing the whole document keeps a
 * code fence that spans paragraphs styled; ranges are split around atoms
 * and paragraph breaks by the source map.
 */
const buildDecorations = (
  doc: ProseMirrorNode,
  serializers: TextSerializers,
): DecorationSet => {
  const map = buildSourceMap(doc, serializers)
  const decorations: Decoration[] = []

  for (const block of parseFormattedText(map.source)) {
    if (block.prefix && block.lineStyle) {
      decorate(
        decorations,
        map,
        block.prefix.range,
        TEXT_FORMAT_MARKER_CLASS,
        false,
      )
      if (block.lineStyle === "quote") {
        decorate(
          decorations,
          map,
          { start: block.prefix.range.end, end: block.range.end },
          QUOTE_BODY_CLASS,
          true,
        )
      }
    }
    for (const span of block.spans) {
      if (span.kind === "marker") {
        decorate(decorations, map, span.range, TEXT_FORMAT_MARKER_CLASS, false)
      } else if (span.styles.length > 0) {
        decorate(
          decorations,
          map,
          span.range,
          span.styles.map((style) => INLINE_STYLE_CLASSES[style]).join(" "),
          true,
        )
      }
    }
  }

  return DecorationSet.create(doc, decorations)
}

export const textFormattingDecorationsKey = new PluginKey<DecorationSet>(
  "textFormattingDecorations",
)

/** Rebuilt only when the document changes; selection moves reuse the set. */
export const createTextFormattingDecorations = (
  serializers: TextSerializers,
): Plugin<DecorationSet> =>
  new Plugin<DecorationSet>({
    key: textFormattingDecorationsKey,
    state: {
      init: (_config, state) => buildDecorations(state.doc, serializers),
      apply: (transaction, decorations, _previous, state) =>
        transaction.docChanged
          ? buildDecorations(state.doc, serializers)
          : decorations,
    },
    props: {
      decorations: (state) => textFormattingDecorationsKey.getState(state),
    },
  })
