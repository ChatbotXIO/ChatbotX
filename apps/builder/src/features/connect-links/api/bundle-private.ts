import { connectLinkBundleService } from "@chatbotx.io/business/connect-link-bundle"
import { connectLinkNoChannelAvailableException } from "@chatbotx.io/business/errors"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { resolveBundleShareUrl } from "../lib/bundle-share-url"
import {
  resolveConnectableLinkProviders,
  resolveLinkProviderCandidates,
} from "../lib/connectable-link-providers"
import {
  toConnectLinkBundlePrivateDetail,
  toConnectLinkBundleResource,
} from "../lib/to-bundle-resource"
import {
  connectLinkBundlePrivateDetailResource,
  createConnectLinkBundlePrivateRequest,
  getConnectLinkBundlePrivateRequest,
  listConnectLinkBundlesPrivateRequest,
  rotateConnectLinkBundlePrivateRequest,
  updateConnectLinkBundlePrivateRequest,
} from "../schema/bundle-private"
import {
  connectLinkBundleListResource,
  connectLinkBundleResource,
} from "../schema/bundle-resource"

/**
 * The Settings > Channels > Connect link dialog. Every procedure calls the same
 * service method as `connectLinkBundles.*` (public API, bundle-public.ts); a
 * link lets a stranger attach accounts here, so it needs the super-admin gate
 * the old create action had.
 */
export const connectLinkBundlesAuthenticatedAPI = {
  list: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/connect-link-bundles",
      summary: "List standing connect links",
      tags: ["Connections"],
    })
    .input(listConnectLinkBundlesPrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(connectLinkBundleListResource)
    .handler(async ({ input }) => {
      const [page, connectable] = await Promise.all([
        connectLinkBundleService.list({
          workspaceId: input.workspaceId,
          cursor: input.cursor,
          limit: input.limit,
        }),
        resolveConnectableLinkProviders(input.workspaceId),
      ])
      return {
        data: page.data.map((view) =>
          toConnectLinkBundleResource(view, connectable),
        ),
        nextCursor: page.nextCursor,
      }
    }),

  get: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/connect-link-bundles/{id}",
      summary: "Get standing connect link",
      tags: ["Connections"],
    })
    .input(getConnectLinkBundlePrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(connectLinkBundlePrivateDetailResource)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", "no-store")
      const [view, candidates, shareUrl] = await Promise.all([
        connectLinkBundleService.get({
          id: input.id,
          workspaceId: input.workspaceId,
        }),
        resolveLinkProviderCandidates(input.workspaceId),
        resolveBundleShareUrl(context.workspace),
      ])
      const token = await connectLinkBundleService.revealToken(view.bundle)
      return toConnectLinkBundlePrivateDetail({
        view,
        candidates,
        shareUrl,
        token,
      })
    }),

  create: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/connect-link-bundles",
      summary: "Create standing connect link",
      tags: ["Connections"],
    })
    .input(createConnectLinkBundlePrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(connectLinkBundlePrivateDetailResource)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", "no-store")
      const candidates = await resolveLinkProviderCandidates(input.workspaceId)
      const { connectable } = candidates
      if (connectable.length === 0) {
        throw connectLinkNoChannelAvailableException()
      }
      const shareUrl = await resolveBundleShareUrl(context.workspace)
      const { view, token } = await connectLinkBundleService.create({
        workspaceId: input.workspaceId,
        name: input.name,
        providers: connectable,
        eligibleProviders: connectable,
        // A link made in Settings lives until it is turned off (the API default is 7 days).
        expiresInDays: null,
        issuerUserId: context.user.id,
      })
      return toConnectLinkBundlePrivateDetail({
        view,
        candidates,
        shareUrl,
        token,
      })
    }),

  update: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/connect-link-bundles/{id}",
      summary: "Update standing connect link",
      tags: ["Connections"],
    })
    .input(updateConnectLinkBundlePrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(connectLinkBundleResource)
    .handler(async ({ input }) => {
      const connectable = await resolveConnectableLinkProviders(
        input.workspaceId,
      )
      const view = await connectLinkBundleService.update({
        id: input.id,
        workspaceId: input.workspaceId,
        expectedRevision: input.expectedRevision,
        name: input.name,
        providers: input.providers,
        eligibleProviders: connectable,
      })
      return toConnectLinkBundleResource(view, connectable)
    }),

  rotate: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/connect-link-bundles/{id}/rotate",
      summary: "Replace standing connect link URL",
      tags: ["Connections"],
    })
    .input(rotateConnectLinkBundlePrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(connectLinkBundlePrivateDetailResource)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", "no-store")
      // Everything the response needs is read BEFORE the mutation: a lookup that
      // failed afterwards would answer an error for a rotate that committed.
      const [candidates, shareUrl] = await Promise.all([
        resolveLinkProviderCandidates(input.workspaceId),
        resolveBundleShareUrl(context.workspace),
      ])
      const { view, token } = await connectLinkBundleService.rotate({
        id: input.id,
        workspaceId: input.workspaceId,
        expectedRevision: input.expectedRevision,
      })
      return toConnectLinkBundlePrivateDetail({
        view,
        candidates,
        shareUrl,
        token,
      })
    }),

  revoke: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/connect-link-bundles/{id}",
      summary: "Turn off standing connect link",
      tags: ["Connections"],
    })
    .input(getConnectLinkBundlePrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(connectLinkBundleResource)
    .handler(async ({ input }) => {
      // Read before the mutation: a failed lookup afterwards would answer an error for a turn-off that committed.
      const connectable = await resolveConnectableLinkProviders(
        input.workspaceId,
      )
      const view = await connectLinkBundleService.revoke({
        id: input.id,
        workspaceId: input.workspaceId,
      })
      return toConnectLinkBundleResource(view, connectable)
    }),
}
