"use server"

import { orderService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import { orderCallerOfAction, orderScopeForCaller } from "../lib/order-access"
import { resolveOrderContact } from "../lib/order-contact"
import {
  createInboxOrderRequest,
  updateOrderDetailsRequest,
} from "../schema/action"

/**
 * Creates an order for the customer of the conversation the member has open —
 * the same `orderService.place` `orders.create` calls with `conversationId`.
 */
export const createInboxOrderAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(createInboxOrderRequest)
  .action(
    async ({
      ctx: { user, workspace, workspaceMember },
      bindArgsParsedInputs: [workspaceId, conversationId],
      parsedInput,
    }) => {
      const order = await orderService.place({
        ...parsedInput,
        workspaceId,
        source: "manual",
        actor: { type: "user", userId: user.id },
        contact: await resolveOrderContact(
          orderCallerOfAction({ workspace, workspaceMember, user }),
          { conversationId },
        ),
      })
      return { id: order.id, number: order.number }
    },
  )

/** Records the customer's payment, as `orders.markPaid`, in the member's order scope. */
export const markOrderPaidAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(async ({ ctx, bindArgsParsedInputs: [workspaceId, orderId] }) => {
    const { purchaseQueued } = await orderService.markPaid({
      workspaceId,
      orderId,
      scope: await orderScopeForCaller(orderCallerOfAction(ctx)),
    })
    return { purchaseQueued }
  })

/** Corrects an open order's customer, address or note, as `orders.updateDetails`, in the member's order scope. */
export const updateOrderDetailsAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(updateOrderDetailsRequest)
  .action(
    async ({
      ctx,
      bindArgsParsedInputs: [workspaceId, orderId],
      parsedInput,
    }) => {
      await orderService.updateCustomerDetails({
        ...parsedInput,
        workspaceId,
        orderId,
        scope: await orderScopeForCaller(orderCallerOfAction(ctx)),
      })
    },
  )
