import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  LEGAL_PAGES_NOT_AVAILABLE_CODE,
  type TenantLegalPagesState,
  tenantLegalPagesService,
} from "@chatbotx.io/business/tenant-legal-pages"

/**
 * The state for the Branding page, or null when this account may not use
 * legal pages (self-host, no branding licence, not an agency): the page then
 * leaves the card out. Any other failure still surfaces.
 */
export const loadLegalPagesState = async (
  ownerId: string,
): Promise<TenantLegalPagesState | null> => {
  try {
    return await tenantLegalPagesService.get({
      scope: { kind: "owner", ownerId },
    })
  } catch (error) {
    if (
      error instanceof ChatbotXException &&
      error.code === LEGAL_PAGES_NOT_AVAILABLE_CODE
    ) {
      return null
    }
    throw error
  }
}
