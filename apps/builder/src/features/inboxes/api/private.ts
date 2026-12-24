import {
  channelHealthRequest,
  channelHealthResource,
  listAllConnectedInboxesRequest,
  listAllConnectedInboxesResponse,
  listInboxesRequest,
  listInboxesResponse,
  publishDestinationService,
} from "@chatbotx.io/business"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { listAllConnectedInboxes, listInboxes } from "../queries"
import {
  getInboxChannelHealth,
  refreshInboxChannelInfo,
} from "../queries/channel-health"
import {
  listInboxAvatarsRequest,
  listInboxAvatarsResponse,
} from "../schema/action"

export const inboxesAuthenticatedAPI = {
  // RPC-only: the channel settings Health panel (token and scope details, so
  // super admins only). Agents use the public `inboxes.getHealth`/`refreshInfo`.
  // A read: declared GET so trial-expired workspaces can still open it
  // (invariant 14); refresh stays a mutation.
  getInboxHealthAuthenticatedAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/inboxes/{inboxId}/health",
      summary: "Get inbox channel health",
      tags: ["Inboxes"],
    })
    .input(channelHealthRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(channelHealthResource)
    .handler(async ({ input }) => await getInboxChannelHealth(input)),

  refreshInboxInfoAuthenticatedAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/inboxes/{inboxId}/refresh-info",
      summary: "Refresh inbox channel info",
      tags: ["Inboxes"],
    })
    .input(channelHealthRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .output(channelHealthResource)
    .handler(async ({ input }) => await refreshInboxChannelInfo(input)),

  // RPC-only: the inbox conversation header's page pictures. Agents use the
  // public `inboxes.listAvatars`; both call the same service method.
  listInboxAvatarsAuthenticatedAPI: authorizedAPI
    .input(listInboxAvatarsRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listInboxAvatarsResponse)
    .handler(async ({ input }) => ({
      data: await publishDestinationService.listInboxAvatars(input),
    })),

  listInboxesAuthenticatedAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/inboxes",
      summary: "List inboxes",
      tags: ["Inboxes"],
    })
    .input(listInboxesRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listInboxesResponse)
    .handler(async ({ input }) => await listInboxes(input)),

  // RPC-only (no `.route()`): the builder inbox store needs the complete
  // connected set, which the paginated `list` caps at 50. Kept off the
  // documented OpenAPI surface so "return everything" is not offered as a
  // public endpoint — the public token API stays paginated.
  listAllInboxesAuthenticatedAPI: authorizedAPI
    .input(listAllConnectedInboxesRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listAllConnectedInboxesResponse)
    .handler(async ({ input }) => await listAllConnectedInboxes(input)),
}
