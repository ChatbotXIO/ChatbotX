import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  cancelTiktokPersonalQrLogin,
  getTiktokPersonalHistorySync,
  getTiktokPersonalQrLogin,
  listTiktokPersonalAccounts,
  reconnectTiktokPersonalAccount,
  setTiktokPersonalHistorySync,
  setTiktokPersonalProxy,
  startTiktokPersonalQrLogin,
  testTiktokPersonalProxy,
  verifyTiktokPersonalQrLogin,
} from "../lib/manage-tiktok-personal"
import {
  tiktokPersonalAccountIdRequest,
  tiktokPersonalQrLoginIdRequest,
  tiktokPersonalSetHistorySyncRequest,
  tiktokPersonalSetProxyRequest,
  tiktokPersonalStartQrLoginRequest,
  tiktokPersonalTestProxyRequest,
  tiktokPersonalVerifyQrLoginRequest,
} from "../schema/request"
import {
  tiktokPersonalAccountResource,
  tiktokPersonalHistorySyncResource,
  tiktokPersonalProxyTestResource,
  tiktokPersonalQrLoginResource,
} from "../schema/resource"

const workspaceRequest = z.object({ workspaceId: zodBigintAsString() })

/**
 * Session-authed twins of the public `tiktokPersonal.*` procedures, for the
 * settings page and the QR dialog. Both call the same functions in
 * `lib/manage-tiktok-personal.ts`.
 */
export const tiktokPersonalAPI = {
  list: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tiktok-personal",
      summary: "List TikTok personal accounts",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(tiktokPersonalAccountResource) }))
    .handler(async ({ input }) => ({
      data: await listTiktokPersonalAccounts({
        workspaceId: input.workspaceId,
      }),
    })),

  startQrLogin: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tiktok-personal/qr-logins",
      summary: "Start TikTok personal QR login",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalStartQrLoginRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalQrLoginResource)
    .handler(async ({ input, context }) => {
      // The QR signs an account into this workspace: channel admins only.
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await startTiktokPersonalQrLogin({
        workspaceId: input.workspaceId,
        user: context.user,
        proxyUrls: input.proxyUrls,
        accountId: input.accountId,
      })
    }),

  testProxy: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tiktok-personal/proxy-tests",
      summary: "Test TikTok personal proxy",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalTestProxyRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalProxyTestResource)
    .handler(async ({ input }) => {
      // Opens sockets from the server to a user's address: channel admins only.
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await testTiktokPersonalProxy({
        workspaceId: input.workspaceId,
        proxyUrls: input.proxyUrls,
      })
    }),

  setProxy: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/tiktok-personal/{id}/proxy",
      summary: "Set TikTok personal proxy",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalSetProxyRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalAccountResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await setTiktokPersonalProxy({
        workspaceId: input.workspaceId,
        id: input.id,
        proxyUrls: input.proxyUrls,
      })
    }),

  getQrLogin: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tiktok-personal/qr-logins/{id}",
      summary: "Get TikTok personal QR login",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalQrLoginIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalQrLoginResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await getTiktokPersonalQrLogin({
        workspaceId: input.workspaceId,
        id: input.id,
      })
    }),

  verifyQrLogin: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tiktok-personal/qr-logins/{id}/verify",
      summary: "Verify TikTok personal QR login",
      tags: ["TikTok personal"],
    })
    .input(z.intersection(workspaceRequest, tiktokPersonalVerifyQrLoginRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalQrLoginResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await verifyTiktokPersonalQrLogin({
        workspaceId: input.workspaceId,
        id: input.id,
        action: input.action,
        method: input.method,
        value: input.value,
      })
    }),

  cancelQrLogin: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tiktok-personal/qr-logins/{id}/cancel",
      summary: "Cancel TikTok personal QR login",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalQrLoginIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalQrLoginResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await cancelTiktokPersonalQrLogin({
        workspaceId: input.workspaceId,
        id: input.id,
      })
    }),

  reconnect: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tiktok-personal/{id}/reconnect",
      summary: "Reconnect TikTok personal account",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalAccountIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalAccountResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await reconnectTiktokPersonalAccount({
        workspaceId: input.workspaceId,
        id: input.id,
      })
    }),

  getHistorySync: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tiktok-personal/{id}/history-sync",
      summary: "Get TikTok personal old message sync",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalAccountIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalHistorySyncResource)
    .handler(({ input }) =>
      getTiktokPersonalHistorySync({
        workspaceId: input.workspaceId,
        id: input.id,
      }),
    ),

  setHistorySync: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/tiktok-personal/{id}/history-sync",
      summary: "Set TikTok personal old message sync",
      tags: ["TikTok personal"],
    })
    .input(workspaceRequest.merge(tiktokPersonalSetHistorySyncRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(tiktokPersonalHistorySyncResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await setTiktokPersonalHistorySync({
        workspaceId: input.workspaceId,
        id: input.id,
        enabled: input.enabled,
        aiReadsSyncedHistory: input.aiReadsSyncedHistory,
      })
    }),
}
