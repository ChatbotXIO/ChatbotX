import { orderEventDedupSchema } from "@chatbotx.io/database/partials"
import { z } from "zod"

const orderEventDedupField = orderEventDedupSchema.describe(
  "How the same order is sent to a destination. `oncePerOrder` (default): each order event (for example `orderShipped`) goes to a destination once, whichever way it is sent (Auto send rules, manual send, `conversionEvents.send`, file import); a second attempt answers `alreadySent` with the event that holds it while that event is sent, still being delivered, or may have reached Meta (`outcomeUnknown`). A Meta Conversions API (`mc_`) event can be sent again on purpose with `conversionEvents.resend`; an Auto send (`ac_`) event cannot, so wait for it to finish or use `perSource`. An event that failed before reaching Meta, was skipped, or was a test is replaced automatically by the next send. `perSource`: each way of sending decides for itself, so one order can reach the destination once per way.",
)

export const conversionSettingsResponse = z.object({
  orderEventDedup: orderEventDedupField,
})

export const updateConversionSettingsRequest = z.object({
  orderEventDedup: orderEventDedupField.optional(),
})
