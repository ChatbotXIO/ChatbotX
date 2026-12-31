import {
  legalDocumentSlugSchema,
  legalPagesDetailFields,
  legalPagesRequiredFields,
  type TenantLegalPagesState,
} from "@chatbotx.io/business/tenant-legal-pages"
import { z } from "zod"

const nullableText = z.string().nullable()

/** What `get` and `update` return; typed against the service result so the two cannot drift. */
export const legalPagesResource = z.object({
  details: z.record(z.enum(legalPagesDetailFields), nullableText),
  published: z
    .boolean()
    .describe("The four pages are switched on for your domain."),
  linkedOnSignUp: z
    .boolean()
    .describe(
      "Your sign-in and sign-up pages link to the hosted Terms and Privacy Policy.",
    ),
  missingFields: z
    .array(z.enum(legalPagesRequiredFields))
    .describe("Details still blank that publishing needs."),
  customDomain: z
    .string()
    .nullable()
    .describe("The active custom domain the pages are served on, if any."),
  urls: z
    .record(legalDocumentSlugSchema, z.string().nullable())
    .describe("Address of each page; null while that page is not live."),
}) satisfies z.ZodType<TenantLegalPagesState>

export const legalPagesPreviewResource = z.object({
  document: legalDocumentSlugSchema,
  markdown: z
    .string()
    .describe("The document as Markdown, with your details filled in."),
})
