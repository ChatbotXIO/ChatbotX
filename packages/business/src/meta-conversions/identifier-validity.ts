import { parsePhoneNumber } from "libphonenumber-js"
import { hasPhoneNumber } from "../contact/extract-contact"

// Verbatim from capi-param-builder's emailUtil.js (`EMAIL_RE`) — a good
// approximation of RFC 2822.
const EMAIL_RE =
  /^[\w!#$%&'*+/=?^`{|}~-]+(:?\.[\w!#$%&'*+/=?^`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i

// E.164 has exactly one leading "+"; Meta's normalized phone digits omit it.
const LEADING_PLUS_RE = /^\+/

/** The email as Meta's matching normalizes it (trimmed, lower-cased); null when it is not a valid address. */
export function normalizedCapiEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase()
  return EMAIL_RE.test(normalized) ? normalized : null
}

/** The digits Meta's matching hashes for a phone in E.164; null unless libphonenumber says it is a valid number. */
export function capiPhoneDigits(phoneNumber: string): string | null {
  let parsed: ReturnType<typeof parsePhoneNumber> | undefined
  try {
    parsed = parsePhoneNumber(phoneNumber)
  } catch {
    return null
  }
  if (!parsed?.isValid()) {
    return null
  }
  return parsed.number.replace(LEADING_PLUS_RE, "")
}

/**
 * The E.164 form of a typed phone a customer-information match accepts, with the
 * workspace's target country as the region of a number written without a `+`;
 * null when it is not one (`phoneInvalid`). The one phone rule every Conversions
 * send applies, pure so the browser checks a field with the same function.
 */
export function validCapiPhoneE164(
  phone: string,
  targetCountry: string | null,
): string | null {
  const e164 = hasPhoneNumber(phone, targetCountry, "E.164")
  return e164 !== null && capiPhoneDigits(e164) !== null ? e164 : null
}

/** Whether a typed phone is one a customer-information match accepts. */
export const isValidCapiPhone = (
  phone: string,
  targetCountry: string | null,
): boolean => validCapiPhoneE164(phone, targetCountry) !== null

/** Whether a typed email is one a customer-information match accepts (`emailInvalid` otherwise). */
export const isValidCapiEmail = (email: string): boolean =>
  normalizedCapiEmail(email) !== null
