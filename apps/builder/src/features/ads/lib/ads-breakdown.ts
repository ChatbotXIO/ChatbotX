import type {
  BreakdownDimension,
  BreakdownFailureReason,
} from "@chatbotx.io/business/ads-breakdown/schema"
import { formatInTimeZone } from "date-fns-tz"

/** The ranges the panel offers, in days ending today (the ad account's today). */
export const BREAKDOWN_RANGE_DAYS = ["7", "30", "90"] as const
export type BreakdownRangeDays = (typeof BREAKDOWN_RANGE_DAYS)[number]

export const BREAKDOWN_RANGE_KEYS = {
  "7": "ads.breakdown.range.last7",
  "30": "ads.breakdown.range.last30",
  "90": "ads.breakdown.range.last90",
} as const satisfies Record<BreakdownRangeDays, string>

export const BREAKDOWN_DIMENSION_KEYS = {
  age: "ads.breakdown.dimension.age",
  gender: "ads.breakdown.dimension.gender",
  country: "ads.breakdown.dimension.country",
  placement: "ads.breakdown.dimension.placement",
  device: "ads.breakdown.dimension.device",
} as const satisfies Record<BreakdownDimension, string>

export const BREAKDOWN_FAILURE_KEYS = {
  notConnected: "ads.breakdown.unavailable.notConnected",
  reconnectRequired: "ads.breakdown.unavailable.reconnectRequired",
  permissionMissing: "ads.breakdown.unavailable.permissionMissing",
  throttled: "ads.breakdown.unavailable.throttled",
  providerUnavailable: "ads.breakdown.unavailable.providerUnavailable",
  networkNotSupported: "ads.breakdown.unavailable.networkNotSupported",
} as const satisfies Record<BreakdownFailureReason, string>

/** A failure that asking again can fix; "not supported" and a missing connection are not. */
export const isBreakdownRetryable = (reason: BreakdownFailureReason): boolean =>
  reason === "throttled" || reason === "providerUnavailable"

/** The range as the account's own days: today in its time zone (UTC when it has none) and the first day of the range, counted in calendar days (a day with 23 or 25 hours is still one day). */
export function breakdownRangeOf(
  days: BreakdownRangeDays,
  timezone: string | null,
  now: Date,
): { from: string; to: string } {
  const to = formatInTimeZone(now, timezone ?? "UTC", "yyyy-MM-dd")
  const from = new Date(`${to}T00:00:00.000Z`)
  from.setUTCDate(from.getUTCDate() - (Number(days) - 1))
  return { from: from.toISOString().slice(0, 10), to }
}

/** Meta's own words that are translated: a device (`device_platform`) and a placement position (`platform_position`). */
export const BREAKDOWN_VALUE_KEYS = {
  desktop: "ads.breakdown.value.desktop",
  mobile_app: "ads.breakdown.value.mobileApp",
  mobile_web: "ads.breakdown.value.mobileWeb",
  feed: "ads.breakdown.value.feed",
  profile_feed: "ads.breakdown.value.profileFeed",
  video_feeds: "ads.breakdown.value.videoFeeds",
  story: "ads.breakdown.value.story",
  instream_video: "ads.breakdown.value.instreamVideo",
  rewarded_video: "ads.breakdown.value.rewardedVideo",
  marketplace: "ads.breakdown.value.marketplace",
  search: "ads.breakdown.value.search",
  explore: "ads.breakdown.value.explore",
  right_hand_column: "ads.breakdown.value.rightColumn",
  instant_article: "ads.breakdown.value.instantArticle",
} as const satisfies Record<string, `ads.breakdown.value.${string}`>

export type BreakdownValueKey =
  (typeof BREAKDOWN_VALUE_KEYS)[keyof typeof BREAKDOWN_VALUE_KEYS]

/** Meta's platforms and placements named by a brand: the same in every language. */
const BREAKDOWN_BRAND_LABELS: Readonly<Record<string, string>> = {
  facebook: "Facebook",
  instagram: "Instagram",
  messenger: "Messenger",
  threads: "Threads",
  audience_network: "Audience Network",
  an_classic: "Audience Network",
  reels: "Reels",
  facebook_reels: "Facebook Reels",
  instagram_reels: "Instagram Reels",
}

const humanized = (value: string): string => {
  const words = value.replaceAll("_", " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * The text of a row's key: a country by its name in the viewer's language,
 * the network's own words (platform, position, device) translated or made readable, and an
 * age range as it is. Gender goes through `genderLabel` (translated).
 */
export function breakdownRowLabel(input: {
  dimension: BreakdownDimension
  key: string
  locale: string
  genderLabel: (gender: "male" | "female" | "unknown") => string
  unknownLabel: string
  valueLabel: (messageKey: BreakdownValueKey) => string
}): string {
  const wordOf = (value: string): string => {
    if (Object.hasOwn(BREAKDOWN_VALUE_KEYS, value)) {
      return input.valueLabel(
        BREAKDOWN_VALUE_KEYS[value as keyof typeof BREAKDOWN_VALUE_KEYS],
      )
    }
    return Object.hasOwn(BREAKDOWN_BRAND_LABELS, value)
      ? BREAKDOWN_BRAND_LABELS[value]
      : humanized(value)
  }
  const { dimension, key } = input
  if (key === "unknown") {
    return input.unknownLabel
  }
  switch (dimension) {
    case "age":
      return key
    case "gender":
      return key === "male" || key === "female"
        ? input.genderLabel(key)
        : input.genderLabel("unknown")
    case "country":
      try {
        return (
          new Intl.DisplayNames([input.locale], { type: "region" }).of(key) ??
          key
        )
      } catch {
        return key
      }
    case "placement":
      return key
        .split("/")
        .map((part) => (part === "unknown" ? input.unknownLabel : wordOf(part)))
        .join(" · ")
    case "device":
      return wordOf(key)
    default:
      return dimension satisfies never
  }
}
