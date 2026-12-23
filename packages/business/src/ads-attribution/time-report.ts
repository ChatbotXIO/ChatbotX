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
import { findCountedSince } from "./counted-since"
import { buildTimeBuckets } from "./time-buckets"
import {
  type AdsTimeReport,
  type AdsTimeReportInput,
  type AdsTimeReportMetrics,
  adsTimeReportInputSchema,
} from "./time-report-schema"

type Coverage = AdsTimeReportMetrics["coverage"]

/** Network of a conversation row, ordered so a click with no network comes last. */
const byNetwork = (
  a: { network: string | null },
  b: { network: string | null },
): number =>
  Number(a.network === null) - Number(b.network === null) ||
  (a.network ?? "").localeCompare(b.network ?? "")

const notCounted = (coverage: Coverage): AdsTimeReportMetrics => ({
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
}): AdsTimeReportMetrics => {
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
const assertWorkspaceInboxes = async (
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
 * Conversations started and phones captured from ads, per time bucket of the
 * workspace's timezone, from the attribution facts. A period that begins before
 * counting started has null numbers, never 0.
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
  const [phoneCountMode, countedSince] = await Promise.all([
    input.phoneCountMode ??
      adsSettingsService.get(workspaceId).then((s) => s.phoneCountMode),
    findCountedSince(),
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
  // Nothing older than the retention cutoff is kept, so it is not counted.
  const countedFrom =
    countedSince === null
      ? null
      : new Date(
          Math.max(countedSince.getTime(), factRetentionCutoff().getTime()),
        )
  const coverageOf = (start: Date): Coverage => ({
    countedSince: countedSinceText,
    complete: countedFrom !== null && start >= countedFrom,
  })
  // Counted buckets are the newest ones: a suffix of the list.
  const counted = buckets.filter((bucket) => coverageOf(bucket.start).complete)
  const firstCounted = buckets.length - counted.length
  const totalsCoverage = coverageOf(from)

  const scope = {
    workspaceId,
    starts: counted.map((bucket) => bucket.start),
    to,
    withTotals: totalsCoverage.complete,
    network: input.network,
    channel: input.channel,
    inboxIds: input.inboxIds,
  }
  const [conversations, phones] =
    counted.length === 0
      ? [[], []]
      : await Promise.all([
          advertisingAttributionFactRepository.countConversationsByBucket(
            scope,
          ),
          advertisingAttributionFactRepository.countPhonesByBucket(
            scope,
            phoneCountMode,
          ),
        ])

  const hasNetworkFilter = input.network !== undefined
  const metricsOf = (bucket: number | null, coverage: Coverage) =>
    coverage.complete
      ? countedMetrics({
          conversations,
          phones,
          bucket,
          phoneCountMode,
          hasNetworkFilter,
          coverage,
        })
      : notCounted(coverage)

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
      ...metricsOf(index - firstCounted + 1, coverageOf(bucket.start)),
    })),
    totals: metricsOf(null, totalsCoverage),
  }
}
