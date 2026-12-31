"use server"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  LEGAL_PAGES_DOMAIN_REQUIRED_CODE,
  LEGAL_PAGES_NOT_PUBLISHED_CODE,
  LegalPagesIncompleteException,
  tenantLegalPagesService,
  updateLegalPagesSchema,
} from "@chatbotx.io/business/tenant-legal-pages"
import { getTranslations } from "next-intl/server"
import { returnValidationErrors } from "next-safe-action"
import { platformAdminActionClient } from "@/lib/safe-action"

const rejectWithFieldErrors = async (error: unknown): Promise<never> => {
  const t = await getTranslations("legalPages.settings.errors")
  if (error instanceof LegalPagesIncompleteException) {
    return returnValidationErrors(updateLegalPagesSchema, {
      ...(error.missingFields.includes("contactEmail") && {
        contactEmail: { _errors: [t("contactEmailRequired")] },
      }),
      ...(error.missingFields.includes("legalName") && {
        legalName: { _errors: [t("legalNameRequired")] },
      }),
    })
  }
  switch (error instanceof ChatbotXException ? error.code : null) {
    case LEGAL_PAGES_DOMAIN_REQUIRED_CODE:
      return returnValidationErrors(updateLegalPagesSchema, {
        published: { _errors: [t("domainRequired")] },
      })
    case LEGAL_PAGES_NOT_PUBLISHED_CODE:
      return returnValidationErrors(updateLegalPagesSchema, {
        linkedOnSignUp: { _errors: [t("notPublished")] },
      })
    default:
      throw error
  }
}

/**
 * Saves the details and the publish state; also switches the sign-up links
 * (`linkedOnSignUp` alone leaves the details as they are). The service's
 * refusals come back as translated messages on the field they belong to.
 */
export const updateLegalPagesAction = platformAdminActionClient
  .inputSchema(updateLegalPagesSchema)
  .action(async ({ ctx, parsedInput }) => {
    try {
      return await tenantLegalPagesService.update({
        scope: { kind: "owner", ownerId: ctx.user.id },
        input: parsedInput,
      })
    } catch (error) {
      return await rejectWithFieldErrors(error)
    }
  })
