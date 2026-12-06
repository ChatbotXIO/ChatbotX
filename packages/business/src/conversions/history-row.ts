import type {
  ConversionSource,
  ConversionStatus,
} from "@chatbotx.io/database/partials"
import type {
  ConversionEventValues,
  ConversionHistoryLinks,
  DestinationLastSent,
} from "@chatbotx.io/database/repositories"
import {
  type AdsConversionCapiStatus,
  type AdsConversionChannel,
  type AdsConversionEventSource,
  type AdsConversionEventType,
  adsConversionCapiStatusValues,
  adsConversionChannelSchema,
  adsConversionEventSourceValues,
  adsConversionEventTypeValues,
  type MetaCapiEventSource,
} from "@chatbotx.io/database/schema"
import type {
  AdsConversionEventModel,
  ConversionEventModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import { isBigintId } from "@chatbotx.io/database/utils"
import { metaCapiChannelSchema } from "@chatbotx.io/utils/meta-capi"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  type AdsEligibleChannel,
  isAdsEligibleChannel,
} from "../ads-conversion/channel-fields"
import { adsConversionEventTypeConfig } from "../ads-conversion/event-type-config"
import { ruleIdOfSourceEventId } from "../ads-conversion/rule-source-event-id"
import { logger } from "../logger"
import { metaEventNamesOf } from "../meta-conversions/event-names"
import { metaDestinationKey } from "./destination-key"
import { metaCapiConversionStatus } from "./failure"

/** Ids of history rows: the origin store's prefix plus the working row id. */
const historyIdPrefix = { metaCapi: "mc_", adsConversion: "ac_" } as const

/** The id the Conversions routes expose for a Meta CAPI event: `mc_<MetaCapiEvent.id>`. */
export const metaCapiEventPublicId = (eventId: string): string =>
  `${historyIdPrefix.metaCapi}${eventId}`

/** `capiError` is free text for a provider failure; history keeps a bounded code. */
const ERROR_CODE_MAX_LENGTH = 200

export const metaCapiConversionSource = {
  flowStep: "flow",
  triggerAction: "trigger",
  manualTest: "manual",
  manual: "manual",
  import: "import",
  offline: "offline",
} as const satisfies Record<MetaCapiEventSource, ConversionSource>

export const adsConversionConversionSource = {
  automatic: "platformAutomatic",
  rule: "autoSend",
  trigger: "trigger",
} as const satisfies Record<AdsConversionEventSource, ConversionSource>

export const adsConversionConversionStatus = {
  pending: "queued",
  sending: "queued",
  sent: "sent",
  failed: "failed",
  skipped_no_scope: "skipped",
  skipped_region: "skipped",
} as const satisfies Record<AdsConversionCapiStatus, ConversionStatus>

/**
 * The platform-neutral event of every Meta name an internal event is stored
 * under: both catalogs, so an in-store `Lead` is the same `lead` as a chat
 * `LeadSubmitted`.
 */
const internalEventByMetaName: ReadonlyMap<string, AdsConversionEventType> =
  new Map(
    adsConversionEventTypeValues.flatMap((eventType) =>
      metaEventNamesOf(eventType).map(
        (metaName) => [metaName, eventType] as const,
      ),
    ),
  )

/** The internal event a Meta event name is stored under (`LeadSubmitted` and `Lead` are both `lead`), or undefined for a custom name. */
export const internalEventOfMetaName = (
  metaName: string,
): AdsConversionEventType | undefined => internalEventByMetaName.get(metaName)

/** The normalized event name of a Meta event name: the internal event when one maps to it, else the Meta name. */
export const conversionEventOfMetaName = (metaName: string): string =>
  internalEventByMetaName.get(metaName) ?? metaName

/** The Meta event names a normalized event is stored under in `MetaCapiEvent` (the inverse of `conversionEventOfMetaName`). */
export const metaEventNamesOfConversionEvent = (event: string): string[] => {
  const internal = adsConversionEventTypeValues.find((value) => value === event)
  return internal ? metaEventNamesOf(internal) : [event]
}

/** The id the Conversions routes expose for an Auto send event: `ac_<AdsConversionEvent.id>`. */
export const adsConversionEventPublicId = (eventId: string): string =>
  `${historyIdPrefix.adsConversion}${eventId}`

/** What an event id of the Conversions routes names: a Meta CAPI row, or a row of another store. */
export type ConversionEventRef =
  | { store: "metaCapi"; id: string }
  | { store: "other" }

/**
 * Decodes an event id: `mc_<id>` and the legacy bigint-string id are Meta CAPI
 * rows (the working row, else its history row); `ac_` / `ga_` ids belong to
 * other stores, which have no retry. Null for a malformed id.
 */
export function parseConversionEventId(raw: string): ConversionEventRef | null {
  if (raw.startsWith(historyIdPrefix.metaCapi)) {
    const id = raw.slice(historyIdPrefix.metaCapi.length)
    return isBigintId(id) ? { store: "metaCapi", id } : null
  }
  if (isBigintId(raw)) {
    return { store: "metaCapi", id: raw }
  }
  const isOtherStore = [historyIdPrefix.adsConversion, "ga_"].some(
    (prefix) => raw.startsWith(prefix) && isBigintId(raw.slice(prefix.length)),
  )
  return isOtherStore ? { store: "other" } : null
}

/**
 * The destination's "last sent" a history row stands for: a production `sent`
 * event (not a test send) of a Meta destination; null for every other row. The
 * one rule behind the live write and the backfill of `capiLastSentAt`.
 */
export function lastSentOfHistoryRow(
  row: Pick<
    ConversionEventValues,
    | "workspaceId"
    | "channel"
    | "status"
    | "isTest"
    | "integrationId"
    | "sentAt"
    | "recordedAt"
  >,
): DestinationLastSent | null {
  const channel = metaCapiChannelSchema.safeParse(row.channel)
  if (
    row.status !== "sent" ||
    row.isTest ||
    !channel.success ||
    !row.integrationId
  ) {
    return null
  }
  return {
    workspaceId: row.workspaceId,
    channel: channel.data,
    integrationId: row.integrationId,
    sentAt: row.sentAt ?? row.recordedAt,
  }
}

/** Skipped statuses keep the raw status as their reason; others have none. */
const statusReasonOf = (
  status: ConversionStatus,
  rawStatus: string,
): string | null => (status === "skipped" ? rawStatus : null)

export function toMetaCapiHistoryRow(
  event: MetaCapiEventModel,
  links: ConversionHistoryLinks,
  recordedAt: Date,
  /** The send carried a Events Manager test code, so Meta did not count it as a conversion. */
  options: { carriedTestCode?: boolean } = {},
): ConversionEventValues {
  const status = metaCapiConversionStatus[event.capiStatus]

  return {
    id: `${historyIdPrefix.metaCapi}${event.id}`,
    occurredAt: event.occurredAt,
    workspaceId: event.workspaceId,
    originStore: "metaCapi",
    originId: event.id,
    platform: "meta",
    destinationKey: metaDestinationKey({
      channel: event.channel,
      inboxId: links.inboxId,
      integrationId: event.integrationId,
    }),
    channel: event.channel,
    event: conversionEventOfMetaName(event.eventName),
    providerEventName: event.eventName,
    source: metaCapiConversionSource[event.source],
    rawSource: event.source,
    status,
    statusReason: statusReasonOf(status, event.capiStatus),
    value: event.value,
    currency: event.currency,
    // A chat event's contact is its contact inbox's; an in-store event for an
    // existing contact carries the link itself.
    contactId: links.contactId ?? event.contactId,
    contactInboxId: event.contactInboxId,
    matchedAs: event.contactInboxId ? "chat" : "inStore",
    orderId: event.storeOrderId,
    externalOrderId: event.orderId,
    importId: event.importId,
    importRow: event.importRow,
    createdById: event.createdById,
    products: event.contents,
    resendOfId: event.resendOfEventId
      ? `${historyIdPrefix.metaCapi}${event.resendOfEventId}`
      : null,
    isTest: event.source === "manualTest" || options.carriedTestCode === true,
    attempts: event.attempt,
    recordedAt,
    sentAt: event.capiSentAt,
    errorCode: event.capiError?.slice(0, ERROR_CODE_MAX_LENGTH) ?? null,
    integrationId: event.integrationId,
    originCreatedAt: event.createdAt,
  }
}

/** The destination an Auto send event belongs to: its channel and that channel's integration. */
export function adsConversionDestination(event: AdsConversionEventModel): {
  channel: AdsEligibleChannel
  integrationId: string
} {
  const { channel } = event
  if (!isAdsEligibleChannel(channel)) {
    // The table CHECK allows only whatsapp / messenger / instagram rows.
    throw new Error(`Ads conversion event ${event.id} has channel ${channel}`)
  }
  const integrationId = event[ADS_INTEGRATION_FK_BY_CHANNEL[channel]]
  if (!integrationId) {
    throw new Error(`Ads conversion event ${event.id} has no integration`)
  }

  return { channel, integrationId }
}

export function toAdsConversionHistoryRow(
  event: AdsConversionEventModel,
  links: ConversionHistoryLinks,
  recordedAt: Date,
): ConversionEventValues {
  const { channel, integrationId } = adsConversionDestination(event)
  const status = adsConversionConversionStatus[event.capiStatus]

  return {
    id: `${historyIdPrefix.adsConversion}${event.id}`,
    occurredAt: event.occurredAt,
    workspaceId: event.workspaceId,
    originStore: "adsConversion",
    originId: event.id,
    platform: "meta",
    destinationKey: metaDestinationKey({
      channel,
      inboxId: links.inboxId,
      integrationId,
    }),
    channel,
    event: event.eventType,
    providerEventName:
      adsConversionEventTypeConfig[event.eventType].metaEventName,
    source: adsConversionConversionSource[event.source],
    rawSource: event.source,
    status,
    statusReason: statusReasonOf(status, event.capiStatus),
    value: event.value,
    currency: event.currency,
    contactId: links.contactId,
    contactInboxId: event.contactInboxId,
    matchedAs: event.contactInboxId ? "chat" : null,
    orderId: event.storeOrderId,
    externalOrderId: event.orderId,
    attempts: 0,
    adId: event.adId,
    referralId: event.referralEventId,
    ruleId: ruleIdOfSourceEventId(event.source, event.sourceEventId),
    recordedAt,
    sentAt: event.capiSentAt,
    errorCode: event.capiError?.slice(0, ERROR_CODE_MAX_LENGTH) ?? null,
    products: event.contents,
    integrationId,
    wabaId: event.wabaId,
    sourceEventId: event.sourceEventId,
    originCreatedAt: event.createdAt,
  }
}

/**
 * The Auto send event a history row stands for, in the shape of the working row,
 * for the detail read after the working row is pruned. The click id is not kept
 * in history, so it is `null`; `updatedAt` is the time of the terminal write.
 * Null for a row whose raw values are not an Auto send event, or that lacks its
 * `sourceEventId`.
 */
export function adsConversionEventFromHistory(
  row: ConversionEventModel,
): AdsConversionEventModel | null {
  const eventType = adsConversionEventTypeValues.find(
    (type) => type === row.event,
  )
  const source = adsConversionEventSourceValues.find(
    (value) => value === row.rawSource,
  )
  const rawStatus = row.status === "skipped" ? row.statusReason : row.status
  const capiStatus = adsConversionCapiStatusValues.find(
    (status) => status === rawStatus,
  )
  const channel = adsConversionChannelSchema.safeParse(row.channel)
  if (!(eventType && source && capiStatus && channel.success)) {
    return null
  }
  if (row.sourceEventId === null) {
    // Every history row carries its key; one without is a mapping failure, not a
    // value to make up (the caller answers 404).
    logger.warn(
      { id: row.id, workspaceId: row.workspaceId },
      "conversion history row has no sourceEventId",
    )
    return null
  }
  const integrationIdOf = (forChannel: AdsConversionChannel) =>
    row.channel === forChannel ? row.integrationId : null

  return {
    id: row.originId,
    createdAt: row.originCreatedAt ?? row.occurredAt,
    updatedAt: row.recordedAt,
    workspaceId: row.workspaceId,
    channel: channel.data,
    integrationWhatsappId: integrationIdOf("whatsapp"),
    integrationMessengerId: integrationIdOf("messenger"),
    integrationInstagramId: integrationIdOf("instagram"),
    wabaId: row.wabaId,
    source,
    eventType,
    ctwaClid: null,
    adId: row.adId,
    contactInboxId: row.contactInboxId,
    referralEventId: row.referralId,
    currency: row.currency,
    value: row.value,
    orderId: row.externalOrderId,
    storeOrderId: row.orderId,
    contents: row.products,
    occurredAt: row.occurredAt,
    sourceEventId: row.sourceEventId,
    capiStatus,
    capiSentAt: row.sentAt,
    capiError: row.errorCode,
    claimToken: null,
    claimedAt: null,
    sendStartedAt: null,
  }
}
