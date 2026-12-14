import { orderService } from "@chatbotx.io/business"
import type {
  OrderQuoteResponse,
  QuoteOrderPublicRequest,
} from "../schema/public"

/**
 * The prices `orders.create` would charge, from `orderService.quote`: the one
 * place an order's money is computed. Shared by `orders.quote` and the
 * Inbox's create order form.
 */
export const quoteOrder = async (
  workspaceId: string,
  input: QuoteOrderPublicRequest,
): Promise<OrderQuoteResponse> => {
  const quote = await orderService.quote({
    workspaceId,
    items: input.items,
    shippingType: input.shippingType,
    shippingTotal: input.shippingTotal,
    discountAmount: input.discountAmount,
    discountCode: input.discountCode,
  })
  return {
    currency: quote.currency,
    shippingType: quote.shippingType,
    lines: quote.lines.map((line) => ({
      productId: line.productId ?? null,
      variantId: line.variantId ?? null,
      name: line.name,
      variantLabel: line.variantLabel ?? null,
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      discountTotal: line.discountTotal ?? 0,
      taxTotal: line.taxTotal ?? 0,
      lineTotal: line.lineTotal,
    })),
    totals: quote.totals,
    discountError: quote.discountError
      ? { code: quote.discountError.code }
      : null,
    unavailable: quote.unavailable.map((item) => ({
      productId: item.productId,
      variantId: item.variantId ?? null,
      name: item.name,
    })),
  }
}
