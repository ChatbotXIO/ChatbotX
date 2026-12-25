import { replacePageToken } from "@chatbotx.io/connections/messenger-system-user"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { getOwnMetaApp } from "../lib/own-meta-app"
import {
  buildMessengerCallbackUrl,
  previewSystemUserPagesAsOwner,
  startSystemUserConnectSession,
} from "../lib/system-user-connect"
import {
  getOwnMetaAppResponse,
  ownMetaAppWorkspaceRequest,
  startSystemUserConnectSessionResponse,
  systemUserPreviewResult,
  systemUserTokenWorkspaceRequest,
  updateSystemUserTokenPrivateRequest,
  updateSystemUserTokenResponse,
} from "../schema/system-user"

const superAdminOfWorkspace = workspacePermissionMiddleware("superAdmin")

/**
 * The builder's side of connecting Pages with a Meta System User token.
 *
 * The three token operations (`previewSystemUserPagesAPI`,
 * `startSystemUserConnectSessionAPI`, `updateSystemUserTokenAPI`) call the same
 * functions as the public `messengerChannels.connectWithSystemUserToken` /
 * `updateSystemUserToken` (`lib/system-user-connect.ts` over
 * `@chatbotx.io/connections/messenger-system-user-connect`, and
 * `replacePageToken` of `@chatbotx.io/connections`).
 *
 * The own-Meta-app read (`getOwnMetaAppAPI`, the only one left: the app is
 * added by the token check) is exempt from a public API twin (AGENTS.md
 * invariant 23, "platform administration … platform credentials"): it shows
 * the account owner's Meta app credential, with the verify token, which a
 * workspace token must never read. It is owner-only and cloud-only, enforced in
 * `lib/own-meta-app.ts`.
 */
export const integrationMessengerSystemUserAPIs = {
  previewSystemUserPagesAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/messenger/system-user/preview",
      summary: "Check a System User token and list the Pages it reaches",
      tags: ["Integrations"],
    })
    .input(systemUserTokenWorkspaceRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(superAdminOfWorkspace, (input) => input.workspaceId)
    .output(systemUserPreviewResult)
    .handler(
      async ({ input, context }) =>
        await previewSystemUserPagesAsOwner({
          workspace: context.workspace,
          userId: context.user.id,
          accessToken: input.accessToken,
        }),
    ),

  startSystemUserConnectSessionAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/messenger/system-user/session",
      summary: "Start the Page picker for a System User token",
      tags: ["Integrations"],
    })
    .input(systemUserTokenWorkspaceRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(superAdminOfWorkspace, (input) => input.workspaceId)
    .output(startSystemUserConnectSessionResponse)
    .handler(
      async ({ input, context }) =>
        await startSystemUserConnectSession({
          workspaceId: input.workspaceId,
          userId: context.user.id,
          accessToken: input.accessToken,
        }),
    ),

  updateSystemUserTokenAPI: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/messenger/{id}/system-user-token",
      summary: "Replace a Page's System User token",
      tags: ["Integrations"],
    })
    .input(updateSystemUserTokenPrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(superAdminOfWorkspace, (input) => input.workspaceId)
    .output(updateSystemUserTokenResponse)
    .handler(
      async ({ input }) =>
        await replacePageToken({
          workspaceId: input.workspaceId,
          integrationId: input.id,
          accessToken: input.accessToken,
          applyTo: input.applyTo,
          dryRun: input.dryRun,
          redirectUrl: await buildMessengerCallbackUrl(),
        }),
    ),

  getOwnMetaAppAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/messenger/own-meta-app",
      summary: "Get the account owner's own Meta app",
      tags: ["Integrations"],
    })
    .input(ownMetaAppWorkspaceRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(getOwnMetaAppResponse)
    .handler(
      async ({ context }) =>
        await getOwnMetaApp({
          workspace: context.workspace,
          userId: context.user.id,
        }),
    ),
}
