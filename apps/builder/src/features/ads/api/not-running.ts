import { adsNotRunningService } from "@chatbotx.io/business/ads-not-running"
import {
  explainNotRunningInputSchema,
  explainNotRunningOutputSchema,
} from "@chatbotx.io/business/ads-not-running/schema"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { possibleErrorsOnFindingResource } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

/** Builder twin of `ads.explainNotRunning` (`public-not-running.ts`): the same `adsNotRunningService.explain`. */
export const adsNotRunningAPI = {
  explainNotRunning: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/campaign-tree/explain",
      summary: "Explain why ads do not run",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema.extend(explainNotRunningInputSchema.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(explainNotRunningOutputSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ input }) => adsNotRunningService.explain(input)),
}
