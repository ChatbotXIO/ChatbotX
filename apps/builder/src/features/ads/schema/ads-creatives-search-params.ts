import {
  CREATIVE_SORT_KEYS,
  CREATIVE_STATUS_FILTERS,
  type CreativeStatusFilter,
} from "@chatbotx.io/business/ads-creatives/schema"
import { parseAsStringLiteral } from "nuqs"
import { adsAttributedParsers } from "./ads-attributed-search-params"
import { adsPageParsers } from "./ads-overview-search-params"

/** What the status filter shows when the URL has none (or a malformed one): the API's own default. */
export const CREATIVES_DEFAULT_STATUS: CreativeStatusFilter = "allButDeleted"

/** What the cards are ranked by when the URL has no (or an unknown) sort. */
export const CREATIVES_DEFAULT_SORT = "spend"

/**
 * The Creatives page's URL state: the range (hours only from a link), the one
 * Meta ad account, status, channel, inboxes, search, sort and page. Defaults
 * stay out of the URL; a malformed value reads as absent.
 */
export const adsCreativesParsers = {
  from: adsAttributedParsers.from,
  to: adsAttributedParsers.to,
  fromHour: adsAttributedParsers.fromHour,
  toHour: adsAttributedParsers.toHour,
  /** The Meta ad account; absent = the first reporting account. */
  account: adsAttributedParsers.account,
  status: parseAsStringLiteral(CREATIVE_STATUS_FILTERS).withDefault(
    CREATIVES_DEFAULT_STATUS,
  ),
  channel: adsAttributedParsers.channel,
  inboxIds: adsAttributedParsers.inboxIds,
  q: adsAttributedParsers.q,
  sort: parseAsStringLiteral(CREATIVE_SORT_KEYS).withDefault(
    CREATIVES_DEFAULT_SORT,
  ),
  /** Absent = best first for the sort key. */
  dir: parseAsStringLiteral(["asc", "desc"] as const),
  /** The currency a revenue sort compares in (ISO 4217). */
  sortCurrency: adsPageParsers.currency,
  page: adsPageParsers.page,
}
