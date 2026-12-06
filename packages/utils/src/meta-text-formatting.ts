import {
  type FormattedTextRenderRules,
  formatTextWithRules,
  protectedRanges,
} from "./text-formatting"

// Message text is written in WhatsApp's formatting syntax on every channel.
// The Messenger and Instagram apps render `*bold*`, `_italic_` and `~strike~`,
// so those markers stay. Everything else they cannot show is dropped: code and
// code blocks become plain content (their own markers swapped for look-alikes,
// so they stay text), and the "> " quote prefix is removed. List prefixes stay.

/**
 * Look-alikes for the markers the Messenger app formats. Code shows as plain
 * text there, so without these `*x*` inside a code block would turn bold.
 */
const MARKER_LOOKALIKES: Readonly<Record<string, string>> = {
  "*": "\u2217",
  _: "\u02CD",
  "~": "\u223C",
}

const MARKER_CHARACTERS = /[*_~]/g

/**
 * Code content with every marker the app formats swapped for a look-alike,
 * except inside a variable, URL or email, which must reach the channel as is.
 */
const neutralizeMetaMarkers = (text: string): string => {
  const kept = protectedRanges(text)
  return text.replace(MARKER_CHARACTERS, (marker, offset: number) =>
    kept.some((range) => range.start <= offset && offset < range.end)
      ? marker
      : (MARKER_LOOKALIKES[marker] ?? marker),
  )
}

export const META_TEXT_RULES: FormattedTextRenderRules = {
  inline: {
    bold: { mode: "keep" },
    italic: { mode: "keep" },
    strikethrough: { mode: "keep" },
    inlineCode: { mode: "strip", literal: neutralizeMetaMarkers },
    monospace: { mode: "strip", literal: neutralizeMetaMarkers },
  },
  line: {
    quote: { mode: "strip" },
    bulletList: { mode: "keep" },
    numberedList: { mode: "keep" },
  },
}

/** The parts of a Send API message that hold body text. */
interface MetaMessageWithText {
  attachment?: { payload: { template_type?: string; text?: string } }
  text?: string
}

/**
 * The message with its body text rendered: the text itself and the text of a
 * button template. Button titles, quick reply titles, URLs, payloads, cards
 * and template parameters are not message body and stay as they are. Plain
 * text, with no marker pair or quote line, is returned as the same string.
 */
export const formatMetaMessageText = <T extends MetaMessageWithText>(
  message: T,
): T => {
  const { attachment, text } = message
  const buttonText =
    attachment?.payload.template_type === "button"
      ? attachment.payload.text
      : undefined
  return {
    ...message,
    ...(text ? { text: formatTextWithRules(text, META_TEXT_RULES) } : {}),
    ...(attachment && buttonText
      ? {
          attachment: {
            ...attachment,
            payload: {
              ...attachment.payload,
              text: formatTextWithRules(buttonText, META_TEXT_RULES),
            },
          },
        }
      : {}),
  }
}
