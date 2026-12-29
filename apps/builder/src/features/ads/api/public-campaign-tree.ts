import { adsCampaignTreeService } from "@chatbotx.io/business/ads-campaign-tree"
import {
  listCampaignTreeInputSchema,
  listCampaignTreeOutputSchema,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const LIST_CAMPAIGN_TREE_DESCRIPTION =
  "Lists the campaigns, ad sets or ads (`level`) of every ad account of every network the workspace syncs (Meta, Google, TikTok), one level at a time, from our own copy: no network call. Open a campaign's ad sets with `level: adSet` and `parentId` set to the campaign's `id`, and an ad set's ads the same way. Search (`q`), network, ad account, status and presence filters, a sort and a page are applied on the server. The copy is the one `ads.getSyncHealth` describes: a row says when it was last synced (`lastSyncedAt`) and an account whose last sync failed or has not run shows what we last saw. An object we stopped finding is `presence: unlisted` (\"no longer listed\"): it may be archived or deleted at the network, which a missing object alone does not prove; only `presence: deleted` is the network's own word. Budget, spend cap, schedule, bid and review are what the last sync read (`null`: none set, or not reported by the network). Only the ad accounts the workspace chose (`ads.getSettings`) and networks the platform shows are listed. This lists configuration, not numbers: spend and results are in the reports. Needs the `ads` scope; a read-only token works."

/** `ads.listCampaignTree`: the builder's twin is in `campaign-tree.ts`. */
export const adsCampaignTreePublicRouter = {
  listCampaignTree: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/campaign-tree",
      summary: "List campaigns, ad sets and ads",
      description: LIST_CAMPAIGN_TREE_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(
      listCampaignTreeInputSchema.meta({
        examples: [
          { level: "campaign", status: "active", sort: "name", page: 1 },
        ],
      }),
    )
    .output(listCampaignTreeOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      adsCampaignTreeService.list({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),
}
