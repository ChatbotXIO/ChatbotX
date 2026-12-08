import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  type InlineFormatStyle,
  type InlineSpan,
  parseFormattedText,
  renderedLineStyle,
  type TextBlock,
  type TextFormatStyle,
} from "@chatbotx.io/utils/text-formatting"
import { Fragment, type ReactNode } from "react"

interface InlineElement {
  className: string
  Tag: "code" | "em" | "s" | "strong"
}

const INLINE_ELEMENTS: Record<InlineFormatStyle, InlineElement> = {
  bold: { Tag: "strong", className: "font-bold" },
  italic: { Tag: "em", className: "italic" },
  strikethrough: { Tag: "s", className: "line-through" },
  inlineCode: {
    Tag: "code",
    className: "rounded bg-foreground/10 px-1 font-mono",
  },
  monospace: {
    Tag: "code",
    className: "whitespace-pre-wrap rounded bg-foreground/10 px-1 font-mono",
  },
}

/** A code block that holds a line break shows as a box, not inline code. */
const MULTILINE_CODE_CLASS_NAME = "inline-block w-full"

const QUOTE_CLASS_NAME = "block border-current/40 border-s-2 ps-2 opacity-80"

type FormattedTextProps = {
  /** False when only the outermost of nested styles renders (Messenger). */
  nestsStyles?: boolean
  /** Styles whose markers are removed, leaving their text unformatted. */
  removedStyles?: readonly TextFormatStyle[]
  /** Styles that render; any other style stays as typed, markers included. */
  styles: readonly TextFormatStyle[]
  text: string
}

/**
 * Shows message text the way a channel renders its formatting. Parser output
 * becomes React elements (never HTML), so text cannot inject markup. Put it in
 * a `whitespace-pre-line` container to keep line breaks.
 */
export const FormattedText = ({
  text,
  styles,
  removedStyles = [],
  nestsStyles = true,
}: FormattedTextProps) => {
  if (styles.length === 0 && removedStyles.length === 0) {
    return text
  }
  const rendered = new Set<TextFormatStyle>(styles)
  const removed = new Set<TextFormatStyle>(removedStyles)
  const hidesMarkers = (style: TextFormatStyle): boolean =>
    rendered.has(style) || removed.has(style)

  // Wraps text in the elements of `styles`, outermost first.
  const wrapInStyles = (
    styles: readonly InlineFormatStyle[],
    text: string,
  ): ReactNode =>
    styles.reduceRight<ReactNode>((children, style) => {
      const { Tag, className } = INLINE_ELEMENTS[style]
      const isMultilineCode = style === "monospace" && text.includes("\n")
      return (
        <Tag
          className={cn(
            className,
            isMultilineCode && MULTILINE_CODE_CLASS_NAME,
          )}
          key={style}
        >
          {children}
        </Tag>
      )
    }, text)

  const renderText = (
    span: Extract<InlineSpan, { kind: "text" }>,
  ): ReactNode => {
    const shown = span.styles.filter((style) => rendered.has(style))
    return wrapInStyles(nestsStyles ? shown : shown.slice(0, 1), span.text)
  }

  const isRenderedQuote = (block: TextBlock | undefined): boolean =>
    block !== undefined &&
    renderedLineStyle(block) === "quote" &&
    rendered.has("quote")

  // The open pairs of rendered styles and whether each formats: without
  // nesting, a pair inside another one stays as typed. A marker shown as typed
  // takes the styles of the pairs around it, as the channel draws it.
  const renderSpans = (spans: readonly InlineSpan[]): ReactNode[] => {
    const open: { formats: boolean; style: InlineFormatStyle }[] = []
    const formattingStyles = () =>
      open.filter((pair) => pair.formats).map((pair) => pair.style)
    return spans.map((span) => {
      if (span.kind === "text") {
        return renderText(span)
      }
      if (!rendered.has(span.style)) {
        return hidesMarkers(span.style)
          ? null
          : wrapInStyles(formattingStyles(), span.text)
      }
      if (span.side === "open") {
        open.push({
          style: span.style,
          formats: nestsStyles || formattingStyles().length === 0,
        })
      }
      const pair = span.side === "open" ? open.at(-1) : open.pop()
      return pair?.formats ? null : wrapInStyles(formattingStyles(), span.text)
    })
  }

  const renderBlock = (block: TextBlock): ReactNode => {
    const nodes = renderSpans(block.spans)
    const content = block.spans.map((span, index) => (
      <Fragment key={`${span.kind}-${span.range.start}`}>
        {nodes[index]}
      </Fragment>
    ))
    // A quote's `> ` becomes the border; a removed style drops its prefix;
    // list prefixes and the prefix of any other style stay as typed.
    const lineStyle = renderedLineStyle(block)
    const showsPrefix = !(lineStyle && removed.has(lineStyle))
    return isRenderedQuote(block) ? (
      <span className={QUOTE_CLASS_NAME}>{content}</span>
    ) : (
      <>
        {showsPrefix && block.prefix?.text}
        {content}
      </>
    )
  }

  const blocks = parseFormattedText(text)

  return blocks.map((block, index) => (
    <Fragment key={block.range.start}>
      {/* A block element already ends its own line. */}
      {index > 0 && !isRenderedQuote(blocks[index - 1]) && "\n"}
      {renderBlock(block)}
    </Fragment>
  ))
}
