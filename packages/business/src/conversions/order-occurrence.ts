import {
  type ConversionSource,
  conversionSources,
  type OrderEventDedup,
} from "@chatbotx.io/database/partials"
import type {
  OrderOccurrenceHolder,
  OrderOccurrenceTarget,
} from "@chatbotx.io/database/repositories"
import type { MetaCapiEventSource } from "@chatbotx.io/database/schema"
import { z } from "zod"
import {
  adsConversionEventPublicId,
  internalEventOfMetaName,
  metaCapiConversionSource,
  metaCapiEventPublicId,
} from "./history-row"

/**
 * The answer of a send that `oncePerOrder` refused: this order's occurrence was
 * already sent to the destination, by `by`, as `eventId` (an `mc_…` / `ac_…` id
 * `conversionEvents.get` reads). Use an explicit resend of that event to send it
 * again on purpose.
 */
export const alreadySentSchema = z.object({
  by: conversionSources.describe("How the earlier event was sent."),
  eventId: z
    .string()
    .optional()
    .describe(
      "The earlier event, readable with `conversionEvents.get`. Absent in a `dryRun` when the earlier event is another event of the same call (nothing is stored).",
    ),
})
/** What an answer carries; a dry run of two events of one order names no id for the earlier one. */
export type AlreadySentResult = z.infer<typeof alreadySentSchema>
/** A stored event holds the occurrence, so its id is always known. */
export type AlreadySent = Required<AlreadySentResult>

const publicIdByStore = {
  metaCapi: metaCapiEventPublicId,
  adsConversion: adsConversionEventPublicId,
} as const satisfies Record<
  OrderOccurrenceHolder["originStore"],
  (id: string) => string
>

export const alreadySentOf = (holder: OrderOccurrenceHolder): AlreadySent => ({
  by: holder.source,
  eventId: publicIdByStore[holder.originStore](holder.originId),
})

/** What a send passes to the insert so the order ledger is written with the event, or undefined when it is not. */
export const orderOccurrenceFor = (input: {
  dedup: OrderEventDedup
  metaResourceId: string
  source: ConversionSource
}): { metaResourceId: string; source: ConversionSource } | undefined =>
  input.dedup === "oncePerOrder"
    ? { metaResourceId: input.metaResourceId, source: input.source }
    : undefined

/**
 * The ledger target of a Meta event, or undefined when it takes none: `perSource`,
 * an event that names no order, a custom event name, or a test event (never a real
 * send). Resends and retries do not come through here: they are the explicit
 * "send it again" and bypass the ledger.
 */
export const metaOrderOccurrence = (input: {
  dedup: OrderEventDedup
  metaResourceId: string
  source: MetaCapiEventSource
  eventName: string
  storeOrderId: string | null | undefined
}): OrderOccurrenceTarget | undefined => {
  const eventType = internalEventOfMetaName(input.eventName)
  const occurrence = orderOccurrenceFor({
    dedup: input.dedup,
    metaResourceId: input.metaResourceId,
    source: metaCapiConversionSource[input.source],
  })
  return input.storeOrderId &&
    eventType &&
    occurrence &&
    input.source !== "manualTest"
    ? { ...occurrence, eventType }
    : undefined
}
