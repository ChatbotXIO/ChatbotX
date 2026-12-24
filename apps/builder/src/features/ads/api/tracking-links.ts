import { adsTrackingLinkService } from "@chatbotx.io/business/ads-tracking-link"
import {
  costEntryIdInputSchema,
  costEntrySchema,
  createCostEntryInputSchema,
  createTrackingLinkInputSchema,
  listCostEntriesInputSchema,
  listCostEntriesOutputSchema,
  listTrackingLinksOutputSchema,
  trackingLinkIdInputSchema,
  trackingLinkSchema,
  updateTrackingLinkInputSchema,
} from "@chatbotx.io/business/ads-tracking-link/schema"
import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnListingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  costEntryCreateErrors,
  costEntryListErrors,
  trackingLinkCreateErrors,
  trackingLinkUpdateErrors,
} from "../lib/tracking-link-error-sets"

const withWorkspace = z.object({ workspaceId: z.string() })
type WorkspaceInput = z.infer<typeof withWorkspace>
const workspaceIdOf = (input: WorkspaceInput) => input.workspaceId

/**
 * Builder twins of `public-tracking-links.ts`: the same service calls, with
 * the caller's workspace as plain data. Writing needs the member permission
 * `ads`; reading is as the Ads pages (`ads` or `analytics`).
 */
export const adsTrackingLinksAPI = {
  createTrackingLink: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/tracking-links",
      summary: "Create ad tracking link",
      tags: ["Ads"],
    })
    .input(createTrackingLinkInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(trackingLinkSchema)
    .errors(trackingLinkCreateErrors)
    .handler(({ context, input }) =>
      adsTrackingLinkService.create(input, { userId: context.user.id }),
    ),

  listTrackingLinks: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/tracking-links",
      summary: "List ad tracking links",
      tags: ["Ads"],
    })
    .input(withWorkspace)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(listTrackingLinksOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ input }) => ({
      data: await adsTrackingLinkService.list(input),
    })),

  updateTrackingLink: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ads/tracking-links/{id}",
      summary: "Update ad tracking link",
      tags: ["Ads"],
    })
    .input(updateTrackingLinkInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(trackingLinkSchema)
    .errors(trackingLinkUpdateErrors)
    .handler(({ input }) => adsTrackingLinkService.update(input)),

  deleteTrackingLink: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/ads/tracking-links/{id}",
      summary: "Delete ad tracking link",
      tags: ["Ads"],
    })
    .input(trackingLinkIdInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ input }) => {
      await adsTrackingLinkService.delete(input)
    }),

  createCostEntry: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/tracking-links/{trackingLinkId}/cost-entries",
      summary: "Add tracking link cost",
      tags: ["Ads"],
    })
    .input(createCostEntryInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(costEntrySchema)
    .errors(costEntryCreateErrors)
    .handler(({ context, input }) =>
      adsTrackingLinkService.createCostEntry(input, {
        userId: context.user.id,
      }),
    ),

  listCostEntries: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/tracking-links/{trackingLinkId}/cost-entries",
      summary: "List tracking link cost entries",
      tags: ["Ads"],
    })
    .input(listCostEntriesInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(listCostEntriesOutputSchema)
    .errors(costEntryListErrors)
    .handler(async ({ input }) => ({
      data: await adsTrackingLinkService.listCostEntries(input),
    })),

  deleteCostEntry: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/ads/cost-entries/{id}",
      summary: "Delete tracking link cost entry",
      tags: ["Ads"],
    })
    .input(costEntryIdInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ input }) => {
      await adsTrackingLinkService.deleteCostEntry(input)
    }),
}
