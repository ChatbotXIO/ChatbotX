import type { AdsPhoneCountMode } from "@chatbotx.io/database/partials"
import {
  inboxRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import {
  advertisingAttributionFactRepository,
  type ConversationCountRow,
  type PhoneCountRow,
} from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import { resolveTimezone } from "../ads-analytics/date-range"
import { adsSettingsService } from "../ads-settings/service"
import { ConversionsRequestError } from "../conversions/errors"
import { factRetentionCutoff, PROVISIONAL_WINDOW_MS } from "./constants"
import { findCountedSince, findOrdersCountedSince } from "./counted-since"
import { byNetwork } from "./network-order"
import { buildTimeBuckets } from "./time-buckets"
import { orderMetricsOf } from "./time-report-orders"
import {
  type AdsTimeConversationMetrics,
  type AdsTimeReport,
  type AdsTimeReportInput,
  adsTimeReportInputSchema,
} from "./time-report-schema"

type Coverage = AdsTimeConversationMetrics["coverage"]

const notCounted = (coverage: Coverage): AdsTimeConversationMetrics => ({
  conversationsFromAds: null,
  organicConversations: null,
  allConversations: null,
  phonesFromAds: null,
  coverage,
})

/**
 * Distinct phones are counted over the whole range on their own (a contact
 * seen in two buckets is one); one per message is the sum of the buckets.
 */
const phoneCountOf = (input: {
  phones: PhoneCountRow[]
  bucket: number | null
  phoneCountMode: AdsPhoneCountMode
}): number => {
  if (input.bucket === null && input.phoneCountMode === "perMessage") {
    return input.phones.reduce((sum, row) => sum + row.count, 0)
  }
  return input.phones.find((row) => row.bucket === input.bucket)?.count ?? 0
}

const countedMetrics = (input: {
  conversations: ConversationCountRow[]
  phones: PhoneCountRow[]
  /** The bucket's position among the read buckets; null is the whole range. */
  bucket: number | null
  phoneCountMode: AdsPhoneCountMode
  hasNetworkFilter: boolean
  coverage: Coverage
}): AdsTimeConversationMetrics => {
  // The whole range is the sum of its buckets (every bucket is counted then).
  const rows = input.conversations.filter(
    (row) => input.bucket === null || row.bucket === input.bucket,
  )
  const byNetworkCount = new Map<ConversationCountRow["network"], number>()
  for (const row of rows) {
    if (row.state === "attributed") {
      byNetworkCount.set(
        row.network,
        (byNetworkCount.get(row.network) ?? 0) + row.count,
      )
    }
  }
  const fromAds = [...byNetworkCount]
    .map(([network, count]) => ({ network, count }))
    .sort(byNetwork)
  const adTotal = fromAds.reduce((sum, row) => sum + row.count, 0)
  const organic = rows
    .filter((row) => row.state === "organic")
    .reduce((sum, row) => sum + row.count, 0)
  return {
    conversationsFromAds: fromAds,
    organicConversations: input.hasNetworkFilter ? null : organic,
    allConversations: input.hasNetworkFilter ? null : adTotal + organic,
    phonesFromAds: phoneCountOf(input),
    coverage: input.coverage,
  }
}

/** The ids must all be inboxes of the workspace, on any channel. */
export const assertWorkspaceInboxes = async (
  workspaceId: string,
  inboxIds: string[],
): Promise<void> => {
  const found = await inboxRepository.listIdentitiesByIds({
    workspaceId,
    ids: inboxIds,
  })
  if (found.length !== inboxIds.length) {
    throw new ConversionsRequestError("invalidInboxIds")
  }
}

/**
 * Conversations started, phones captured and orders placed from ads, per time
 * bucket of the workspace's timezone, from the attribution facts. A period that
 * begins before counting started has null numbers, never 0; conversations and
 * orders are counted from their own start.
 */
export async function getAdsTimeReport(
  raw: AdsTimeReportInput,
): Promise<AdsTimeReport> {
  const input = adsTimeReportInputSchema.parse(raw)
  const { workspaceId } = input
  if (input.inboxIds) {
    await assertWorkspaceInboxes(workspaceId, input.inboxIds)
  }
  const [timezoneRow] = await workspaceRepository.listTimezones([workspaceId])
  const [phoneCountMode, countedSince, ordersCountedSince] = await Promise.all([
    input.phoneCountMode ??
      adsSettingsService.get(workspaceId).then((s) => s.phoneCountMode),
    findCountedSince(),
    findOrdersCountedSince(),
  ])
  const timezone = resolveTimezone(timezoneRow?.timezone ?? "")
  const from = new Date(input.from)
  const to = new Date(input.to)
  const buckets = buildTimeBuckets({
    from,
    to,
    unit: input.bucket,
    timezone,
  })

  const countedSinceText = countedSince?.toISOString() ?? null
  const ordersCountedSinceText = ordersCountedSince?.toISOString() ?? null
  // Nothing older than the retention cutoff is kept, so it is not counted.
  const retentionCutoff = factRetentionCutoff()
  const coverageFor =
    (since: Date | null, sinceText: string | null) =>
    (start: Date): Coverage => ({
      countedSince: sinceText,
      complete:
        since !== null &&
        start >= new Date(Math.max(since.getTime(), retentionCutoff.getTime())),
    })
  const coverageOf = coverageFor(countedSince, countedSinceText)
  const orderCoverageOf = coverageFor(
    ordersCountedSince,
    ordersCountedSinceText,
  )
  // Counted buckets are the newest ones: a suffix of the list.
  const counted = buckets.filter((bucket) => coverageOf(bucket.start).complete)
  const firstCounted = buckets.length - counted.length
  const totalsCoverage = coverageOf(from)
  const countedForOrders = buckets.filter(
    (bucket) => orderCoverageOf(bucket.start).complete,
  )
  const firstCountedForOrders = buckets.length - countedForOrders.length

  const scope = {
    workspaceId,
    starts: counted.map((bucket) => bucket.start),
    to,
    withTotals: totalsCoverage.complete,
    network: input.network,
    channel: input.channel,
    inboxIds: input.inboxIds,
  }
  const orderScope = {
    ...scope,
    starts: countedForOrders.map((bucket) => bucket.start),
  }
  const [conversations, phones, orders] = await Promise.all([
    counted.length === 0
      ? []
      : advertisingAttributionFactRepository.countConversationsByBucket(scope),
    counted.length === 0
      ? []
      : advertisingAttributionFactRepository.countPhonesByBucket(
          scope,
          phoneCountMode,
        ),
    countedForOrders.length === 0
      ? []
      : advertisingAttributionFactRepository.countOrdersByBucket(orderScope),
  ])

  const hasNetworkFilter = input.network !== undefined
  const metricsOf = (index: number | null) => {
    const start = index === null ? from : (buckets[index]?.start ?? from)
    const coverage = coverageOf(start)
    return {
      ...(coverage.complete
        ? countedMetrics({
            conversations,
            phones,
            bucket: index === null ? null : index - firstCounted + 1,
            phoneCountMode,
            hasNetworkFilter,
            coverage,
          })
        : notCounted(coverage)),
      ...orderMetricsOf({
        rows: orders,
        bucket: index === null ? null : index - firstCountedForOrders + 1,
        coverage: orderCoverageOf(start),
      }),
    }
  }

  return {
    timezone,
    phoneCountMode,
    countedSince: countedSinceText,
    provisionalSince: new Date(
      Date.now() - PROVISIONAL_WINDOW_MS,
    ).toISOString(),
    buckets: buckets.map((bucket, index) => ({
      start: bucket.start.toISOString(),
      end: bucket.end.toISOString(),
      ...metricsOf(index),
    })),
    totals: metricsOf(null),
  }
}
