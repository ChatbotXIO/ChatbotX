import type { z } from "zod"
import { contactActivityAdProviders } from "./contact-activity"

/**
 * The ad networks a tracking link is made for: the ones whose reports we
 * cannot read (Zalo Ads, LINE Ads, Telegram Ads). Their clicks and typed-in
 * cost are all we know of them. A network we read (Meta, Google) or will read
 * (TikTok) keeps its own numbers, so a typed cost would count its spend twice.
 */
export const adsTrackingLinkNetworks = contactActivityAdProviders.extract([
  "zalo",
  "line",
  "telegram",
])
export type AdsTrackingLinkNetwork = z.infer<typeof adsTrackingLinkNetworks>

/** Ref prefix of a tracking link: `at_<base62 link id>` (see `encodeRef`). */
export const ADS_TRACKING_LINK_REF_PREFIX = "at_"

/**
 * The ad key a tracking-link click is logged with (`ContactReferralEvent.adId`):
 * `at:<link id>`. Never a network's ad id, so it cannot meet one.
 */
export const adsTrackingLinkAdKey = (linkId: string): string => `at:${linkId}`

/** Longest tracking link name (the prototype's form allows 60). */
export const ADS_TRACKING_LINK_NAME_MAX_LENGTH = 60
/** Longest campaign name a seller may type for a tracking link. */
export const ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH = 120
/** Longest span of one cost entry, in days. */
export const ADS_COST_ENTRY_MAX_DAYS = 366
