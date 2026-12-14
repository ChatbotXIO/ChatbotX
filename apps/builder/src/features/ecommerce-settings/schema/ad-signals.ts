import { metaOrderEventValues } from "@chatbotx.io/business"
import { z } from "zod"
import {
  googleAdsOrderSettingsRequest,
  googleAdsOrderSettingsResponse,
} from "@/features/integration-google-ads/schema/public"

const metaOrderEvent = z.enum(metaOrderEventValues)

const metaOrderEventView = z.object({
  event: metaOrderEvent.describe(
    "`orderCreated` (on a new order), `orderShipped`, `orderDelivered` (order concluded), `orderCanceled`, `orderReturned` (refunded).",
  ),
  state: z
    .enum(["on", "partial", "off"])
    .describe(
      "`on`: every connected destination sends it. `partial`: only some (e.g. a channel connected later); send `true` again to add the rest. `off`: none.",
    ),
  enabledDestinations: z
    .number()
    .int()
    .describe("Connected destinations with an enabled rule for this event."),
})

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
      orderEvents: z
        .array(metaOrderEventView)
        .describe(
          "Order milestones sent on their own, each an Auto send rule per destination (listed in `conversionRules.list`). Sent only for customers who came from a Meta ad, valued at the order total.",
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
    .object({
      enabled: z
        .boolean()
        .optional()
        .describe("Turn the Meta `Purchase` on or off."),
      orderEvents: z
        .partialRecord(metaOrderEvent, z.boolean())
        .optional()
        .describe(
          'Order milestones to turn on or off, e.g. `{"orderShipped":true}`. On creates the Auto send rule on every connected Meta destination (or re-enables it); off disables every enabled rule for that event, keeping it. Needs the `conversions` permission in the app.',
        ),
    })
    .optional()
    .describe("Meta: the `Purchase` and the order milestones."),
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
