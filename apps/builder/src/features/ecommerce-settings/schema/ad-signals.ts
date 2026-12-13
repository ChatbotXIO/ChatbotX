import { z } from "zod"
import {
  googleAdsOrderSettingsRequest,
  googleAdsOrderSettingsResponse,
} from "@/features/integration-google-ads/schema/public"

const tiktokConnectionStatus = z.enum([
  "notConnected",
  "connected",
  "testMode",
  "reconnectNeeded",
])

export const orderAdSignalsResponse = z.object({
  meta: z
    .object({
      enabled: z
        .boolean()
        .describe(
          "Send a `Purchase` to the Meta dataset of the order's channel (Messenger, Instagram, WhatsApp).",
        ),
      connectedDestinations: z
        .number()
        .int()
        .describe(
          "Connected Meta destinations (`conversions.listDestinations`); with none, nothing reaches Meta.",
        ),
    })
    .describe("Meta (Facebook, Instagram, WhatsApp)."),
  googleAds: googleAdsOrderSettingsResponse.describe(
    "Google Ads: the same as `googleAds.getOrderSettings`.",
  ),
  tiktok: z
    .object({
      enabled: z.boolean(),
      sendAllOrders: z
        .boolean()
        .describe(
          "Off: only orders from a TikTok conversation. On: every order whose buyer has a phone or email.",
        ),
      connected: z.boolean(),
      status: tiktokConnectionStatus,
    })
    .describe("TikTok Events (`tiktokEvents.getConnection`)."),
})

export const updateOrderAdSignalsRequest = z.object({
  meta: z
    .object({ enabled: z.boolean() })
    .optional()
    .describe("Turn the Meta `Purchase` on or off."),
  googleAds: googleAdsOrderSettingsRequest
    .optional()
    .describe(
      "The same as `googleAds.updateOrderSettings`: turning it on needs `conversionActionId`.",
    ),
  tiktok: z
    .object({
      enabled: z.boolean().optional(),
      sendAllOrders: z.boolean().optional(),
    })
    .optional()
    .describe("Needs a TikTok Events connection (`tiktokEvents.connect`)."),
})
export type UpdateOrderAdSignalsRequest = z.infer<
  typeof updateOrderAdSignalsRequest
>
