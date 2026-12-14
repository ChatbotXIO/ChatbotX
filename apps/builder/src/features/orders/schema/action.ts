import {
  fulfillmentStatuses,
  orderAdSources,
  paymentStatuses,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import {
  createOrderPublicRequest,
  updateOrderDetailsPublicRequest,
} from "./public"

export const cancelOrderRequest = z.object({
  message: z.string().trim().max(1000).nullish(),
})

export const transitionOrderRequest = cancelOrderRequest.extend({
  to: z.enum(["accepted", "shipped", "concluded"]),
})
export type TransitionOrderRequest = z.infer<typeof transitionOrderRequest>

export const exportOrdersRequest = z.object({
  keyword: z.string().trim().max(255).nullish(),
  paymentStatus: z.array(paymentStatuses).optional(),
  fulfillmentStatus: z.array(fulfillmentStatuses).optional(),
  adSource: z.array(orderAdSources).optional(),
})
export type ExportOrdersRequest = z.infer<typeof exportOrdersRequest>

/** The Inbox's create order form: `orders.create` in the open conversation. */
export const createInboxOrderRequest = createOrderPublicRequest.omit({
  contact: true,
  conversationId: true,
})
export type CreateInboxOrderRequest = z.infer<typeof createInboxOrderRequest>

/** The Inbox's edit order details: `orders.updateDetails` without the id. */
export const updateOrderDetailsRequest = updateOrderDetailsPublicRequest.omit({
  id: true,
})
export type UpdateOrderDetailsRequest = z.infer<
  typeof updateOrderDetailsRequest
>
