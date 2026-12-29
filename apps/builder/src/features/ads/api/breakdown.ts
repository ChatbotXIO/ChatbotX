import { getAdsBreakdown } from "@chatbotx.io/business/ads-breakdown"
import {
  getBreakdownInputSchema,
  getBreakdownOutputSchema,
} from "@chatbotx.io/business/ads-breakdown/schema"
import { z } from "zod"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

const withWorkspace = z.object({ workspaceId: z.string() })

/** `ads.getBreakdown`'s builder twin: the same service call, behind the workspace's ads read permission. */
export const adsBreakdownAPI = {
  getBreakdown: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/breakdown",
      summary: "Get audience breakdown",
      tags: ["Ads"],
    })
    .input(getBreakdownInputSchema.safeExtend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(getBreakdownOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) => getAdsBreakdown(input)),
}
