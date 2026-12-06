import {
  type FormattedTextRenderRules,
  formatTextWithRules,
} from "@chatbotx.io/utils/text-formatting"

/**
 * Message text is written in WhatsApp's formatting syntax on every channel.
 * LINE needs a space outside each marker for it to take effect:
 *
 * - bold, italic and inline code are padded: ` *x* `, ` _x_ `, ` `x` `.
 * - a multi-line fence is padded the same way; its content keeps the typed line
 *   breaks. A fence on one line (```x```) is treated as inline code.
 * - quote: the "> " prefix is removed.
 * - strikethrough is not rendered, so it stays as typed.
 *
 * List prefixes stay as typed, so a numbered menu keeps its numbers. Line
 * breaks are kept: in WhatsApp syntax they are the author's layout.
 */
const LINE_TEXT_RULES: FormattedTextRenderRules = {
  inline: {
    bold: { mode: "pad" },
    italic: { mode: "pad" },
    strikethrough: { mode: "keep" },
    inlineCode: { mode: "pad" },
    monospace: {
      mode: "wrap",
      open: " `",
      close: "` ",
      multiline: { open: " ```", close: "``` " },
    },
  },
  line: {
    quote: { mode: "strip" },
    bulletList: { mode: "keep" },
    numberedList: { mode: "keep" },
  },
}

/**
 * The text with every inline marker pair removed and the quote prefix dropped:
 * for a part that must be cut inside a styled span, where a padded marker
 * would be left without its partner.
 */
const LINE_PLAIN_TEXT_RULES: FormattedTextRenderRules = {
  inline: {
    bold: { mode: "strip" },
    italic: { mode: "strip" },
    strikethrough: { mode: "strip" },
    inlineCode: { mode: "strip" },
    monospace: { mode: "strip" },
  },
  line: LINE_TEXT_RULES.line,
}

export const formatLinePlainText = (rawText: string): string =>
  formatTextWithRules(rawText, LINE_PLAIN_TEXT_RULES)

/** Plain text, with no marker pair or quote line, is returned as the same string. */
export const formatLineText = (rawText: string): string =>
  formatTextWithRules(rawText, LINE_TEXT_RULES)
