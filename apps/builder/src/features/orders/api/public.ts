import {
  type OrderActor,
  orderPaymentService,
  orderService,
} from "@chatbotx.io/business"
import {
  possibleErrorsOnDeletingOrder,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMarkingOrderPaid,
  possibleErrorsOnPlacingOrder,
  possibleErrorsOnStartingOrderPayment,
  possibleErrorsOnTransitioningOrder,
  possibleErrorsOnUpdatingOrderDetails,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { orderScopeForCaller } from "../lib/order-access"
import { resolveOrderContact } from "../lib/order-contact"
import { quoteOrder } from "../lib/order-quote"
import {
  createOrderPublicRequest,
  exportOrdersPublicRequest,
  exportOrdersPublicResponse,
  listOrdersPublicRequest,
  listOrdersPublicResponse,
  markOrderPaidPublicResponse,
  orderIdRequest,
  orderPaymentLinkResponse,
  orderQuoteResponse,
  publicOrderDetailResource,
  quoteOrderPublicRequest,
  transitionOrderPublicRequest,
  updateOrderDetailsPublicRequest,
} from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ecommerce")

const API_TOKEN_ACTOR: OrderActor = { type: "apiToken" }

const STATUS_FLOW_DESCRIPTION =
  "Statuses move pending → accepted → shipped → concluded; pending, accepted and shipped orders can be cancelled. Concluded and cancelled are final."

export const ordersPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/orders",
      summary: "List orders",
      description:
        "Newest first. Filter by status, source, contact or date range, or search by order number or customer name, phone or email.",
      tags: ["Orders"],
    })
    .input(listOrdersPublicRequest)
    .output(listOrdersPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await orderService.list({
          ...input,
          workspaceId: context.workspace.id,
          scope: await orderScopeForCaller(context),
        }),
    ),

  export: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/orders/export",
      summary: "Export orders",
      description:
        "The orders `orders.list` would return for the same filters, newest first, as one CSV (up to 5000 rows) — what the Export button downloads.",
      tags: ["Orders"],
    })
    .input(exportOrdersPublicRequest)
    .output(exportOrdersPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await orderService.exportCsv({
          ...input,
          workspaceId: context.workspace.id,
          scope: await orderScopeForCaller(context),
        }),
    ),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/orders/{id}",
      summary: "Get order",
      description:
        "The order with its lines, as copied from the products when it was placed, and its status history.",
      tags: ["Orders"],
    })
    .input(orderIdRequest)
    .output(publicOrderDetailResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await orderService.getDetail({
          workspaceId: context.workspace.id,
          orderId: input.id,
          scope: await orderScopeForCaller(context),
        }),
    ),

  quote: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders/quote",
      summary: "Quote order",
      description:
        "What `orders.create` would charge for these items and terms right now — line prices, product discounts, taxes, the store's service fee, delivery and discounts — without taking stock or writing anything. Items that cannot be ordered are left out and listed in `unavailable`; a `discountCode` that cannot be used is reported in `discountError` and left out. A `discountAmount` that would take the goods below zero is refused (`orderDiscountTooLarge`).",
      tags: ["Orders"],
    })
    .input(quoteOrderPublicRequest)
    .output(orderQuoteResponse)
    .errors(possibleErrorsOnPlacingOrder)
    .handler(
      async ({ context, input }) =>
        await quoteOrder(context.workspace.id, input),
    ),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders",
      summary: "Create order",
      description:
        "Places an order from product ids (`products.list`). Prices, discounts and taxes come from the products unless a line names its `unitPrice`; delivery cost and service fee from the store settings (`ecommerceSettings.get`) unless `shippingTotal` is given, in the store currency; `discountAmount` takes an amount off. Stock is taken from tracked products; an out-of-stock product refuses the whole order. The order starts `pending`. Paid by cash on delivery unless `paymentMethod` is `bankTransfer` (set `markPaid` once the money came in, or call `orders.markPaid` later) or `stripe`/`paypal`: then it waits for its payment until `paymentExpiresAt` (30 minutes) and is cancelled if none comes — get the page to pay on with `orders.getPaymentLink`. Nothing is announced (confirmation, `newOrder`) until it is paid. Pass `conversationId` to create it in a conversation, as the Inbox does.",
      tags: ["Orders"],
    })
    .input(createOrderPublicRequest)
    .output(publicOrderDetailResource)
    .errors(possibleErrorsOnPlacingOrder)
    .handler(async ({ context, input }) => {
      const { contact, conversationId, ...order } = input
      // An order typed into a conversation is the Inbox's: confirmed on its
      // channel when accepted, and reported to the ad platforms.
      const source = conversationId ? "manual" : "api"
      return await orderService.place({
        ...order,
        workspaceId: context.workspace.id,
        source,
        actor: API_TOKEN_ACTOR,
        contact: await resolveOrderContact(context, {
          conversationId,
          contact,
        }),
      })
    }),

  updateDetails: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/orders/{id}",
      summary: "Update order details",
      description:
        "Corrects an open order's customer name, email and phone, delivery address and note; fields left out stay as they are, `null` clears one. Lines, prices and payment do not change. A completed or cancelled order cannot be changed (`orderNotEditable`). An order created in a conversation needs `customerPhone` before `orders.accept`.",
      tags: ["Orders"],
    })
    .input(updateOrderDetailsPublicRequest)
    .output(publicOrderDetailResource)
    .errors(possibleErrorsOnUpdatingOrderDetails)
    .handler(async ({ context, input }) => {
      const { id, ...details } = input
      return await orderService.updateCustomerDetails({
        ...details,
        workspaceId: context.workspace.id,
        orderId: id,
        scope: await orderScopeForCaller(context),
      })
    }),

  markPaid: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders/{id}/mark-paid",
      summary: "Mark order paid",
      description:
        "Records that the customer paid a confirmed `cod` or `bankTransfer` order (the transfer came in, the cash was taken): `paymentStatus` becomes `paid` and `orderPaid` fires. A `pending` order is confirmed first (`orderNotConfirmed`). For an order created in a conversation that is already accepted, the sale goes to Google Ads and TikTok (`googleAds`, `tiktok`). Meta Purchases come from Auto send conversion rules (`ads.listRules`, events in Conversions → Events), so `purchase` is `skipped` with `sentByRule`. An order paid online is settled by its payment (`orderPaymentNotManual`).",
      tags: ["Orders"],
    })
    .input(orderIdRequest)
    .output(markOrderPaidPublicResponse)
    .errors(possibleErrorsOnMarkingOrderPaid)
    // The output schema drops `purchaseQueued`, which only the Inbox reads.
    .handler(
      async ({ context, input }) =>
        await orderService.markPaid({
          workspaceId: context.workspace.id,
          orderId: input.id,
          scope: await orderScopeForCaller(context),
        }),
    ),

  getPaymentLink: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders/{id}/payment-link",
      summary: "Get order payment link",
      description:
        "The Stripe or PayPal page the customer pays a pending order on (an order created with `paymentMethod` `stripe` or `paypal`, from `orders.create` or `orders.list`). An open page is returned again; otherwise a new one is opened. Send `url` to the customer; the order becomes `paid` when they pay, and is cancelled at `expiresAt` otherwise.",
      tags: ["Orders"],
    })
    .input(orderIdRequest)
    .output(orderPaymentLinkResponse)
    .errors(possibleErrorsOnStartingOrderPayment)
    .handler(async ({ context, input }) => {
      const ref = { workspaceId: context.workspace.id, orderId: input.id }
      await orderService.assertInScope({
        ...ref,
        scope: await orderScopeForCaller(context),
      })
      return await orderPaymentService.startCheckout(ref)
    }),

  accept: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders/{id}/accept",
      summary: "Accept order",
      description: `Accepts a pending order. An order paid online can only be accepted once paid (\`orderAwaitingPayment\`). An order created in a conversation needs a customer phone (\`orderPhoneRequired\`, set it with \`orders.updateDetails\`); accepting it sends the customer the order confirmation (a receipt card on Messenger) and, once paid, reports the sale to Google Ads and TikTok when set up. Meta events come from Auto send conversion rules (\`ads.listRules\`). ${STATUS_FLOW_DESCRIPTION}`,
      tags: ["Orders"],
    })
    .input(transitionOrderPublicRequest)
    .output(publicOrderDetailResource)
    .errors(possibleErrorsOnTransitioningOrder)
    .handler(
      async ({ context, input }) =>
        await orderService.accept({
          workspaceId: context.workspace.id,
          orderId: input.id,
          actor: API_TOKEN_ACTOR,
          message: input.message,
          scope: await orderScopeForCaller(context),
        }),
    ),

  ship: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders/{id}/ship",
      summary: "Mark order shipped",
      description: `Marks an accepted order as handed to delivery. ${STATUS_FLOW_DESCRIPTION}`,
      tags: ["Orders"],
    })
    .input(transitionOrderPublicRequest)
    .output(publicOrderDetailResource)
    .errors(possibleErrorsOnTransitioningOrder)
    .handler(
      async ({ context, input }) =>
        await orderService.ship({
          workspaceId: context.workspace.id,
          orderId: input.id,
          actor: API_TOKEN_ACTOR,
          message: input.message,
          scope: await orderScopeForCaller(context),
        }),
    ),

  conclude: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders/{id}/conclude",
      summary: "Complete order",
      description: `Marks an accepted or shipped order as completed; a cash-on-delivery order becomes paid. ${STATUS_FLOW_DESCRIPTION}`,
      tags: ["Orders"],
    })
    .input(transitionOrderPublicRequest)
    .output(publicOrderDetailResource)
    .errors(possibleErrorsOnTransitioningOrder)
    .handler(
      async ({ context, input }) =>
        await orderService.conclude({
          workspaceId: context.workspace.id,
          orderId: input.id,
          actor: API_TOKEN_ACTOR,
          message: input.message,
          scope: await orderScopeForCaller(context),
        }),
    ),

  cancel: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/orders/{id}/cancel",
      summary: "Cancel order",
      description: `Cancels an order that is not yet completed and puts its stock back; \`message\` is the reason. An order paid online is refunded in full first (\`paymentStatus\` becomes \`refunded\`); if the refund fails the order is not cancelled (\`orderRefundFailed\`). ${STATUS_FLOW_DESCRIPTION}`,
      tags: ["Orders"],
    })
    .input(transitionOrderPublicRequest)
    .output(publicOrderDetailResource)
    .errors(possibleErrorsOnTransitioningOrder)
    .handler(
      async ({ context, input }) =>
        await orderService.cancel({
          workspaceId: context.workspace.id,
          orderId: input.id,
          actor: API_TOKEN_ACTOR,
          message: input.message,
          scope: await orderScopeForCaller(context),
        }),
    ),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/orders/{id}",
      summary: "Delete order",
      description:
        "Permanently deletes the order with its lines and history. An order not yet completed or cancelled puts its stock back first. An open order paid online cannot be deleted (`orderPaidOnline`): cancel it, which refunds the payment. Use `orders.list` to find the id.",
      successStatus: 204,
      tags: ["Orders"],
    })
    .input(orderIdRequest)
    .errors(possibleErrorsOnDeletingOrder)
    .handler(async ({ context, input }) => {
      await orderService.delete({
        workspaceId: context.workspace.id,
        orderId: input.id,
        scope: await orderScopeForCaller(context),
      })
    }),
}
