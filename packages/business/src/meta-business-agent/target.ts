import type { MetaBusinessAgentChannel } from "@chatbotx.io/utils/channel"

/**
 * The business portfolio Meta bills the agent to, and the token that may call
 * for it. Budgets belong to the portfolio, not to a number.
 */
export type BudgetOwner = {
  portfolioId: string
  /** `null` when the id came from our own data and Meta was not asked. */
  portfolioName: string | null
  accessToken: string
}

/** The channel entity Meta's agent is configured on, and the token that may call for it. */
type MetaBusinessAgentTargetBase = {
  inboxId: string
  /** Meta's id of the entity: a WhatsApp phone number id, later a Page id. */
  entityId: string
  accessToken: string
  /** Meta's id of the account the entity belongs to (a WhatsApp WABA id): the key for finding the portfolio. */
  accountId: string
  /** The portfolio when the channel's own data names it; `null` means it is looked up (see `resolveBudgetOwner`). */
  budgetOwner: BudgetOwner | null
}

export type WhatsappMetaBusinessAgentTarget = MetaBusinessAgentTargetBase & {
  channel: Extract<MetaBusinessAgentChannel, "whatsapp">
  /** The `IntegrationWhatsapp` row, for the post-rollout routing sync. */
  integrationId: string
}

/** One member per channel in `META_BUSINESS_AGENT_CHANNEL_POLICIES`. */
export type MetaBusinessAgentTarget = WhatsappMetaBusinessAgentTarget

/**
 * Every identity the channel knows for one contact, channel-neutral. Used only
 * to compare a contact with the test-number list.
 */
export type ConsumerIdentities = {
  phoneE164: string | null
  bsuid: string | null
  igUsername: string | null
}
