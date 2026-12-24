import { z } from "zod"

/**
 * Ref prefix of an Ads tracking link: `at_<base62 link id>`. Shared by the ref
 * encoder (business) and the channels that read it from a carrier of their
 * own (Zalo `dynamic_param`).
 */
export const ADS_TRACKING_LINK_REF_PREFIX = "at_"

/**
 * `referral.source` on a Messenger/Instagram ad referral — Meta's own
 * `messaging_referrals` vocabulary, stored verbatim by `normalizeMetaAdReferral`.
 *
 * WhatsApp is deliberately absent. Its referral carries `source_type`, whose
 * value set Meta does not document: every webhook reference writes it as a
 * literal `"ad"` with no parameter entry beside the ones it gives `source_id`,
 * `source_url` and the rest. Keying a query on a value list we cannot cite
 * would risk dropping paid conversations, which is the opposite of the intent —
 * so WhatsApp attribution stays on `ctwa_clid`, the field Meta does document.
 */
export const metaReferralSources = z.enum(["ADS", "SHORTLINK"])
export type MetaReferralSource = z.infer<typeof metaReferralSources>

/**
 * `referral.type` on a Messenger/Instagram referral. Meta documents
 * `OPEN_THREAD` as the only value for `messaging_referrals` and for the ad
 * referral nested in a `messages` event.
 */
export const metaReferralTypes = z.enum(["OPEN_THREAD"])
export type MetaReferralType = z.infer<typeof metaReferralTypes>

/** The `referral.source` value that means "this came from a PAID ad". */
export const PAID_AD_REFERRAL_SOURCE = {
  meta: metaReferralSources.enum.ADS,
} as const

export type PaidAdReferralSource =
  (typeof PAID_AD_REFERRAL_SOURCE)[keyof typeof PAID_AD_REFERRAL_SOURCE]

/**
 * Every "this came from a paid ad" `referral.source`, for callers that test a
 * single already-loaded referral rather than building SQL per channel
 * (`resolveAdReferral`). Derived from the map above so the two cannot drift.
 */
export const PAID_AD_REFERRAL_SOURCES: readonly PaidAdReferralSource[] =
  Object.values(PAID_AD_REFERRAL_SOURCE)

/**
 * `referral.source` on a TikTok referral, written by the TikTok channel from
 * its `im_referral_msg` webhook (a user entering the DM from a Click-to-Message
 * ad, or from a TikTok.me link).
 *
 * Deliberately NOT in {@link PAID_AD_REFERRAL_SOURCE}: that list drives the
 * Meta funnels (the `fromCtwaAd` filter, CTWA retarget audiences, the Meta Ads
 * dashboard and CAPI attribution). A TikTok ad is not a Meta ad, so a TikTok
 * click must never be counted, retargeted or reported to Meta. TikTok clicks
 * reach the channel-agnostic ad touch log (`ContactReferralEvent`, provider
 * `tiktok`) instead.
 */
export const TIKTOK_REFERRAL_SOURCE = {
  ad: "TIKTOK_ADS",
  shortLink: "TIKTOK_SHORTLINK",
} as const

/** Whether a referral is a TikTok ad click that names its ad. */
export const isTiktokAdReferral = (
  referral: { source?: string | null; adId?: string | null } | null | undefined,
): boolean =>
  referral?.source === TIKTOK_REFERRAL_SOURCE.ad &&
  typeof referral.adId === "string" &&
  referral.adId !== ""

/** What the Inbox may show about a TikTok ad click: the ad, never the raw payload. */
export type TiktokAdReferralSummary = {
  adId: string
  adTitle: string | null
  /** TikTok's player link for the ad video (`embed_url`); missing when the video is private. */
  sourceUrl: string | null
}

/** The TikTok ad a contact inbox came from, or null when it did not come from one. */
export const resolveTiktokAdReferral = (
  referral:
    | {
        source?: string | null
        adId?: string | null
        adTitle?: string | null
        sourceUrl?: string | null
      }
    | null
    | undefined,
): TiktokAdReferralSummary | null => {
  if (!(referral && isTiktokAdReferral(referral) && referral.adId)) {
    return null
  }
  return {
    adId: referral.adId,
    adTitle: referral.adTitle ?? null,
    sourceUrl: referral.sourceUrl ?? null,
  }
}
