import {
  getAdsEntityRecommendations,
  getSpendGuardRails,
  listAdsChanges,
  previewAdsEntityChange,
  setSpendGuardRails,
  updateAdsEntity,
  updateAdsEntityStatus,
} from "@chatbotx.io/business/ads-entity-management"
import {
  previewChangeInputSchema,
  previewChangeOutputSchema,
  setSpendGuardRailsInputSchema,
  spendGuardRailsSchema,
  updateEntityInputSchema,
  updateEntityOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import {
  getEntityRecommendationsInputSchema,
  getEntityRecommendationsOutputSchema,
  listChangesInputSchema,
  listChangesOutputSchema,
  updateEntityStatusInputSchema,
  updateEntityStatusOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/schema"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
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
    .handler(({ context, input }) =>
      listAdsChanges(input, {
        caller: { via: "builder", userId: context.user.id },
        canSeeActors: hasWorkspacePermission(
          context.workspaceMember.permissions,
          "superAdmin",
        ),
      }),
    ),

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

  updateEntity: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ads/entities",
      summary: "Change an ad object: name, budget, spend cap, schedule or bid",
      tags: ["Ads"],
    })
    .input(updateEntityInputSchema.safeExtend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(updateEntityOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      updateAdsEntity(input, { via: "builder", userId: context.user.id }),
    ),

  previewChange: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/entities/preview",
      summary: "Preview a change to an ad object",
      tags: ["Ads"],
    })
    .input(previewChangeInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(previewChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      previewAdsEntityChange(input, {
        via: "builder",
        userId: context.user.id,
      }),
    ),

  getSpendGuardRails: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/spend-guard-rails",
      summary: "Get the spend guard rails",
      tags: ["Ads"],
    })
    .input(withWorkspace)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(spendGuardRailsSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) => getSpendGuardRails(input.workspaceId)),

  setSpendGuardRails: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/ads/spend-guard-rails",
      summary: "Set the spend guard rails",
      tags: ["Ads"],
    })
    .input(setSpendGuardRailsInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("superAdmin"), workspaceIdOf)
    .output(spendGuardRailsSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) => {
      const { workspaceId, ...change } = input
      return setSpendGuardRails(workspaceId, change, {
        userId: context.user.id,
      })
    }),
}
