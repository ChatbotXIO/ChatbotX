import { getCountries } from "libphonenumber-js"
import { z } from "zod"
import { legalDocumentSlugs } from "./documents/types"

const LEGAL_NAME_MAX_LENGTH = 200
const REGISTERED_ADDRESS_MAX_LENGTH = 500
const REGISTRATION_NUMBER_MAX_LENGTH = 100
const CONTACT_EMAIL_MAX_LENGTH = 254

/** The company details an agency fills in; the service, the form and the API all read these lists. */
export const legalPagesDetailFields = [
  "legalName",
  "registeredAddress",
  "countryCode",
  "registrationNumber",
  "contactEmail",
] as const
export type LegalPagesDetailField = (typeof legalPagesDetailFields)[number]
export type LegalPagesDetails = Record<LegalPagesDetailField, string | null>

/** Details a live page cannot do without. */
export const legalPagesRequiredFields = ["contactEmail", "legalName"] as const
export type LegalPagesRequiredField = (typeof legalPagesRequiredFields)[number]

const emailSchema = z.email()

// The same list the country picker offers, so the form and the API accept exactly the same codes.
const COUNTRY_CODES: ReadonlySet<string> = new Set(getCountries())

/** Each detail may be left out (unchanged), blank or `null` (cleared), or a value; one set of limits for the UI and the API. */
export const legalPagesDetailsSchema = z.object({
  legalName: z
    .string()
    .trim()
    .max(LEGAL_NAME_MAX_LENGTH)
    .nullish()
    .describe(
      "Registered company name your clients contract with, up to 200 characters. Blank uses your brand name.",
    ),
  registeredAddress: z
    .string()
    .trim()
    .max(REGISTERED_ADDRESS_MAX_LENGTH)
    .nullish()
    .describe(
      "Registered address, up to 500 characters; separate lines with a line break. Left out of the pages when blank.",
    ),
  countryCode: z
    .string()
    .trim()
    .refine((code) => code === "" || COUNTRY_CODES.has(code.toUpperCase()), {
      message: "Not an ISO 3166-1 alpha-2 country code",
    })
    .nullish()
    .describe(
      'Country where the company is established, as a two-letter ISO 3166-1 code such as `VN`. It sets the governing law and courts in the Terms. Blank reads "our country of establishment".',
    ),
  registrationNumber: z
    .string()
    .trim()
    .max(REGISTRATION_NUMBER_MAX_LENGTH)
    .nullish()
    .describe(
      "Company registration number, up to 100 characters. Optional; left out of the pages when blank.",
    ),
  contactEmail: z
    .string()
    .trim()
    .max(CONTACT_EMAIL_MAX_LENGTH)
    .check((context) => {
      if (
        context.value !== "" &&
        !emailSchema.safeParse(context.value).success
      ) {
        // No message: the builder form words it in the user's language, the API keeps zod's.
        context.issues.push({
          code: "invalid_format",
          format: "email",
          input: context.value,
        })
      }
    })
    .nullish()
    .describe(
      "Email address for legal and data-protection requests. Required to publish.",
    ),
})

export const updateLegalPagesSchema = legalPagesDetailsSchema.extend({
  published: z
    .boolean()
    .optional()
    .describe(
      "`true` serves the four pages on your custom domain; `false` takes them down and removes the sign-up links. Omit to keep it as it is.",
    ),
  linkedOnSignUp: z
    .boolean()
    .optional()
    .describe(
      "`true` makes your sign-in and sign-up pages link to the hosted Terms and Privacy Policy and needs the pages published; `false` goes back to your own links. Omit to keep it as it is.",
    ),
})

export const legalDocumentSlugSchema = z.enum(legalDocumentSlugs)

export const previewLegalPagesSchema = legalPagesDetailsSchema.extend({
  document: legalDocumentSlugSchema.describe(
    "Which page to render: `terms`, `privacy`, `cookie-policy` or `dpa`.",
  ),
})

export type LegalPagesDetailsInput = z.infer<typeof legalPagesDetailsSchema>
export type UpdateLegalPagesInput = z.infer<typeof updateLegalPagesSchema>
export type PreviewLegalPagesInput = z.infer<typeof previewLegalPagesSchema>
