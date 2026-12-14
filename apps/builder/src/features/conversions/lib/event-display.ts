import type { ConversionEventItem } from "@chatbotx.io/business"
import { destinationKindByChannel } from "@chatbotx.io/business/conversions/destination-key"
import type {
  ConversionEventPlatform,
  ConversionStatus,
} from "@chatbotx.io/database/partials"
import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import type { useFormatter, useTranslations } from "next-intl"
import { eventLabelKey, sourceLabelKey } from "./labels"
import { describeRule } from "./rule-sentence"

type Translator = ReturnType<typeof useTranslations>
type Formatter = ReturnType<typeof useFormatter>

export type FailureCode = NonNullable<ConversionEventItem["failure"]>["code"]

/** What each status reads as, per platform: Google has its own wording for a conversion it is still handling, and Google and TikTok name themselves when they got the event. */
const eventStatusLabelKey = {
  meta: {
    queued: "conversions.events.status.queued",
    processing: "conversions.events.status.queued",
    sent: "conversions.events.status.sent",
    failed: "conversions.events.status.failed",
    skipped: "conversions.events.status.skipped",
  },
  google: {
    queued: "conversions.events.googleStatus.queued",
    processing: "conversions.events.googleStatus.processing",
    sent: "conversions.events.googleStatus.sent",
    failed: "conversions.events.googleStatus.failed",
    skipped: "conversions.events.status.skipped",
  },
  tiktok: {
    queued: "conversions.events.status.queued",
    processing: "conversions.events.status.queued",
    sent: "conversions.events.tiktokStatus.sent",
    failed: "conversions.events.tiktokStatus.failed",
    skipped: "conversions.events.status.skipped",
  },
} as const satisfies Record<
  ConversionEventPlatform,
  Record<ConversionStatus, string>
>

/**
 * The status filter's choices: Meta's wording, except the one status only Google
 * has (a conversion it is still handling), which reads as Google's.
 */
export const statusFilterLabelKey = {
  ...eventStatusLabelKey.meta,
  processing: eventStatusLabelKey.google.processing,
} as const satisfies Record<ConversionStatus, string>

/** The plain reason of an event that did not go out. */
export const failureLabelKey = {
  notConnected: "conversions.events.failure.notConnected",
  noClickId: "conversions.events.failure.noClickId",
  outcomeUnknown: "conversions.events.failure.outcomeUnknown",
  expired: "conversions.events.failure.expired",
  deliveryFailed: "conversions.events.failure.deliveryFailed",
  regionNotAllowed: "conversions.events.failure.regionNotAllowed",
  noAccount: "conversions.events.failure.noAccount",
} as const satisfies Record<FailureCode, string>

/** What a destination is called in a row: "Messenger Page", "WhatsApp" ... */
export const destinationKindLabelKey = {
  messengerPage: "conversions.kind.messenger",
  instagramAccount: "conversions.kind.instagram",
  whatsappNumber: "conversions.kind.whatsapp",
  googleAdsAccount: "conversions.kind.google",
  tiktokPixel: "conversions.kind.tiktok",
} as const satisfies Record<ConversionEventItem["destination"]["kind"], string>

/** The kind label of a destination named by its Meta channel. */
export const channelKindLabelKey = (channel: MetaCapiChannel) =>
  destinationKindLabelKey[destinationKindByChannel[channel]]

/** Tailwind classes of the status dot (semantic colour: red = the event did not reach the platform). */
export const eventStatusDotClass = {
  queued: "bg-amber-500",
  processing: "bg-amber-500",
  sent: "bg-emerald-500",
  failed: "bg-destructive",
  skipped: "bg-muted-foreground",
} as const satisfies Record<ConversionStatus, string>

export const eventStatusLabel = (
  t: Translator,
  item: Pick<ConversionEventItem, "platform" | "status">,
): string => t(eventStatusLabelKey[item.platform][item.status])

export const eventFailureLabel = (
  t: Translator,
  item: Pick<ConversionEventItem, "failure">,
): string | null =>
  item.failure ? t(failureLabelKey[item.failure.code]) : null

/** The event as a seller names it ("Purchase"); a free-named event keeps its own name. */
export function eventName(
  t: Translator,
  item: Pick<ConversionEventItem, "event" | "eventName">,
): string {
  if (item.event === "custom") {
    return item.eventName
  }
  const key = eventLabelKey[item.event]
  return key && t.has(key) ? t(key) : item.eventName
}

/** "350,000 ₫" for an event that carries a value, null for one that does not. */
export function eventValue(
  format: Formatter,
  item: Pick<ConversionEventItem, "value" | "currency">,
): string | null {
  if (item.value === null || item.currency === null) {
    return null
  }
  return format.number(Number(item.value), {
    style: "currency",
    currency: item.currency,
  })
}

/** "Purchase · 350,000 ₫". */
export function eventTitle(
  t: Translator,
  format: Formatter,
  item: Pick<ConversionEventItem, "event" | "eventName" | "value" | "currency">,
): string {
  const value = eventValue(format, item)
  const name = eventName(t, item)
  return value ? `${name} · ${value}` : name
}

/**
 * Where the event came from, in words: the rule as a sentence, else the kind
 * with the flow, file or member behind it. Null when only the kind is known and
 * it says everything ("Meta automatic").
 */
export function eventSourceDetail(
  t: Translator,
  format: Formatter,
  item: Pick<ConversionEventItem, "rule" | "sourceLabel">,
): string | null {
  if (item.rule) {
    return describeRule(t, format, {
      ...item.rule,
      valueSource: "none",
      value: null,
      currency: null,
    })
  }
  return item.sourceLabel
}

export const eventSourceKind = (
  t: Translator,
  item: Pick<ConversionEventItem, "source">,
): string => t(sourceLabelKey[item.source])
