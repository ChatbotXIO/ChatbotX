import type { LegalPagesDetails } from "../schema"
import type { LegalDocumentSlug } from "./types"

const PREVIEW_LEGAL_NAME = "[Your legal entity]"
const PREVIEW_CONTACT_EMAIL = "[Your privacy contact email]"
const PREVIEW_APP_URL = "[Your domain]"
const NO_COUNTRY_TEXT = "our country of establishment"

const regionNames = new Intl.DisplayNames(["en"], { type: "region" })
const LINE_BREAK = /\r\n|\r|\n/

/** Everything a builder reads about the agency, with every blank already resolved. */
export type LegalParty = {
  brand: string
  legal: string
  /** The legal name, followed by the brand when they differ. */
  named: string
  /** Address on one line; null when blank. */
  address: string | null
  registrationNumber: string | null
  email: string
  /** English country name, or "our country of establishment" when blank. */
  country: string
  /** Origin of the agency's app, e.g. `https://app.example.com`. */
  appUrl: string
}

/**
 * The one place blanks are resolved, for live pages and previews alike. A
 * preview fills the values a live page cannot be without with bracket
 * placeholders; a live page always has them (publishing requires them).
 * `details` are already trimmed and the country code already validated.
 */
export const buildLegalParty = (input: {
  details: LegalPagesDetails
  brandName: string | null
  appUrl: string | null
  preview: boolean
}): LegalParty => {
  const { details, preview } = input
  const placeholder = (text: string) => (preview ? text : "")
  const brandName = input.brandName?.trim() || null
  const legal =
    details.legalName ?? brandName ?? placeholder(PREVIEW_LEGAL_NAME)
  const brand = brandName ?? legal
  const addressLines = (details.registeredAddress ?? "")
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter(Boolean)
  return {
    address: addressLines.length > 0 ? addressLines.join(", ") : null,
    appUrl: input.appUrl ?? placeholder(PREVIEW_APP_URL),
    brand,
    country:
      (details.countryCode && regionNames.of(details.countryCode)) ||
      NO_COUNTRY_TEXT,
    email: details.contactEmail ?? placeholder(PREVIEW_CONTACT_EMAIL),
    legal,
    named: brand === legal ? legal : `${legal}, operating ${brand}`,
    registrationNumber: details.registrationNumber,
  }
}

/** " (url)" after a mention of one of the hosted pages. */
export const hostedLink = (
  party: LegalParty,
  slug: LegalDocumentSlug,
): string => ` (${party.appUrl}/legal/${slug})`

/**
 * The contact block of a document, in the order of the source texts: name, address,
 * registration number and e-mail. Blank optional values are left out.
 */
export const contactDetails = (
  party: LegalParty,
  emailLabel = "Email",
): string[] => [
  party.legal,
  ...(party.address ? [party.address] : []),
  ...(party.registrationNumber
    ? [`Registration number: ${party.registrationNumber}`]
    : []),
  `${emailLabel}: ${party.email}`,
]
