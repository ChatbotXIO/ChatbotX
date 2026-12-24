import {
  ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH,
  ADS_TRACKING_LINK_GREETING_MAX_LENGTH,
  ADS_TRACKING_LINK_NAME_MAX_LENGTH,
  adsTrackingLinkNetworks,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { parseSupportedCurrency } from "../meta-conversions/money-fields"

/** Most tracking links one workspace may have. */
export const MAX_TRACKING_LINKS = 500

/**
 * Channels a tracking link can open, each with a ref its webhook reads:
 * Messenger `m.me?ref=`, Instagram `ig.me/m?ref=`, Telegram `t.me?start=`,
 * WhatsApp and LINE a visible `/ref-…` text the customer sends unchanged,
 * Zalo a `dynamic_param` read from the user detail API. Docs only, not checked
 * on a real payload; Zalo's link format comes only from Google's partner
 * document.
 */
export const trackingLinkChannels = z.enum([
  "messenger",
  "instagram",
  "whatsapp",
  "telegram",
  "line",
  "zalo",
])
export type TrackingLinkChannel = z.infer<typeof trackingLinkChannels>

const linkName = z
  .string()
  .trim()
  .min(1)
  .max(ADS_TRACKING_LINK_NAME_MAX_LENGTH)
  .describe(
    "The ad's name as you call it (shown as the ad in the Ads report). Unique in the workspace.",
  )
const campaignName = z
  .string()
  .trim()
  .min(1)
  .max(ADS_TRACKING_LINK_CAMPAIGN_MAX_LENGTH)
  .nullable()
  .describe("Optional campaign name, shown next to the ad. Null for none.")

const greeting = z
  .string()
  .trim()
  .min(1)
  .max(ADS_TRACKING_LINK_GREETING_MAX_LENGTH)
  // A greeting is one line: a line break cannot be typed in a Zalo chat box.
  .regex(/^[^\p{Cc}]+$/u)
  .describe(
    `Zalo only: the greeting pre-filled in the customer's chat box when they open the link, at most ${ADS_TRACKING_LINK_GREETING_MAX_LENGTH} characters on one line. Omitted: "Xin chào". Refused (\`trackingLinkGreetingNeedsZalo\`) for an inbox of another channel.`,
  )

/** A real calendar day (`2026-02-30` is refused, where `Date.parse` would roll it over). */
const isoDay = z.iso.date()

export const trackingLinkSchema = z.object({
  id: z.string(),
  name: z.string(),
  campaignName: z.string().nullable(),
  network: adsTrackingLinkNetworks.describe(
    "The ad network the link is for: `zalo` (Zalo Ads), `line` (LINE Ads) or `telegram` (Telegram Ads). Reports show its clicks under this network.",
  ),
  inboxId: z.string(),
  inboxName: z.string().nullable(),
  channel: z.string().describe("The inbox's channel."),
  adKey: z
    .string()
    .describe(
      "The link's ad key in the reports (`adKey` of `ads.getAttributedAds`, `adKey` of the clicked-ad contact filter): `at:<id>`.",
    ),
  ref: z.string().describe("The ref the link carries: `at_<code>`."),
  greeting: z
    .string()
    .nullable()
    .describe(
      "Zalo links: the greeting pre-filled in the customer's chat box. Null for every other channel.",
    ),
  url: z
    .string()
    .nullable()
    .describe(
      "The link to put in the ad. On WhatsApp and LINE the customer sees `/ref-at_<code>` typed in the chat box and must send it unchanged. Null when the inbox can no longer build it (disconnected, or its page, number or bot name is missing).",
    ),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type TrackingLink = z.infer<typeof trackingLinkSchema>

export const createTrackingLinkInputSchema = z.object({
  name: linkName,
  network: adsTrackingLinkNetworks.describe(
    "The ad network the ad runs on: `zalo`, `line` or `telegram`.",
  ),
  inboxId: zodBigintIdAsString().describe(
    "The inbox the customer lands in: Messenger, Instagram, WhatsApp, Telegram, LINE or Zalo (`inboxes.list`). A Telegram Ads ad must link to a Telegram bot.",
  ),
  campaignName: campaignName.optional(),
  greeting: greeting.optional(),
})
export type CreateTrackingLinkInput = z.infer<
  typeof createTrackingLinkInputSchema
>

const trackingLinkId = zodBigintIdAsString().describe(
  "The tracking link (`id` from `ads.listTrackingLinks`).",
)
const costEntryId = zodBigintIdAsString().describe(
  "The cost entry (`id` from `ads.listCostEntries`).",
)

export const updateTrackingLinkInputSchema = z.object({
  id: trackingLinkId,
  name: linkName.optional(),
  campaignName: campaignName.optional(),
  greeting: greeting.optional(),
})
export type UpdateTrackingLinkInput = z.infer<
  typeof updateTrackingLinkInputSchema
>

export const trackingLinkIdInputSchema = z.object({
  id: trackingLinkId,
})

export const listTrackingLinksOutputSchema = z.object({
  data: z.array(trackingLinkSchema),
})

export const costEntrySchema = z.object({
  id: z.string(),
  trackingLinkId: z.string(),
  fromDate: z.string().describe("First day (YYYY-MM-DD, workspace timezone)."),
  toDate: z.string().describe("Last day, inclusive."),
  amount: z
    .string()
    .describe("Total spent over the days, in major units (`1200000`, `12.5`)."),
  currency: z.string(),
  createdAt: z.iso.datetime(),
})
export type CostEntry = z.infer<typeof costEntrySchema>

export const createCostEntryInputSchema = z.object({
  trackingLinkId,
  fromDate: isoDay.describe(
    "First day of the spend (YYYY-MM-DD) in the workspace timezone.",
  ),
  toDate: isoDay.describe(
    "Last day of the spend, inclusive, at most 366 days after `fromDate`.",
  ),
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,15}(\.\d{1,3})?$/)
    .describe(
      "Total spent over the days, in major units with a `.` decimal point and at most the currency's decimals (`700000` VND, `12.50` USD). Split evenly over the days, the remainder on the last day.",
    ),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/)
    .refine((code) => parseSupportedCurrency(code) === code, {
      message: "Unknown ISO 4217 currency",
    })
    .describe(
      "ISO 4217 code (`VND`, `USD`). One currency per tracking link: amounts in two currencies are never added up.",
    ),
})
export type CreateCostEntryInput = z.infer<typeof createCostEntryInputSchema>

export const listCostEntriesInputSchema = z.object({
  trackingLinkId,
})

export const listCostEntriesOutputSchema = z.object({
  data: z.array(costEntrySchema),
})

export const costEntryIdInputSchema = z.object({
  id: costEntryId,
})
