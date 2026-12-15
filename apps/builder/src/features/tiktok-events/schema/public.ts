import { tiktokConversionStatusSchema } from "@chatbotx.io/database/partials"
import { z } from "zod"

const testEventCode = z
  .string()
  .trim()
  .max(64)
  .nullish()
  .describe(
    "Events Manager → Test events code. While set, every event is sent as a test event; `null` or empty clears it.",
  )

const sendAllOrders = z
  .boolean()
  .optional()
  .describe(
    "Report every confirmed, paid Inbox order whose buyer has a phone or email, not only orders from a TikTok conversation.",
  )

export const tiktokEventsConnectionResponse = z.object({
  connected: z.boolean(),
  status: z
    .enum(["notConnected", "connected", "testMode", "reconnectNeeded"])
    .describe(
      "`testMode`: a test event code is set, events go to Test events only. `reconnectNeeded`: TikTok refused the token (revoked, or no access to the pixel); nothing is sent until `tiktokEvents.connect` saves a new one.",
    ),
  pixelCode: z.string().nullable(),
  testEventCode: z.string().nullable(),
  sendAllOrders: z
    .boolean()
    .describe(
      "Off: only orders from a TikTok conversation are reported. On: every confirmed, paid Inbox order whose buyer has a phone or email.",
    ),
  orderPurchaseEnabled: z
    .boolean()
    .describe(
      "Whether confirmed, paid Inbox orders are reported as a `Purchase` (also set with `ecommerceSettings.updateAdSignals`).",
    ),
  connectedAt: z.date().nullable(),
  tokenRefusedAt: z
    .date()
    .nullable()
    .describe(
      "When TikTok last refused the token; `null` once it accepts one.",
    ),
  tokenVerified: z
    .boolean()
    .optional()
    .describe(
      "`tiktokEvents.connect` only: `false` when TikTok could not be reached to check the token (it was saved anyway).",
    ),
})

export const connectTiktokEventsRequest = z.object({
  pixelCode: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe(
      "The pixel code from TikTok Events Manager (e.g. `C4ABCDEF12345`).",
    ),
  accessToken: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe(
      "The access token generated in the pixel's settings (Events API).",
    ),
  testEventCode,
  sendAllOrders,
})

export const updateTiktokEventsRequest = z.object({
  testEventCode,
  sendAllOrders,
  orderPurchaseEnabled: z
    .boolean()
    .optional()
    .describe("Turns reporting of confirmed, paid Inbox orders on or off."),
})

export const sendTiktokTestEventRequest = z.object({
  testEventCode: testEventCode.describe(
    "The test event code to send with; the saved one when omitted.",
  ),
})

export const sendTiktokTestEventResponse = z.object({
  ok: z.boolean(),
  code: z.number().nullable().optional(),
  message: z.string().optional(),
})

export const disconnectTiktokEventsResponse = z.object({
  disconnected: z.boolean(),
})

export const listTiktokEventsRequest = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Events per page, 1–100."),
  cursor: z
    .string()
    .max(80)
    .optional()
    .describe("`nextCursor` of the previous page."),
})

export const tiktokEventResource = z.object({
  id: z.string(),
  orderId: z.string().nullable(),
  contactId: z.string().nullable(),
  eventId: z.string(),
  eventName: z.string(),
  value: z.number().nullable(),
  currency: z.string().nullable(),
  pixelCode: z.string(),
  status: tiktokConversionStatusSchema,
  error: z.string().nullable(),
  attempts: z.number(),
  sentAt: z.date().nullable(),
  createdAt: z.date(),
})

export const listTiktokEventsResponse = z.object({
  data: z.array(tiktokEventResource),
  nextCursor: z.string().nullable(),
})
