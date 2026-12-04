import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import type { TextSerializer } from "@tiptap/react"

/**
 * A run of the serialized source and where it sits in the ProseMirror doc.
 *  - `text`: typed characters, one source unit per document position.
 *  - `atom`: a mention, emoji or hard break; its whole `renderText()` span is
 *    one document node.
 *  - `separator`: the "\n" written between two paragraphs.
 */
interface SourceSegment {
  /** Exclusive, UTF-16 offset into `SourceMap.source`. */
  end: number
  /** Inclusive ProseMirror position; `to` is exclusive. */
  from: number
  kind: "text" | "atom" | "separator"
  start: number
  to: number
}

interface DocumentRange {
  from: number
  to: number
}

export interface SourceMap {
  /** Document ranges covered by the source range, split around separators. */
  documentRanges: (
    start: number,
    end: number,
    options: { includeAtoms: boolean },
  ) => DocumentRange[]
  /** True when the offset falls inside an atom, where nothing may be edited. */
  isInsideAtom: (offset: number) => boolean
  /** Source offset of a document position; inside an atom it snaps to an edge. */
  offsetAt: (position: number) => number
  /** Document position of a source offset; inside an atom it snaps to an edge. */
  positionAt: (offset: number) => number
  /** Identical to `editor.getText({ blockSeparator: "\n" })`. */
  source: string
}

export type TextSerializers = Record<string, TextSerializer>

/**
 * Walks the document the way `getText({ blockSeparator: "\n" })` does, so the
 * source is the same string the editor saves, and records where each piece
 * of it lives in the document.
 */
export const buildSourceMap = (
  doc: ProseMirrorNode,
  serializers: TextSerializers,
): SourceMap => {
  const segments: SourceSegment[] = []
  let source = ""
  const range = { from: 0, to: doc.content.size }

  doc.nodesBetween(range.from, range.to, (node, pos, parent, index) => {
    if (node.isBlock && pos > range.from) {
      segments.push({
        kind: "separator",
        start: source.length,
        end: source.length + 1,
        from: pos - 1,
        to: pos + 1,
      })
      source += "\n"
    }

    const serializer = serializers[node.type.name]
    if (serializer) {
      const text = parent ? serializer({ node, pos, parent, index, range }) : ""
      if (text) {
        segments.push({
          kind: "atom",
          start: source.length,
          end: source.length + text.length,
          from: pos,
          to: pos + node.nodeSize,
        })
        source += text
      }
      return false
    }

    if (node.isText && node.text) {
      segments.push({
        kind: "text",
        start: source.length,
        end: source.length + node.text.length,
        from: pos,
        to: pos + node.text.length,
      })
      source += node.text
    }
    return true
  })

  const offsetAt = (position: number): number => {
    for (const segment of segments) {
      if (position > segment.to) {
        continue
      }
      if (position <= segment.from) {
        return segment.start
      }
      return segment.kind === "text"
        ? segment.start + (position - segment.from)
        : segment.end
    }
    return source.length
  }

  const positionAt = (offset: number): number => {
    for (const segment of segments) {
      if (offset > segment.end) {
        continue
      }
      if (offset <= segment.start) {
        return segment.from
      }
      if (segment.kind === "text") {
        return segment.from + (offset - segment.start)
      }
      const isNearerStart = offset - segment.start < segment.end - offset
      return isNearerStart ? segment.from : segment.to
    }
    // Past the last segment: the end of the last paragraph's content.
    return Math.max(doc.content.size - 1, 0)
  }

  const isInsideAtom = (offset: number): boolean =>
    segments.some(
      (segment) =>
        segment.kind === "atom" &&
        offset > segment.start &&
        offset < segment.end,
    )

  const documentRanges: SourceMap["documentRanges"] = (
    start,
    end,
    { includeAtoms },
  ) => {
    const ranges: DocumentRange[] = []
    for (const segment of segments) {
      if (segment.kind === "separator") {
        continue
      }
      if (segment.start >= end || segment.end <= start) {
        continue
      }
      if (segment.kind === "atom") {
        if (includeAtoms) {
          ranges.push({ from: segment.from, to: segment.to })
        }
        continue
      }
      ranges.push({
        from: segment.from + Math.max(start - segment.start, 0),
        to: segment.from + Math.min(end, segment.end) - segment.start,
      })
    }
    return ranges
  }

  return {
    source,
    documentRanges,
    isInsideAtom,
    offsetAt,
    positionAt,
  }
}
