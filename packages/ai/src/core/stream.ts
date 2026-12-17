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

type StepStreamPart = { type: string; text?: string }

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

export type StepTextReport = {
  /** Paragraphs dropped because an earlier step already wrote them. */
  droppedParagraphs: string[]
  stepIndex: number
  text: string
}

/**
 * Like `toStepSeparatedTextStream`, but a paragraph a later step repeats
 * verbatim from an earlier step is dropped. After a tool call a model often
 * restates the answer it already wrote before the call, and every step's text
 * is delivered to the customer.
 *
 * Only a paragraph that (a) is in step 2 or later, (b) equals a paragraph of an
 * earlier step after whitespace/case/trailing-punctuation normalisation,
 * (c) has at least 20 characters and (d) contains no URL is dropped. The first
 * step streams through untouched; a later step is buffered until it ends.
 * Repeats inside one step are kept.
 */
export async function* toDedupedStepTextStream(
  stream: AsyncIterable<StepStreamPart>,
  options?: { onStep?: (report: StepTextReport) => void },
): AsyncIterable<string> {
  const seen = new Set<string>()
  let stepIndex = -1
  let stepText = ""
  let hasText = false
  let pendingStepBreak = false

  const finishStep = function* (): Generator<string> {
    if (!stepText) {
      return
    }
    const paragraphs = splitParagraphs(stepText)
    if (stepIndex > 0) {
      const kept: string[] = []
      const dropped: string[] = []
      for (const paragraph of paragraphs) {
        const key = normalizeForDedupe(paragraph)
        const isRepeat =
          key.length >= MIN_DEDUPE_CHARS &&
          !REGEX_HAS_URL.test(paragraph) &&
          seen.has(key)
        if (isRepeat) {
          dropped.push(paragraph)
        } else {
          kept.push(paragraph)
        }
      }
      if (kept.length > 0) {
        if (pendingStepBreak) {
          yield PARAGRAPH_SEPARATOR
        }
        hasText = true
        yield kept.join(PARAGRAPH_SEPARATOR)
      }
      options?.onStep?.({
        droppedParagraphs: dropped,
        stepIndex,
        text: stepText,
      })
    } else {
      options?.onStep?.({ droppedParagraphs: [], stepIndex, text: stepText })
    }
    for (const paragraph of paragraphs) {
      seen.add(normalizeForDedupe(paragraph))
    }
    stepText = ""
    pendingStepBreak = false
  }

  for await (const part of stream) {
    if (part.type === "start-step") {
      yield* finishStep()
      stepIndex += 1
      pendingStepBreak = hasText
      continue
    }
    if (part.type !== "text-delta" || !part.text) {
      continue
    }
    stepText += part.text
    if (stepIndex <= 0) {
      if (pendingStepBreak) {
        pendingStepBreak = false
        yield PARAGRAPH_SEPARATOR
      }
      hasText = true
      yield part.text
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
