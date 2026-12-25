import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { z } from "zod"
import { contactActivityAdProviders } from "./contact-activity"

/** Most inboxes one exact clicked-ad condition may narrow to. */
export const MAX_CLICKED_AD_INBOX_IDS = 50

/**
 * Longest click window one condition may read: the ads reports' 366 days plus
 * the two hours a clock change can add, so a popular ad is never scanned over
 * years of clicks.
 */
const MAX_CLICKED_AD_WINDOW_MS = (366 * 24 + 2) * 60 * 60 * 1000

/** Longest ad key accepted (a Google key is `adGroupId~adId`). */
const MAX_AD_KEY_LENGTH = 512

/** Most stored ad keys one condition may match (`adKeys`). */
export const MAX_CLICKED_AD_KEYS = 100

/** Longest campaign id accepted. */
const MAX_CAMPAIGN_ID_LENGTH = 256

/** Separator of a Google ad key, as `adKeyOf` builds it. */
const GOOGLE_AD_KEY_SEPARATOR = "~"

const isGoogleAdKey = (adKey: string): boolean => {
  const parts = adKey.split(GOOGLE_AD_KEY_SEPARATOR)
  return parts.length === 2 && parts.every((part) => part.length > 0)
}

/**
 * The exact "clicked this ad" selector of a `clickedAd` condition: contacts
 * with ONE ad click (a `ContactReferralEvent` of type `ad`) that meets every
 * constraint at once. `adKey` is the key of the ad reports: the ad id, or
 * `adGroupId~adId` for Google; `null` selects the clicks whose ad is unknown.
 * `campaignId` is the campaign the click itself carried (`null` = none);
 * omitted, any campaign. `from` is inclusive and `to` exclusive.
 */
export const clickedAdSelectorSchema = z
  .object({
    network: contactActivityAdProviders.describe(
      "Ad network of the click: `meta`, `google`, `tiktok`, or `zalo`, `line`, `telegram` (clicks of an `ads.createTrackingLink` link only).",
    ),
    adKey: z
      .string()
      .min(1)
      .max(MAX_AD_KEY_LENGTH)
      .nullable()
      .describe(
        "Ad key as `ads.getAttributedAds` returns it: the ad id, or `adGroupId~adId` for Google. `null` = clicks whose ad is unknown.",
      ),
    adKeys: z
      .array(z.string().min(1).max(MAX_AD_KEY_LENGTH))
      .min(1)
      .max(MAX_CLICKED_AD_KEYS)
      .optional()
      .describe(
        `Instead of \`adKey\`: match clicks whose stored ad key is any of these (at most ${MAX_CLICKED_AD_KEYS}), as the row's \`clickedAdKeys\` of \`ads.getAttributedAds\` (a TikTok Upgraded Smart+ ad is clicked by its creative ids). Send \`adKey\` as the row's key too (it names the ad) and \`adKeys\` decides the match; omit for the exact \`adKey\`. Not for a Google key.`,
      ),
    campaignId: z
      .string()
      .min(1)
      .max(MAX_CAMPAIGN_ID_LENGTH)
      .nullable()
      .optional()
      .describe(
        "Only clicks that carried this campaign id; `null` = clicks that carried no campaign. Omit for any campaign. The Ads page sets it for an `Ad unknown` row (one per network and campaign).",
      ),
    from: z.iso
      .datetime({ offset: true })
      .describe("Clicks at or after this time (ISO 8601 with offset)."),
    to: z.iso
      .datetime({ offset: true })
      .describe(
        "Clicks before this time (ISO 8601 with offset), exclusive. At most 366 days after `from`.",
      ),
    channel: channelTypes
      .optional()
      .describe("Only clicks that reached this channel. Omit for any."),
    inboxIds: z
      .array(zodBigintIdAsString())
      .min(1)
      .max(MAX_CLICKED_AD_INBOX_IDS)
      .optional()
      .describe(
        `Only clicks that reached one of these inboxes (at most ${MAX_CLICKED_AD_INBOX_IDS}). Omit for any.`,
      ),
  })
  .strict()
  .superRefine((selector, ctx) => {
    const span = Date.parse(selector.to) - Date.parse(selector.from)
    if (span <= 0) {
      ctx.addIssue({
        code: "custom",
        message: "`from` must be before `to`",
        path: ["to"],
      })
    } else if (span > MAX_CLICKED_AD_WINDOW_MS) {
      ctx.addIssue({
        code: "custom",
        message: "The click window is at most 366 days",
        path: ["to"],
      })
    }
    if (selector.adKeys && selector.adKey === null) {
      ctx.addIssue({
        code: "custom",
        message: "`adKeys` names the clicks of an ad: `adKey` must be its key",
        path: ["adKeys"],
      })
    }
    if (
      selector.adKeys &&
      selector.network === "google" &&
      !selector.adKeys.every(isGoogleAdKey)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "A Google ad key is `adGroupId~adId`",
        path: ["adKeys"],
      })
    }
    if (
      selector.network === "google" &&
      selector.adKey !== null &&
      !isGoogleAdKey(selector.adKey)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "A Google ad key is `adGroupId~adId`",
        path: ["adKey"],
      })
    }
  })

export type ClickedAdSelector = z.infer<typeof clickedAdSelectorSchema>
