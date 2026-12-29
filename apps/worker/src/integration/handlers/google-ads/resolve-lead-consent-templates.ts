import { contactInboxService } from "@chatbotx.io/business"
import type { LeadConsentTemplateResolver } from "@chatbotx.io/business/ads-lead-signal/consent"
import { resolveContactVariablesDeep } from "@chatbotx.io/variables"

/**
 * Resolves the workspace's consent `{{variables}}` against the lead's contact, in one variable
 * load, when a lead conversion is handed over. A lead has no conversation of its own, so the
 * contact's most recent one supplies the variables; a contact with none cannot be read, and the
 * hand-off is refused rather than uploaded without the consent the workspace configured.
 */
export const resolveLeadConsentTemplates: LeadConsentTemplateResolver = async ({
  workspaceId,
  contactId,
  templates,
}) => {
  const contactInbox = await contactInboxService.findRecentByContactIdFresh({
    workspaceId,
    contactId,
  })
  if (!contactInbox) {
    return null
  }
  return await resolveContactVariablesDeep(contactId, templates, {
    contactInbox: contactInbox.id,
  })
}
