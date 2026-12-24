import {
  type AttributedAdsSortKey,
  MONEY_SORT_KEYS,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { useQueryStates } from "nuqs"
import { useCallback, useMemo } from "react"
import { zonedToday } from "../lib/ads-date-key"
import {
  rangeHours,
  timeReportInstants,
  usableInboxIds,
  WHOLE_DAY_HOURS,
} from "../lib/ads-time-report"
import { adsAttributedParsers } from "../schema/ads-attributed-search-params"
import { resolveAdsRange } from "../schema/ads-overview-search-params"
import type { AdsTimeInboxOption } from "./use-ads-time-scope"

type Params = ReturnType<typeof useQueryStates<typeof adsAttributedParsers>>[0]
type Sort = { key: AttributedAdsSortKey; direction: "asc" | "desc" }

const DEFAULT_SORT: Sort = { key: "closedOrders", direction: "desc" }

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
 * page 1.
 */
export function useAdsAttributedScope(
  inboxOptions: readonly AdsTimeInboxOption[],
  workspaceTimezone: string,
) {
  const [params, setParams] = useQueryStates(adsAttributedParsers, {
    clearOnDefault: true,
  })
  const { clamped: rangeClamped, ...range } = resolveAdsRange(
    params,
    zonedToday(workspaceTimezone),
  )
  const hours = rangeHours(range, params)
  const instants = timeReportInstants({ ...range, ...hours }, workspaceTimezone)
  const knownIds = useMemo(
    () => new Set(inboxOptions.map((option) => option.id)),
    [inboxOptions],
  )
  const inboxIds = usableInboxIds(params.inboxIds, knownIds)
  const filterCount =
    (params.channel ? 1 : 0) +
    (inboxIds.length > 0 ? 1 : 0) +
    (params.onlyConversations ? 1 : 0)
  const sort = effectiveSortOf(params)
  /** Table params restart at page 1 unless the page is what changed. */
  const setTable = (patch: Partial<Params>) => setParams({ page: 1, ...patch })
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
    hasFilters: filterCount > 0 || Boolean(params.q) || params.network !== null,
    input: {
      from: instants.from,
      to: instants.to,
      level: params.level,
      network: params.network ?? undefined,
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
    setLevel: (level: Params["level"]) => setTable({ level }),
    setNetwork: (network: Params["network"]) => setTable({ network }),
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
        channel: null,
        inboxIds: [],
        onlyConversations: false,
        q: null,
        network: null,
      }),
    clearMoreFilters: () =>
      setTable({ channel: null, inboxIds: [], onlyConversations: false }),
  }
}

export type AdsAttributedScope = ReturnType<typeof useAdsAttributedScope>
