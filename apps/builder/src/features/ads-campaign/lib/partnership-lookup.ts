import { isInstagramPostUrl } from "../schema/partnership"

/** What the seller pasted, in the form `ads.listPartnershipContent` takes. */
export type PartnershipLookup =
  | { permalinks: string[]; adCodes?: undefined }
  | { adCodes: string[]; permalinks?: undefined }

const HAS_SPACE = /\s/
const TRAILING_SLASH = /\/?$/
const LOOKS_LIKE_LINK = /^(?:https?:\/\/)?(?:www\.)?instagram\.com\//i

/**
 * An Instagram post link or a partnership ad code, as typed or pasted. A link
 * is cut to its canonical `https://www.instagram.com/<path>/` (the share
 * query, `?igsh=...`, is not part of the post's address); anything else without
 * spaces is a code. Null when it is neither.
 */
export function parsePartnershipLookup(text: string): PartnershipLookup | null {
  const value = text.trim()
  if (!value || HAS_SPACE.test(value)) {
    return null
  }
  if (!LOOKS_LIKE_LINK.test(value)) {
    return value.includes("/") ? null : { adCodes: [value] }
  }
  try {
    const url = new URL(value.startsWith("http") ? value : `https://${value}`)
    const permalink = `https://www.instagram.com${url.pathname.replace(TRAILING_SLASH, "/")}`
    return isInstagramPostUrl(permalink) ? { permalinks: [permalink] } : null
  } catch {
    return null
  }
}
