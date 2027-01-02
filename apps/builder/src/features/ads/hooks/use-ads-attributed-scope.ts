import {
  ATTRIBUTED_ADS_DEFAULT_SORT,
  type AttributedAdsLevel,
  type AttributedAdsSortKey,
  MONEY_SORT_KEYS,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { useQueryStates } from "nuqs"
import { useCallback, useEffect } from "react"
import { WHOLE_DAY_HOURS } from "../lib/ads-time-report"
import {
  ATTRIBUTED_DEFAULT_STATUS,
  adsAttributedParsers,
} from "../schema/ads-attributed-search-params"
import {
  type AdsFactReportInboxOption,
  useAdsFactReportRange,
} from "./use-ads-fact-report-range"

type Params = ReturnType<typeof useQueryStates<typeof adsAttributedParsers>>[0]
type Sort = { key: AttributedAdsSortKey; direction: "asc" | "desc" }

/** Where a drill-down goes: a level, narrowed to a campaign and maybe an ad set. */
export type AdsDrillTarget = {
  level: AttributedAdsLevel
  campaignId: string | null
  adSetId: string | null
  creative?: string | null
}

const DEFAULT_SORT: Sort = {
  key: ATTRIBUTED_ADS_DEFAULT_SORT.sortBy,
  direction: ATTRIBUTED_ADS_DEFAULT_SORT.sortDirection,
}

/** Only Meta has ad accounts (no network picked means every network, Meta's included). */
const hasAdAccounts = (network: Params["network"]): boolean =>
  network === null || network === "meta"

/** The URL's sort, or the default when an amount sort has no currency to compare in. */
const effectiveSortOf = (params: Params): Sort =>
  MONEY_SORT_KEYS.has(params.sort) && !params.sortCurrency
    ? DEFAULT_SORT
    : { key: params.sort, direction: params.dir }

/**
 * The Ads page's URL state and what it asks `getAttributedAds` for. The URL
 * is the only source of truth: the range's days are cut in the workspace
 * timezone (hours from a link are kept, the report widens them to whole days),
 * unknown inboxes are dropped, and every change but the page starts again at
 * page 1. A tab or a drill-down is a new history entry, so Back returns to the
 * level and rows before it with the same filters, columns and sort.
 */
export function useAdsAttributedScope(
  inboxOptions: readonly AdsFactReportInboxOption[],
  workspaceTimezone: string,
) {
  const [params, setParams] = useQueryStates(adsAttributedParsers, {
    clearOnDefault: true,
  })
  const factRange = useAdsFactReportRange(
    params,
    inboxOptions,
    workspaceTimezone,
  )
  const { range, rangeClamped, instants, inboxIds } = factRange
  const filterCount = factRange.filterCount + (params.onlyConversations ? 1 : 0)
  const sort = effectiveSortOf(params)
  // Meta accounts only: another network's rows have none, so the account is dropped (here and, by the effect, from the URL), also from a link.
  const isAccountApplicable = hasAdAccounts(params.network)
  const adAccountId = isAccountApplicable ? params.account : null
  const hasStaleAccount = !isAccountApplicable && params.account !== null
  useEffect(() => {
    if (hasStaleAccount) {
      setParams({ account: null })
    }
  }, [hasStaleAccount, setParams])
  /** Table params restart at page 1 unless the page is what changed. */
  const setTable = (patch: Partial<Params>) => setParams({ page: 1, ...patch })
  /** A level or drill-down change: page 1, and a history entry Back returns from. */
  const navigate = (target: AdsDrillTarget) =>
    setParams({ page: 1, ...target }, { history: "push" })
  // A creative narrows the ads only: another level shows none of it.
  const creativeId = params.level === "ad" ? params.creative : null
  const drilled = params.campaignId !== null || params.adSetId !== null
  /**
   * An amount sort whose currency the report does not have (e.g. USD after
   * picking a network with EUR rows only): `currency`, the report's first, or
   * the default sort when it has none. Back to page 1.
   */
  const fitSortCurrency = useCallback(
    (currency: string | null) =>
      setParams({
        page: 1,
        ...(currency
          ? { sortCurrency: currency }
          : {
              sort: DEFAULT_SORT.key,
              dir: DEFAULT_SORT.direction,
              sortCurrency: null,
            }),
      }),
    [setParams],
  )

  return {
    params,
    range,
    rangeClamped,
    inboxIds,
    filterCount,
    sort,
    hasFilters:
      filterCount > 0 ||
      Boolean(params.q) ||
      params.network !== null ||
      adAccountId !== null ||
      creativeId !== null ||
      params.status !== ATTRIBUTED_DEFAULT_STATUS ||
      drilled,
    adAccountId,
    creativeId,
    isAccountApplicable,
    input: {
      from: instants.from,
      to: instants.to,
      level: params.level,
      campaignId: params.campaignId ?? undefined,
      adSetId: params.adSetId ?? undefined,
      network: params.network ?? undefined,
      adAccountId: adAccountId ?? undefined,
      creativeId: creativeId ?? undefined,
      status: params.status,
      channel: params.channel ?? undefined,
      inboxIds: inboxIds.length > 0 ? inboxIds : undefined,
      search: params.q ?? undefined,
      withConversationsOnly: params.onlyConversations,
      sortBy: sort.key,
      sortDirection: sort.direction,
      sortCurrency: MONEY_SORT_KEYS.has(sort.key)
        ? (params.sortCurrency ?? undefined)
        : undefined,
      page: params.page,
      perPage: params.perPage,
    },
    setTable,
    setPage: (patch: { page: number } | { perPage: Params["perPage"] }) =>
      "page" in patch ? setParams(patch) : setTable(patch),
    /** A new day range drops the hours a link brought: the page picks whole days. */
    setRange: (next: { from: string; to: string }) =>
      setTable({ ...next, ...WHOLE_DAY_HOURS }),
    /** A tab shows the whole level: it leaves the campaign and ad set drilled into. */
    setLevel: (level: AttributedAdsLevel) =>
      navigate({ level, campaignId: null, adSetId: null, creative: null }),
    drillInto: navigate,
    /** Back to the whole level, keeping the other filters. */
    clearDrill: () =>
      navigate({ level: params.level, campaignId: null, adSetId: null }),
    clearCreative: () => setTable({ creative: null }),
    /** A creative is a Meta one: another network drops it. */
    setNetwork: (network: Params["network"]) =>
      setTable({
        network,
        ...(hasAdAccounts(network) ? {} : { creative: null }),
      }),
    /** The drilled campaign, ad set and creative may belong to the old account: they go. */
    setAdAccount: (account: Params["account"]) =>
      setTable({ account, campaignId: null, adSetId: null, creative: null }),
    setStatus: (status: Params["status"]) => setTable({ status }),
    /** The inboxes belong to the channel: a new channel starts with none. */
    setChannel: (channel: Params["channel"]) =>
      setTable({ channel, inboxIds: [] }),
    setInboxes: (ids: string[]) => setTable({ inboxIds: ids }),
    setOnlyConversations: (value: boolean) =>
      setTable({ onlyConversations: value }),
    setSearch: (q: string | null) => setTable({ q }),
    /** Same column again flips the direction; a new column starts largest first. */
    sortBy: (key: AttributedAdsSortKey, currency?: string) =>
      setTable({
        sort: key,
        dir: sort.key === key && sort.direction === "desc" ? "asc" : "desc",
        ...(currency ? { sortCurrency: currency } : {}),
      }),
    setSortCurrency: (currency: string) => setTable({ sortCurrency: currency }),
    fitSortCurrency,
    clearFilters: () =>
      setTable({
        campaignId: null,
        adSetId: null,
        creative: null,
        channel: null,
        inboxIds: [],
        onlyConversations: false,
        q: null,
        network: null,
        account: null,
        status: ATTRIBUTED_DEFAULT_STATUS,
      }),
    clearMoreFilters: () =>
      setTable({ channel: null, inboxIds: [], onlyConversations: false }),
  }
}

export type AdsAttributedScope = ReturnType<typeof useAdsAttributedScope>
