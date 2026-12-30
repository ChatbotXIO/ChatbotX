import {
  LEGAL_PAGES_DOMAIN_REQUIRED_CODE,
  LEGAL_PAGES_INCOMPLETE_CODE,
  LEGAL_PAGES_NOT_AVAILABLE_CODE,
  LEGAL_PAGES_NOT_PUBLISHED_CODE,
  legalPagesRequiredFields,
  previewLegalPagesSchema,
  tenantLegalPagesService,
  updateLegalPagesSchema,
} from "@chatbotx.io/business/tenant-legal-pages"
import { toMarkdown } from "@chatbotx.io/business/tenant-legal-pages/documents"
import type { ErrorMap } from "@orpc/server"
import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import { possibleErrorsOnMutatingResource } from "@/lib/orpc/orpc-error-helper"
import { accountTokenAPIForScope } from "@/orpc"
import {
  LEGAL_PAGES_PREVIEW_TOKEN_PATH,
  LEGAL_PAGES_TOKEN_PATH,
} from "../lib/api-paths"
import { legalPagesPreviewResource, legalPagesResource } from "../schema"

const accountAPI = accountTokenAPIForScope("legal_pages")
const tags = ["White-label Legal Pages"]

const NO_STORE = "no-store"

const notAvailable = {
  [LEGAL_PAGES_NOT_AVAILABLE_CODE]: {
    message: "Legal pages are not available for this account",
    status: 403,
  },
} satisfies ErrorMap

const updateErrors = {
  ...notAvailable,
  ...possibleErrorsOnMutatingResource,
  [LEGAL_PAGES_DOMAIN_REQUIRED_CODE]: {
    message: "Publishing legal pages needs an active custom domain",
    status: 409,
  },
  [LEGAL_PAGES_NOT_PUBLISHED_CODE]: {
    message:
      "The legal pages must be published before they can be linked on the sign-up page",
    status: 409,
  },
  [LEGAL_PAGES_INCOMPLETE_CODE]: {
    message: "Fill in the missing details before publishing the legal pages",
    status: 422,
    data: z.object({
      missingFields: z
        .string()
        .describe(
          `Comma-separated names of the details still blank, from ${legalPagesRequiredFields.map((field) => `\`${field}\``).join(" and ")}.`,
        ),
    }),
  },
} satisfies ErrorMap

/** Account token (`legal_pages` scope) operations on the token owner's tenant; every rule lives in `tenantLegalPagesService`. */
export const whiteLabelLegalPagesPublicRouter = {
  get: accountAPI
    .route({
      method: "GET",
      path: LEGAL_PAGES_TOKEN_PATH,
      summary: "Get legal pages",
      description:
        "Returns the company details used in your Terms of Service, Privacy Policy, Cookie Policy and Data Processing Agreement, whether the pages are published, which required details are still blank (`missingFields`), your custom domain, the address of each page (null until it is live) and whether the sign-up page links to them. Needs an account token with the `legal_pages` scope, a white-label account and the custom branding feature.",
      tags,
    })
    .output(legalPagesResource)
    .errors(notAvailable)
    .handler(async ({ context }) => {
      context.resHeaders?.set("Cache-Control", NO_STORE)
      return await tenantLegalPagesService.get({
        scope: { kind: "owner", ownerId: context.user.id },
      })
    }),
  update: accountAPI
    .route({
      method: "PATCH",
      path: LEGAL_PAGES_TOKEN_PATH,
      summary: "Update legal pages",
      description:
        "Saves the company details and, when you ask, publishes the four pages on your custom domain or takes them down. Send only what changes: a field you leave out keeps its value, and for a company detail `null` or an empty string clears it. `published` and `linkedOnSignUp` take `true` or `false` only. `published: true` needs an active custom domain (409), a contact email and a legal name or brand name (422 with `missingFields`); `published: false` always works and also removes the sign-up links. `linkedOnSignUp: true` makes your sign-in and sign-up pages link to the hosted Terms and Privacy Policy and needs the pages published (409). Saved details change published pages at once. These are templates, not legal advice: you are the party named in them, so review them with your own legal counsel before you publish. Returns the same as `whiteLabelLegalPages.get`.",
      tags,
    })
    .input(updateLegalPagesSchema)
    .output(legalPagesResource)
    .errors(updateErrors)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", NO_STORE)
      return await tenantLegalPagesService.update({
        scope: { kind: "owner", ownerId: context.user.id },
        input,
      })
    }),
  preview: accountAPI
    .route({
      method: "POST",
      path: LEGAL_PAGES_PREVIEW_TOKEN_PATH,
      // A read with its details in a body: no confirmation, and not a default MCP tool.
      spec: mcpSpec({ hitlPolicy: "none", readOnlyHint: true }),
      summary: "Preview legal page",
      description:
        "Returns one document as Markdown, filled with your saved details plus any values you send here, without saving them. `document` is `terms`, `privacy`, `cookie-policy` or `dpa`. A blank legal name (when you have no brand name) or contact email shows as a bracketed placeholder such as `[Your legal entity]`, and the page address shows as `[Your domain]` until you have a custom domain. Blank optional details are left out. Works before you publish. These are templates, not legal advice: you are the party named in them, so review the text with your own legal counsel.",
      tags,
    })
    .input(previewLegalPagesSchema)
    .output(legalPagesPreviewResource)
    .errors(notAvailable)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", NO_STORE)
      const document = await tenantLegalPagesService.preview({
        scope: { kind: "owner", ownerId: context.user.id },
        input,
      })
      return { document: input.document, markdown: toMarkdown(document) }
    }),
}
