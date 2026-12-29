import {
  deleteAdsEntity,
  dismissAdsAdvice,
  duplicateAdsEntity,
  getAdsEntityRecommendations,
  getSpendGuardRails,
  listAdsChanges,
  listDismissedAdvice,
  previewAdsBulkChange,
  previewAdsEntityChange,
  previewDeleteAdsEntity,
  restoreAdsAdvice,
  setSpendGuardRails,
  updateAdsBulkEntities,
  updateAdsEntity,
  updateAdsEntityStatus,
} from "@chatbotx.io/business/ads-entity-management"
import {
  dismissAdviceInputSchema,
  dismissAdviceOutputSchema,
  listDismissedAdviceOutputSchema,
  restoreAdviceInputSchema,
  restoreAdviceOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/dismissed-advice-schema"
import {
  bulkUpdateEntitiesInputSchema,
  bulkUpdateEntitiesOutputSchema,
  previewBulkChangeInputSchema,
  previewBulkChangeOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/entity-bulk-schema"
import {
  previewChangeInputSchema,
  previewChangeOutputSchema,
  setSpendGuardRailsInputSchema,
  spendGuardRailsSchema,
  updateEntityInputSchema,
  updateEntityOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import {
  deleteEntityInputSchema,
  deleteEntityOutputSchema,
  duplicateEntityInputSchema,
  duplicateEntityOutputSchema,
  previewDeleteInputSchema,
  previewDeleteOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/entity-structure-schema"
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
  possibleErrorsOnDeletingResource,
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
/** What a dialog adds to a call that sends something: the key it made when it opened, so a retry after a lost answer is a replay, never a second delete or copy (the public twins read the `Idempotency-Key` header). */
const withIdempotencyKey = z.object({
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
})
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

  previewBulkChange: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/entities/bulk-preview",
      summary: "Preview a bulk change to ad objects",
      tags: ["Ads"],
    })
    .input(previewBulkChangeInputSchema.safeExtend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(previewBulkChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      previewAdsBulkChange(input, { via: "builder", userId: context.user.id }),
    ),

  bulkUpdateEntities: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ads/entities/bulk",
      summary: "Change several ad objects at once",
      tags: ["Ads"],
    })
    .input(
      bulkUpdateEntitiesInputSchema.extend({
        ...withWorkspace.shape,
        ...withIdempotencyKey.shape,
      }),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(bulkUpdateEntitiesOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) => {
      const { idempotencyKey, ...change } = input
      return updateAdsBulkEntities(
        change,
        { via: "builder", userId: context.user.id },
        { idempotencyKey },
      )
    }),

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

  // Deleting is a superAdmin's (the member flag), like the spend guard rails; the
  // DELETE method keeps it open on a workspace whose plan has expired (invariant 14).
  previewDeleteEntity: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/entities/delete-preview",
      summary: "Preview deleting an ad object",
      tags: ["Ads"],
    })
    .input(previewDeleteInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("superAdmin"), workspaceIdOf)
    .output(previewDeleteOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      previewDeleteAdsEntity(input, {
        via: "builder",
        userId: context.user.id,
      }),
    ),

  deleteEntity: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/ads/entities",
      summary: "Delete a campaign, ad set or ad",
      tags: ["Ads"],
    })
    .input(
      deleteEntityInputSchema.extend({
        ...withWorkspace.shape,
        ...withIdempotencyKey.shape,
      }),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("superAdmin"), workspaceIdOf)
    .output(deleteEntityOutputSchema)
    .errors(possibleErrorsOnDeletingResource)
    .handler(({ context, input }) => {
      const { idempotencyKey, ...change } = input
      return deleteAdsEntity(
        change,
        { via: "builder", userId: context.user.id },
        { idempotencyKey },
      )
    }),

  duplicateEntity: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/entities/duplicate",
      summary: "Duplicate a campaign, ad set or ad",
      tags: ["Ads"],
    })
    .input(
      duplicateEntityInputSchema.safeExtend({
        ...withWorkspace.shape,
        ...withIdempotencyKey.shape,
      }),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(duplicateEntityOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) => {
      const { idempotencyKey, ...change } = input
      return duplicateAdsEntity(
        change,
        { via: "builder", userId: context.user.id },
        { idempotencyKey },
      )
    }),

  dismissAdvice: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/advice/dismiss",
      summary: "Hide an ad network advice item",
      tags: ["Ads"],
    })
    .input(dismissAdviceInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(dismissAdviceOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      dismissAdsAdvice(input, { userId: context.user.id }),
    ),

  restoreAdvice: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/advice/restore",
      summary: "Show a hidden ad network advice item again",
      tags: ["Ads"],
    })
    .input(restoreAdviceInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(restoreAdviceOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ input }) => restoreAdsAdvice(input)),

  listDismissedAdvice: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/advice/dismissed",
      summary: "List hidden ad network advice",
      tags: ["Ads"],
    })
    .input(withWorkspace)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(listDismissedAdviceOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) => listDismissedAdvice(input.workspaceId)),
}
