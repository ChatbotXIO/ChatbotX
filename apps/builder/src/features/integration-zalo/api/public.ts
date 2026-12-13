import {
  getZnsTemplateForInbox,
  listZnsTemplatesForInbox,
  zaloIntegrationService,
} from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { createChannelReadRoutes } from "@/features/channel-integrations/api/public"
import {
  possibleErrorsOnListingZnsTemplates,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

const znsChannelRequest = z.object({
  id: zodBigintAsString().describe(
    "Zalo channel (integration) id. Get it from `zaloChannels.list`.",
  ),
})

/** The inbox of a Zalo channel of the workspace (404 for another workspace's). */
const zaloInboxIdOf = async (
  workspaceId: string,
  id: string,
): Promise<string> => {
  const integration = await zaloIntegrationService.findById({ id, workspaceId })
  return integration.inboxId
}

export const zaloChannelsPublicRouter = {
  ...createChannelReadRoutes("zalo"),
  updateTagSync: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/zalo-channels/{id}/tag-sync",
      summary: "Enable or disable tag sync for Zalo channel",
      description:
        "Toggles whether this Zalo channel's tags sync into the workspace as contact tags.",
      tags: ["Channels"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Zalo channel (integration) id. Get it from `zaloChannels.list`.",
        ),
        enabled: z.boolean().describe("Whether tag sync should be enabled."),
      }),
    )
    .output(z.object({ syncTagEnabledAt: z.date().nullable() }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const syncTagEnabledAt = await zaloIntegrationService.updateTagSync({
        workspaceId: context.workspace.id,
        integrationId: input.id,
        enabled: input.enabled,
      })
      return { syncTagEnabledAt }
    }),

  listZnsTemplates: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-channels/{id}/zns-templates",
      summary: "List Zalo ZNS templates",
      description:
        'The Official Account\'s approved ZNS (Zalo Notification Service) templates, read from Zalo. Use a `templateId` with the returned `inboxId` in `ecommerceSettings.updateOrderMessageTemplates` (`zaloZns`) and read its parameters with `zaloChannels.getZnsTemplate`. When Zalo has not granted the OA permission to send ZNS (not registered for ZNS, no ZBS account, blocked) the answer is `permission: "denied"` with a `reason` and no templates.',
      tags: ["Channels"],
    })
    .input(znsChannelRequest)
    .output(
      z.object({
        inboxId: z.string(),
        permission: z
          .enum(["granted", "denied"])
          .describe(
            "`denied`: Zalo refuses ZNS for this Official Account; `data` is empty.",
          ),
        reason: z.string().optional(),
        data: z.array(
          z.object({
            templateId: z.string(),
            name: z.string(),
            status: z.string(),
          }),
        ),
      }),
    )
    .errors(possibleErrorsOnListingZnsTemplates)
    .handler(async ({ context, input }) => {
      const inboxId = await zaloInboxIdOf(context.workspace.id, input.id)
      const list = await listZnsTemplatesForInbox({
        workspaceId: context.workspace.id,
        inboxId,
      })
      return list.permission === "granted"
        ? { inboxId, permission: list.permission, data: list.templates }
        : {
            inboxId,
            permission: list.permission,
            reason: list.reason,
            data: [],
          }
    }),

  getZnsTemplate: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-channels/{id}/zns-templates/{templateId}",
      summary: "Get a Zalo ZNS template",
      description:
        "One ZNS template with its parameters (name, type, required, max length): the keys to map in `ecommerceSettings.updateOrderMessageTemplates` (`zaloZns.<inboxId>.params`). Get `templateId` from `zaloChannels.listZnsTemplates`. `tag` is Zalo's template tag: since 15/10/2026 Zalo sends `customerCare` (Tag 2) and `promotion` (Tag 3) templates only from 7:00 to 22:00, so prefer a `transaction` (Tag 1) template for order confirmations.",
      tags: ["Channels"],
    })
    .input(
      znsChannelRequest.extend({
        templateId: z.string().regex(/^\d+$/).describe("ZNS template id."),
      }),
    )
    .output(
      z.object({
        templateId: z.string(),
        name: z.string(),
        status: z.string(),
        tag: z.enum(["transaction", "customerCare", "promotion"]).nullable(),
        parameters: z.array(
          z.object({
            name: z.string(),
            type: z.string(),
            required: z.boolean(),
            maxLength: z.number(),
          }),
        ),
      }),
    )
    .errors(possibleErrorsOnListingZnsTemplates)
    .handler(async ({ context, input }) =>
      getZnsTemplateForInbox({
        workspaceId: context.workspace.id,
        inboxId: await zaloInboxIdOf(context.workspace.id, input.id),
        templateId: input.templateId,
      }),
    ),
}
