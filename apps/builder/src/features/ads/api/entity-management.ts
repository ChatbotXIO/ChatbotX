import {
  getAdsEntityRecommendations,
  listAdsChanges,
  updateAdsEntityStatus,
} from "@chatbotx.io/business/ads-entity-management"
import {
  getEntityRecommendationsInputSchema,
  getEntityRecommendationsOutputSchema,
  listChangesInputSchema,
  listChangesOutputSchema,
  updateEntityStatusInputSchema,
  updateEntityStatusOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/schema"
import { z } from "zod"
import {
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

const withWorkspace = z.object({ workspaceId: z.string() })
type WorkspaceInput = z.infer<typeof withWorkspace>
const workspaceIdOf = (input: WorkspaceInput) => input.workspaceId

/**
 * Builder twins of `public-entity-management.ts`: the same service calls,
 * with the caller's workspace as plain data. Turning on or off needs the
 * member permission `ads`; the advice is a read (`ads` or `analytics`).
 */
export const adsEntityManagementAPI = {
  updateEntityStatus: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ads/entities/status",
      summary: "Turn ads on or off",
      tags: ["Ads"],
    })
    .input(updateEntityStatusInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(updateEntityStatusOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      updateAdsEntityStatus(input, {
        via: "builder",
        userId: context.user.id,
      }),
    ),

  listChanges: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/changes",
      summary: "List ad changes",
      tags: ["Ads"],
    })
    .input(listChangesInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(listChangesOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) => listAdsChanges(input)),

  getEntityRecommendations: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/entities/recommendations",
      summary: "Get ad network advice for ads",
      tags: ["Ads"],
    })
    .input(getEntityRecommendationsInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(getEntityRecommendationsOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) => getAdsEntityRecommendations(input)),
}
