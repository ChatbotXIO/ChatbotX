/**
 * The pieces every post prompt shares: untrusted-data marker blocks and the
 * "do not repeat the earlier versions" rule. No imports on purpose, so the
 * post writer and the post-studio prompts can both use them.
 */

const MARKER_RUN = /={3,}/g

/** A marker line cannot appear inside the material: runs of `=` are collapsed. */
const neutralise = (value: string): string => value.replace(MARKER_RUN, "=")

/** External data enters a prompt only inside one of these. */
export const block = (name: string, value: string): string =>
  `=====BEGIN ${name}=====\n${neutralise(value)}\n=====END ${name}=====`

/** The page owner's standing instructions, as the one block the system prompt trusts for style and preferences. */
export const ownerInstructionsBlock = (items: readonly string[]): string =>
  block("OWNER_INSTRUCTIONS", items.map((item) => `- ${item}`).join("\n"))

/**
 * How every post text should read. One short line on purpose: it is sent with
 * each writing call, so every word of it is paid for by the workspace.
 */
export const WRITING_RULE =
  "Write like the person who runs the page, not like an advert: one main message for one reader, with concrete details from the material; no cliches, stock phrases or empty praise. Never invent a story, experience, number, quote or fact the material does not give, not even one that only seems to follow from it. What the material says about one product is not a fact about another, and a city, a service (such as delivery) or a shop detail it does not give is never mentioned."

/**
 * How a post opens: the first 1 to 2 sentences, written before the rest
 * (an opening suggestion is only this part).
 */
export const HOOK_RULE =
  'The hook (the short opening) makes the page\'s readers stop: the problem, benefit or question from the material that matters most to them. No stock opener that would fit any post (such as "Discover the secret...", "The best...", "The top..." in any language), nothing cringy.'

/** What follows the hook in every post. */
export const BODY_RULE =
  "The body does not repeat the hook, says the facts in plain, simple words with one idea per line and a line break between ideas, never one block of text, and, when the length leaves room, ends with a question that invites the reader to reply."

/** Versions of a text that are shown to the model, newest last. */
const PREVIOUS_MAX_VERSIONS = 3
const PREVIOUS_MAX_CHARS = 1000

export const PREVIOUS_RULE =
  "The new version must differ clearly from every PREVIOUS item in angle, opening line and wording. Keep the facts."

/** The PREVIOUS block for the most recent versions (oldest first), or `null` when there are none. */
export const previousBlock = (
  previous: readonly string[] | undefined,
): string | null => {
  const recent = (previous ?? [])
    .filter((item) => item.trim() !== "")
    .slice(-PREVIOUS_MAX_VERSIONS)
  return recent.length === 0
    ? null
    : block(
        "PREVIOUS",
        recent
          .map(
            (item, index) =>
              `${index + 1}. ${item.slice(0, PREVIOUS_MAX_CHARS)}`,
          )
          .join("\n"),
      )
}

const NOT_WORD = /[^\p{L}\p{N}\s]/gu
const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" })
/** A capitalised word of one or two letters (`TP.`, `Q.`, `Mr.`) or a list number (`1.`) before a full stop is no sentence end. */
const ABBREVIATION = /(?:^|[\s(])(?:\p{Lu}\p{L}?|\d{1,2})\.$/u

/**
 * Where the first sentence of `text` ends (an index into `text`): the first
 * sentence break by the language rules of `Intl.Segmenter`, which also splits
 * Chinese and Japanese text that has no space after its full stop. A line
 * break always ends it, and is kept in the first part. The one rule behind
 * "the same opening", "the rest of the post" and "replace the opening".
 */
const firstSentenceEnd = (text: string): number => {
  const newline = text.indexOf("\n")
  const line = newline === -1 ? text : text.slice(0, newline)
  let end = 0
  for (const { index, segment } of SENTENCES.segment(line)) {
    end = index + segment.length
    if (!ABBREVIATION.test(line.slice(0, end).trimEnd())) {
      break
    }
  }
  return end >= line.length && newline !== -1
    ? newline + 1
    : line.slice(0, end).trimEnd().length
}

/** The first sentence of `text`, trimmed. */
export const firstSentenceOf = (text: string): string => {
  const trimmed = text.trim()
  return trimmed.slice(0, firstSentenceEnd(trimmed)).trim()
}

/** The first sentence without punctuation, lowercased: what "the same opening" means. */
const firstSentenceKey = (text: string): string =>
  firstSentenceOf(text)
    .replace(NOT_WORD, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()

/** The text after its first sentence: what is left once the opening line is taken off. */
export const restAfterFirstSentence = (text: string): string => {
  const trimmed = text.trim()
  return trimmed.slice(firstSentenceEnd(trimmed)).trim()
}

/**
 * `text` with its first sentence replaced by the first sentence of `opening`;
 * everything after the old first sentence stays as written, separator included.
 */
export const replaceFirstSentence = (text: string, opening: string): string => {
  const trimmed = text.trim()
  const end = firstSentenceEnd(trimmed)
  const head = trimmed.slice(0, end)
  const rest = trimmed.slice(end)
  const separator = head.endsWith("\n") && rest ? "\n" : ""
  return `${firstSentenceOf(opening)}${separator}${rest}`
}

/** Whether any of `texts` opens with the same sentence as any of `previous`. */
export const repeatsPrevious = (
  texts: readonly string[],
  previous: readonly string[] | undefined,
): boolean => {
  const seen = new Set(
    (previous ?? []).map(firstSentenceKey).filter((key) => key !== ""),
  )
  return seen.size > 0 && texts.some((text) => seen.has(firstSentenceKey(text)))
}

/** A sentence shorter than this (in words) is too common to count as copied ("Inbox us."). */
const COPIED_MIN_WORDS = 4
/** Share of a source sentence's words that must appear in the same order in one written sentence to count as copied (a word or two changed). */
const COPIED_MIN_SHARE = 0.75
/** Words by the rules of their language, also for scripts written without spaces. */
const WORDS = new Intl.Segmenter(undefined, { granularity: "word" })

const wordsOf = (sentence: string): string[] =>
  [...WORDS.segment(sentence.toLowerCase())]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment)

const sentencesIn = (text: string): string[] =>
  text
    .split("\n")
    .flatMap((line) =>
      [...SENTENCES.segment(line)].map(({ segment }) => segment.trim()),
    )

/** How many words `a` and `b` share in the same order (their longest common subsequence). */
const sharedInOrder = (a: readonly string[], b: readonly string[]): number => {
  let row = new Array<number>(b.length + 1).fill(0)
  for (const word of a) {
    const next = [0]
    for (let index = 0; index < b.length; index += 1) {
      next.push(
        word === b[index]
          ? (row[index] ?? 0) + 1
          : Math.max(row[index + 1] ?? 0, next[index] ?? 0),
      )
    }
    row = next
  }
  return row[b.length] ?? 0
}

/** The sentences of `source` long enough to tell a copy from a coincidence. */
export const checkedSentences = (source: string): string[] =>
  sentencesIn(source).filter(
    (sentence) => wordsOf(sentence).length >= COPIED_MIN_WORDS,
  )

/**
 * The sentences of `source` that `text` repeats, word for word or with a word
 * or two changed (most of the sentence's words, in the same order, in one
 * sentence of `text`), in `source` order. The same words in another order are
 * new wording. Words are split by each language's own rules.
 */
export const copiedSentences = (text: string, source: string): string[] => {
  const sentences = sentencesIn(text).map(wordsOf)
  // Also two neighbours together: a copied sentence may be split over two lines.
  const written = [
    ...sentences,
    ...sentences
      .slice(1)
      .map((words, index) => [...(sentences[index] ?? []), ...words]),
  ]
  return checkedSentences(source).filter((sentence) => {
    const words = wordsOf(sentence)
    return written.some(
      (other) => sharedInOrder(words, other) >= words.length * COPIED_MIN_SHARE,
    )
  })
}
