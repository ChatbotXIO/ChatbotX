import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  clampToRawHistory,
  rawHistoryStart,
} from "@chatbotx.io/database/partials"
import { adsConversionEventRepository } from "@chatbotx.io/database/repositories"
import type { AdsConversionCapiStatus } from "@chatbotx.io/database/schema"
import { adsConversionChannelSchema } from "@chatbotx.io/database/schema"
import { isAdReferralChannel } from "./channel-fields"
import {
  readDeliveryCounts,
  readFunnelEvents,
  readFunnelEventsByDay,
  verifyDeliveryCounts,
  verifyFunnelEvents,
  verifyFunnelEventsByDay,
} from "./history-readers"
import { type GetCtwaFunnelInput, getCtwaFunnelInput } from "./schema"

export type CtwaFunnelAdRow = {
  adId: string | null
  adName?: string | null
  conversations: number
  leads: number
  purchases: number
  revenue: number
  /**
   * Distinct channel(s) this ad drove conversations/leads/purchases on —
   * only populated under "All channels" aggregation (`allChannels: true`).
   * A PASSENGER label, NOT part of row identity: identity stays `adId`
   * (Facebook Insights spend is per-`adId` only, with no channel dimension —
   * splitting identity by channel would double-count spend across the split
   * rows). Almost always a single channel; the rare ad that drove
   * conversions on more than one channel carries all of them here.
   */
  channels?: string[]
}

export type CtwaFunnel = {
  totals: {
    conversations: number
    leads: number
    purchases: number
    revenue: number
  }
  perAd: CtwaFunnelAdRow[]
}

/**
 * Daily funnel rows keep `adId` (not aggregated away) so callers — the
 * builder query layer — can apply the same ad-account survivor filtering as
 * `mergeAdsAnalytics` before summing per day.
 */
export type CtwaFunnelTimeseriesRow = {
  date: string
  adId: string | null
  conversations: number
  leads: number
  purchases: number
}

export type CapiDeliverySummary = {
  sent: number
  pending: number
  failed: number
  skippedNoScope: number
  skippedRegion: number
}

const capiDeliverySummaryKeyByStatus = {
  pending: "pending",
  sending: "pending",
  sent: "sent",
  failed: "failed",
  skipped_no_scope: "skippedNoScope",
  skipped_region: "skippedRegion",
} satisfies Record<AdsConversionCapiStatus, keyof CapiDeliverySummary>

/**
 * "conversations" channel dispatch shared by `getCtwaFunnel`,
 * `getCtwaFunnelTimeseries` and the ad reports (which count conversations
 * only, with no conversion-event history read): `allChannels` (checked FIRST — resolved
 * before any per-channel branch, same containment as the builder page's
 * `channel === "all"` handling) switches to the OR-predicate aggregation;
 * otherwise whatsapp (channel omitted or `"whatsapp"`) keeps the
 * `ctwaClid`-based repository calls unchanged, and messenger/instagram
 * switch to the ad-referral-based siblings (Phase 2).
 */
export function countConversationsByAd(
  input: GetCtwaFunnelInput,
  tx?: DatabaseClient,
) {
  const parsed = getCtwaFunnelInput.parse(input)
  if (parsed.channel === adsConversionChannelSchema.enum.facebook) {
    // See `buildConversationsPredicate` — facebook has no contact-scoped ad
    // conversation, so the count is 0, never WhatsApp's ctwaClid population.
    return []
  }

  if (parsed.allChannels) {
    return adsConversionEventRepository.countAllChannelConversationsByAd(
      {
        workspaceId: parsed.workspaceId,
        since: parsed.since,
        until: parsed.until,
      },
      tx,
    )
  }

  if (isAdReferralChannel(parsed.channel)) {
    return adsConversionEventRepository.countAdConversationsByAd(
      {
        workspaceId: parsed.workspaceId,
        since: parsed.since,
        until: parsed.until,
        channel: parsed.channel,
        integrationMessengerId: parsed.integrationMessengerId,
        integrationInstagramId: parsed.integrationInstagramId,
        integrationIds: parsed.integrationIds,
      },
      tx,
    )
  }

  return adsConversionEventRepository.countCtwaConversationsByAd(parsed, tx)
}

/** Day-bucketed sibling of `countConversationsByAd` — see its doc comment. */
export function countConversationsByDayAndAd(
  input: GetCtwaFunnelInput,
  tx?: DatabaseClient,
) {
  const parsed = getCtwaFunnelInput.parse(input)
  if (parsed.channel === adsConversionChannelSchema.enum.facebook) {
    // See `buildConversationsPredicate` — facebook has no contact-scoped ad
    // conversation, so the count is 0, never WhatsApp's ctwaClid population.
    return []
  }

  if (parsed.allChannels) {
    return adsConversionEventRepository.countAllChannelConversationsByDayAndAd(
      {
        workspaceId: parsed.workspaceId,
        since: parsed.since,
        until: parsed.until,
        timezone: parsed.timezone,
      },
      tx,
    )
  }

  if (isAdReferralChannel(parsed.channel)) {
    return adsConversionEventRepository.countAdConversationsByDayAndAd(
      {
        workspaceId: parsed.workspaceId,
        since: parsed.since,
        until: parsed.until,
        channel: parsed.channel,
        integrationMessengerId: parsed.integrationMessengerId,
        integrationInstagramId: parsed.integrationInstagramId,
        integrationIds: parsed.integrationIds,
        timezone: parsed.timezone,
      },
      tx,
    )
  }

  return adsConversionEventRepository.countCtwaConversationsByDayAndAd(
    parsed,
    tx,
  )
}

export async function getCtwaFunnel(
  input: GetCtwaFunnelInput,
  tx?: DatabaseClient,
): Promise<CtwaFunnel> {
  const parsed = getCtwaFunnelInput.parse(input)
  // Date semantics: conversations use ContactInbox.firstInteractionAt, while
  // leads/purchases use AdsConversionEvent.occurredAt. Both are compared with
  // the same closed [since, until] UTC range supplied by the caller.
  // `countConversionEventsByAd` (leads/purchases) is already channel-agnostic
  // (Phase 2 widening); "conversations" needs the channel-appropriate
  // predicate — ctwaClid for whatsapp (omitted defaults here too), ad-referral
  // for messenger/instagram.
  const [conversationRows, eventRows] = await Promise.all([
    countConversationsByAd(input, tx),
    readFunnelEvents(parsed, tx),
  ])
  verifyFunnelEvents(parsed, eventRows)

  const perAd = new Map<string, CtwaFunnelAdRow>()
  const getRow = (adId: string | null): CtwaFunnelAdRow => {
    const key = adId ?? "__unattributed__"
    const existing = perAd.get(key)
    if (existing) {
      return existing
    }
    const row: CtwaFunnelAdRow = {
      adId,
      adName: null,
      conversations: 0,
      leads: 0,
      purchases: 0,
      revenue: 0,
      channels: parsed.allChannels ? [] : undefined,
    }
    perAd.set(key, row)
    return row
  }

  // Under `allChannels`, the repo groups by `(adId[, day], channel)` — so
  // the SAME adId can legitimately arrive as more than one row here (one
  // per channel it drove conversions/leads/purchases on). Accumulate
  // (`+=`) rather than assign (`=`) so those groups sum into ONE funnel
  // row instead of the later group silently overwriting the earlier one;
  // every non-"all" caller still produces at most one row per adId per
  // field, so `+=` starting from 0 is behaviorally identical to the prior
  // `=` for them (see the spend-double-count guard test).
  const addChannel = (row: CtwaFunnelAdRow, channel: string | undefined) => {
    if (!(channel && row.channels) || row.channels.includes(channel)) {
      return
    }
    row.channels.push(channel)
  }

  for (const row of conversationRows) {
    const funnelRow = getRow(row.adId)
    funnelRow.conversations += row.conversations
    // `countConversationsByAd` dispatches to one of three repo methods
    // with different row shapes — only the all-channel one carries
    // `channel`; the cast reads it when present, `undefined` otherwise
    // (true at runtime for the other two shapes, which never have the
    // field at all).
    addChannel(funnelRow, (row as { channel?: string }).channel)
  }

  for (const row of eventRows) {
    const funnelRow = getRow(row.adId)
    addChannel(funnelRow, row.channel)
    // Order lifecycle events (`orderShipped`, ...) are neither a lead nor a purchase.
    if (row.eventType === "lead") {
      funnelRow.leads += row.count
    } else if (row.eventType === "purchase") {
      funnelRow.purchases += row.count
      const revenue = Number(row.purchaseValue ?? 0)
      funnelRow.revenue += Number.isFinite(revenue) ? revenue : 0
    }
  }

  const rows = [...perAd.values()]
  return {
    totals: {
      conversations: rows.reduce((sum, row) => sum + row.conversations, 0),
      leads: rows.reduce((sum, row) => sum + row.leads, 0),
      purchases: rows.reduce((sum, row) => sum + row.purchases, 0),
      revenue: rows.reduce((sum, row) => sum + row.revenue, 0),
    },
    perAd: rows,
  }
}

export async function getCtwaFunnelTimeseries(
  input: GetCtwaFunnelInput,
  tx?: DatabaseClient,
): Promise<CtwaFunnelTimeseriesRow[]> {
  const parsed = getCtwaFunnelInput.parse(input)

  // Same date semantics as getCtwaFunnel, grouped additionally by day.
  const [conversationRows, eventRows] = await Promise.all([
    countConversationsByDayAndAd(input, tx),
    readFunnelEventsByDay(parsed, tx),
  ])
  verifyFunnelEventsByDay(parsed, eventRows)

  const perDayAd = new Map<string, CtwaFunnelTimeseriesRow>()
  const getRow = (date: string, adId: string | null) => {
    const key = `${date}:${adId ?? "__unattributed__"}`
    const existing = perDayAd.get(key)
    if (existing) {
      return existing
    }
    const row: CtwaFunnelTimeseriesRow = {
      date,
      adId,
      conversations: 0,
      leads: 0,
      purchases: 0,
    }
    perDayAd.set(key, row)
    return row
  }

  // Same accumulate-not-assign reasoning as getCtwaFunnel: under
  // `allChannels` the repo groups by `(date, adId, channel)`, so the same
  // (date, adId) key can arrive as more than one row.
  for (const row of conversationRows) {
    getRow(row.date, row.adId).conversations += row.conversations
  }

  for (const row of eventRows) {
    const funnelRow = getRow(row.date, row.adId)
    if (row.eventType === "lead") {
      funnelRow.leads += row.count
    } else if (row.eventType === "purchase") {
      funnelRow.purchases += row.count
    }
  }

  return [...perDayAd.values()]
}

/**
 * Leads and purchases per day and ad, one row per event type (callers sum
 * them). Conversion events only exist for the raw history, so `since` is moved
 * up to its start and a range that ends before it reads nothing: the
 * conversation counts have no such limit and never go through here. Never
 * throws `rangeTooOld`.
 */
export async function countConversionEventsByDayAndAd(
  input: GetCtwaFunnelInput,
  tx?: DatabaseClient,
): Promise<
  { date: string; adId: string | null; leads: number; purchases: number }[]
> {
  const parsed = getCtwaFunnelInput.parse(input)
  if (parsed.until < rawHistoryStart()) {
    return []
  }
  const clamped = { ...parsed, since: clampToRawHistory(parsed.since) }
  const eventRows = await readFunnelEventsByDay(clamped, tx)
  verifyFunnelEventsByDay(clamped, eventRows)

  return eventRows.map((row) => ({
    date: row.date,
    adId: row.adId,
    leads: row.eventType === "lead" ? row.count : 0,
    purchases: row.eventType === "purchase" ? row.count : 0,
  }))
}

export async function getCapiDeliverySummary(
  input: GetCtwaFunnelInput,
  tx?: DatabaseClient,
): Promise<CapiDeliverySummary> {
  const parsed = getCtwaFunnelInput.parse(input)
  const rows = await readDeliveryCounts(parsed, tx)
  verifyDeliveryCounts(parsed, rows)
  const summary: CapiDeliverySummary = {
    sent: 0,
    pending: 0,
    failed: 0,
    skippedNoScope: 0,
    skippedRegion: 0,
  }

  for (const row of rows) {
    summary[capiDeliverySummaryKeyByStatus[row.capiStatus]] += row.count
  }

  return summary
}
