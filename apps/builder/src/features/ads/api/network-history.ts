import { listAdsNetworkChanges } from "@chatbotx.io/business/ads-network-history"
import {
  listNetworkChangesInputSchema,
  listNetworkChangesOutputSchema,
} from "@chatbotx.io/business/ads-network-history/schema"
import { z } from "zod"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

const withWorkspace = z.object({ workspaceId: z.string() })

/** `ads.listNetworkChanges`'s builder twin: names and emails are shown to a workspace admin only. */
export const adsNetworkHistoryAPI = {
  listNetworkChanges: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/network-changes",
      summary: "List ad network changes",
      tags: ["Ads"],
    })
    .input(listNetworkChangesInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(listNetworkChangesOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      listAdsNetworkChanges(input, {
        canSeePeople: hasWorkspacePermission(
          context.workspaceMember.permissions,
          "superAdmin",
        ),
      }),
    ),
}
