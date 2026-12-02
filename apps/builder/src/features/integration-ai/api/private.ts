import { aiPlatformCredentialService } from "@chatbotx.io/business"
import { listAiPlatformProvidersResponse } from "@/features/integrations/schema/ai-provider"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

/**
 * Same data as the public `integrations.listAiPlatformProviders`, for the
 * Connect dialogs: whether each AI provider's platform key is available, why
 * not. Never a key, never a provider call.
 */
const listAiPlatformProvidersAPI = authorizedAPI
  .route({
    method: "GET",
    path: "/workspaces/{workspaceId}/integrations/ai-platform-providers",
    summary: "List platform AI providers",
    tags: ["Integrations"],
  })
  .input(withWorkspaceIdSchema)
  .output(listAiPlatformProvidersResponse)
  .errors(possibleErrorsOnListingResource)
  .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
  .handler(async ({ input }) => ({
    data: await aiPlatformCredentialService.listAvailability({
      workspaceId: input.workspaceId,
    }),
  }))

export const integrationAiAPI = {
  listAiPlatformProviders: listAiPlatformProvidersAPI,
}
