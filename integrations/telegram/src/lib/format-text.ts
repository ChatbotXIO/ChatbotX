import {
  type FormattedTextRenderRules,
  formatTextWithRules,
} from "@chatbotx.io/utils/text-formatting"

/**
 * Turns message text written in WhatsApp's formatting syntax — the one syntax
 * authors use across every channel — into Telegram HTML: bold, italic,
 * strikethrough, inline code, code blocks, and lines starting with "> ".
 *
 * Safety: the shared parser finds the formatting, then every piece of text is
 * HTML-escaped as it is rendered, and the only tags are the ones built from
 * the rule map, always properly nested. So a contact name like "Tom & Jerry" or
 * a price like "<50%" can never make Telegram reject the message, and a marker
 * without a partner simply stays as typed.
 */

export type TelegramFormattedText = {
  text: string
  /** Set only when the text holds formatting; plain text is sent as-is. */
  parseMode?: "HTML"
}

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

// Lists stay as typed: Telegram has no list markup.
const TELEGRAM_HTML_RULES: FormattedTextRenderRules = {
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

export const formatTelegramText = (rawText: string): TelegramFormattedText => {
  const text = formatTextWithRules(rawText, TELEGRAM_HTML_RULES)
  return text === rawText ? { text } : { text, parseMode: "HTML" }
}
