import {
  ATTRIBUTED_ADS_DEFAULT_SORT,
  attributedAdsLevels,
  attributedAdsSortKeys,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { createParser, parseAsBoolean, parseAsStringLiteral } from "nuqs"
import { adsPageParsers } from "./ads-overview-search-params"
import { adsTimeParsers } from "./ads-time-search-params"

/** The report refuses a longer entity id. */
const MAX_ENTITY_ID_LENGTH = 256

/** A campaign or ad set id as the report takes it; empty or too long reads as absent. */
const parseEntityId = createParser<string>({
  parse: (value) => {
    const id = value.trim()
    return id.length > 0 && id.length <= MAX_ENTITY_ID_LENGTH ? id : null
  },
  serialize: String,
})

/**
 * The Ads page's URL state: the range (its hours only come from a link: the
 * report counts whole days), level, the campaign and ad set drilled into,
 * network, channel, inboxes, search, sort and paging. Defaults stay out of the
 * URL.
 */
export const adsAttributedParsers = {
  from: adsTimeParsers.from,
  to: adsTimeParsers.to,
  fromHour: adsTimeParsers.fromHour,
  toHour: adsTimeParsers.toHour,
  level: parseAsStringLiteral(attributedAdsLevels.options).withDefault("ad"),
  /** Drilled into a campaign: its ad sets (or, without ad sets, its ads). */
  campaignId: parseEntityId,
  /** Drilled into an ad set: its ads. */
  adSetId: parseEntityId,
  network: adsTimeParsers.network,
  channel: adsTimeParsers.channel,
  inboxIds: adsTimeParsers.inboxIds,
  q: adsPageParsers.q,
  onlyConversations: parseAsBoolean.withDefault(false),
  sort: parseAsStringLiteral(attributedAdsSortKeys.options).withDefault(
    ATTRIBUTED_ADS_DEFAULT_SORT.sortBy,
  ),
  dir: adsPageParsers.dir,
  /** The currency an amount sort compares in (ISO 4217). */
  sortCurrency: adsPageParsers.currency,
  page: adsPageParsers.page,
  perPage: adsPageParsers.perPage,
}
