import { workspaceRepository } from "@chatbotx.io/database/repositories"
import {
  type AdAccountSelection,
  type AttributedAdsScope,
  type AttributedRowGrouping,
  attributedAdsFactRepository,
  LAST_TOUCH_7D_VERSION,
} from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import {
  MAX_ADS_ANALYTICS_RANGE_DAYS,
  rangeDays,
  resolveTimezone,
} from "../ads-analytics/date-range"
import { adsSettingsService } from "../ads-settings/service"
import { recordAdOwnership } from "./ad-ownership"
import {
  networkCapabilitiesOf,
  readNetworkData,
} from "./attributed-ads-network"
import {
  adFactsOfPhoneRows,
  adKeyAliasesOf,
  buildRowDrafts,
  clickedAdKeysByAd,
  identityOfRow,
  isOutsideAccountSelection,
  matchingRows,
  pageRows,
  parentsOfAdsOf,
  sortRows,
  toRow,
  totalsOf,
  withAliasedAdKeys,
} from "./attributed-ads-rows"
import {
  type AdsAttributedAds,
  type AdsAttributedAdsInput,
  type AttributedAdsRow,
  adsAttributedAdsInputSchema,
  MAX_ATTRIBUTED_ADS_ROWS,
  type ReadyAdsAttributedAds,
} from "./attributed-ads-schema"
import { factRetentionCutoff, PROVISIONAL_WINDOW_MS } from "./constants"
import { findCountedSince, findOrdersCountedSince } from "./counted-since"
import { assertWorkspaceInboxes, coverageOf } from "./report-scope"
import { wholeLocalDays } from "./time-buckets"

/**
 * Our numbers per ad, ad set or campaign, every network, from the
 * attribution facts (newest click within 7 days), next to what the networks
 * report at that level. The range is widened to whole days of the workspace
 * timezone. The network rows are read first through their own snapshots and
 * gates (no transaction held); a network that cannot be read leaves its
 * columns empty, never our numbers. Narrowed to a channel or inboxes, a
 * parent row's network numbers are the sum of its ads with facts there.
 * Search, filters and totals cover every matching row; sorting runs over all
 * of them before the page is cut. Live reads: nothing here is cached.
 */
export async function getAdsAttributedAds(
  raw: AdsAttributedAdsInput,
): Promise<AdsAttributedAds> {
  const input = adsAttributedAdsInputSchema.parse(raw)
  const built = await buildAdsAttributedAds(input)
  if (built.state !== "ready") {
    return built
  }
  const { rows, ...report } = built
  const page = pageRows(rows, input)
  return {
    ...report,
    rows: page.rows,
    page: input.page,
    perPage: input.perPage,
    totalCount: page.totalCount,
    pageCount: page.pageCount,
  }
}

/** The whole report before paging: every matching row, sorted, with the totals over all of them. */
export type AdsAttributedAdsResult =
  | Exclude<AdsAttributedAds, { state: "ready" }>
  | (Omit<
      ReadyAdsAttributedAds,
      "rows" | "page" | "perPage" | "totalCount" | "pageCount"
    > & { rows: AttributedAdsRow[] })

/**
 * Builds the report once, before any page is cut: `getAdsAttributedAds`
 * pages it and the CSV export (`ads.exportReport`) writes every row, so a
 * file is never assembled from live pages that can move between reads.
 */
export async function buildAdsAttributedAds(
  raw: AdsAttributedAdsInput,
): Promise<AdsAttributedAdsResult> {
  const input = adsAttributedAdsInputSchema.parse(raw)
  const { workspaceId, level } = input
  if (input.inboxIds) {
    await assertWorkspaceInboxes(workspaceId, input.inboxIds)
  }
  const [timezoneRow] = await workspaceRepository.listTimezones([workspaceId])
  const timezone = resolveTimezone(timezoneRow?.timezone ?? "")
  const requested = { from: new Date(input.from), to: new Date(input.to) }
  const days = wholeLocalDays(requested, timezone)
  if (rangeDays(days.firstDay, days.lastDay) > MAX_ADS_ANALYTICS_RANGE_DAYS) {
    return { state: "tooLarge", reason: "rangeTooLong" }
  }

  // Narrowed to a channel or inboxes, only rows with facts there are listed.
  const isNarrowed = input.channel !== undefined || input.inboxIds !== undefined
  const [settings, countedSince, ordersCountedSince, network] =
    await Promise.all([
      adsSettingsService.get(workspaceId),
      findCountedSince(),
      findOrdersCountedSince(),
      readNetworkData({
        workspaceId,
        days,
        network: input.network,
        level,
        isNarrowed,
        timezone,
      }),
    ])
  const phoneCountMode = input.phoneCountMode ?? settings.phoneCountMode
  // Networks whose ad accounts the workspace narrowed. Whatever the read
  // answered (complete, partial or none), a row whose account is not known to
  // be a chosen one stays out: the selection never silently widens, and the
  // network's coverage entry tells the numbers are incomplete.
  const adAccountSelections: AdAccountSelection[] = [
    ...(settings.adAccounts.meta
      ? [{ network: "meta" as const, adAccountIds: settings.adAccounts.meta }]
      : []),
    ...(settings.adAccounts.tiktok
      ? [
          {
            network: "tiktok" as const,
            adAccountIds: settings.adAccounts.tiktok,
          },
        ]
      : []),
  ]
  const accountScopedNetworks = new Set<string>(
    adAccountSelections.map((selection) => selection.network),
  )
  const retentionCutoff = factRetentionCutoff()
  const coverage = coverageOf(countedSince, days.from, retentionCutoff)
  const orderCoverage = coverageOf(
    ordersCountedSince,
    days.from,
    retentionCutoff,
  )
  const counted = {
    conversations: coverage.complete,
    orders: orderCoverage.complete,
  }

  const scope: AttributedAdsScope = {
    workspaceId,
    from: days.from,
    to: days.to,
    network: input.network,
    channel: input.channel,
    inboxIds: input.inboxIds,
    ...(adAccountSelections.length > 0 ? { adAccountSelections } : {}),
  }
  // Which account each listed ad is in, before any fact read filters by it.
  await recordAdOwnership({
    workspaceId,
    network,
    selections: adAccountSelections,
  })
  // A clicked TikTok creative is counted on the ad it belongs to (quang-cao-8).
  const adKeyAliases = adKeyAliasesOf(network)
  const aliased = adKeyAliases.length > 0 ? { adKeyAliases } : {}
  // Every fact per ad (phones per ad too), so each ad gets its parents. The
  // ad account selection is part of every one of these reads (one SQL
  // predicate), so no read can see a fact another read left out.
  const [conversations, orders, adPhoneRows] = await Promise.all([
    counted.conversations
      ? attributedAdsFactRepository
          .countConversations(scope)
          .then((groups) => withAliasedAdKeys(groups, adKeyAliases))
      : [],
    counted.orders
      ? attributedAdsFactRepository
          .countOrders(scope)
          .then((groups) => withAliasedAdKeys(groups, adKeyAliases))
      : [],
    counted.conversations
      ? attributedAdsFactRepository.countPhonesByRow({
          scope,
          // Per parent, the ad read only resolves parents: a plain count is enough.
          mode: level === "ad" ? phoneCountMode : "perMessage",
          grouping: { level: "ad", ...aliased },
        })
      : [],
  ])
  const adFacts = [
    ...conversations,
    ...orders,
    ...adFactsOfPhoneRows(adPhoneRows),
  ]
  const parentsOfAd = parentsOfAdsOf(network, adFacts)
  const grouping: AttributedRowGrouping =
    level === "ad" ? { level, ...aliased } : { level, parentsOfAd, ...aliased }
  const phoneRows =
    level !== "ad" && counted.conversations
      ? await attributedAdsFactRepository.countPhonesByRow({
          scope,
          mode: phoneCountMode,
          grouping,
        })
      : adPhoneRows
  const drafts = buildRowDrafts({
    level,
    network,
    isNarrowed,
    parentsOfAd,
    adFacts,
    conversations,
    orders,
    phoneRows,
  })
  const clickedKeys =
    level === "ad" ? clickedAdKeysByAd(adKeyAliases) : undefined
  const withFactsOrAll = [...drafts.values()].filter(
    (draft) => draft.hasFacts || !isNarrowed,
  )
  const listed = withFactsOrAll.filter(
    (draft) => !isOutsideAccountSelection(draft, level, accountScopedNetworks),
  )
  // Facts of the rows left out are in the distinct-phone scan unless it is told which rows count.
  const hasHiddenRows = listed.length < withFactsOrAll.length
  if (listed.length > MAX_ATTRIBUTED_ADS_ROWS) {
    return { state: "tooLarge", reason: "tooManyRows" }
  }
  const rows = listed.map((draft) => toRow(draft, counted, clickedKeys))
  const matching = matchingRows(rows, input)

  let phones: number | null = null
  if (counted.conversations) {
    phones =
      phoneCountMode === "perMessage"
        ? matching.reduce((sum, row) => sum + (row.phones ?? 0), 0)
        : await attributedAdsFactRepository.countDistinctPhones({
            scope,
            mode: phoneCountMode,
            grouping,
            // Every fact is in a matching row: no need to send their keys.
            rows:
              matching.length === rows.length && !hasHiddenRows
                ? undefined
                : matching.map((row) => identityOfRow(row, level)),
          })
  }

  const now = Date.now()
  const effectiveRange = {
    from: days.from.toISOString(),
    to: days.to.toISOString(),
  }
  return {
    state: "ready",
    level,
    timezone,
    requestedRange: {
      from: requested.from.toISOString(),
      to: requested.to.toISOString(),
    },
    effectiveRange,
    expandedToWholeDays:
      days.from.getTime() !== requested.from.getTime() ||
      days.to.getTime() !== requested.to.getTime(),
    attributionVersion: LAST_TOUCH_7D_VERSION,
    phoneCountMode,
    dataAsOf: new Date(now).toISOString(),
    provisionalSince: new Date(now - PROVISIONAL_WINDOW_MS).toISOString(),
    coverage,
    orderCoverage,
    rows: sortRows(matching, input),
    totals: totalsOf({
      rows: matching,
      phones,
      counted,
      isOneNetwork: input.network !== undefined,
    }),
    networkCoverage: network.coverage.map((entry) =>
      entry.state !== "connected" && accountScopedNetworks.has(entry.network)
        ? { ...entry, accountSelectionNarrows: true as const }
        : entry,
    ),
    networkCapabilities: network.coverage.map((entry) =>
      networkCapabilitiesOf(entry.network),
    ),
  }
}
