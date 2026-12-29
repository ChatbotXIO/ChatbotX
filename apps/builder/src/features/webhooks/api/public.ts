import {
  listAttentionSummaryEvents,
  webhookService,
} from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import { webhookSigningSecretService } from "@chatbotx.io/business/webhook/signing-secret"
import z from "zod"
import { bulkUpdateIdsRequest } from "@/features/common/schema"
import { documentConditionDiscriminator } from "@/features/conditions/lib/openapi"
import {
  possibleErrorsOnCreatingResource,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnFindingWithCursor,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { publicListRequest, publicListResponse } from "@/lib/public-api/list"
import { requireFullAccessToken } from "@/middlewares/workspace-token-auth"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { WEBHOOK_SIGNING_SECRET_ROTATE_PATH } from "../lib/api-paths"
import {
  possibleErrorsOnResendingDelivery,
  possibleErrorsOnRotatingSigningSecret,
} from "../lib/error-sets"
import {
  getWebhookDelivery,
  listWebhookDeliveries,
  resendWebhookDelivery,
} from "../lib/webhook-deliveries"
import {
  listAttentionSummaryEventsRequest,
  listAttentionSummaryEventsResponse,
  listWebhookDeliveriesRequest,
  listWebhookDeliveriesResponse,
  publicWebhookDeliveryDetail,
  resendWebhookDeliveryResponse,
  webhookDeliveryPath,
  webhookSigningSecretResponse,
} from "../schema/delivery"
import {
  webhookConditionSchema,
  webhookConditionsInput,
} from "../schema/messages-condition"
import {
  createdWebhookResource,
  publicWebhookResource,
  webhookIdSchema,
} from "../schema/resource"
import { updateWebhookSettingsRequest } from "../schema/update-webhook-schema"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("integrations")

documentConditionDiscriminator(webhookConditionSchema)

// Only a full-access token (the API analogue of a workspace admin) may read or
// rotate the signing secret, read a delivery body (customer message content),
// or resend one (it goes to the webhook's current URL).
const fullAccessAPI = workspaceTokenAuthAPI.use(requireFullAccessToken)

/** Sent on every response that carries the plaintext secret, so no proxy or browser keeps it. */
const NO_STORE = "no-store"

// Same loose row shape as `triggerResource`'s conditions: `value` varies per
// condition `type`, and this is a read-only resource.
const webhookConditionResource = z.object({
  id: z.string(),
  type: z.string(),
  sourceId: z.string().nullable(),
  operator: z.string().nullable(),
  value: z
    .unknown()
    .describe(
      "Settings of the condition; its shape depends on `type` (the same as in `webhooks.create`). For `messages`: `{ events, inboxScope, inboxIds }`.",
    ),
})

const webhookWithConditionsResource = publicWebhookResource.extend({
  conditions: z.array(webhookConditionResource),
})

const findWebhookResource = async (workspaceId: string, id: string) =>
  webhookWithConditionsResource.parse(
    await webhookService.findWithConditionsOrFail({ workspaceId, id }),
  )

export const webhooksPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/webhooks",
      summary: "List webhooks",
      description:
        "Use this to find registered webhook ids before inspecting one with `webhooks.get` or removing one with `webhooks.delete`. Returns webhooks registered in this workspace.",
      tags: ["Webhooks"],
    })
    .input(publicListRequest)
    .output(publicListResponse(publicWebhookResource))
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await webhookService.list({
          workspaceId: context.workspace.id,
          page: input.page,
          perPage: input.perPage,
        }),
    ),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/webhooks",
      summary: "Register webhook",
      description:
        "Registers a URL to receive system events (e.g. new contact, tag applied) and, with a `messages` condition, message events (received, sent, read, failed) from all inboxes or only selected ones, and with an `adsAttention` condition, ads that need attention opening and resolving (`attention_opened`, `attention_resolved`, `attention_summary`). Automation platforms (e.g. n8n) can call this to auto-attach a webhook when a workflow is activated. Read the signing secret that signs each delivery with `webhooks.getSigningSecret`.",
      successStatus: 201,
      tags: ["Webhooks"],
    })
    .input(
      z.object({
        name: z.string().trim().min(1).max(255).describe("Webhook name."),
        url: z
          .string()
          .trim()
          .url()
          .max(1000)
          .describe(
            "URL to receive HTTP POST requests when a matching event occurs.",
          ),
        conditions: webhookConditionsInput,
      }),
    )
    .output(createdWebhookResource)
    .errors(possibleErrorsOnCreatingResource)
    .handler(async ({ context, input }) => {
      const { name, url, conditions } = input

      return await webhookService.register({
        workspaceId: context.workspace.id,
        name,
        url,
        conditions,
      })
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/webhooks/{id}",
      summary: "Get webhook",
      description:
        "Returns one webhook's URL, active state, whether deliveries are paused or disabled (`pausedUntil`, `disabledAt`, `disabledReason`; clear them with `webhooks.resume`) and the event conditions that fire it. Use `webhooks.list` to find its id first.",
      tags: ["Webhooks"],
    })
    .input(z.object({ id: webhookIdSchema }))
    .output(webhookWithConditionsResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await findWebhookResource(context.workspace.id, input.id),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/webhooks/{id}",
      summary: "Replace webhook URL and conditions",
      description:
        "Overwrites a webhook's target URL and its full set of event conditions; a condition sent with its `id` is kept and updated, one left out is removed. Call `webhooks.get` to inspect current values first.",
      tags: ["Webhooks"],
    })
    .input(
      z.object({
        id: webhookIdSchema,
        url: z
          .string()
          .trim()
          .url()
          .max(1000)
          .describe(
            "URL to receive HTTP POST requests when a matching event occurs. Must be a public address.",
          ),
        conditions: webhookConditionsInput,
      }),
    )
    .output(webhookWithConditionsResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const updated = await webhookService.updateWithConditions({
        workspaceId,
        id: input.id,
        url: input.url,
        conditions: input.conditions,
      })
      if (!updated) {
        throw notFoundException("Webhook not found")
      }
      return await findWebhookResource(workspaceId, input.id)
    }),

  updateSettings: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/webhooks/{id}/settings",
      summary: "Update webhook name or active state",
      description:
        "Renames a webhook or turns its deliveries on/off without touching its URL and conditions. Use `webhooks.update` to change those instead.",
      tags: ["Webhooks"],
    })
    .input(
      updateWebhookSettingsRequest.extend({
        id: webhookIdSchema,
        name: updateWebhookSettingsRequest.shape.name.describe(
          "New webhook name.",
        ),
        active: updateWebhookSettingsRequest.shape.active.describe(
          "Whether the webhook receives events.",
        ),
      }),
    )
    .output(webhookWithConditionsResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...patch } = input
      const workspaceId = context.workspace.id
      await webhookService.updateSettings({ workspaceId, id, ...patch })
      return await findWebhookResource(workspaceId, id)
    }),

  deleteMany: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/webhooks/bulk-delete",
      summary: "Unregister multiple webhooks",
      description:
        "Permanently deletes several webhooks in one call; ids outside this workspace are ignored. Use `webhooks.list` to find their ids first.",
      successStatus: 204,
      tags: ["Webhooks"],
    })
    .input(bulkUpdateIdsRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await webhookService.deleteMany({
        workspaceId: context.workspace.id,
        ids: input.ids,
      })
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/webhooks/{id}",
      summary: "Unregister webhook",
      description:
        "Permanently deletes a registered webhook. Use `webhooks.list` to find its id first.",
      successStatus: 204,
      tags: ["Webhooks"],
    })
    .input(z.object({ id: webhookIdSchema }))
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await webhookService.unregister({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),

  resume: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/webhooks/{id}/resume",
      summary: "Resume webhook deliveries",
      description:
        "Clears a temporary pause (the endpoint kept failing) or a permanent disable (the endpoint answered that it is gone) so deliveries start again. Check `pausedUntil` and `disabledAt` with `webhooks.get` first, and fix the endpoint before resuming.",
      tags: ["Webhooks"],
    })
    .input(z.object({ id: webhookIdSchema }))
    .output(webhookWithConditionsResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await webhookService.resume({ workspaceId, id: input.id })
      return await findWebhookResource(workspaceId, input.id)
    }),

  listDeliveries: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/webhooks/{id}/deliveries",
      summary: "List webhook deliveries",
      description:
        "Delivery history of the last 3 days, newest first: one row per event sent to this webhook, with its status, attempts and the last error. The event body is not included; read it with `webhooks.getDelivery`. Filter by `status` (for example `failed`) or `event`, and page with `nextCursor`.",
      tags: ["Webhooks"],
    })
    .input(listWebhookDeliveriesRequest)
    .output(listWebhookDeliveriesResponse)
    .errors(possibleErrorsOnFindingWithCursor)
    .handler(
      async ({ context, input }) =>
        await listWebhookDeliveries(context.workspace.id, input),
    ),

  getDelivery: fullAccessAPI
    .route({
      method: "GET",
      path: "/v1/webhooks/{id}/deliveries/{deliveryId}",
      summary: "Get webhook delivery",
      description:
        "Returns one delivery with the exact event body (`payload`) that is sent to the endpoint. Needs a full-access token. Use `webhooks.listDeliveries` to find its id first.",
      tags: ["Webhooks"],
    })
    .input(webhookDeliveryPath)
    .output(publicWebhookDeliveryDetail)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await getWebhookDelivery({
          workspaceId: context.workspace.id,
          webhookId: input.id,
          delivery: input.deliveryId,
        }),
    ),

  resendDelivery: fullAccessAPI
    .route({
      method: "POST",
      path: "/v1/webhooks/{id}/deliveries/{deliveryId}/resend",
      summary: "Resend webhook delivery",
      description:
        "Sends the same event (same body, same event id) to the webhook's current URL again, for example after fixing the endpoint. Works on deliveries from the last 3 days of a webhook that is still active. The copy appears in `webhooks.listDeliveries`. Refused with 409 `webhookDeliveryInProgress` while the delivery is still being sent, `webhookUnavailable` when the webhook is turned off, disabled or deleted, and `webhookDeliveryAlreadyQueued` when a copy of the same event is already waiting.",
      tags: ["Webhooks"],
    })
    .input(webhookDeliveryPath)
    .output(resendWebhookDeliveryResponse)
    .errors(possibleErrorsOnResendingDelivery)
    .handler(
      async ({ context, input }) =>
        await resendWebhookDelivery({
          workspaceId: context.workspace.id,
          webhookId: input.id,
          delivery: input.deliveryId,
        }),
    ),

  listAttentionSummaryEvents: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/webhooks/{id}/attention-summaries/{summaryId}/events",
      summary: "List attention summary events",
      description:
        "Lists every ads attention transition an `attention_summary` delivery carried (its `summary.id`), oldest first: why it was summarized (`reason`), the account-level episode that hid it (`parentEpisodeId`) and the envelope it would have been sent with alone. Kept 30 days after the summary was sent. Page with `nextCursor`.",
      tags: ["Webhooks"],
    })
    .input(listAttentionSummaryEventsRequest)
    .output(listAttentionSummaryEventsResponse)
    .errors(possibleErrorsOnFindingWithCursor)
    .handler(
      async ({ context, input }) =>
        await listAttentionSummaryEvents({
          workspaceId: context.workspace.id,
          webhookId: input.id,
          summaryId: input.summaryId,
          cursor: input.cursor,
          limit: input.limit,
        }),
    ),

  getSigningSecret: fullAccessAPI
    .route({
      method: "GET",
      path: "/v1/webhooks/{id}/signing-secret",
      summary: "Get webhook signing secret",
      description:
        "Returns the secret (`whsec_...`) that signs every delivery (Standard Webhooks headers `webhook-id`, `webhook-timestamp`, `webhook-signature`). Needs a full-access token. Treat it like a password: never log or store it where others can read it. Use `webhooks.rotateSigningSecret` if it leaked.",
      tags: ["Webhooks"],
    })
    .input(z.object({ id: webhookIdSchema }))
    .output(webhookSigningSecretResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", NO_STORE)
      return {
        signingSecret: await webhookSigningSecretService.reveal({
          workspaceId: context.workspace.id,
          webhookId: input.id,
        }),
      }
    }),

  rotateSigningSecret: fullAccessAPI
    .route({
      method: "POST",
      path: WEBHOOK_SIGNING_SECRET_ROTATE_PATH,
      summary: "Rotate webhook signing secret",
      description:
        "Creates a new signing secret and returns it. The previous secret keeps signing for 24 hours (deliveries carry both signatures), so update the receiver within that time. Needs a full-access token. Answers 409 `webhookSigningSecretConflict` when someone else rotated at the same moment: read the secret again and retry, and 409 `webhookSigningSecretGraceActive` while the previous secret is still valid (the message says until when): rotate again after that.",
      tags: ["Webhooks"],
    })
    .input(z.object({ id: webhookIdSchema }))
    .output(webhookSigningSecretResponse)
    .errors(possibleErrorsOnRotatingSigningSecret)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", NO_STORE)
      return {
        signingSecret: await webhookSigningSecretService.rotate({
          workspaceId: context.workspace.id,
          webhookId: input.id,
        }),
      }
    }),
}
