import type { SendTextStepSchema } from "@chatbotx.io/flow-config"
import {
  LINE_FORMAT_SYNTAX,
  lineFormatStyles,
  markerPairs,
  parseFormattedText,
} from "@chatbotx.io/utils/text-formatting"
import { formatLinePlainText, formatLineText } from "../../../lib/format-text"
import { flowButtons } from "./actions"
import type { LineMessage } from "./dispatch"
import { buttonLabels, flexBubbles, flexMessages } from "./flex"
import {
  graphemeBoundaries,
  LINE_LIMITS,
  safeCutIndex,
  surrogateSafeCut,
} from "./limits"

/** How far back from the limit a cut looks for a word boundary. */
const WORD_BOUNDARY_WINDOW = 200

const WHITESPACE = /\s/

/**
 * Where to cut `rest` into a message: after the last whitespace in the final
 * stretch of the chunk when one exists, so a word or a padded marker is not
 * split, otherwise at the limit; never inside a character as the reader sees it.
 */
const cutIndex = (rest: string): number => {
  if (rest.length <= LINE_LIMITS.textMessage) {
    return rest.length
  }
  // A character longer than a whole message is cut between its code points.
  const limit =
    safeCutIndex(rest, LINE_LIMITS.textMessage) ||
    surrogateSafeCut(rest, LINE_LIMITS.textMessage)
  const boundaries = graphemeBoundaries(rest.slice(0, limit + 1))
  for (let i = limit - 1; i >= limit - WORD_BOUNDARY_WINDOW; i--) {
    if (WHITESPACE.test(rest.charAt(i)) && boundaries.has(i + 1)) {
      return i + 1
    }
  }
  return limit
}

/**
 * Text messages for `text`, split at LINE's 5000 UTF-16 units. A whitespace-only
 * chunk is dropped: LINE rejects an empty text message.
 */
export const textMessages = (text: string): LineMessage[] => {
  const messages: LineMessage[] = []
  let rest = text
  while (rest.length > 0) {
    const cut = cutIndex(rest)
    const chunk = rest.slice(0, cut)
    if (chunk.trim() !== "" || text.trim() === "") {
      messages.push({ type: "text", text: chunk })
    }
    rest = rest.slice(cut)
  }
  return messages
}

/** True when `text` would start with a line prefix such as `> ` or `- `. */
const startsWithLinePrefix = (text: string): boolean =>
  lineFormatStyles.some((style) => LINE_FORMAT_SYNTAX[style].pattern.test(text))

/**
 * Offsets just after each whitespace where the text may be cut: outside every
 * marker pair, between two characters as the reader sees them, and either at a
 * line break or where the next part would not start like a line prefix (a
 * mid-line `> ` would turn into a quote).
 */
const cutCandidates = (raw: string): number[] => {
  const insidePair = new Uint8Array(raw.length)
  for (const { open, close } of markerPairs(parseFormattedText(raw))) {
    insidePair.fill(1, open.start, close.end)
  }
  const boundaries = graphemeBoundaries(raw)
  const cuts: number[] = []
  for (let index = 0; index < raw.length; index++) {
    const char = raw.charAt(index)
    if (
      !insidePair[index] &&
      WHITESPACE.test(char) &&
      boundaries.has(index + 1) &&
      (char === "\n" || !startsWithLinePrefix(raw.slice(index + 1)))
    ) {
      cuts.push(index + 1)
    }
  }
  return cuts
}

interface FittingCut {
  cut: number
  /** The rendered head, so it is not rendered again. */
  text: string
}

/** The last of `cuts` whose rendered head fits (the head only grows with the cut). */
const lastFittingCut = (
  raw: string,
  cuts: readonly number[],
): FittingCut | null => {
  let low = 0
  let high = cuts.length - 1
  let best: FittingCut | null = null
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const cut = cuts[mid] as number
    const text = formatLineText(raw.slice(0, cut))
    if (text.length <= LINE_LIMITS.textMessage) {
      best = { cut, text }
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

/**
 * The last cut that fits, or a line break shortly before it: a part ends at
 * the end of a line when one is near, but is never cut much shorter for it.
 */
const bestCut = (raw: string): FittingCut | null => {
  const cuts = cutCandidates(raw)
  const last = lastFittingCut(raw, cuts)
  if (last === null) {
    return null
  }
  const nearLineBreaks = cuts.filter(
    (cut) =>
      raw.charAt(cut - 1) === "\n" &&
      last.cut - WORD_BOUNDARY_WINDOW <= cut &&
      cut <= last.cut,
  )
  return lastFittingCut(raw, nearLineBreaks) ?? last
}

/**
 * Text messages for author-typed `raw` text. Rendering adds characters, so
 * text that does not fit once rendered is split in the raw text, at whitespace
 * outside every marker pair, and each part is rendered on its own. A styled
 * span too long for any such cut is sent without its markers, so no message
 * ends with half a pair.
 */
export const formattedTextMessages = (raw: string): LineMessage[] => {
  const messages: LineMessage[] = []
  let rest = raw
  let rendered = formatLineText(rest)
  while (rendered.length > LINE_LIMITS.textMessage) {
    const fitting = bestCut(rest)
    if (fitting === null) {
      rendered = formatLinePlainText(rest)
      break
    }
    if (rest.slice(0, fitting.cut).trim() !== "") {
      messages.push(...textMessages(fitting.text))
    }
    rest = rest.slice(fitting.cut)
    rendered = formatLineText(rest)
  }
  return rest.trim() === "" && messages.length > 0
    ? messages
    : [...messages, ...textMessages(rendered)]
}

/**
 * Without buttons → text message(s). With buttons → one flex bubble holding
 * the full text, then the buttons.
 */
export const convertFlowStepText = (
  step: Pick<SendTextStepSchema, "text" | "buttons">,
  flowId: string,
): LineMessage[] => {
  const buttons = flowButtons(flowId, step.buttons)
  if (buttons.length === 0) {
    return formattedTextMessages(step.text)
  }
  const text = formatLineText(step.text)
  return flexMessages(
    flexBubbles({
      text,
      buttons,
      maxButtons: LINE_LIMITS.stepButtons,
    }),
    text || buttonLabels(buttons, LINE_LIMITS.stepButtons),
  )
}
