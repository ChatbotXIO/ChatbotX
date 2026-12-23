import type { WinningAdTouch } from "@chatbotx.io/database/repositories"
import type { AttributionFactPayload } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import type {
  AdvertisingAttributionFactModel,
  ContactInboxModel,
} from "@chatbotx.io/database/types"

type FactIdentity = Pick<
  AttributionFactPayload,
  "workspaceId" | "outcomeType" | "outcomeKey" | "outcomeOccurredAt"
>

/**
 * The ad key of a touch. Google's ad is only unique inside its ad group, so a
 * Google touch without a group names no ad.
 */
export const adKeyOf = (touch: WinningAdTouch): string | null => {
  if (!touch.adId) {
    return null
  }
  if (touch.provider !== "google") {
    return touch.adId
  }
  return touch.adGroupId ? `${touch.adGroupId}~${touch.adId}` : null
}

/** A fact credited to the winning touch, or to no ad when there is none. */
export const buildFactPayload = (input: {
  identity: FactIdentity
  contactInbox: Pick<
    ContactInboxModel,
    "contactId" | "id" | "inboxId" | "channel"
  >
  touch: WinningAdTouch | null
}): AttributionFactPayload => {
  const { identity, contactInbox, touch } = input
  return {
    ...identity,
    contactId: contactInbox.contactId,
    contactInboxId: contactInbox.id,
    inboxId: contactInbox.inboxId,
    channel: touch?.channel ?? contactInbox.channel,
    state: touch ? "attributed" : "organic",
    network: touch?.provider ?? null,
    adKey: touch ? adKeyOf(touch) : null,
    campaignId: touch?.campaignId ?? null,
    referralEventId: touch?.id ?? null,
    touchAt: touch?.occurredAt ?? null,
  }
}

/** The stored fact, no longer counted. */
export const retractedPayload = (
  stored: AdvertisingAttributionFactModel,
): AttributionFactPayload => ({
  workspaceId: stored.workspaceId,
  outcomeType: stored.outcomeType,
  outcomeKey: stored.outcomeKey,
  outcomeOccurredAt: stored.outcomeOccurredAt,
  contactId: stored.contactId,
  contactInboxId: stored.contactInboxId,
  inboxId: stored.inboxId,
  channel: stored.channel,
  state: "retracted",
  network: stored.network,
  adKey: stored.adKey,
  campaignId: stored.campaignId,
  referralEventId: stored.referralEventId,
  touchAt: stored.touchAt,
})
