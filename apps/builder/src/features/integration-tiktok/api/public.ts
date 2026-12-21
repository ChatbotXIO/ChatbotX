import { tiktokIntegrationService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

const tiktokChannelIdSchema = zodBigintAsString().describe(
  "TikTok channel (integration) id. Get it from `tiktokChannels.list`.",
)

const commentToMessageStatusSchema = z
  .enum(["ENABLE", "DISABLE"])
  .nullable()
  .describe(
    "Comment-to-Message state on TikTok, or null when TikTok did not say.",
  )

const welcomeFlowIdSchema = zodBigintAsString()
  .nullable()
  .describe(
    "Flow sent to a contact's first message on this TikTok account, instead of Keywords and Default Reply; null when none is set. Get flow ids from `flows.list`.",
  )

export const tiktokChannelsPublicRouter = {
  getWelcomeFlow: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-channels/{id}/welcome-flow",
      summary: "Get TikTok welcome flow",
      description:
        "Returns the flow sent to a contact's first message on this TikTok account. Change it with `tiktokChannels.updateWelcomeFlow`.",
      tags: ["Channels"],
    })
    .input(z.object({ id: tiktokChannelIdSchema }))
    .output(z.object({ welcomeFlowId: welcomeFlowIdSchema }))
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const integration = await tiktokIntegrationService.findById({
        workspaceId: context.workspace.id,
        id: input.id,
      })
      return { welcomeFlowId: integration.welcomeFlowId ?? null }
    }),

  updateWelcomeFlow: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/tiktok-channels/{id}/welcome-flow",
      summary: "Set or clear TikTok welcome flow",
      description:
        "Sets the flow sent to a contact's first message on this TikTok account (null clears it). That first message then skips Keywords and Default Reply. The flow must be published; an unpublished or deactivated flow is ignored and normal routing runs.",
      tags: ["Channels"],
    })
    .input(
      z.object({
        id: tiktokChannelIdSchema,
        welcomeFlowId: welcomeFlowIdSchema,
      }),
    )
    .output(z.object({ welcomeFlowId: welcomeFlowIdSchema }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await tiktokIntegrationService.updateWelcomeFlow({
          workspaceId: context.workspace.id,
          id: input.id,
          welcomeFlowId: input.welcomeFlowId,
        }),
    ),

  getCommentToMessage: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-channels/{id}/comment-to-message",
      summary: "Get TikTok Comment-to-Message state",
      description:
        "Reads, live from TikTok, whether Comment-to-Message (DMing people who comment) is on for this account; it can be changed in the TikTok app too. Use `tiktokChannels.updateCommentToMessage` to change it.",
      tags: ["Channels"],
    })
    .input(z.object({ id: tiktokChannelIdSchema }))
    .output(z.object({ status: commentToMessageStatusSchema }))
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => ({
      status: await tiktokIntegrationService.refreshCommentToMessage({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    })),

  updateCommentToMessage: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/tiktok-channels/{id}/comment-to-message",
      summary: "Enable or disable TikTok Comment-to-Message",
      description:
        "Turns Comment-to-Message on or off for a TikTok account. TikTok only allows it for eligible accounts (region, age, business account, messaging permissions) and its rejection reason is returned as-is. Check the result with `tiktokChannels.getCommentToMessage`.",
      tags: ["Channels"],
    })
    .input(
      z.object({
        id: tiktokChannelIdSchema,
        enabled: z
          .boolean()
          .describe("Whether Comment-to-Message should be on."),
      }),
    )
    .output(z.object({ status: commentToMessageStatusSchema }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => ({
      status: await tiktokIntegrationService.setCommentToMessage({
        workspaceId: context.workspace.id,
        id: input.id,
        enabled: input.enabled,
      }),
    })),
}
