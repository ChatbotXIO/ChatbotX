import type { ContactInfoCaptureInfoType } from "@chatbotx.io/flow-config"
import { CONVERSATION_QUIET_MS } from "./constants"
import { isAdsAttributionEnabled } from "./keys"

/** What a contact's message tells the attribution worker, decided without a query. */
export type AdsAttributionHints = {
  /** The contact had been quiet for at least 7 days (or never wrote): it may start a conversation. */
  mayStartConversation?: true
  /** The text holds a phone number. */
  hasPhone?: true
}

/**
 * Whether a contact's message is worth a job: a possible conversation start or a
 * phone number. Pure, never throws and reads nothing, so every message can ask. `lastIncomingMessageAt`
 * must be the contact inbox's value from BEFORE this message was recorded. Only
 * contact-authored messages (not comments, not our own sends) belong here. Two
 * messages that both look like starts are settled by the job, not here.
 */
export const adsAttributionHints = (input: {
  lastIncomingMessageAt: Date | null
  messageCreatedAt: Date
  /** The contact-info kinds already found in the message text. */
  infoTypes: readonly ContactInfoCaptureInfoType[] | undefined
}): AdsAttributionHints => {
  if (!isAdsAttributionEnabled()) {
    return {}
  }
  const { lastIncomingMessageAt, messageCreatedAt } = input
  const mayStartConversation =
    lastIncomingMessageAt === null ||
    lastIncomingMessageAt.getTime() <=
      messageCreatedAt.getTime() - CONVERSATION_QUIET_MS
  const hasPhone = input.infoTypes?.includes("phone") === true
  return {
    ...(mayStartConversation ? { mayStartConversation: true } : {}),
    ...(hasPhone ? { hasPhone: true } : {}),
  }
}
