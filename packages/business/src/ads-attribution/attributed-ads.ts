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
import type { ReportingSources } from "../ads-analytics/reporting-sources"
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
  pageAdsOf,
  pageRows,
  parentsOfAdsOf,
  sortRows,
  statusCountsOf,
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
import {
  adPageIdsOf,
  assertWorkspaceInboxes,
  countedStartOf,
  coverageOf,
} from "./report-scope"
import { wholeLocalDays } from "./time-buckets"

/**
 * Our numbers per ad, ad set or campaign, every network, from the
 * attribution facts (newest click within 7 days), next to what the networks
 * report at that level. The range is widened to whole days of the workspace
 * timezone. The network rows are read first through their own snapshots and
 * gates (no transaction held); a network that cannot be read leaves its
 * columns empty, never our numbers. Narrowed to a channel or inboxes, the rows
 * are those with facts there and (Messenger inboxes) the ads run by their
 * Facebook Pages; a parent row's network numbers are the sum of those ads.
 * A range that starts before the counting did is counted from its start
 * (`coverage.countedFrom`, `orderCoverage.countedFrom`), never blanked.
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
  return (await buildAdsAttributedAdsWithSources(raw)).report
}

/**
 * The same build, with the reporting sources its Meta read resolved, for a
 * caller that needs them too (the Creatives list reads one account's ads
 * through them) so a load resolves them once. Absent when Meta was not read,
 * the read failed or the report is not `ready`.
 */
export async function buildAdsAttributedAdsWithSources(
  raw: AdsAttributedAdsInput,
): Promise<{
  report: AdsAttributedAdsResult
  metaSources: ReportingSources | undefined
}> {
  const input = adsAttributedAdsInputSchema.parse(raw)
  const { workspaceId, level } = input
  const inboxes = input.inboxIds
    ? await assertWorkspaceInboxes(workspaceId, input.inboxIds, input.channel)
    : undefined
  const [timezoneRow] = await workspaceRepository.listTimezones([workspaceId])
  const timezone = resolveTimezone(timezoneRow?.timezone ?? "")
  const requested = { from: new Date(input.from), to: new Date(input.to) }
  const days = wholeLocalDays(requested, timezone)
  if (rangeDays(days.firstDay, days.lastDay) > MAX_ADS_ANALYTICS_RANGE_DAYS) {
    return {
      report: { state: "tooLarge", reason: "rangeTooLong" },
      metaSources: undefined,
    }
  }

  // Narrowed to a channel or inboxes, only rows with facts there (or run from the Page) are listed.
  const isNarrowed = input.channel !== undefined || input.inboxIds !== undefined
  const [settings, countedSince, ordersCountedSince, pageIds, network] =
    await Promise.all([
      adsSettingsService.get(workspaceId),
      findCountedSince(),
      findOrdersCountedSince(),
      adPageIdsOf({ workspaceId, channel: input.channel, inboxes }),
      readNetworkData({
        workspaceId,
        days,
        network: input.network,
        level,
        isNarrowed,
        timezone,
        ...(input.adAccountId === undefined
          ? {}
          : { adAccountId: input.adAccountId }),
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
  // Each family counts from its own start: a range that begins before its
  // marker is read from the marker, and one wholly before it is not read.
  const conversationsFrom = countedStartOf(countedSince, days, retentionCutoff)
  const ordersFrom = countedStartOf(ordersCountedSince, days, retentionCutoff)
  const coverage = {
    ...coverageOf(countedSince, days.from, retentionCutoff),
    countedFrom: conversationsFrom?.toISOString() ?? null,
  }
  const orderCoverage = {
    ...coverageOf(ordersCountedSince, days.from, retentionCutoff),
    countedFrom: ordersFrom?.toISOString() ?? null,
  }
  const counted = {
    conversations: conversationsFrom !== null,
    orders: ordersFrom !== null,
  }

  // Every fact and phone read of the conversations uses the same scope, so no read can see a fact another left out.
  const scope: AttributedAdsScope = {
    workspaceId,
    from: conversationsFrom ?? days.from,
    to: days.to,
    network: input.network,
    channel: input.channel,
    inboxIds: input.inboxIds,
    ...(adAccountSelections.length > 0 ? { adAccountSelections } : {}),
  }
  const ordersScope: AttributedAdsScope = {
    ...scope,
    from: ordersFrom ?? days.from,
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
          .countOrders(ordersScope)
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
    scopedAds: [...adFacts, ...pageAdsOf(network, pageIds)],
    conversations,
    orders,
    phoneRows,
  })
  const clickedKeys =
    level === "ad" ? clickedAdKeysByAd(adKeyAliases) : undefined
  const withFactsOrAll = [...drafts.values()].filter(
    (draft) => draft.isInScope || !isNarrowed,
  )
  // The row cap counts the rows of the asked account only (the other accounts are never read).
  const listed = withFactsOrAll.filter(
    (draft) =>
      !isOutsideAccountSelection(draft, level, accountScopedNetworks) &&
      (input.adAccountId === undefined ||
        draft.adAccountId === input.adAccountId),
  )
  // Facts of the rows left out are in the distinct-phone scan unless it is told which rows count.
  const hasHiddenRows = listed.length < withFactsOrAll.length
  if (listed.length > MAX_ATTRIBUTED_ADS_ROWS) {
    return {
      report: { state: "tooLarge", reason: "tooManyRows" },
      metaSources: undefined,
    }
  }
  const rows = listed.map((draft) => toRow(draft, counted, clickedKeys))
  const matching = matchingRows(rows, input)
  // The counts ignore the status filter itself: they are the options' numbers.
  const statusCounts = statusCountsOf(
    matchingRows(rows, { ...input, status: "all" }),
  )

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
    report: {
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
      statusCounts,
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
    },
    metaSources: network.metaSources,
  }
}
