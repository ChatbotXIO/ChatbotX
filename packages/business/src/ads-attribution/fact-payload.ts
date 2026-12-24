import { isExternalStoreSource } from "@chatbotx.io/database/partials"
import type { WinningAdTouch } from "@chatbotx.io/database/repositories"
import {
  type AttributionFactPayload,
  NO_ORDER_COLUMNS,
} from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import type {
  AdvertisingAttributionFactModel,
  ContactInboxModel,
  OrderModel,
} from "@chatbotx.io/database/types"

type FactIdentity = Pick<
  AttributionFactPayload,
  "workspaceId" | "outcomeType" | "outcomeKey" | "outcomeOccurredAt"
>

const GOOGLE_AD_KEY_SEPARATOR = "~"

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
  return touch.adGroupId
    ? `${touch.adGroupId}${GOOGLE_AD_KEY_SEPARATOR}${touch.adId}`
    : null
}

/** The ad group and ad of a Google `adKey` (`adKeyOf`); null for a key of another shape. */
export function googleAdKeyParts(
  adKey: string,
): { adGroupId: string; adId: string } | null {
  const [adGroupId, adId, ...rest] = adKey.split(GOOGLE_AD_KEY_SEPARATOR)
  return adGroupId && adId && rest.length === 0 ? { adGroupId, adId } : null
}

/** The columns that say which touch a fact is credited to. */
const touchColumns = (
  touch: WinningAdTouch | null,
): Pick<
  AttributionFactPayload,
  "state" | "network" | "adKey" | "campaignId" | "referralEventId" | "touchAt"
> => ({
  state: touch ? "attributed" : "organic",
  network: touch?.provider ?? null,
  adKey: touch ? adKeyOf(touch) : null,
  campaignId: touch?.campaignId ?? null,
  referralEventId: touch?.id ?? null,
  touchAt: touch?.occurredAt ?? null,
})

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
    ...touchColumns(touch),
    ...NO_ORDER_COLUMNS,
  }
}

/**
 * The fact of an order, credited to the winning touch (any inbox of the
 * contact) or to no ad. Credited to the touch's inbox and channel, else to the
 * order's own. The accepted time is kept only when a local transition stamped
 * it: a store sync stamps its own time, which says nothing about acceptance.
 */
export const buildOrderFactPayload = (input: {
  order: Pick<
    OrderModel,
    | "id"
    | "workspaceId"
    | "contactInboxId"
    | "inboxId"
    | "channel"
    | "source"
    | "status"
    | "paymentStatus"
    | "acceptedAt"
    | "total"
    | "currency"
    | "createdAt"
  >
  contactId: string
  touch: WinningAdTouch | null
  /** The inbox of the winning touch. */
  touchInboxId: string | null
}): AttributionFactPayload => {
  const { order, touch } = input
  const hasAcceptanceEvidence =
    order.acceptedAt !== null && !isExternalStoreSource(order.source)
  return {
    workspaceId: order.workspaceId,
    outcomeType: "orderCreated",
    outcomeKey: order.id,
    outcomeOccurredAt: order.createdAt,
    contactId: input.contactId,
    contactInboxId: order.contactInboxId,
    inboxId: touch ? input.touchInboxId : order.inboxId,
    channel: touch?.channel ?? order.channel,
    ...touchColumns(touch),
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    orderAcceptedAt: hasAcceptanceEvidence ? order.acceptedAt : null,
    orderAcceptedAtSource: hasAcceptanceEvidence ? "orderEvent" : null,
    value: String(order.total),
    currency: order.currency,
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
  orderStatus: stored.orderStatus,
  paymentStatus: stored.paymentStatus,
  orderAcceptedAt: stored.orderAcceptedAt,
  orderAcceptedAtSource: stored.orderAcceptedAtSource,
  value: stored.value,
  currency: stored.currency,
})
