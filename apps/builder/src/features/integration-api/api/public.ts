import { incomingApiMessageSchema } from "@chatbotx.io/integration-api"
import { enqueueIntegrationJob } from "@chatbotx.io/worker-config"
import { z } from "zod"
import { logger } from "@/lib/log"
import { possibleErrorsOnWritingToApiChannel } from "@/lib/orpc/orpc-error-helper"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"
import { channelApiTokenAPI } from "@/orpc"

const assertNotRateLimited = (
  inboxId: string,
  resHeaders?: Headers,
): Promise<void> =>
  assertApiNotRateLimited({
    scope: "channel-api-rate-limit",
    key: inboxId,
    resHeaders,
  })

export const channelsPublicRouter = {
  sendMessage: channelApiTokenAPI
    .route({
      method: "POST",
      path: "/v1/channels/api/messages",
      summary: "Send inbound message from your application",
      description:
        "`message.sourceId` is the idempotency key — sending the same value twice for the same contact does not create a duplicate message. Always send a stable id, never a random one per retry.",
      tags: ["API Channel"],
      successStatus: 202,
    })
    .input(incomingApiMessageSchema)
    .output(
      z.object({
        accepted: z.boolean(),
        messageSourceId: z.string(),
      }),
    )
    .errors(possibleErrorsOnWritingToApiChannel)
    .handler(async ({ context, input }) => {
      await assertNotRateLimited(context.inbox.id, context.resHeaders)

      await enqueueIntegrationJob({
        type: "incomingMessage",
        data: {
          integrationType: "api",
          integrationIdentifier: context.inbox.id,
          payload: input,
        },
      })

      return { accepted: true, messageSourceId: input.message.sourceId }
    }),

  typing: channelApiTokenAPI
    .route({
      method: "POST",
      path: "/v1/channels/api/typing",
      summary: "Report contact typing",
      description:
        "Records a typing indicator for the contact. Currently accepted and logged only; no downstream effect yet.",
      tags: ["API Channel"],
      successStatus: 204,
    })
    .input(
      z.object({
        contact: z
          .object({
            sourceId: z.string().min(1).describe("Contact id in your system."),
          })
          .describe("Contact who is typing."),
        typing: z
          .boolean()
          .describe("Whether the contact started or stopped typing."),
      }),
    )
    .errors(possibleErrorsOnWritingToApiChannel)
    .handler(async ({ context, input }) => {
      await assertNotRateLimited(context.inbox.id, context.resHeaders)

      // No downstream consumer for inbound "contact is typing" today (no
      // matching IntegrationJobAction/worker handler) — accepted and
      // acknowledged, not yet relayed anywhere. Revisit if/when the inbox UI
      // needs to reflect contact-side typing state.
      logger.debug(
        { inboxId: context.inbox.id, sourceId: input.contact.sourceId },
        "Received contact typing notification",
      )
    }),

  markRead: channelApiTokenAPI
    .route({
      method: "POST",
      path: "/v1/channels/api/read",
      summary: "Report contact read outbound messages",
      description:
        "Marks the conversation as read up to this contact, mirroring a read receipt from the channel.",
      tags: ["API Channel"],
      successStatus: 204,
    })
    .input(
      z.object({
        contact: z
          .object({
            sourceId: z.string().min(1).describe("Contact id in your system."),
          })
          .describe("Contact who read the messages."),
      }),
    )
    .errors(possibleErrorsOnWritingToApiChannel)
    .handler(async ({ context, input }) => {
      await assertNotRateLimited(context.inbox.id, context.resHeaders)

      await enqueueIntegrationJob({
        type: "contactMarkAsRead",
        data: {
          integrationType: "api",
          integrationIdentifier: context.inbox.id,
          sourceConversationId: input.contact.sourceId,
          payload: input,
        },
      })
    }),

  deliveryStatus: channelApiTokenAPI
    .route({
      method: "POST",
      path: "/v1/channels/api/delivery-status",
      summary: "Report delivery status for outbound message",
      description:
        "Reports that an outbound message was delivered, read or failed. Both fields identify the message: `messageId` is the id your outbound callback returned for it, and `contact.sourceId` is the contact's id in your system.",
      tags: ["API Channel"],
      successStatus: 204,
    })
    .input(
      z.object({
        messageId: z
          .string()
          .min(1)
          .describe(
            "Id of the message being reported on, echoed back from the outbound callback.",
          ),
        contact: z
          .object({
            sourceId: z.string().min(1).describe("Contact id in your system."),
          })
          .describe("Contact the message was sent to."),
        status: z
          .enum(["delivered", "failed", "read"])
          .describe("Delivery outcome for the message."),
        timestamp: z.iso
          .datetime({ offset: true })
          .describe(
            "When the status change occurred, as an ISO 8601 datetime with a UTC offset, e.g. `2026-01-01T00:00:00Z`.",
          ),
        error: z
          .unknown()
          .optional()
          .describe("Provider error details, present when status is `failed`."),
      }),
    )
    .errors(possibleErrorsOnWritingToApiChannel)
    .handler(async ({ context, input }) => {
      await assertNotRateLimited(context.inbox.id, context.resHeaders)

      await enqueueIntegrationJob({
        type: "messageStatus",
        data: {
          integrationType: "api",
          integrationIdentifier: context.inbox.id,
          // The worker reads epoch values; the API takes ISO 8601.
          payload: { ...input, timestamp: Date.parse(input.timestamp) },
        },
      })
    }),

  me: channelApiTokenAPI
    .route({
      method: "GET",
      path: "/v1/channels/api/me",
      summary: "Verify token and echo connected inbox identity",
      description:
        "Use this to confirm a token is valid and discover which inbox and workspace it is scoped to.",
      tags: ["API Channel"],
    })
    .output(
      z.object({
        inboxId: z.string(),
        inboxName: z.string(),
        workspaceId: z.string(),
      }),
    )
    .handler(({ context }) => ({
      inboxId: context.inbox.id,
      inboxName: context.inbox.name,
      workspaceId: context.workspace.id,
    })),
}
