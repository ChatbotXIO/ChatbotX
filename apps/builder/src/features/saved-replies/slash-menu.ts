import { normalizeForMatch } from "@chatbotx.io/utils/normalize-for-match"

/** The "/shortcut" the caret is in, from its slash to the end of that word. */
export type SlashToken = { start: number; end: number; keyword: string }

/** Where a picked saved reply goes in the composer's text. */
export type TextRange = Pick<SlashToken, "start" | "end">

const LEADING_SLASH = /^\//
const REST_OF_WORD = /^\S*/
// Up to the last slash that starts the line or follows whitespace, so a link or
// a date ("19/1") is not a token. The keyword may hold spaces, since a shortcut
// can, but does not start with one ("a / b").
const SLASH_TOKEN = /^(.*\s)?\/(\S.*)?$/

export const findSlashToken = (
  text: string,
  caret: number,
): SlashToken | null => {
  // The word the caret is in counts whole, so moving the caret inside the
  // shortcut neither changes the matches nor leaves half of it behind.
  const [restOfWord = ""] = REST_OF_WORD.exec(text.slice(caret)) ?? []
  const end = caret + restOfWord.length
  const lineStart = text.lastIndexOf("\n", end - 1) + 1
  const match = SLASH_TOKEN.exec(text.slice(lineStart, end))
  if (!match) {
    return null
  }
  const [, before = "", keyword = ""] = match
  const start = lineStart + before.length
  if (caret <= start) {
    return null
  }
  return {
    start,
    end,
    keyword: keyword.trimEnd(),
  }
}

const matchRank = (shortcut: string, keyword: string): number | null => {
  // Shortcuts are saved both with and without the leading slash.
  const name = shortcut.trim().replace(LEADING_SLASH, "").toLowerCase()
  if (name === keyword.toLowerCase()) {
    return 0
  }
  const foldedName = normalizeForMatch(name)
  const foldedKeyword = normalizeForMatch(keyword)
  if (foldedName === foldedKeyword) {
    return 1
  }
  return foldedName.startsWith(foldedKeyword) ? 2 : null
}

/**
 * Replies whose shortcut starts with the keyword, accents and case ignored:
 * exact matches first, then the list's own order. The reply's text is not
 * searched: Enter inserts the first match, so a reply that only mentions the
 * keyword must never be offered.
 */
export const matchSavedReplies = <T extends { shortcut: string }>(
  savedReplies: T[],
  keyword: string,
): T[] => {
  if (!keyword) {
    return savedReplies
  }
  return savedReplies
    .flatMap((reply) => {
      const rank = matchRank(reply.shortcut, keyword)
      return rank === null ? [] : [{ reply, rank }]
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ reply }) => reply)
}
