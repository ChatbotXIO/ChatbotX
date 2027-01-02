import { resolveTimezone } from "../ads-analytics/date-range"
import { resolveReportingSources } from "../ads-analytics/reporting-sources"
import { LIVE_ANSWER_PROVENANCE } from "../ads-analytics/stored-insights/provenance"
import { buildAdsAttributedAds } from "../ads-attribution/attributed-ads"
import { statusGroupOfRow } from "../ads-attribution/attributed-ads-rows"
import type { AttributedAdsNetworkCoverage } from "../ads-attribution/attributed-ads-schema"
import { ConversionsRequestError } from "../conversions/errors"
import {
  type CreativeDetails,
  NOT_LOADED,
  readCreativeDetails,
} from "./details"
import { readCreativeFatigue } from "./fatigue"
import {
  type CreativeGroup,
  creativeNumbersOf,
  creativeStateOf,
  creativeStatusCountsOf,
  groupRowsByCreative,
  type MetricsContext,
  matchesCreativeSearch,
  matchesCreativeStatus,
} from "./group"
import { CREATIVE_RANKING_RULES, rankCreatives } from "./ranking"
import {
  type AdsCreative,
  type AdsCreatives,
  type AdsCreativesFailure,
  type AdsCreativesInput,
  adsCreativesInputSchema,
  MAX_CREATIVE_ADS_LISTED,
  type ParsedAdsCreativesInput,
  type ReadyAdsCreatives,
} from "./schema"

type Coverage = AttributedAdsNetworkCoverage

const UNAVAILABLE = {
  state: "unavailable",
  reason: "providerUnavailable",
} as const

/**
 * The failure state of the chosen account's Meta coverage, or null when its
 * numbers are in. `connected` is ready (an older read served while Meta fails
 * now is `isStale`, still ready). `partial` with no excluded account means a
 * connection's account list was incomplete but this account was read: ready.
 * A range Meta no longer keeps is the caller's input, as in the ad report.
 */
export function failureOfCoverage(
  coverage: Coverage | undefined,
): AdsCreativesFailure | null {
  if (!coverage || coverage.state === "notConnected") {
    return { state: "notConnected" }
  }
  if (
    coverage.state === "connected" ||
    (coverage.state === "partial" && (coverage.excludedAccountCount ?? 0) === 0)
  ) {
    return null
  }
  switch (coverage.reason) {
    case "reconnectRequired":
    case "adAccountNotFound":
      return { state: coverage.reason }
    case "tooManyAds":
    case "tooMuchData":
      return { state: "tooLarge", reason: coverage.reason }
    case "rangeTooOld":
      throw new ConversionsRequestError(
        "rangeTooOld",
        "The date range starts more than 37 months ago. Meta keeps ad insights for 37 months: use a later start date.",
      )
    case "accountThrottled":
    case "appThrottled":
    case "rateLimited":
    case "providerUnavailable":
      return {
        state: "unavailable",
        reason: coverage.reason,
        ...(coverage.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: coverage.retryAfterSeconds }),
      }
    default:
      return UNAVAILABLE
  }
}

/** The same zone, whatever alias each side names it by (`Asia/Saigon`, `Asia/Ho_Chi_Minh`). */
const canonicalZoneOf = (timezone: string): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: timezone }).resolvedOptions()
    .timeZone

const isSameZone = (a: string, b: string): boolean =>
  a === b || canonicalZoneOf(a) === canonicalZoneOf(b)

/** The ad Meta is asked about: the top spender that is not deleted (a lookup never returns a deleted ad), else the top spender. */
const representativeAdOf = (group: CreativeGroup) =>
  group.rows.find((row) => statusGroupOfRow(row) !== "deleted") ?? group.rows[0]

type PageItem = { group: CreativeGroup } & Pick<
  AdsCreative,
  "creativeId" | "metrics" | "ours" | "phonesUnavailable" | "deliveredInRange"
>

const minImpressionsOf = (sortBy: ParsedAdsCreativesInput["sortBy"]) =>
  CREATIVE_RANKING_RULES[sortBy].minImpressions

/**
 * The creatives of one Meta ad account: what each one looks like, the ads
 * that use it, and the summed results of those ads over the range, best first.
 *
 * The per-ad report (`buildAdsAttributedAds`, level ad, Meta, this account)
 * is built first, with no status, search or creative filter (those apply to
 * the groups, not the ads). Order: group by creative, search, `statusCounts`,
 * status filter, totals, sort, page. Only then are the page's creatives looked
 * up on Meta (one representative ad each, cached, admitted like every report
 * read) and their fatigue read from stored numbers, so a page costs no
 * per-ad or per-creative Meta call.
 */
export async function listAdsCreatives(
  raw: AdsCreativesInput,
): Promise<AdsCreatives> {
  const input = adsCreativesInputSchema.parse(raw)
  const { workspaceId, adAccountId } = input
  const built = await buildAdsAttributedAds({
    workspaceId,
    from: input.from,
    to: input.to,
    level: "ad",
    network: "meta",
    adAccountId,
    ...(input.channel === undefined ? {} : { channel: input.channel }),
    ...(input.inboxIds === undefined ? {} : { inboxIds: input.inboxIds }),
    ...(input.phoneCountMode === undefined
      ? {}
      : { phoneCountMode: input.phoneCountMode }),
  })
  if (built.state !== "ready") {
    return built
  }
  const coverage = built.networkCoverage.find(
    (entry) => entry.network === "meta",
  )
  const failure = failureOfCoverage(coverage)
  if (failure) {
    return failure
  }
  const sources = await resolveReportingSources(workspaceId)
  const account = sources.accounts.find((entry) => entry.id === adAccountId)
  if (!(coverage && account)) {
    return { state: "adAccountNotFound" }
  }
  const accountTimezone = resolveTimezone(account.timezone)

  const { groups, withoutCreative } = groupRowsByCreative(built.rows)
  const needle = input.search?.toLowerCase()
  const searched = needle
    ? groups.filter((group) => matchesCreativeSearch(group, needle))
    : groups
  const statusCounts = creativeStatusCountsOf(searched)
  const filtered = searched.filter((group) =>
    matchesCreativeStatus(group, input.status),
  )
  const context: MetricsContext = {
    counted: {
      conversations: built.coverage.countedFrom !== null,
      orders: built.orderCoverage.countedFrom !== null,
    },
    phoneCountMode: built.phoneCountMode,
    isConversationsComplete: built.coverage.complete,
    isSameTimezone: isSameZone(built.timezone, accountTimezone),
  }
  const totals = creativeNumbersOf(
    filtered.flatMap((group) => group.rows),
    context,
  )
  const sortDirection =
    input.sortDirection ?? CREATIVE_RANKING_RULES[input.sortBy].bestFirst
  const ranked = rankCreatives(
    filtered.map(
      (group): PageItem => ({
        creativeId: group.creativeId,
        group,
        ...creativeNumbersOf(group.rows, context),
      }),
    ),
    {
      sortBy: input.sortBy,
      sortDirection,
      sortCurrency: input.sortCurrency,
    },
  )
  const start = (input.page - 1) * input.perPage
  const page = ranked.slice(start, start + input.perPage)

  const [details, fatigues] = await Promise.all([
    page.length === 0
      ? { byCreativeId: new Map(), warning: null }
      : readCreativeDetails({
          workspaceId,
          adAccountId,
          sources,
          requests: page.flatMap(({ group }) => {
            const representative = representativeAdOf(group)
            return representative
              ? [
                  {
                    creativeId: group.creativeId,
                    adId: representative.adKey,
                  },
                ]
              : []
          }),
        }),
    page.length === 0
      ? new Map()
      : readCreativeFatigue({
          workspaceId,
          adAccountId,
          accountTimezone,
          adKeysByCreative: new Map(
            page.map(({ group }) => [
              group.creativeId,
              group.rows.map((row) => row.adKey),
            ]),
          ),
        }),
  ])

  const creatives = page.map((item) => {
    const fatigue = fatigues.get(item.creativeId)
    if (!fatigue) {
      throw new Error(`No fatigue was read for creative ${item.creativeId}`)
    }
    return creativeOf({
      item,
      details: details.byCreativeId.get(item.creativeId) ?? NOT_LOADED,
      fatigue,
    })
  })
  const metaInsights = coverage.insights ?? LIVE_ANSWER_PROVENANCE
  const { reach: _reach, ...insights } = metaInsights
  return {
    state: "ready",
    adAccount: {
      id: account.id,
      name: account.name,
      currency: account.currency,
      timezone: accountTimezone,
    },
    attributionTimezone: built.timezone,
    effectiveRange: built.effectiveRange,
    expandedToWholeDays: built.expandedToWholeDays,
    phoneCountMode: built.phoneCountMode,
    coverage: built.coverage,
    orderCoverage: built.orderCoverage,
    isStale: coverage.isStale,
    dataAsOf: coverage.dataAsOf ?? built.dataAsOf,
    source: {
      state: coverage.state === "connected" ? "connected" : "partial",
      dataAsOf: coverage.dataAsOf,
      isStale: coverage.isStale,
      metricBasis: "summedAds",
      insights,
    },
    statusCounts,
    totals: { currency: account.currency, ...totals },
    adsWithoutCreative: withoutCreative,
    rankRule: {
      sortBy: input.sortBy,
      minImpressions: minImpressionsOf(input.sortBy),
    },
    detailsWarning: details.warning,
    creatives,
    page: input.page,
    perPage: input.perPage,
    totalCount: ranked.length,
    pageCount: Math.ceil(ranked.length / input.perPage),
  } satisfies ReadyAdsCreatives
}

type RankedCreative = ReturnType<typeof rankCreatives<PageItem>>[number]

function creativeOf(input: {
  item: RankedCreative
  details: CreativeDetails
  fatigue: AdsCreative["fatigue"]
}): AdsCreative {
  const { item, details } = input
  const { group } = item
  return {
    creativeId: group.creativeId,
    name: group.name,
    ...details.content,
    detailsStatus: details.status,
    state: group.state,
    deliveredInRange: item.deliveredInRange,
    ads: {
      count: group.rows.length,
      items: group.rows.slice(0, MAX_CREATIVE_ADS_LISTED).map((row) => ({
        adKey: row.adKey,
        name: row.name,
        state: creativeStateOf([row]),
      })),
    },
    metrics: item.metrics,
    ours: item.ours,
    phonesUnavailable: item.phonesUnavailable,
    rankEligible: item.rankEligible,
    rankReason: item.rankReason,
    fatigue: input.fatigue,
  }
}
