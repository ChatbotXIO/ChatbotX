import type { CreativeSortKey } from "@chatbotx.io/business/ads-creatives/schema"
import { useQueryStates } from "nuqs"
import { useCallback } from "react"
import { bestFirstOf } from "../lib/ads-creatives"
import { WHOLE_DAY_HOURS } from "../lib/ads-time-report"
import {
  adsCreativesParsers,
  CREATIVES_DEFAULT_SORT,
  CREATIVES_DEFAULT_STATUS,
} from "../schema/ads-creatives-search-params"
import {
  type AdsFactReportInboxOption,
  useAdsFactReportRange,
} from "./use-ads-fact-report-range"

type Params = ReturnType<typeof useQueryStates<typeof adsCreativesParsers>>[0]

/**
 * The Creatives page's URL state and what it asks `adsAPI.listCreatives` for.
 * The URL is the only source of truth; every change but the page starts again
 * at page 1. `firstAccountId` (the first reporting account) stands in until the
 * URL names one: the page never reads "every account".
 */
export function useAdsCreativesScope(
  inboxOptions: readonly AdsFactReportInboxOption[],
  workspaceTimezone: string,
  firstAccountId: string | null,
) {
  const [params, setParams] = useQueryStates(adsCreativesParsers, {
    clearOnDefault: true,
  })
  const factRange = useAdsFactReportRange(
    params,
    inboxOptions,
    workspaceTimezone,
  )
  const { range, rangeClamped, instants, inboxIds, filterCount } = factRange
  const adAccountId = params.account ?? firstAccountId
  const direction = params.dir ?? bestFirstOf(params.sort)
  /** Table params restart at page 1 unless the page is what changed. */
  const setTable = (patch: Partial<Params>) => setParams({ page: 1, ...patch })
  /**
   * A revenue sort needs a currency to compare in: the URL's, when the report
   * has it. Until then (or with none) the request ranks by the default key, and
   * `fitSortCurrency` settles the URL once the totals are known.
   */
  const isRevenueReady =
    params.sort !== "revenue" || params.sortCurrency !== null
  const fitSortCurrency = useCallback(
    (currency: string | null) =>
      setParams({
        page: 1,
        ...(currency
          ? { sortCurrency: currency }
          : { sort: CREATIVES_DEFAULT_SORT, dir: null, sortCurrency: null }),
      }),
    [setParams],
  )

  const setPage = useCallback(
    (page: number) => setParams({ page }),
    [setParams],
  )

  return {
    params,
    range,
    rangeClamped,
    inboxIds,
    filterCount,
    adAccountId,
    direction,
    hasFilters:
      filterCount > 0 ||
      Boolean(params.q) ||
      params.status !== CREATIVES_DEFAULT_STATUS,
    /** False until an account is known: the query stays off (its input then names no account). */
    canQuery: adAccountId !== null,
    input: {
      adAccountId: adAccountId ?? "",
      from: instants.from,
      to: instants.to,
      channel: params.channel ?? undefined,
      inboxIds: inboxIds.length > 0 ? inboxIds : undefined,
      status: params.status,
      search: params.q ?? undefined,
      sortBy: isRevenueReady ? params.sort : CREATIVES_DEFAULT_SORT,
      sortDirection: isRevenueReady ? (params.dir ?? undefined) : undefined,
      sortCurrency:
        params.sort === "revenue"
          ? (params.sortCurrency ?? undefined)
          : undefined,
      page: params.page,
    },
    setPage,
    /** A new day range drops the hours a link brought: the page picks whole days. */
    setRange: (next: { from: string; to: string }) =>
      setTable({ ...next, ...WHOLE_DAY_HOURS }),
    setAdAccount: (account: string) => setTable({ account }),
    setStatus: (status: Params["status"]) => setTable({ status }),
    /** The inboxes belong to the channel: a new channel starts with none. */
    setChannel: (channel: Params["channel"]) =>
      setTable({ channel, inboxIds: [] }),
    setInboxes: (ids: string[]) => setTable({ inboxIds: ids }),
    setSearch: (q: string | null) => setTable({ q }),
    /** A new key starts best first, in `currency` when it is a revenue sort. */
    sortBy: (key: CreativeSortKey, currency?: string) =>
      setTable({
        sort: key,
        dir: null,
        ...(currency ? { sortCurrency: currency } : {}),
      }),
    /** Best first and its opposite; best first is the absence of a direction. */
    toggleDirection: () => {
      const next = direction === "asc" ? "desc" : "asc"
      setTable({ dir: next === bestFirstOf(params.sort) ? null : next })
    },
    setSortCurrency: (currency: string) => setTable({ sortCurrency: currency }),
    fitSortCurrency,
    clearFilters: () =>
      setTable({
        channel: null,
        inboxIds: [],
        q: null,
        status: CREATIVES_DEFAULT_STATUS,
      }),
    clearMoreFilters: () => setTable({ channel: null, inboxIds: [] }),
  }
}

export type AdsCreativesScope = ReturnType<typeof useAdsCreativesScope>
