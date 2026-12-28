import {
  aiPlatformWorkspaceService,
  isAiPlatformError,
} from "@chatbotx.io/business/ai-platform"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnUpdatingAiPlatform,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  aiPlatformStatusResource,
  updateAiPlatformPublicRequest,
} from "../schema/public"

// Using the AI Platform is a workspace integration. No member-permission check
// here: every caller that can reach a write is already an owner or admin
// (workspace tokens are made by super admins, read_only tokens cannot PATCH,
// account tokens only reach their own workspaces, MCP OAuth is owner/super
// admin only, and mobile sessions do not reach these routes).
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("integrations")

const STATUS_DESCRIPTION =
  "Prices are in AI credits: 1 credit = $0.001 of AI usage, everything included. A perMinute price is prorated by audio duration. Account balances are private and are not included; use accountAiCreditUsage.getBalance with an account token holding ai_credit_usage. New paid runs need a positive balance. Free calls consume no credits. In an AI Agent or AI flow step with provider `aiPlatform`, an empty `model` means the default: `defaultModels` names the model used for each capability."

export const aiPlatformPublicRouter = {
  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-platform",
      summary: "Get AI Platform status",
      description: `Whether this workspace uses the AI Platform (AI run on the platform's own provider keys, paid with AI credits), whether it is offered at all (\`available\`), the provider, the models you can pick with their price in credits, without the owner's account balance. ${STATUS_DESCRIPTION}`,
      tags: ["Integrations"],
    })
    .output(aiPlatformStatusResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context }) =>
        await aiPlatformWorkspaceService.getStatus({
          workspaceId: context.workspace.id,
        }),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ai-platform",
      summary: "Turn AI Platform on or off",
      description: `Turns the AI Platform on (\`{"enabled": true}\`) or off for this workspace and returns the new status. Turning it on is refused with \`aiPlatformNotConfigured\` while \`available\` is false; turning it off works even then. Both are refused once the trial has expired. While it is on, automatic replies of all agents run in one of three modes: \`autoReply\` true = AI credits first, then the workspace's own AI keys; \`autoReply\` false and \`fallback\` true = own keys first on every message, AI credits only when they fail or are missing; both false = own keys only, no credits spent on replies (knowledge search may still use them). Turning off the main switch clears \`autoReply\`, keeps \`fallback\` and blocks steps set to provider \`aiPlatform\`. ${STATUS_DESCRIPTION}`,
      tags: ["Integrations"],
    })
    .input(updateAiPlatformPublicRequest)
    .output(aiPlatformStatusResource)
    .errors(possibleErrorsOnUpdatingAiPlatform)
    .handler(async ({ context, input }) => {
      try {
        return await aiPlatformWorkspaceService.setEnabled({
          workspaceId: context.workspace.id,
          ...input,
        })
      } catch (error) {
        if (isAiPlatformError(error) && error.reason === "notConfigured") {
          throw new ChatbotXException(
            "AI Platform is not set up for this workspace, so it cannot be turned on.",
            "aiPlatformNotConfigured",
            422,
          )
        }
        throw error
      }
    }),
}
