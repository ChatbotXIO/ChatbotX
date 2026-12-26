import {
  type CampaignTreeColumn,
  campaignTreeColumns,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import type { SavedViewConfig } from "@chatbotx.io/business/ads-saved-view/schema"
import type { inferParserType } from "nuqs"
import type { adsCampaignsParsers } from "../schema/ads-campaigns-search-params"

type Params = inferParserType<typeof adsCampaignsParsers>

/** The tab's URL state as a saved view stores it; every column shown is stored as none. */
export const viewOfParams = (
  params: Params,
  visibleColumns: readonly CampaignTreeColumn[],
): SavedViewConfig => ({
  level: params.level,
  network: params.network ?? undefined,
  adAccountId: params.adAccountId ?? undefined,
  status: params.status ?? undefined,
  q: params.q ?? undefined,
  sort: params.sort,
  direction: params.dir,
  columns:
    visibleColumns.length < campaignTreeColumns.options.length
      ? [...visibleColumns]
      : undefined,
})

/**
 * The whole URL state a view restores. What the view leaves out is cleared
 * (null), never kept from the screen before, so a view opens the same list
 * wherever it is opened from; the page starts again at 1.
 */
export const paramsOfView = (
  view: SavedViewConfig,
): Pick<
  Params,
  | "level"
  | "network"
  | "adAccountId"
  | "status"
  | "q"
  | "sort"
  | "dir"
  | "cols"
  | "page"
> => ({
  level: view.level,
  network: view.network ?? null,
  adAccountId: view.adAccountId ?? null,
  status: view.status ?? null,
  q: view.q ?? null,
  sort: view.sort,
  dir: view.direction,
  cols: view.columns?.length ? view.columns : null,
  page: 1,
})
