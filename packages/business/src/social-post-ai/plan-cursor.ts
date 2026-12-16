import { decodeBase64UrlText, encodeBase64UrlText } from "@chatbotx.io/utils"
import { isBigintId } from "@chatbotx.io/utils/social-post"
import { validationException } from "../errors"

const CURSOR_TIME =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?[+-]\d{2}(?::\d{2})?$/

/** The date and clock read back from UTC parts: they equal the text only when the text is a real date and time. */
const isRealDateTime = (createdAt: string): boolean => {
  const match = CURSOR_TIME.exec(createdAt)
  if (!match) {
    return false
  }
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  )
}

/** A cursor we made: the database's own timestamp text and a bigint id, nothing else reaches a query. */
const isCursorValid = (createdAt: string, id: string): boolean =>
  isRealDateTime(createdAt) && isBigintId(id)

export const encodePlanCursor = (cursor: {
  createdAt: string
  id: string
}): string => encodeBase64UrlText(`${cursor.createdAt}|${cursor.id}`)

export const decodePlanCursor = (
  cursor: string,
): { createdAt: string; id: string } => {
  try {
    const [createdAt, id] = decodeBase64UrlText(cursor).split("|")
    if (createdAt && id && isCursorValid(createdAt, id)) {
      return { createdAt, id }
    }
  } catch {
    // Falls through to the refusal below.
  }
  throw validationException("cursor", "The cursor is not valid.")
}
