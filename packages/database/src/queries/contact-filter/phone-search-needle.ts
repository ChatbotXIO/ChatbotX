import { AsYouType, parsePhoneNumberFromString } from "libphonenumber-js/max"
import { normalizeContactSearchKeyword } from "../../contact-search-expressions"

// Dropping a prefix must leave something worth searching: two digits would match
// far too many phones.
const MIN_NEEDLE_DIGITS = 3
const INTERNATIONAL_ACCESS_PREFIX = "00"
const NATIONAL_TRUNK_PREFIX = "0"
const NON_DIGITS = /\D/g
const PHONE_KEYWORD_PATTERN = /^[+\d\s\-().]+$/
const MIN_PHONE_KEYWORD_DIGITS = 6

/**
 * Whether a keyword is typed like a phone number: digits with the usual
 * separators, and enough of them that a bare "9" does not match every phone.
 */
export const isPhoneLikeKeyword = (keyword: string): boolean => {
  const normalized = normalizeContactSearchKeyword(keyword)
  return (
    PHONE_KEYWORD_PATTERN.test(normalized) &&
    normalized.replace(NON_DIGITS, "").length >= MIN_PHONE_KEYWORD_DIGITS
  )
}

const dropPrefix = (digits: string, prefix: string): string | null =>
  digits.startsWith(prefix) &&
  digits.length - prefix.length >= MIN_NEEDLE_DIGITS
    ? digits.slice(prefix.length)
    : null

/** The national number of bare digits that form a complete valid international number. */
const nationalNumberOfValidInternational = (digits: string): string | null => {
  const parsed = parsePhoneNumberFromString(`+${digits}`)
  return parsed?.isValid() ? parsed.nationalNumber : null
}

/**
 * The digits after the calling code of a number the typist marked as
 * international (`+` or `00`). `isPossible` rather than `isValid`: a number
 * that is well formed but unassigned is still a number someone stored. A
 * partial number keeps its digits after the calling code, when enough remain.
 */
const nationalPartOfMarkedInternational = (digits: string): string => {
  const parsed = parsePhoneNumberFromString(`+${digits}`)
  const typed = new AsYouType()
  typed.input(`+${digits}`)
  const callingCode = parsed?.isPossible()
    ? parsed.countryCallingCode
    : typed.getCallingCode()
  if (!callingCode) {
    return digits
  }
  const rest = digits.slice(callingCode.length)
  // `+84 0325 97`, `+44 (0) 7911 12`: a trunk 0 typed after the calling code is
  // not in the stored international digits.
  const national = dropPrefix(rest, NATIONAL_TRUNK_PREFIX) ?? rest
  return national.length >= MIN_NEEDLE_DIGITS ? national : digits
}

/**
 * The digits a phone keyword is searched by, against the stored number reduced
 * to its digits (a substring match). Stored numbers come in many shapes
 * (`+84325973705`, `84325973705`, `0325973705`, `+84 325 973 705`), so the
 * keyword is cut down to the part those shapes share:
 * - a number marked international (`+` or `00`) is searched by what follows its
 *   calling code, even when it is incomplete;
 * - bare digits that form a valid international number are searched by their
 *   national number;
 * - a leading `0` is treated as a national trunk prefix and dropped (other
 *   countries' trunk prefixes, such as Russia's `8`, are not recognised: such a
 *   number is found when typed without it or in international form);
 * - anything else is searched as typed.
 * The result is always a contiguous part of the typed digits, so it never finds
 * fewer numbers than the typed digits would.
 */
export const phoneSearchNeedle = (keyword: string): string => {
  const normalized = normalizeContactSearchKeyword(keyword)
  const digits = normalized.replace(NON_DIGITS, "")
  const needle = needleOfDigits(normalized, digits)
  // libphonenumber may rewrite a number (Argentina's `15` mobile prefix): then
  // the typed digits are the only safe needle.
  return digits.includes(needle) ? needle : digits
}

const needleOfDigits = (keyword: string, digits: string): string => {
  if (keyword.startsWith("+")) {
    return nationalPartOfMarkedInternational(digits)
  }

  const afterAccessPrefix = dropPrefix(digits, INTERNATIONAL_ACCESS_PREFIX)
  if (afterAccessPrefix !== null) {
    return nationalPartOfMarkedInternational(afterAccessPrefix)
  }

  return (
    nationalNumberOfValidInternational(digits) ??
    dropPrefix(digits, NATIONAL_TRUNK_PREFIX) ??
    digits
  )
}
