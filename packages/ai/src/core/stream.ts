import {
  supportedAudioExtensions,
  supportedFileExtensions,
  supportedImageExtensions,
  supportedVideoExtensions,
} from "../schemas"

const REGEX_ANY_TOKEN =
  /!\[[^\]]*\]\(\s*([^)\s\r\n]+)\s*\)|\[[^\]]+\]\(\s*([^)\s\r\n]+)\s*\)|(https?:\/\/[^\s)\]]+(?:\?[^\s)\]]*)?)/g
const REGEX_ONLY_WHITESPACE = /^\s*$/
const REGEX_ONLY_EMOJI = /^[\u{1F300}-\u{1F9FF}]+$/u
const REGEX_STARS_OR_DASHES = /^[-*]\s*/u
const REGEX_NOISY_CHARS = /^[-*.\s]+$/
const REGEX_BOLD_MARKDOWN = /(\*\*|__)([^*_]+?)\1/g
const REGEX_ITALIC_MARKDOWN = /(\*|_)([^*_]+?)\1/g
const PARAGRAPH_SEPARATOR = "\n\n"

type StreamProcessingOptions = {
  sendParts?: boolean
  trackingContext?: unknown
}

function isMeaningfulPart(part: string): boolean {
  if (!part) {
    return false
  }
  if (REGEX_ONLY_WHITESPACE.test(part)) {
    return false
  }
  if (REGEX_ONLY_EMOJI.test(part)) {
    return false
  }
  if (REGEX_NOISY_CHARS.test(part)) {
    return false
  }
  return true
}

function getMeaningfulParts(parts: string[]): string[] {
  const normalized: string[] = []
  for (const part of parts) {
    const trimmed = part.trim()
    if (!isMeaningfulPart(trimmed)) {
      continue
    }
    normalized.push(trimmed)
  }
  return normalized
}

const REGEX_TRAILING_LIST_MARKER = /\n\s*[-*]\s*$/

function cleanText(value: string): string {
  return String(value ?? "")
    .replace(REGEX_BOLD_MARKDOWN, "$2")
    .replace(REGEX_ITALIC_MARKDOWN, "$2")
    .replace(REGEX_STARS_OR_DASHES, "")
    .trim()
    .replace(REGEX_TRAILING_LIST_MARKER, "")
    .trim()
}

function isMediaUrl(url: string, extensions: string[]): boolean {
  const s = url.trim().toLowerCase()
  if (!(s.startsWith("http://") || s.startsWith("https://"))) {
    return false
  }
  try {
    const u = new URL(s)
    const p = u.pathname.toLowerCase()
    return extensions.some((ext) => p.endsWith(ext))
  } catch {
    return false
  }
}

export function isImageUrl(url: string): boolean {
  return isMediaUrl(
    url,
    supportedImageExtensions.options.map((ext) => `.${ext}`),
  )
}

export function isAudioUrl(url: string): boolean {
  return isMediaUrl(url, supportedAudioExtensions.options)
}

export function isVideoUrl(url: string): boolean {
  return isMediaUrl(url, supportedVideoExtensions.options)
}

export function isFileUrl(url: string): boolean {
  return isMediaUrl(url, supportedFileExtensions.options)
}

export function processTextForImagesAndLinks(text: string): string[] {
  if (!text) {
    return []
  }

  const parts: string[] = []
  const seenUrls = new Set<string>()
  const tokenRegex = new RegExp(REGEX_ANY_TOKEN.source, REGEX_ANY_TOKEN.flags)
  let cursor = 0

  for (const match of text.matchAll(tokenRegex)) {
    const start = match.index ?? 0
    const token = match[0] ?? ""

    if (start > cursor) {
      const before = cleanText(text.slice(cursor, start))
      if (before) {
        parts.push(before)
      }
    }

    const url = (match[1] || match[2] || match[3] || "").trim()
    if (url && !seenUrls.has(url)) {
      seenUrls.add(url)
      parts.push(url)
    }

    cursor = start + token.length
  }

  if (cursor < text.length) {
    const tail = cleanText(text.slice(cursor))
    if (tail) {
      parts.push(tail)
    }
  }

  return getMeaningfulParts(parts)
}

type StepStreamPart = {
  type: string
  text?: string
  providerMetadata?: Record<string, unknown>
}

/** The `phase` OpenAI Responses puts on a text part's provider metadata. */
function textPartPhase(
  metadata: Record<string, unknown> | undefined,
): string | undefined {
  for (const value of Object.values(metadata ?? {})) {
    if (
      typeof value === "object" &&
      value !== null &&
      "phase" in value &&
      typeof value.phase === "string"
    ) {
      return value.phase
    }
  }
  return
}

/**
 * `streamText().textStream` concatenates every step's text with no separator,
 * so text a model writes before a tool call runs straight into the text it
 * writes after the tool result ("…the sleeve.I've noted…"). Rebuild the text
 * stream from `result.stream` with a paragraph break between steps, so
 * `processStreamingText` treats each step's text as its own segment.
 */
export async function* toStepSeparatedTextStream(
  stream: AsyncIterable<StepStreamPart>,
): AsyncIterable<string> {
  let hasText = false
  let pendingStepBreak = false

  for await (const part of stream) {
    if (part.type === "start-step") {
      pendingStepBreak = hasText
      continue
    }
    if (part.type !== "text-delta" || !part.text) {
      continue
    }
    if (pendingStepBreak) {
      pendingStepBreak = false
      yield PARAGRAPH_SEPARATOR
    }
    hasText = true
    yield part.text
  }
}

const REGEX_HAS_URL = /https?:\/\//i
const REGEX_TRAILING_PUNCTUATION = /[\s.!?…,;:~]+$/u
const REGEX_WHITESPACE_RUN = /\s+/g
const MIN_DEDUPE_CHARS = 20

function normalizeForDedupe(paragraph: string): string {
  return paragraph
    .toLowerCase()
    .replace(REGEX_WHITESPACE_RUN, " ")
    .replace(REGEX_TRAILING_PUNCTUATION, "")
    .trim()
}

function splitParagraphs(text: string): string[] {
  return text
    .split(PARAGRAPH_SEPARATOR)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
}

const REGEX_LEAKED_ACTION_CALL_PREFIX = /^\s*\{\s*"matches"\s*:\s*\[/

/** End index (exclusive) of the JSON object that starts `text`, or -1. */
function jsonObjectEnd(text: string): number {
  let depth = 0
  let inString = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (char === "\\") {
        index += 1
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '"') {
      inString = true
    } else if (char === "{") {
      depth += 1
    } else if (char === "}") {
      depth -= 1
      if (depth === 0) {
        return index + 1
      }
    }
  }
  return -1
}

/**
 * A model sometimes writes the arguments of `apply_ai_agent_actions`
 * (`{"matches":[{"ruleId":"…"}]}`) as reply text instead of calling the tool.
 * That JSON is stripped from the start of a paragraph. Only an exact tool
 * shape counts: one `matches` key holding a non-empty array of objects that
 * each have a string `ruleId`. Any other JSON, or JSON in the middle of a
 * reply, is left alone.
 */
export function stripLeakedActionCall(paragraph: string): string {
  if (!REGEX_LEAKED_ACTION_CALL_PREFIX.test(paragraph)) {
    return paragraph
  }
  const start = paragraph.indexOf("{")
  const end = jsonObjectEnd(paragraph.slice(start))
  if (end === -1) {
    return paragraph
  }
  try {
    const parsed: unknown = JSON.parse(paragraph.slice(start, start + end))
    const matches =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { matches?: unknown }).matches
        : undefined
    const isToolCall =
      Object.keys(parsed as object).length === 1 &&
      Array.isArray(matches) &&
      matches.length > 0 &&
      matches.every(
        (match) =>
          typeof match === "object" &&
          match !== null &&
          typeof (match as { ruleId?: unknown }).ruleId === "string",
      )
    return isToolCall ? paragraph.slice(start + end).trim() : paragraph
  } catch {
    return paragraph
  }
}

export type StepTextReport = {
  /** Paragraphs that started with the arguments of `apply_ai_agent_actions` written as text. */
  leakedActionCalls: string[]
  /** `commentary` text parts dropped because the step also had an answer part. */
  commentaryParts: string[]
  /** Paragraphs written twice back to back (`S` + `S`) and cut back to one. */
  collapsedParagraphs: string[]
  /** Paragraphs dropped because an earlier step already wrote them. */
  droppedParagraphs: string[]
  stepIndex: number
  text: string
}

// A repeated answer can have a different amount of whitespace at the join
// (none at all in "…mình.Dạ…"), so the split point is searched around the middle.
const DOUBLED_SPLIT_WINDOW = 4
const MAX_DOUBLED_CHARS = 8000

/**
 * A paragraph that is one text written twice back to back ("S" + "S", with no
 * paragraph break in between) is cut back to its first half. Only an exact
 * repeat after whitespace/case/trailing-punctuation normalisation counts, each
 * half must have 20+ characters, and a paragraph with a URL is never touched.
 */
export function collapseDoubledParagraph(paragraph: string): string {
  const text = paragraph.trim()
  if (
    text.length < MIN_DEDUPE_CHARS * 2 ||
    text.length > MAX_DOUBLED_CHARS ||
    REGEX_HAS_URL.test(text)
  ) {
    return paragraph
  }
  const middle = Math.floor(text.length / 2)
  for (
    let split = middle - DOUBLED_SPLIT_WINDOW;
    split <= middle + DOUBLED_SPLIT_WINDOW;
    split += 1
  ) {
    if (split < MIN_DEDUPE_CHARS || text.length - split < MIN_DEDUPE_CHARS) {
      continue
    }
    const first = text.slice(0, split)
    const key = normalizeForDedupe(first)
    if (
      key.length >= MIN_DEDUPE_CHARS &&
      key === normalizeForDedupe(text.slice(split))
    ) {
      return first.trim()
    }
  }
  return paragraph
}

/**
 * Like `toStepSeparatedTextStream`, but text the customer should not see twice
 * is dropped:
 *
 * - A `commentary` text part. OpenAI Responses models (gpt-5.x) can return
 *   several text parts in one step, each tagged with a `phase`: `commentary`
 *   is the model thinking aloud (a draft of the reply, or the arguments of a
 *   tool it did not actually call, e.g. `{"matches":[…]}`), `final_answer` is
 *   the reply. Every part was glued to the next with no separator, so a draft
 *   followed by the same answer reached the customer as one bubble "S" + "S".
 *   A commentary part is dropped when the step also has an answer part; a step
 *   with only commentary keeps it, so a reply is never lost.
 * - A paragraph an earlier part or step repeats verbatim. After a tool call a
 *   model often restates the answer it already wrote, and every part's text is
 *   delivered to the customer. Only a paragraph that (a) equals a paragraph of
 *   an earlier part after whitespace/case/trailing-punctuation normalisation,
 *   (b) has at least 20 characters and (c) contains no URL is dropped.
 * - A paragraph that is one text written twice back to back (see
 *   `collapseDoubledParagraph`).
 *
 * Text is released one paragraph at a time (a part's last paragraph when the
 * part ends); `processStreamingText` only sends at a paragraph break anyway.
 * Repeats as separate paragraphs inside one part are kept. Providers that send
 * no `text-start` (or no phase) have all of a step's text treated as one answer.
 */
export async function* toDedupedStepTextStream(
  stream: AsyncIterable<StepStreamPart>,
  options?: { onStep?: (report: StepTextReport) => void },
): AsyncIterable<string> {
  type TextPart = {
    /** Text not yet released (streamed parts only). */
    open: string
    phase: string | undefined
    /** A commentary part is held back until the step shows whether it has an answer. */
    streamed: boolean
    text: string
  }
  const seen = new Set<string>()
  let stepIndex = -1
  let stepText = ""
  let parts: TextPart[] = []
  let current: TextPart | undefined
  let hasText = false
  let collapsed: string[] = []
  let dropped: string[] = []
  let leaked: string[] = []

  const emit = (paragraph: string): string => {
    const out = hasText ? `${PARAGRAPH_SEPARATOR}${paragraph}` : paragraph
    hasText = true
    return out
  }

  const release = function* (raw: string): Generator<string> {
    const paragraph = stripLeakedActionCall(raw)
    if (paragraph !== raw) {
      leaked.push(raw)
    }
    if (!paragraph) {
      return
    }
    const single = collapseDoubledParagraph(paragraph)
    if (single !== paragraph) {
      collapsed.push(paragraph)
    }
    const key = normalizeForDedupe(single)
    if (
      key.length >= MIN_DEDUPE_CHARS &&
      !REGEX_HAS_URL.test(single) &&
      seen.has(key)
    ) {
      dropped.push(paragraph)
      return
    }
    yield emit(single)
  }

  const remember = (text: string) => {
    for (const paragraph of splitParagraphs(text)) {
      seen.add(normalizeForDedupe(collapseDoubledParagraph(paragraph)))
    }
  }

  const startPart = (phase: string | undefined): TextPart => {
    const part = { open: "", phase, streamed: phase !== "commentary", text: "" }
    parts.push(part)
    current = part
    return part
  }

  const finishPart = function* (): Generator<string> {
    const part = current
    current = undefined
    if (!part?.streamed) {
      return
    }
    for (const paragraph of splitParagraphs(part.open)) {
      yield* release(paragraph)
    }
    part.open = ""
    remember(part.text)
  }

  const finishStep = function* (): Generator<string> {
    yield* finishPart()
    const hasAnswer = parts.some((part) => part.streamed && part.text.trim())
    const commentary: string[] = []
    for (const part of parts) {
      if (part.streamed || !part.text.trim()) {
        continue
      }
      if (hasAnswer) {
        commentary.push(part.text)
        continue
      }
      for (const paragraph of splitParagraphs(part.text)) {
        yield* release(paragraph)
      }
      remember(part.text)
    }
    if (stepText) {
      options?.onStep?.({
        collapsedParagraphs: collapsed,
        commentaryParts: commentary,
        droppedParagraphs: dropped,
        leakedActionCalls: leaked,
        stepIndex,
        text: stepText,
      })
    }
    stepText = ""
    parts = []
    collapsed = []
    dropped = []
    leaked = []
  }

  for await (const part of stream) {
    if (part.type === "start-step") {
      yield* finishStep()
      stepIndex += 1
      continue
    }
    if (part.type === "text-start") {
      yield* finishPart()
      startPart(textPartPhase(part.providerMetadata))
      continue
    }
    if (part.type === "text-end") {
      yield* finishPart()
      continue
    }
    if (part.type !== "text-delta" || !part.text) {
      continue
    }
    const target = current ?? startPart(undefined)
    target.text += part.text
    stepText += part.text
    if (!target.streamed) {
      continue
    }
    // Release every paragraph as soon as its break arrives.
    target.open += part.text
    let breakAt = target.open.indexOf(PARAGRAPH_SEPARATOR)
    while (breakAt !== -1) {
      const paragraph = target.open.slice(0, breakAt).trim()
      target.open = target.open.slice(breakAt + PARAGRAPH_SEPARATOR.length)
      if (paragraph) {
        yield* release(paragraph)
      }
      breakAt = target.open.indexOf(PARAGRAPH_SEPARATOR)
    }
  }
  yield* finishStep()
}

/**
 * Text of the final step only. A model may write prose before a tool call
 * ("I'll analyze your image…"); `textStream` joins that to the answer written
 * after the tool result. A caller that needs the answer alone — rich mode
 * parses it as one JSON document — takes the last step's text and drops the
 * earlier steps'. The stream is buffered, so the text arrives once the last
 * step ends.
 */
export async function* toFinalStepTextStream(
  stream: AsyncIterable<StepStreamPart>,
): AsyncIterable<string> {
  let finalStepText = ""

  for await (const part of stream) {
    if (part.type === "start-step") {
      finalStepText = ""
      continue
    }
    if (part.type === "text-delta" && part.text) {
      finalStepText += part.text
    }
  }

  if (finalStepText) {
    yield finalStepText
  }
}

export async function processStreamingText(
  textStream: AsyncIterable<string>,
  onSegment: (segment: string, parts: string[]) => Promise<void>,
  options?: StreamProcessingOptions,
): Promise<{ messageCount: number; fullText: string }> {
  let fullText = ""
  let messageCount = 0
  const sendParts = options?.sendParts !== false
  let currentSegment = ""

  const handleSegment = async (segment: string) => {
    const parts = processTextForImagesAndLinks(segment)
    if (sendParts) {
      await onSegment(segment, parts)
      messageCount += parts.length
    } else {
      messageCount += parts.length
    }
  }

  for await (const delta of textStream) {
    fullText += delta
    currentSegment += delta

    let separatorIndex = currentSegment.indexOf(PARAGRAPH_SEPARATOR)
    while (separatorIndex !== -1) {
      const segment = currentSegment.slice(0, separatorIndex).trim()
      if (segment) {
        await handleSegment(segment)
      }
      currentSegment = currentSegment.slice(
        separatorIndex + PARAGRAPH_SEPARATOR.length,
      )
      separatorIndex = currentSegment.indexOf(PARAGRAPH_SEPARATOR)
    }
  }

  const tailSegment = currentSegment.trim()
  if (tailSegment) {
    await handleSegment(tailSegment)
  }

  return { messageCount, fullText }
}
