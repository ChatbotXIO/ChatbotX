import {
  adReportSortKeySchema,
  adStatusSchema,
  CURRENCY_RE,
  MAX_SEARCH_LENGTH,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { campaignSortKeySchema } from "@chatbotx.io/business/ads-analytics/campaign-performance-report-schema"
import {
  isValidDateKey,
  MAX_ADS_ANALYTICS_RANGE_DAYS,
  rangeDays,
} from "@chatbotx.io/business/ads-analytics/date-range"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import {
  createParser,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsInteger,
  parseAsNumberLiteral,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs"
import { parseLocalDateKey, toLocalDateKey } from "../lib/ads-date-key"

const DEFAULT_RANGE_DAYS = 30
export const PER_PAGE_OPTIONS = [25, 50, 100] as const

/** A 1-based page: zero, negative and non-numeric values fall back to the default. */
const parsePage = createParser<number>({
  parse: (value) => {
    const page = parseAsInteger.parse(value)
    return page !== null && page >= 1 ? page : null
  },
  serialize: String,
})

/** An ISO 4217 code as the reports accept it; anything else reads as absent. */
const parseCurrency = createParser<string>({
  parse: (value) => (CURRENCY_RE.test(value) ? value : null),
  serialize: String,
})

/** The report refuses a longer search, so a longer URL value is cut instead of blocking the report. */
const parseSearch = createParser<string>({
  parse: (value) => value.slice(0, MAX_SEARCH_LENGTH),
  serialize: String,
})

/** A real "YYYY-MM-DD" calendar day; anything else (a time, a bad day) reads as absent, so the default range applies. */
const parseDateKey = createParser<string>({
  parse: (value) => (isValidDateKey(value) ? value : null),
  serialize: String,
})

/** The status filter's "all but deleted" default is the absence of a status. */
export const adsPageParsers = {
  from: parseDateKey,
  to: parseDateKey,
  /** Absent = All ad accounts (of one currency, see `currency`). */
  adAccountId: parseAsString,
  /** Only with All ad accounts: the currency to sum over. Absent = the server's default. */
  currency: parseCurrency,
  /** Only with a channel: the inboxes whose conversations are counted. Empty = every inbox. */
  inboxIds: parseAsArrayOf(parseAsString).withDefault([]),
  channel: parseAsStringLiteral(adsEligibleChannelTypes.options),
  q: parseSearch,
  status: parseAsStringLiteral(adStatusSchema.options),
  onlyConversations: parseAsBoolean.withDefault(false),
  sort: parseAsStringLiteral(adReportSortKeySchema.options).withDefault(
    "spend",
  ),
  dir: parseAsStringLiteral(["asc", "desc"] as const).withDefault("desc"),
  page: parsePage.withDefault(1),
  perPage: parseAsNumberLiteral(PER_PAGE_OPTIONS).withDefault(
    PER_PAGE_OPTIONS[0],
  ),
  snapshotId: parseAsString,
}

/** The ad network the Ads page shows; Meta is the default and stays out of the URL. */
export const adsNetworkParser = parseAsStringLiteral([
  "meta",
  "google",
] as const).withDefault("meta")

/** The Google campaign table: the date range, search, paging and snapshot of the ad table, with its own sort keys. */
export const adsCampaignParsers = {
  from: adsPageParsers.from,
  to: adsPageParsers.to,
  q: adsPageParsers.q,
  sort: parseAsStringLiteral(campaignSortKeySchema.options).withDefault(
    "spend",
  ),
  dir: adsPageParsers.dir,
  page: adsPageParsers.page,
  perPage: adsPageParsers.perPage,
  snapshotId: adsPageParsers.snapshotId,
}

const isUsableDay = (key: string | null): key is string =>
  key !== null && isValidDateKey(key)

/** The last `days` calendar days ending today, as local date keys. */
export function lastDaysRange(
  days: number,
  now = new Date(),
): { from: string; to: string } {
  const start = new Date(now)
  start.setDate(start.getDate() - (days - 1))
  return { from: toLocalDateKey(start), to: toLocalDateKey(now) }
}

/**
 * The URL's range, or Last 30 days when it is absent or reversed; a future end
 * is clamped to today. A range longer than the 366-day limit keeps its end and
 * starts 365 days earlier (`clamped: true`), as the old Analytics dashboard did.
 */
export function resolveAdsRange(
  params: { from: string | null; to: string | null },
  now = new Date(),
): { from: string; to: string; clamped: boolean } {
  const fallback = { ...lastDaysRange(DEFAULT_RANGE_DAYS, now), clamped: false }
  const today = fallback.to
  if (!(isUsableDay(params.from) && isUsableDay(params.to))) {
    return fallback
  }
  const to = params.to > today ? today : params.to
  if (params.from > to) {
    return fallback
  }
  if (rangeDays(params.from, to) <= MAX_ADS_ANALYTICS_RANGE_DAYS) {
    return { from: params.from, to, clamped: false }
  }
  const start = parseLocalDateKey(to)
  start.setDate(start.getDate() - (MAX_ADS_ANALYTICS_RANGE_DAYS - 1))
  return { from: toLocalDateKey(start), to, clamped: true }
}
