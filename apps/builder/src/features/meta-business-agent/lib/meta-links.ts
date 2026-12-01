import { BUSINESS_URL } from "@chatbotx.io/integration-whatsapp/constants"

/** Where the business finishes the steps only Meta offers (terms, billing, routing). */
export type MetaLinks = {
  whatsappManager: string
  /** Business Suite home: the routing path is spelled out beside the link. */
  routing: string
  billing: string
}

type MetaLinkSource = { businessId: string; wabaId: string }

export const buildMetaLinks = ({
  businessId,
  wabaId,
}: MetaLinkSource): MetaLinks => {
  const params = new URLSearchParams({
    asset_id: wabaId,
    business_id: businessId,
  })
  return {
    whatsappManager: `${BUSINESS_URL}/latest/whatsapp_manager/phone_numbers?${params}`,
    // Documented: Business Suite -> Settings -> WhatsApp accounts -> account
    // -> Conversation routing. https://developers.facebook.com/documentation/meta-business-agent/conversation-routing/
    routing: `${BUSINESS_URL}/`,
    // Documented as "Billing Hub": https://developers.facebook.com/documentation/meta-business-agent/requirements/
    billing: `${BUSINESS_URL}/latest/billing_hub/`,
  }
}
