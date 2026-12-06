import {
  type MetaCapiActionSource,
  metaCapiActionSourcePolicy,
} from "@chatbotx.io/utils/meta-capi"
import type { MetaConversionsChannel } from "./schema"

type ChannelIdentityRules = {
  /** Meta only accepts the event when the contact carries a click-to-ad id. */
  requiresCtwaClid: boolean
  /** Meta caps CAPI at one event per ad, so one event per contact per UTC day. */
  dedupsPerUtcDay: boolean
  /**
   * The shape Meta requires of the person's messaging id, or null when the id
   * is not the contact's chat source id (WhatsApp sends the ad click id, which
   * the click-id requirement already guards).
   */
  messagingIdPattern: RegExp | null
}

/** Page-scoped and Instagram-scoped user ids are numeric; Meta answers a send with any other id by a 400. */
const NUMERIC_ID = /^\d+$/

/**
 * Per-channel rules for events sent with the messaging identity. WhatsApp
 * business-messaging events are keyed to the click-to-WhatsApp ad
 * (`ctwa_clid`); Messenger and Instagram have no such constraint. Every
 * channel-specific branch on the CAPI send/dedup path reads this map instead
 * of comparing channel literals.
 */
const channelIdentityRules = {
  messenger: {
    requiresCtwaClid: false,
    dedupsPerUtcDay: false,
    messagingIdPattern: NUMERIC_ID,
  },
  instagram: {
    requiresCtwaClid: false,
    dedupsPerUtcDay: false,
    messagingIdPattern: NUMERIC_ID,
  },
  whatsapp: {
    requiresCtwaClid: true,
    dedupsPerUtcDay: true,
    messagingIdPattern: null,
  },
} as const satisfies Record<MetaConversionsChannel, ChannelIdentityRules>

const usesMessagingIdentity = (actionSource: MetaCapiActionSource): boolean =>
  metaCapiActionSourcePolicy[actionSource].usesMessagingIdentity

/** The Meta resource a channel's CAPI dataset is created under. */
export type CapiDatasetResourceType = "page" | "igUser" | "waba"

const capiDatasetResourceTypeByChannel = {
  messenger: "page",
  instagram: "igUser",
  whatsapp: "waba",
} as const satisfies Record<MetaConversionsChannel, CapiDatasetResourceType>

/** The Meta resource a channel's dataset hangs off — page, IG user, or WABA. */
export const capiDatasetResourceType = (
  channel: MetaConversionsChannel,
): CapiDatasetResourceType => capiDatasetResourceTypeByChannel[channel]

/**
 * A user-intent CAPI disconnect blocks every send (live and test). Property
 * guard, not a channel switch: `capiDisconnectedAt` exists on every
 * connect-capable channel, and this stays correct if a channel ever lacks it.
 */
export const isCapiDisconnected = (integration: {
  capiDisconnectedAt?: Date | null
}): boolean => Boolean(integration.capiDisconnectedAt)

/** Whether an event on this channel/action source needs a `ctwa_clid` to be sendable. */
export const capiEventRequiresCtwaClid = (
  channel: MetaConversionsChannel,
  actionSource: MetaCapiActionSource,
): boolean =>
  channelIdentityRules[channel].requiresCtwaClid &&
  usesMessagingIdentity(actionSource)

/** Whether an event on this channel/action source dedups per contact per UTC day. */
export const capiEventDedupsPerUtcDay = (
  channel: MetaConversionsChannel,
  actionSource: MetaCapiActionSource,
): boolean =>
  channelIdentityRules[channel].dedupsPerUtcDay &&
  usesMessagingIdentity(actionSource)

/**
 * Whether a messaging id can address a Meta event on this channel. A contact
 * created by an Inbound Webhook (or any import) has a source id that is not a
 * page-scoped / IG-scoped user id, so Meta would reject the event. The one rule
 * the test send, and the test customer picker, share.
 */
export const isMessagingIdUsable = (
  channel: MetaConversionsChannel,
  messagingId: string,
): boolean => {
  const { messagingIdPattern } = channelIdentityRules[channel]
  return messagingIdPattern === null || messagingIdPattern.test(messagingId)
}
