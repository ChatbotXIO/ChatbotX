import { ecommerceSettingsService, orderService } from "@chatbotx.io/business"
import {
  currencyPositions,
  shippingModes,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import type { MemberScopeContext } from "@/lib/public-api/member-scope"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { orderScopeForCaller } from "../lib/order-access"
import { quoteOrder } from "../lib/order-quote"
import {
  orderQuoteResponse,
  publicOrderDetailResource,
  quoteOrderPublicRequest,
} from "../schema/public"

/** The signed-in member as the order scope reads them. */
const callerOf = (context: {
  workspace: { id: string }
  workspaceMember: MemberScopeContext["member"]
  user?: { id: string } | null
}): MemberScopeContext => ({
  workspace: context.workspace,
  member: context.workspaceMember,
  user: context.user ?? undefined,
})

/** The newest orders an Inbox conversation shows for its customer. */
const CONTACT_ORDERS_LIMIT = 10

const orderFormContextResource = z.object({
  currency: z.string(),
  currencySymbol: z.string().nullable(),
  currencyPosition: currencyPositions,
  shippingMode: shippingModes,
  deliveryCost: z.number(),
})
export type OrderFormContextResource = z.infer<typeof orderFormContextResource>

export const ordersAuthorizedAPI = {
  /** The store's money and delivery terms, as the Inbox's create order form prices with them. */
  getOrderFormContextAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/orders/form-context",
      summary: "Get order form context",
      tags: ["Orders"],
    })
    .input(z.object({ workspaceId: zodBigintAsString() }))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(orderFormContextResource)
    .handler(async ({ input }) => {
      const settings = await ecommerceSettingsService.get(input.workspaceId)
      return {
        currency: settings.payments.currency,
        currencySymbol: settings.payments.currencySymbol,
        currencyPosition: settings.payments.currencyPosition,
        shippingMode: settings.shipping.shippingType,
        deliveryCost: settings.shipping.deliveryCost,
      }
    }),

  /** What the Inbox's create order form would charge, as `orders.quote`. */
  quoteOrderAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/orders/quote",
      summary: "Quote order",
      tags: ["Orders"],
    })
    .input(quoteOrderPublicRequest.extend({ workspaceId: zodBigintAsString() }))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(orderQuoteResponse)
    .handler(async ({ input }) => {
      const { workspaceId, ...terms } = input
      return await quoteOrder(workspaceId, terms)
    }),

  /** A contact's newest orders with their lines, for the Inbox panel, in the member's order scope. */
  listContactOrdersAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/orders/for-contact",
      summary: "List a contact's orders",
      tags: ["Orders"],
    })
    .input(
      z.object({
        workspaceId: zodBigintAsString(),
        contactId: zodBigintAsString(),
      }),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(publicOrderDetailResource) }))
    .handler(async ({ context, input }) => {
      const scope = await orderScopeForCaller(callerOf(context))
      const { data } = await orderService.list({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        perPage: CONTACT_ORDERS_LIMIT,
        scope,
      })
      return {
        data: await Promise.all(
          data.map((order) =>
            orderService.getDetail({
              workspaceId: input.workspaceId,
              orderId: order.id,
              scope,
            }),
          ),
        ),
      }
    }),

  /**
   * The newest order placed with a phone number, as its number and date: the
   * create order form's "this phone already ordered" warning. Nothing for a
   * member who may not see phone numbers.
   */
  findOrderByPhoneAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/orders/by-phone",
      summary: "Find the newest order by phone",
      tags: ["Orders"],
    })
    .input(
      z.object({
        workspaceId: zodBigintAsString(),
        phone: z.string().trim().min(6).max(64),
      }),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(
      z.object({
        order: z.object({ number: z.number(), createdAt: z.date() }).nullable(),
      }),
    )
    .handler(async ({ context, input }) => ({
      order: await orderService.findLatestByPhone({
        workspaceId: input.workspaceId,
        phone: input.phone,
        scope: await orderScopeForCaller(callerOf(context)),
      }),
    })),
}
