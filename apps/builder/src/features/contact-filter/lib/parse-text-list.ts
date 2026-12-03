// Pasted lists come from spreadsheets and chats: one value per line, or split
// by comma, semicolon or tab. Never by space, so `+84 912 345 678` stays whole.
const TEXT_LIST_SEPARATORS = /[\n\r\t,;]+/
// Ids a sender chose may hold commas or semicolons (`order-1,2`): line breaks
// and tabs only.
const LINE_SEPARATORS = /[\n\r\t]+/

type ParsedTextList = {
  /** Valid values, normalized and deduplicated, in the order first seen. */
  values: string[]
  /** Pasted values that are not valid, deduplicated. */
  invalid: string[]
  /** How many pasted values repeated one already listed. */
  duplicates: number
}

/**
 * Reads pasted text into a list. `normalize` turns one value into what is
 * stored, or `null` when it is not valid. Nothing is dropped or truncated:
 * values that do not pass stay in `invalid` so the caller can show them.
 */
export const parseTextList = (
  text: string,
  normalize: (raw: string) => string | null,
  { freeText = false }: { freeText?: boolean } = {},
): ParsedTextList => {
  const values = new Set<string>()
  const invalid = new Set<string>()
  let duplicates = 0

  for (const piece of text.split(
    freeText ? LINE_SEPARATORS : TEXT_LIST_SEPARATORS,
  )) {
    const raw = piece.trim()
    if (raw === "") {
      continue
    }
    const normalized = normalize(raw)
    const seen = normalized === null ? invalid : values
    const stored = normalized ?? raw
    if (seen.has(stored)) {
      duplicates += 1
    } else {
      seen.add(stored)
    }
  }

  return { values: [...values], invalid: [...invalid], duplicates }
}
