import { contactActivityAdProviders } from "@chatbotx.io/database/partials"
import { channelTypes } from "@chatbotx.io/utils/channel"
import {
  parseAsArrayOf,
  parseAsNumberLiteral,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs"
import { FROM_HOURS, TO_HOURS, WHOLE_DAY_HOURS } from "../lib/ads-time-report"
import { adsPageParsers } from "./ads-overview-search-params"

/** The Time tab's URL state: the Ads page range and its hours, plus the bucket, network, channel and inboxes. Defaults stay out of the URL. */
export const adsTimeParsers = {
  from: adsPageParsers.from,
  to: adsPageParsers.to,
  /** The range's first hour of `from`, in the workspace timezone. */
  fromHour: parseAsNumberLiteral(FROM_HOURS).withDefault(
    WHOLE_DAY_HOURS.fromHour,
  ),
  /** The range's end hour of `to`, exclusive: 24 is the end of the day. */
  toHour: parseAsNumberLiteral(TO_HOURS).withDefault(WHOLE_DAY_HOURS.toHour),
  bucket: parseAsStringLiteral(["day", "hour"] as const).withDefault("day"),
  network: parseAsStringLiteral(contactActivityAdProviders.options),
  channel: parseAsStringLiteral(channelTypes.options),
  inboxIds: parseAsArrayOf(parseAsString).withDefault([]),
}
