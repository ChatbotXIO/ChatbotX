import { z } from "zod"
import type { ChannelType } from "./channel"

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
 * Name prefix of the tag a channel auto-creates for every paid ad a person
 * arrives from (Messenger: `ad_id.<AD_ID>`). One per ad, so a workspace can
 * hold thousands of them; they are plumbing, not tags a person picks by hand.
 * The label sync writes them and the Inbox composer grid hides them, both
 * reading this map so the two cannot drift. Matching is case-sensitive.
 */
export const AUTO_AD_LABEL_TAG_PREFIXES = {
  messenger: "ad_id.",
} as const satisfies Partial<Record<ChannelType, string>>

/** Every distinct auto ad label prefix, for a "hide these tags" filter. */
export const autoAdLabelTagPrefixes = (): string[] => [
  ...new Set<string>(Object.values(AUTO_AD_LABEL_TAG_PREFIXES)),
]
