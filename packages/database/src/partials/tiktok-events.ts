import { z } from "zod"

/** What became of one event sent to TikTok's Events API. */
export const tiktokConversionStatusValues = [
  "pending",
  "sent",
  "failed",
  "skipped",
] as const
export const tiktokConversionStatusSchema = z.enum(tiktokConversionStatusValues)
export type TiktokConversionStatus = z.infer<
  typeof tiktokConversionStatusSchema
>

/** The hashed customer identifiers TikTok matches the buyer with (never plaintext). */
export type TiktokEventUser = {
  email?: string
  phone?: string
  external_id?: string
}

/** One line of a TikTok `Purchase`'s `properties.contents`. */
export type TiktokEventContent = {
  content_id: string
  content_name?: string
  quantity: number
  price: number
}

/**
 * The event as TikTok takes it (one item of the `data` array of
 * `/event/track/`), built when the order is sold and stored so the send job
 * needs no other read. `user` holds SHA-256 digests only.
 */
export type TiktokEventPayload = {
  event: string
  event_time: number
  event_id: string
  user: TiktokEventUser
  properties: {
    // Both or neither: a flow event such as `Lead` may carry no value.
    currency?: string
    value?: number
    order_id?: string
    content_type?: "product"
    contents?: TiktokEventContent[]
  }
}
