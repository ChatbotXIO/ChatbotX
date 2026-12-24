import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { aiPlatformStatusResource } from "../schema/public"

/**
 * Builder-only read of the same status `aiPlatform.get` returns (the public
 * procedure and this one call `aiPlatformWorkspaceService.getStatus`). Any member of the
 * workspace may read it: the flow editor shows the AI Platform steps and
 * their models from it. It carries no key, cost price or markup.
 */
export const aiPlatformAPI = {
  getStatus: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-platform",
      summary: "Get AI Platform status (builder)",
      tags: ["Integrations"],
    })
    .input(z.object({ workspaceId: zodBigintAsString() }))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPlatformStatusResource)
    .handler(
      async ({ input }) =>
        await aiPlatformWorkspaceService.getStatus({
          workspaceId: input.workspaceId,
        }),
    ),
}
