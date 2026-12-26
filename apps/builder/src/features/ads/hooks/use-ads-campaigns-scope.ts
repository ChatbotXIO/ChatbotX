import {
  type CampaignTreeColumn,
  campaignTreeColumns,
  type ListCampaignTreeInput,
  statusFilterOfChoice,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import type { SavedViewConfig } from "@chatbotx.io/business/ads-saved-view/schema"
import { useQueryStates } from "nuqs"
import { paramsOfView, viewOfParams } from "../lib/ads-campaigns-view-state"
import { adsCampaignsParsers } from "../schema/ads-campaigns-search-params"

type Params = ReturnType<typeof useQueryStates<typeof adsCampaignsParsers>>[0]

/** The Campaigns tab's URL state and what it asks `listCampaignTree` for: every change but the page starts again at page 1. */
export function useAdsCampaignsScope() {
  const [params, setParams] = useQueryStates(adsCampaignsParsers, {
    clearOnDefault: true,
  })
  const setFilter = (patch: Partial<Params>) => setParams({ page: 1, ...patch })
  // Table order, whatever order the URL lists them in; none in the URL: every column.
  // An empty or obsolete `cols` is no choice at all: every column.
  const chosenColumns = campaignTreeColumns.options.filter((column) =>
    params.cols?.includes(column),
  )
  const visibleColumns: readonly CampaignTreeColumn[] =
    chosenColumns.length > 0 ? chosenColumns : campaignTreeColumns.options
  return {
    params,
    visibleColumns,
    hasFilters:
      params.network !== null ||
      params.adAccountId !== null ||
      params.status !== null ||
      Boolean(params.q),
    input: {
      level: params.level,
      network: params.network ?? undefined,
      adAccountId: params.adAccountId ?? undefined,
      ...statusFilterOfChoice(params.status ?? undefined),
      q: params.q ?? undefined,
      sort: params.sort,
      direction: params.dir,
      page: params.page,
      perPage: params.perPage,
    } satisfies Partial<ListCampaignTreeInput>,
    setLevel: (level: Params["level"]) => setFilter({ level }),
    setNetwork: (network: Params["network"]) =>
      // An account belongs to one network: a new network drops it.
      setFilter({ network, adAccountId: null }),
    setAdAccountId: (adAccountId: Params["adAccountId"]) =>
      setFilter({ adAccountId }),
    setStatus: (status: Params["status"]) => setFilter({ status }),
    setSearch: (q: string | null) => setFilter({ q }),
    sortBy: (key: Params["sort"]) =>
      setFilter({
        sort: key,
        dir: params.sort === key && params.dir === "asc" ? "desc" : "asc",
      }),
    setPage: (patch: { page: number } | { perPage: Params["perPage"] }) =>
      "page" in patch ? setParams(patch) : setFilter(patch),
    /** Hides or shows one column; the last one shown stays (a table of only names says nothing). */
    toggleColumn: (column: CampaignTreeColumn) => {
      const shown = visibleColumns.includes(column)
        ? visibleColumns.filter((other) => other !== column)
        : campaignTreeColumns.options.filter(
            (other) => other === column || visibleColumns.includes(other),
          )
      if (shown.length === 0) {
        return
      }
      setParams({
        cols:
          shown.length === campaignTreeColumns.options.length ? null : shown,
      })
    },
    /** The tab's state as a saved view stores it. */
    currentView: () => viewOfParams(params, visibleColumns),
    /** Sets the whole state a view stores, what it leaves out cleared (never merged with the screen before), on page 1. */
    applyView: (view: SavedViewConfig) => setParams(paramsOfView(view)),
    clearFilters: () =>
      setParams({
        network: null,
        adAccountId: null,
        status: null,
        q: null,
        page: 1,
      }),
  }
}

export type AdsCampaignsScope = ReturnType<typeof useAdsCampaignsScope>
