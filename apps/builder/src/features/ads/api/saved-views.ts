import { adsSavedViewService } from "@chatbotx.io/business/ads-saved-view"
import {
  listSavedViewsInputSchema,
  listSavedViewsOutputSchema,
  savedViewIdInputSchema,
  savedViewSchema,
  saveViewInputSchema,
} from "@chatbotx.io/business/ads-saved-view/schema"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import { z } from "zod"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  savedViewDeleteErrors,
  savedViewSaveErrors,
} from "../lib/saved-view-error-sets"

const withWorkspace = z.object({ workspaceId: z.string() })
const workspaceIdOf = (input: z.infer<typeof withWorkspace>) =>
  input.workspaceId

/** The signed-in member; a shared view needs the `ads` key, a personal one only the right to read Ads (the gate before the handler). */
const memberActor = (context: {
  user: { id: string }
  workspaceMember: { permissions: Parameters<typeof hasWorkspacePermission>[0] }
}) => ({
  userId: context.user.id,
  canManageAds: hasWorkspacePermission(
    context.workspaceMember.permissions,
    "ads",
  ),
})

/**
 * Builder twins of `public-saved-views.ts`: the same `adsSavedViewService`
 * calls. Every procedure needs the right to read Ads (`ads` or `analytics`):
 * keeping a personal view is a personal setting like the report columns; the
 * service refuses a shared view's change to a member without `ads`.
 */
export const adsSavedViewsAPI = {
  listSavedViews: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/saved-views",
      summary: "List saved Campaigns views",
      tags: ["Ads"],
    })
    .input(withWorkspace.extend(listSavedViewsInputSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(listSavedViewsOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      adsSavedViewService.list(
        { ...input, workspaceId: context.workspace.id },
        memberActor(context),
      ),
    ),

  saveView: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/saved-views",
      summary: "Save Campaigns view",
      tags: ["Ads"],
    })
    .input(withWorkspace.extend(saveViewInputSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(savedViewSchema)
    .errors(savedViewSaveErrors)
    .handler(({ context, input }) =>
      adsSavedViewService.save(
        { ...input, workspaceId: context.workspace.id },
        memberActor(context),
      ),
    ),

  deleteSavedView: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/ads/saved-views/{id}",
      summary: "Delete saved Campaigns view",
      tags: ["Ads"],
    })
    .input(withWorkspace.extend(savedViewIdInputSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .errors(savedViewDeleteErrors)
    .handler(async ({ context, input }) => {
      await adsSavedViewService.delete(
        { ...input, workspaceId: context.workspace.id },
        memberActor(context),
      )
    }),
}
