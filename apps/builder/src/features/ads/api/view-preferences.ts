import {
  adsViewPreferenceService,
  adsViewPreferencesSchema,
  updateAdsViewPreferencesSchema,
} from "@chatbotx.io/business"
import { z } from "zod"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

// Session-only, no public twin: a personal view setting of the signed-in user,
// exempt from AGENTS.md invariant 23 ("personal account settings"). The user id
// always comes from the session, never from input.
export const adsViewPreferencesAPI = {
  getViewPreferences: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/view-preferences",
      summary: "Get my Ads columns and Overview cards",
      tags: ["Ads"],
    })
    .input(z.object({ workspaceId: z.string() }))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(adsViewPreferencesSchema)
    .handler(({ context }) =>
      adsViewPreferenceService.get({
        workspaceId: context.workspace.id,
        userId: context.user.id,
      }),
    ),

  updateViewPreferences: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ads/view-preferences",
      summary: "Save my Ads columns and Overview cards",
      tags: ["Ads"],
    })
    .input(
      updateAdsViewPreferencesSchema.and(z.object({ workspaceId: z.string() })),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(adsViewPreferencesSchema)
    .handler(({ context, input }) =>
      adsViewPreferenceService.update(
        { workspaceId: context.workspace.id, userId: context.user.id },
        { columns: input.columns, overviewCards: input.overviewCards },
      ),
    ),
}
