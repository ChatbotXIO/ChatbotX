import type {
  IncomingContact,
  MessageReferral,
  ReceivedMessageResult,
} from "@chatbotx.io/sdk"
import { TIKTOK_REFERRAL_SOURCE } from "@chatbotx.io/utils/referral"
import { toTiktokFollowSnapshot } from "../../lib/follow-snapshot"
import {
  TIKTOK_REFERRAL_AD_SOURCE,
  TIKTOK_REFERRAL_SHORT_LINK_SOURCE,
  type TiktokReferralContent,
  type TiktokWebhookEvent,
} from "../../schema"

const MS_PER_SECOND = 1000

/** What TikTok tells us about the ad a user came from. */
export type TiktokReferralAd = {
  advertiser_id?: string | null
  ad_id?: string | null
  ad_name?: string | null
  embed_url?: string | null
}

/**
 * The click time rounded down to the second. The webhook reports it in
 * milliseconds and the conversation list in seconds; keying the touch on the
 * second makes the same click from either source one touch.
 */
export const roundDownToSecond = (epochMs: number): Date =>
  new Date(Math.floor(epochMs / MS_PER_SECOND) * MS_PER_SECOND)

const nonEmpty = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/**
 * The stored referral of a TikTok ad click, or null when TikTok named no ad.
 * `adTitle` is written even when absent: a new ad replaces the previous ad's
 * headline instead of inheriting it (`compactReferral`).
 */
export const toTiktokAdReferral = (
  ad: TiktokReferralAd | null | undefined,
): MessageReferral | null => {
  const adId = nonEmpty(ad?.ad_id)
  if (!adId) {
    return null
  }
  return {
    source: TIKTOK_REFERRAL_SOURCE.ad,
    adId,
    adTitle: nonEmpty(ad?.ad_name),
    adBody: null,
    sourceUrl: nonEmpty(ad?.embed_url),
    sourcePlatform: "tiktok",
    advertiserId: nonEmpty(ad?.advertiser_id),
  }
}

/**
 * The referral an `im_referral_msg` carries: an ad click that names its ad, or
 * a TikTok.me link. Null for anything else (an unknown source, an ad without an
 * id), which the webhook then drops instead of opening an empty conversation.
 */
export const toTiktokReferral = (
  referral: TiktokReferralContent["referral"],
): MessageReferral | null => {
  if (referral.source === TIKTOK_REFERRAL_AD_SOURCE) {
    return toTiktokAdReferral(referral.ad)
  }
  if (referral.source === TIKTOK_REFERRAL_SHORT_LINK_SOURCE) {
    return {
      source: TIKTOK_REFERRAL_SOURCE.shortLink,
      ref: nonEmpty(referral.short_link?.ref),
    }
  }
  return null
}

/**
 * Turns an `im_referral_msg` into a referral-only delivery: no message, the
 * contact it belongs to and the referral to store. The worker opens the contact
 * when it is new, persists the referral on its inbox and logs the ad touch,
 * exactly as it does for a Messenger `messaging_referrals` event.
 *
 * `referralSource` only decides how a NEW contact is labelled (came from an ad,
 * or from a link); it is not stored on the referral.
 */
export const toTiktokReferralDelivery = (
  event: TiktokWebhookEvent,
  content: TiktokReferralContent,
  referral: MessageReferral,
): ReceivedMessageResult => {
  const customerId = content.from_user.id
  const contact: IncomingContact = {
    sourceId: customerId,
    // Addresses the DM at send time, as on `im_receive_msg`.
    channelConversationId: content.conversation_id,
    firstName: content.from ?? customerId,
    lastName: "",
    profileSnapshot: toTiktokFollowSnapshot(
      content.is_follower,
      content.timestamp ?? event.create_time * MS_PER_SECOND,
    ),
  }
  const clickedAtMs =
    content.referral.ad?.timestamp ??
    content.timestamp ??
    event.create_time * MS_PER_SECOND

  return {
    message: null,
    contact,
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    referralSource:
      referral.source === TIKTOK_REFERRAL_SOURCE.ad ? "ADS" : "SHORTLINK",
    referral,
    occurredAt: roundDownToSecond(clickedAtMs),
  }
}
