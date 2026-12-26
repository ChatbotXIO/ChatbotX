import {
  campaignTreeLevels,
  campaignTreeSortKeys,
  MAX_CAMPAIGN_TREE_SEARCH_LENGTH,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import { advertisingNetworks } from "@chatbotx.io/database/partials"
import {
  createParser,
  parseAsInteger,
  parseAsNumberLiteral,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs"
import { PER_PAGE_OPTIONS } from "./ads-overview-search-params"

/** The status choices of the page; the default (none chosen) is "all but deleted". */
export const CAMPAIGNS_STATUS_CHOICES = [
  "active",
  "paused",
  "inReview",
  "rejected",
  "withIssues",
  "archived",
  "unlisted",
  "deleted",
] as const

const parsePage = createParser<number>({
  parse: (value) => {
    const page = parseAsInteger.parse(value)
    return page !== null && page >= 1 ? page : null
  },
  serialize: String,
})

/** The API cuts nothing, so a longer URL value is cut here instead of blocking the list. */
const parseSearch = createParser<string>({
  parse: (value) => value.slice(0, MAX_CAMPAIGN_TREE_SEARCH_LENGTH),
  serialize: String,
})

/** The Campaigns tab's URL state: defaults stay out of the URL; every filter change starts again at page 1. */
export const adsCampaignsParsers = {
  level: parseAsStringLiteral(campaignTreeLevels.options).withDefault(
    "campaign",
  ),
  network: parseAsStringLiteral(advertisingNetworks.options),
  adAccountId: parseAsString,
  status: parseAsStringLiteral(CAMPAIGNS_STATUS_CHOICES),
  q: parseSearch,
  sort: parseAsStringLiteral(campaignTreeSortKeys.options).withDefault("name"),
  dir: parseAsStringLiteral(["asc", "desc"] as const).withDefault("asc"),
  page: parsePage.withDefault(1),
  perPage: parseAsNumberLiteral(PER_PAGE_OPTIONS).withDefault(
    PER_PAGE_OPTIONS[0],
  ),
}
