import {
  CREATIVE_SORT_KEYS,
  CREATIVE_STATUS_FILTERS,
  DEFAULT_CREATIVE_SORT,
  DEFAULT_CREATIVE_STATUS,
} from "@chatbotx.io/business/ads-creatives/schema"
import { parseAsStringLiteral } from "nuqs"
import { adsAttributedParsers } from "./ads-attributed-search-params"
import { adsPageParsers } from "./ads-overview-search-params"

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
    DEFAULT_CREATIVE_STATUS,
  ),
  channel: adsAttributedParsers.channel,
  inboxIds: adsAttributedParsers.inboxIds,
  q: adsAttributedParsers.q,
  sort: parseAsStringLiteral(CREATIVE_SORT_KEYS).withDefault(
    DEFAULT_CREATIVE_SORT,
  ),
  /** Absent = best first for the sort key. */
  dir: parseAsStringLiteral(["asc", "desc"] as const),
  /** The currency a revenue sort compares in (ISO 4217). */
  sortCurrency: adsPageParsers.currency,
  page: adsPageParsers.page,
}
