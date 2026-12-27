import { adsSavedViewService } from "@chatbotx.io/business/ads-saved-view"
import {
  listSavedViewsInputSchema,
  listSavedViewsOutputSchema,
  savedViewIdInputSchema,
  savedViewSchema,
  saveViewInputSchema,
} from "@chatbotx.io/business/ads-saved-view/schema"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  savedViewDeleteErrors,
  savedViewSaveErrors,
} from "../lib/saved-view-error-sets"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const LIST_SAVED_VIEWS_DESCRIPTION =
  "Lists the saved views of the Ads > Campaigns tab, paged: the workspace's shared views (a token sees only these; a signed-in member also sees their own personal ones). A view is a name plus the `level`, filters (`network`, `adAccountId`, `status`, `q`), `sort`, `direction` and `columns` the tab restores; it does not hold the rows. To read what a view shows, send its config to `ads.listCampaignTree`: `status` is the tab's choice, so `unlisted` means `status: any` with `presence: unlisted`, `deleted` means `status: deleted` with `presence: all`, any other choice is that `status` with `presence: notDeleted`, and none is `status: any` with `presence: notDeleted`. A part stored by an older version that no longer applies is reset to its default and named in `ignored`. A filter on an ad account that is not listed any more still applies (it lists nothing) until you change the view. `canEdit` says whether you may change or delete a view. No fixed cap on how many views there are: page through `total`. Needs the `ads` scope; a read-only token works."

export const SAVE_VIEW_DESCRIPTION =
  "Creates a shared saved view of the Campaigns tab (give `name`, `visibility: shared` and `config`), or, with `id`, changes that view: only the parts you give are written, so renaming never rewrites the config. Pass `expectedUpdatedAt` (the `updatedAt` you read) to refuse a change over someone else's newer one (409 `savedViewChanged`). Names are unique, whatever the case, among the shared views (409 `savedViewNameTaken`). A token cannot keep a personal view (422). Shared views are managed by members who manage ads: a full token may. It changes only our own saved view, nothing at an ad network. Needs the `ads` scope and a full token."

export const DELETE_SAVED_VIEW_DESCRIPTION =
  "Deletes a shared saved view. It changes only our own saved view, nothing at an ad network. Needs the `ads` scope and a full token."

/** The workspace token is no member: it keeps shared views only, and a full token may manage them. */
const tokenActor = (permission: string | undefined) => ({
  userId: null,
  canManageAds: permission === "full",
})

/** `ads.listSavedViews`, `ads.saveView`, `ads.deleteSavedView`: the builder's twins are in `saved-views.ts`. */
export const adsSavedViewsPublicRouter = {
  listSavedViews: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/saved-views",
      summary: "List saved Campaigns views",
      description: LIST_SAVED_VIEWS_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(listSavedViewsInputSchema)
    .output(listSavedViewsOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      adsSavedViewService.list(
        { ...input, workspaceId: context.workspace.id },
        tokenActor(context.apiToken?.permission),
      ),
    ),

  saveView: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/saved-views",
      summary: "Save Campaigns view",
      description: SAVE_VIEW_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(saveViewInputSchema)
    .output(savedViewSchema)
    .errors(savedViewSaveErrors)
    .handler(({ context, input }) =>
      adsSavedViewService.save(
        { ...input, workspaceId: context.workspace.id },
        tokenActor(context.apiToken?.permission),
      ),
    ),

  deleteSavedView: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ads/saved-views/{id}",
      summary: "Delete saved Campaigns view",
      description: DELETE_SAVED_VIEW_DESCRIPTION,
      successStatus: 204,
      tags: ["Ads"],
    })
    .input(savedViewIdInputSchema)
    .errors(savedViewDeleteErrors)
    .handler(async ({ context, input }) => {
      await adsSavedViewService.delete(
        { ...input, workspaceId: context.workspace.id },
        tokenActor(context.apiToken?.permission),
      )
    }),
}
