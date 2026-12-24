import { zodBigintAsString } from "@chatbotx.io/utils"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnFindingWithCursor,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  getWebhookDelivery,
  listWebhookDeliveries,
} from "../lib/webhook-deliveries"
import {
  listWebhookDeliveriesRequest,
  listWebhookDeliveriesResponse,
  publicWebhookDeliveryDetail,
  webhookDeliveryPath,
} from "../schema/delivery"

const TAGS = ["Webhooks"]
const BASE = "/workspaces/{workspaceId}/webhooks/{id}/deliveries"

const withWorkspaceId = { workspaceId: zodBigintAsString() }

/**
 * The webhook page's delivery history. Same functions as the public
 * `webhooks.listDeliveries` / `webhooks.getDelivery`; only the caller's
 * session differs. The list needs the `webhooks` permission; one delivery
 * carries the message content it sent (3 days of customers' messages), so it
 * needs workspace superAdmin, like the public API's full-access token.
 */
export const webhooksAuthenticatedAPI = {
  listWebhookDeliveriesAuthenticatedAPI: authorizedAPI
    .route({
      method: "GET",
      path: BASE,
      summary: "List webhook deliveries",
      tags: TAGS,
    })
    .input(listWebhookDeliveriesRequest.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("webhooks"),
      (input) => input.workspaceId,
    )
    .output(listWebhookDeliveriesResponse)
    .errors(possibleErrorsOnFindingWithCursor)
    .handler(
      async ({ input }) =>
        await listWebhookDeliveries(input.workspaceId, input),
    ),

  getWebhookDeliveryAuthenticatedAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/{deliveryId}`,
      summary: "Get webhook delivery",
      tags: TAGS,
    })
    .input(webhookDeliveryPath.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(publicWebhookDeliveryDetail)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ input }) =>
        await getWebhookDelivery({
          workspaceId: input.workspaceId,
          webhookId: input.id,
          delivery: input.deliveryId,
        }),
    ),
}
