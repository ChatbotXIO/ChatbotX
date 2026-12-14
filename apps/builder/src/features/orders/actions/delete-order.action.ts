"use server"

import { orderService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { orderCallerOfAction, orderScopeForCaller } from "../lib/order-access"

/** The same `orderService.delete` the `orders.delete` public procedure calls. */
export const deleteOrderAction = workspaceActionClientAllowExpired
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(async ({ ctx, bindArgsParsedInputs: [workspaceId, orderId] }) => {
    await orderService.delete({
      workspaceId,
      orderId,
      scope: await orderScopeForCaller(orderCallerOfAction(ctx)),
    })
  })
