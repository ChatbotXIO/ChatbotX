import { ecommerceSettingsService, orderService } from "@chatbotx.io/business"
import {
  currencyPositions,
  shippingModes,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { publicOrderDetailResource } from "../schema/public"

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

  /**
   * A contact's newest orders with their lines, for the Inbox panel; or, with
   * `phone`, the orders placed with that phone number (the duplicate warning).
   */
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
        contactId: zodBigintAsString().optional(),
        phone: z.string().trim().min(6).max(64).optional(),
      }),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(publicOrderDetailResource) }))
    .handler(async ({ input }) => {
      if (!(input.contactId || input.phone)) {
        return { data: [] }
      }
      const { data } = await orderService.list({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        keyword: input.phone,
        perPage: CONTACT_ORDERS_LIMIT,
      })
      return {
        data: await Promise.all(
          data.map((order) =>
            orderService.getDetail({
              workspaceId: input.workspaceId,
              orderId: order.id,
            }),
          ),
        ),
      }
    }),
}
