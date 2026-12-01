import type { MetaBusinessAgentChannel } from "@chatbotx.io/utils/channel"

/** The channel entity Meta's agent is configured on, and the token that may call for it. */
type MetaBusinessAgentTargetBase = {
  inboxId: string
  /** Meta's id of the entity: a WhatsApp phone number id, later a Page id. */
  entityId: string
  accessToken: string
}

export type WhatsappMetaBusinessAgentTarget = MetaBusinessAgentTargetBase & {
  channel: Extract<MetaBusinessAgentChannel, "whatsapp">
  /** The `IntegrationWhatsapp` row, for the post-rollout routing sync. */
  integrationId: string
}

/** One member per channel in `META_BUSINESS_AGENT_CHANNEL_POLICIES`. */
export type MetaBusinessAgentTarget = WhatsappMetaBusinessAgentTarget
