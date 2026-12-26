import { adsCampaignTreeService } from "@chatbotx.io/business/ads-campaign-tree"
import {
  listCampaignTreeInputSchema,
  listCampaignTreeOutputSchema,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

/** Builder twin of `ads.listCampaignTree` (`public-campaign-tree.ts`): the same `adsCampaignTreeService.list`. */
export const adsCampaignTreeAPI = {
  listCampaignTree: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/campaign-tree",
      summary: "List campaigns, ad sets and ads",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema.extend(listCampaignTreeInputSchema.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(listCampaignTreeOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) => adsCampaignTreeService.list(input)),
}
