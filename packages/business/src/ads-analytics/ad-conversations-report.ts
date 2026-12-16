import { workspaceRepository } from "@chatbotx.io/database/repositories"
import {
  countConversationsByDayAndAd,
  countConversionEventsByDayAndAd,
} from "../ads-conversion"
import { MAX_LISTED_ADS } from "./ad-performance-report-schema"
import { enumerateDateKeys, resolveTimezone } from "./date-range"
import { funnelRangeOf, resolveReportInboxScope } from "./report-inbox-scope"
import {
  type AdConversationsReport,
  type AdConversationsReportInput,
  adConversationsReportInputSchema,
} from "./reporting-schema"

type Counts = { conversations: number; leads: number; purchases: number }

const emptyCounts = (): Counts => ({
  conversations: 0,
  leads: 0,
  purchases: 0,
})

/**
 * Conversations, leads and purchases from our own data, with no Meta call: the
 * totals, the ads with conversations and one point per day. Conversation
 * counts have no history limit; conversion events only exist for the raw
 * history, so an old range keeps its conversations and has no leads or
 * purchases for the days before it.
 */
export async function getAdConversationsReport(
  raw: AdConversationsReportInput,
): Promise<AdConversationsReport> {
  const input = adConversationsReportInputSchema.parse(raw)
  const { workspaceId } = input
  const inboxScope = input.inboxIds
    ? await resolveReportInboxScope({
        workspaceId,
        inboxIds: input.inboxIds,
        conversationChannel: input.conversationChannel,
      })
    : undefined
  const timezone = resolveTimezone(
    input.timezone ??
      (await workspaceRepository.listTimezones([workspaceId]))[0]?.timezone ??
      "",
  )
  const range = funnelRangeOf(input, timezone, inboxScope)
  const [conversationRows, eventRows] = await Promise.all([
    countConversationsByDayAndAd(range),
    countConversionEventsByDayAndAd(range),
  ])

  const byDate = new Map<string, Counts>()
  const byAd = new Map<string | null, number>()
  const day = (date: string): Counts => {
    const counts = byDate.get(date) ?? emptyCounts()
    byDate.set(date, counts)
    return counts
  }
  for (const row of conversationRows) {
    day(row.date).conversations += row.conversations
    byAd.set(row.adId, (byAd.get(row.adId) ?? 0) + row.conversations)
  }
  for (const row of eventRows) {
    day(row.date).leads += row.leads
    day(row.date).purchases += row.purchases
  }

  const points = enumerateDateKeys(input.from, input.to).map((date) => ({
    date,
    ...(byDate.get(date) ?? emptyCounts()),
  }))
  const ads = [...byAd]
    .flatMap(([adId, conversations]) =>
      conversations > 0 ? [{ adId, conversations }] : [],
    )
    .sort(
      (a, b) =>
        Number(a.adId === null) - Number(b.adId === null) ||
        b.conversations - a.conversations,
    )
  const unattributed = ads.filter((ad) => ad.adId === null)
  return {
    timezone,
    totals: points.reduce(
      (total, point) => ({
        conversations: total.conversations + point.conversations,
        leads: total.leads + point.leads,
        purchases: total.purchases + point.purchases,
      }),
      emptyCounts(),
    ),
    ads: [
      ...ads.filter((ad) => ad.adId !== null).slice(0, MAX_LISTED_ADS),
      ...unattributed,
    ],
    points,
  }
}
