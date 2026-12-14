import { conversionEventRepository } from "@chatbotx.io/database/repositories"
import { adsConversionEventTypeValues } from "@chatbotx.io/database/schema"
import { metaCapiChannelSchema } from "@chatbotx.io/utils/meta-capi"
import { logger } from "../logger"
import {
  destinationKindByChannel,
  destinationRefKey,
  inboxOfDestinationKey,
  parseTiktokDestinationKey,
} from "./destination-key"
import { toConversionFailure } from "./failure"
import { loadGoogleDestination } from "./google-destination"
import type {
  ConversionDestinationKind,
  ConversionEventItem,
  ConversionEventRecord,
} from "./schema"

const API_SOURCE_LABEL = "API"

const destinationKindOf = (
  record: ConversionEventRecord,
): ConversionDestinationKind => {
  if (record.platform === "google") {
    return "googleAdsAccount"
  }
  if (record.platform === "tiktok") {
    return "tiktokPixel"
  }
  return destinationKindByChannel[metaCapiChannelSchema.parse(record.channel)]
}

/** The normalized event: an internal event, `googleConversion` for Google Ads, else a free-named `custom` one. */
const eventOf = (
  record: ConversionEventRecord,
): ConversionEventItem["event"] => {
  if (record.platform === "google") {
    return "googleConversion"
  }
  if (record.platform === "tiktok") {
    return "tiktokEvent"
  }
  return isInternalEvent(record.event) ? record.event : "custom"
}

const isInternalEvent = (
  event: string,
): event is (typeof adsConversionEventTypeValues)[number] =>
  (adsConversionEventTypeValues as readonly string[]).includes(event)

const uniqueDefined = (values: (string | null)[]): string[] => [
  ...new Set(values.filter((value) => value !== null)),
]

/**
 * Turns the ids of a page of events into what they name: the destination, the
 * customer and the origin of each event. A constant number of keyed reads
 * whatever the page holds (one per kind of name, each scoped to the workspace);
 * a name whose row is gone is null, never an error.
 */
export async function toConversionEventItems(
  workspaceId: string,
  records: ConversionEventRecord[],
): Promise<ConversionEventItem[]> {
  if (records.length === 0) {
    return []
  }
  const inboxes = records.flatMap((record) => {
    const inbox = inboxOfDestinationKey(record.destinationKey)
    return inbox ? [inbox] : []
  })
  const hasGoogle = records.some((record) => record.platform === "google")
  const [labels, google] = await Promise.all([
    conversionEventRepository.resolveLabels({
      workspaceId,
      inboxes,
      contactIds: uniqueDefined(records.map(({ contactId }) => contactId)),
      contactInboxIds: uniqueDefined(
        records.map(({ contactId, contactInboxId }) =>
          contactId ? null : contactInboxId,
        ),
      ),
      ruleIds: uniqueDefined(records.map(({ ruleId }) => ruleId)),
      flowIds: uniqueDefined(records.map(({ flowId }) => flowId)),
      importIds: uniqueDefined(records.map(({ importId }) => importId)),
      userIds: uniqueDefined(records.map(({ createdById }) => createdById)),
    }),
    hasGoogle
      ? loadGoogleDestination(workspaceId).catch((err: unknown) => {
          logger.warn({ err }, "Google Ads destination name unavailable")
          return null
        })
      : null,
  ])

  return records.map((record) => ({
    id: record.id,
    platform: record.platform,
    destination: {
      key: record.destinationKey,
      kind: destinationKindOf(record),
      name: destinationNameOf(record, labels, google),
    },
    channel: record.channel,
    event: eventOf(record),
    eventName: record.providerEventName,
    source: record.source,
    sourceLabel: sourceLabelOf(record, labels),
    rule: ruleOf(record, labels),
    rawSource: record.rawSource,
    status: record.status,
    failure: toConversionFailure(record),
    value: record.value,
    currency: record.currency,
    customer: customerOf(record, labels),
    orderId: record.orderId,
    externalOrderId: record.externalOrderId,
    importId: record.importId,
    ruleId: record.ruleId,
    flowId: record.flowId,
    createdById: record.createdById,
    resendOfId: record.resendOfId,
    isTest: record.isTest,
    attempts: record.attempts,
    adId: record.adId,
    occurredAt: record.occurredAt,
    receivedAt: record.receivedAt,
    sentAt: record.sentAt,
  }))
}

/** The destination's name: Google's account name, the TikTok pixel code, or the Meta Page / number of the inbox in the key. */
function destinationNameOf(
  record: ConversionEventRecord,
  labels: Labels,
  google: { destinationKey: string; name: string } | null,
): string | null {
  if (record.platform === "google") {
    return google?.destinationKey === record.destinationKey ? google.name : null
  }
  if (record.platform === "tiktok") {
    // The pixel code itself: TikTok has no name for it we keep.
    return parseTiktokDestinationKey(record.destinationKey)
  }
  const inbox = inboxOfDestinationKey(record.destinationKey)
  return inbox
    ? (labels.destinations[destinationRefKey(inbox.channel, inbox.inboxId)] ??
        null)
    : null
}

type Labels = Awaited<
  ReturnType<typeof conversionEventRepository.resolveLabels>
>

/**
 * Who or what produced the event: the import file, the flow, the member, or
 * `API` for a manual or in-store send made without a member. An Auto send
 * event has no label: its rule is returned as data (`rule`).
 */
function sourceLabelOf(
  record: ConversionEventRecord,
  labels: Labels,
): string | null {
  if (record.importId) {
    return labels.imports[record.importId] ?? null
  }
  if (record.flowId) {
    return labels.flows[record.flowId] ?? null
  }
  if (record.createdById) {
    return labels.users[record.createdById] ?? null
  }
  return record.source === "manual" || record.source === "offline"
    ? API_SOURCE_LABEL
    : null
}

/** The customer's contact and name: the contact the event names, else the contact of its contact inbox. */
function customerOf(
  record: ConversionEventRecord,
  labels: Labels,
): ConversionEventItem["customer"] {
  if (record.contactId) {
    return {
      contactId: record.contactId,
      name: labels.contacts[record.contactId] ?? null,
      matchedAs: record.matchedAs,
    }
  }
  const viaInbox = record.contactInboxId
    ? labels.contactInboxes[record.contactInboxId]
    : undefined
  return {
    contactId: viaInbox?.contactId ?? null,
    name: viaInbox?.name ?? null,
    matchedAs: record.matchedAs,
  }
}

/** The Auto send rule of an event, with what it reports and what fires it; null for another origin or a deleted rule. */
function ruleOf(
  record: ConversionEventRecord,
  labels: Labels,
): ConversionEventItem["rule"] {
  const rule = record.ruleId ? labels.rules[record.ruleId] : undefined
  return record.ruleId && rule
    ? { id: record.ruleId, eventType: rule.eventType, trigger: rule.trigger }
    : null
}
