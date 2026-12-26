import type { ListCampaignTreeInput } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { useQueryStates } from "nuqs"
import { adsCampaignsParsers } from "../schema/ads-campaigns-search-params"

type Params = ReturnType<typeof useQueryStates<typeof adsCampaignsParsers>>[0]

/** What the status choice asks the list for: "no longer listed" and "deleted" are presence, not a status. */
const statusFilterOf = (
  status: Params["status"],
): Pick<ListCampaignTreeInput, "status" | "presence"> => {
  switch (status) {
    case null:
      return { status: "any", presence: "notDeleted" }
    case "unlisted":
      return { status: "any", presence: "unlisted" }
    case "deleted":
      return { status: "deleted", presence: "all" }
    default:
      return { status, presence: "notDeleted" }
  }
}

/** The Campaigns tab's URL state and what it asks `listCampaignTree` for: every change but the page starts again at page 1. */
export function useAdsCampaignsScope() {
  const [params, setParams] = useQueryStates(adsCampaignsParsers, {
    clearOnDefault: true,
  })
  const setFilter = (patch: Partial<Params>) => setParams({ page: 1, ...patch })
  return {
    params,
    hasFilters:
      params.network !== null ||
      params.adAccountId !== null ||
      params.status !== null ||
      Boolean(params.q),
    input: {
      level: params.level,
      network: params.network ?? undefined,
      adAccountId: params.adAccountId ?? undefined,
      ...statusFilterOf(params.status),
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
