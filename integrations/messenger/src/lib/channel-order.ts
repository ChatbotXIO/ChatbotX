import { z } from "zod"

/**
 * A Business Suite order reaches the Page webhook as a bare `fallback`
 * attachment. The only place its amount appears is the `shares` edge of the
 * message, as Meta's own text ("$124.00 order" with `locale=en_US`). Meta does
 * not document this, so recognition is a strict text rule: when in doubt, the
 * message is not an order.
 */
export const CHANNEL_ORDER_LOCALE = "en_US"

/** The `shares` field requested, by the single-message lookup and the history walk. */
export const CHANNEL_ORDER_SHARES_EDGE =
  "shares.limit(10){description,id,link,name}"

const channelOrderShareSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  link: z.string().optional(),
})

export const channelOrderLookupSchema = z.object({
  shares: z
    .object({ data: z.array(channelOrderShareSchema).optional() })
    .optional(),
})
export type ChannelOrderLookup = z.infer<typeof channelOrderLookupSchema>

/** `amountText` is the description without the trailing "order". */
export type ChannelOrder = { title?: string; amountText: string }

// The whole description is `<amount> order`: a number with at most one short
// letter group around it (a currency code, or a unit) and any non-letter
// symbols. The currency is deliberately not checked, so every order is
// recognized. Anything with a word of its own ("2 items order", "Summer order",
// "Reorder 2 items", "order #12 shipped") is not an amount.
const AMOUNT_THEN_ORDER =
  /^((?=.*\d)[^\p{L}]*(?:\p{L}{1,4}[^\p{L}]*)?)\s+order$/iu

/**
 * The order a message's `shares` describe, or `null`. A share is an order when
 * it has no `link` and its whole `description` is `<amount> order`.
 */
export const recognizeChannelOrder = (
  lookup: ChannelOrderLookup,
): ChannelOrder | null => {
  for (const share of lookup.shares?.data ?? []) {
    const amountText = share.link
      ? undefined
      : AMOUNT_THEN_ORDER.exec(share.description?.trim() ?? "")?.[1]?.trim()
    if (amountText) {
      const title = share.name?.trim()
      return { ...(title ? { title } : {}), amountText }
    }
  }
  return null
}
