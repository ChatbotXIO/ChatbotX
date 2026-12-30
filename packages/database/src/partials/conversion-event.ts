import { createdAtFromId } from "@chatbotx.io/utils"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { metaCapiActionSourcePolicy } from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"

/**
 * Channels whose conversion rows are always ad-caused, with or without an ad id:
 * Meta takes their events only with the ad click id (`requiresCtwaClid` in the
 * business channel policy, held equal by a test). A new click-id network is
 * added here.
 */
export const AD_CLICK_ID_CHANNELS = [
  "whatsapp",
] as const satisfies readonly AdsEligibleChannelType[]

/** Raw `ConversionEvent` history is kept this many months (whole chunks are dropped after it). */
export const CONVERSION_RAW_RETENTION_MONTHS = 13

/**
 * The oldest `occurredAt` the raw history still holds at `now`: 13 calendar
 * months back, the day clamped to the target month's last day (Mar 31 reaches
 * Feb 28, not Mar 3).
 */
export const rawHistoryStart = (now: Date = new Date()): Date => {
  const start = new Date(now)
  start.setUTCDate(1)
  start.setUTCMonth(start.getUTCMonth() - CONVERSION_RAW_RETENTION_MONTHS)
  const lastDay = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
  ).getUTCDate()
  start.setUTCDate(Math.min(now.getUTCDate(), lastDay))
  return start
}

/** `since`, moved up to the start of the raw history when it is older. */
export const clampToRawHistory = (
  since: Date,
  now: Date = new Date(),
): Date => {
  const start = rawHistoryStart(now)
  return since < start ? start : since
}

/**
 * How far before its id's creation time a row's `occurredAt` can lie: Meta
 * accepts in-store events up to this many days old (the widest window), and an
 * import creates the row after the sale. The margin covers clock differences
 * between the host that made the id and the event time the customer supplied.
 */
const ORIGIN_LOOKUP_DAYS_BEFORE =
  metaCapiActionSourcePolicy.physical_store.maxEventAgeDays + 1
/** An event time can be at most this far after its row was created (skew only). */
const ORIGIN_LOOKUP_DAYS_AFTER = 1
const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * The `occurredAt` range the history rows of these working-table ids lie in.
 * Ids are time-ordered snowflakes, so bounding `occurredAt` lets chunk exclusion
 * apply and never opens a compressed chunk of another period. Null (look up
 * unbounded) when no id is given or one is not a snowflake.
 */
export const originOccurredWindow = (
  originIds: readonly string[],
): { from: Date; to: Date } | null => {
  let [earliest, latest] = [Number.POSITIVE_INFINITY, 0]
  for (const id of originIds) {
    const createdAt = createdAtFromId(id)
    if (!createdAt) {
      return null
    }
    earliest = Math.min(earliest, createdAt.getTime())
    latest = Math.max(latest, createdAt.getTime())
  }
  return originIds.length === 0
    ? null
    : {
        from: new Date(earliest - ORIGIN_LOOKUP_DAYS_BEFORE * MS_PER_DAY),
        to: new Date(latest + ORIGIN_LOOKUP_DAYS_AFTER * MS_PER_DAY),
      }
}

/** The working table a history row was copied from. */
export const conversionOriginStores = z.enum(["metaCapi", "adsConversion"])
export type ConversionOriginStore = z.infer<typeof conversionOriginStores>

/**
 * How the same order is treated across the ways an event can be sent: once per
 * destination and event (`oncePerOrder`, the default), or independently by each
 * way of sending (`perSource`, the behaviour before the setting existed).
 */
export const orderEventDedupValues = ["oncePerOrder", "perSource"] as const
export const orderEventDedupSchema = z.enum(orderEventDedupValues)
export type OrderEventDedup = z.infer<typeof orderEventDedupSchema>

/**
 * The reserved `capiError` of an event that may have reached Meta (the request was
 * sent and no answer was read). The send paths write it; the order de-dup ledger
 * never lets such an event be replaced, because only an explicit resend may risk
 * a duplicate.
 */
export const META_CAPI_OUTCOME_UNKNOWN_ERROR = "capi:outcomeUnknown"

export const conversionPlatforms = z.enum(["meta", "google"])
export type ConversionPlatform = z.infer<typeof conversionPlatforms>

/**
 * The platforms the Events list and Overview read: the stored ones plus TikTok,
 * whose events live in their own table (`TiktokConversionEvent`), so the
 * `conversionPlatform` database enum stays as it is.
 */
export const conversionEventPlatforms = z.enum(["meta", "google", "tiktok"])
export type ConversionEventPlatform = z.infer<typeof conversionEventPlatforms>

/** Platform-neutral origin of an event; the raw store value is kept in `rawSource`. */
export const conversionSources = z.enum([
  "autoSend",
  "flow",
  "trigger",
  "manual",
  "import",
  "api",
  "offline",
  "platformAutomatic",
])
export type ConversionSource = z.infer<typeof conversionSources>

/**
 * The origins an events read can be filtered by. `api` is a stored value no event
 * carries (a send made through the public API is stored as `manual` or `offline`,
 * and the daily stats keep no member to tell it apart), so a filter on it could
 * never match what the list shows as "API".
 */
export const conversionFilterSources = conversionSources.exclude(["api"])

export const conversionStatuses = z.enum([
  "queued",
  "sent",
  "processing",
  "failed",
  "skipped",
])
export type ConversionStatus = z.infer<typeof conversionStatuses>

/** How the customer of an event was matched: a chat contact, or an in-store sale. */
export const conversionMatchedAsSchema = z.enum(["chat", "inStore"])
export type ConversionMatchedAs = z.infer<typeof conversionMatchedAsSchema>

/** `day` rows are the working rollup; `month` rows fold days older than the raw retention. */
export const conversionStatPeriods = z.enum(["day", "month"])
export type ConversionStatPeriod = z.infer<typeof conversionStatPeriods>

/**
 * The one list of destination classifications; the business layer builds its
 * Zod enum from it. A partial (not the repository) so a module-level use in the
 * business layer needs no repository import.
 */
export const conversionDestinationClassifications = [
  "ready",
  "needsAttention",
  "setupNotFinished",
  "waiting",
  "notConnected",
  "unavailable",
] as const
export type ConversionDestinationClassification =
  (typeof conversionDestinationClassifications)[number]

/** Most destinations one page of the destinations list returns. */
export const CONVERSION_DESTINATIONS_MAX_PAGE = 50
