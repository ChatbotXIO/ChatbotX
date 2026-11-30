import { parsePhoneNumberFromString } from "libphonenumber-js"

const DIGITS_ONLY = /^\d+$/

/**
 * Stored `displayPhoneNumber` is digits only ("558876072472") or already
 * formatted ("+1 555-0100"). Show it in international format; keep the stored
 * text when it cannot be parsed.
 */
export const formatDisplayPhone = (stored: string): string => {
  const trimmed = stored.trim()
  if (!trimmed) {
    return trimmed
  }
  const candidate = DIGITS_ONLY.test(trimmed) ? `+${trimmed}` : trimmed
  return parsePhoneNumberFromString(candidate)?.formatInternational() ?? stored
}
