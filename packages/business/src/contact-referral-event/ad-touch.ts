import {
  CONTACT_ACTIVITY_FILTERS,
  type ContactActivityReference,
  isPositiveBigint,
} from "@chatbotx.io/database/partials"
import type { ContactReferralEventCreateValues } from "@chatbotx.io/database/repositories"
import type {
  ContactInboxReferral,
  ContactReferralEventProvider,
} from "@chatbotx.io/database/schema"
import { readGoogleClick } from "@chatbotx.io/utils/google-click"
import { isTiktokAdReferral } from "@chatbotx.io/utils/referral"
import { resolveAdReferral } from "../ads-conversion/channel-fields"
import type { ContactActivityEntry } from "../contact-activity/service"
import {
  canonicalWebPage,
  type WebClickId,
} from "../contact-activity/web-source"

/** When and through which event a referral reached us. */
export type ReferralOccurrence = {
  occurredAt: Date
  /**
   * Stable id of the carrying event (inbound message id, webhook timestamp).
   * Makes a Meta touch without a click id idempotent under a webhook retry;
   * without one such a touch cannot be keyed, so it is not recorded.
   */
  eventKey?: string
}

/** The columns an ad touch decides; identity columns come from the caller. */
export type AdTouchValues = Pick<
  ContactReferralEventCreateValues,
  | "adId"
  | "adGroupId"
  | "campaignId"
  | "clickId"
  | "clickIdType"
  | "dedupKey"
  | "metadata"
  | "occurredAt"
  | "provider"
  | "ref"
  | "source"
  | "sourceUrl"
>

type AdTouchBuilder = (
  referral: ContactInboxReferral,
  occurrence: ReferralOccurrence,
) => AdTouchValues | null

// Meta: CTWA carries a click id; CTM/CTID carry only `adId` + `source: "ADS"`,
// so the carrying event is part of the key — `adId` alone would collapse
// repeat clicks of the same ad.
const buildMetaAdTouch: AdTouchBuilder = (referral, occurrence) => {
  if (!resolveAdReferral(referral)) {
    return null
  }

  const ctwaClid = referral.ctwaClid || null
  if (!(ctwaClid || occurrence.eventKey)) {
    return null
  }

  return {
    provider: "meta",
    occurredAt: occurrence.occurredAt,
    // A provider can send an empty string; that is not an ad id.
    adId: referral.adId || null,
    clickIdType: ctwaClid ? "ctwa" : null,
    clickId: ctwaClid,
    ref: referral.ref ?? null,
    source: referral.source ?? null,
    sourceUrl: referral.sourceUrl ?? null,
    metadata: {
      adTitle: referral.adTitle ?? null,
      adBody: referral.adBody ?? null,
      sourcePlatform: referral.sourcePlatform ?? null,
    },
    dedupKey: ctwaClid
      ? `ctwa:${ctwaClid}`
      : `ad:${referral.adId}:${occurrence.eventKey}`,
  }
}

// Google: `googleClickReceivedAt` is when the carrying message arrived, which
// is also what the click id is deduplicated on. A Zalo profile lookup returns
// the same click on every read, so the click id alone is the key. The ad ids
// are optional (Zalo carries none).
const buildGoogleAdTouch: AdTouchBuilder = (referral, occurrence) => {
  const click = readGoogleClick(referral)
  if (!click) {
    return null
  }

  return {
    provider: "google",
    occurredAt: referral.googleClickReceivedAt
      ? new Date(referral.googleClickReceivedAt)
      : occurrence.occurredAt,
    adId: referral.googleAdId || null,
    campaignId: referral.googleCampaignId ?? null,
    adGroupId: referral.googleAdGroupId ?? null,
    clickIdType: click.clickIdType,
    clickId: click.clickId,
    dedupKey: `${click.clickIdType}:${click.clickId}`,
  }
}

// TikTok Click-to-Message: `im_referral_msg` names the ad but carries no click
// id, so, as for Messenger, the carrying event is part of the key and a second
// click of the same ad is a new touch. The channel keys the event by the click
// time rounded to the second, the precision the conversation list also reports,
// so a webhook retry and a later backfill of the same click collapse into one.
const buildTiktokAdTouch: AdTouchBuilder = (referral, occurrence) => {
  if (!(isTiktokAdReferral(referral) && occurrence.eventKey)) {
    return null
  }

  return {
    provider: "tiktok",
    occurredAt: occurrence.occurredAt,
    adId: referral.adId ?? null,
    clickIdType: null,
    clickId: null,
    ref: null,
    source: referral.source ?? null,
    sourceUrl: referral.sourceUrl ?? null,
    metadata: {
      adTitle: referral.adTitle ?? null,
      adBody: null,
      sourcePlatform: referral.sourcePlatform ?? null,
      advertiserId: referral.advertiserId ?? null,
    },
    dedupKey: `ad:${referral.adId}:${occurrence.eventKey}`,
  }
}

const AD_TOUCH_BUILDERS: readonly AdTouchBuilder[] = [
  buildMetaAdTouch,
  buildGoogleAdTouch,
  buildTiktokAdTouch,
]

/**
 * Every ad touch a referral carries — one per provider, so a message that
 * carries both a Meta ad and a Google click records both. Empty for an organic
 * referral (ref link, ig.me shortlink).
 */
export const toAdTouches = (
  referral: ContactInboxReferral | null | undefined,
  occurrence: ReferralOccurrence,
): AdTouchValues[] => {
  if (!referral) {
    return []
  }

  return AD_TOUCH_BUILDERS.flatMap((build) => {
    const touch = build(referral, occurrence)
    return touch ? [touch] : []
  })
}

/**
 * The ad touch of a click id read from a webchat visitor's landing page
 * (`readWebClickIds`): no ad, ad set or campaign id ("Ad unknown"), the
 * canonical page as `sourceUrl`, and the click id as the key, so the same
 * landing page read twice is one touch. Docs only, not checked on a real
 * payload.
 */
export const toWebClickTouch = (
  click: WebClickId,
  input: { pageUrl: string; occurredAt: Date },
): AdTouchValues => ({
  provider: click.provider,
  occurredAt: input.occurredAt,
  adId: null,
  campaignId: null,
  adGroupId: null,
  clickIdType: click.clickIdType,
  clickId: click.clickId,
  ref: null,
  source: null,
  sourceUrl: canonicalWebPage(input.pageUrl) ?? null,
  metadata: null,
  dedupKey: `${click.clickIdType}:${click.clickId}`,
})

// Typed by the provider enum, so a provider added to it without a line in the
// registry's provider table fails to compile here instead of recording nothing.
// Read inside the function: tests across the monorepo mock the partials module
// partially, so nothing here may dereference it at module load.
const adProviderReference = (
  provider: ContactReferralEventProvider,
): ContactActivityReference => {
  const references: Record<
    ContactReferralEventProvider,
    ContactActivityReference
  > = CONTACT_ACTIVITY_FILTERS.clickedAdProvider.fixedReferences
  return references[provider]
}

/**
 * The "Clicked ad" activities of each touch: the ad platform (every touch
 * names one) and, when the touch carries a numeric ad id, the ad itself. A
 * touch without an ad id (a Zalo Google click), or with a non-numeric one, is
 * recorded by platform only.
 */
export const toAdClickActivityEntries = (
  touches: readonly AdTouchValues[],
  contactId: string,
): ContactActivityEntry[] =>
  touches.flatMap(({ adId, occurredAt, provider }) => {
    const entries: ContactActivityEntry[] = []
    if (provider) {
      entries.push({
        activityType: "adClicked",
        contactId,
        occurredAt,
        ...adProviderReference(provider),
        referenceType: "adProvider",
      })
    }
    if (adId && isPositiveBigint(adId)) {
      entries.push({
        activityType: "adClicked",
        contactId,
        occurredAt,
        referenceId: adId,
        referenceType: "ad",
      })
    }
    return entries
  })
