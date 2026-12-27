import { adsAttentionService } from "@chatbotx.io/business/ads-attention"
import {
  adAccountCheckSchema,
  checkAdAccountInputSchema,
  listAttentionInputSchema,
  listAttentionOutputSchema,
} from "@chatbotx.io/business/ads-attention/schema"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  checkAdAccountErrors,
  listAttentionErrors,
} from "../lib/attention-error-sets"

type WorkspaceInput = { workspaceId: string }
const workspaceIdOf = (input: WorkspaceInput) => input.workspaceId

/** Builder twins of `ads.listAttention` and `ads.checkAdAccount` (`public-attention.ts`): the same `adsAttentionService` calls. */
export const adsAttentionAPI = {
  listAttention: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/attention",
      summary: "List ads that need attention",
      tags: ["Ads"],
    })
    .input(listAttentionInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(listAttentionOutputSchema)
    .errors(listAttentionErrors)
    .handler(({ input }) => adsAttentionService.list(input)),

  checkAdAccount: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/ad-accounts/check",
      summary: "Check ad account",
      tags: ["Ads"],
    })
    .input(checkAdAccountInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    // A pre-creation check that reads Meta live through a chosen connection
    // and may record a payment observation: the `ads` permission, like
    // `getAdAccountDetails` of the ad creation wizard.
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(adAccountCheckSchema)
    .errors(checkAdAccountErrors)
    .handler(({ input: { refresh, ...input } }) =>
      adsAttentionService.checkAdAccount({
        ...input,
        forceRefresh: refresh === true,
      }),
    ),
}
