import { integrationZaloPersonalService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  cancelZaloPersonalQrLogin,
  getZaloPersonalHistorySync,
  getZaloPersonalQrLogin,
  reconnectZaloPersonalAccount,
  setZaloPersonalHistorySync,
  startZaloPersonalQrLogin,
} from "../lib/manage-zalo-personal"
import {
  zaloPersonalAccountIdRequest,
  zaloPersonalQrLoginIdRequest,
  zaloPersonalSetHistorySyncRequest,
} from "../schema/request"
import {
  zaloPersonalAccountResource,
  zaloPersonalHistorySyncResource,
  zaloPersonalQrLoginResource,
} from "../schema/resource"

const workspaceRequest = z.object({ workspaceId: zodBigintAsString() })

/**
 * Session-authed twins of the public `zaloPersonal.*` procedures, for the
 * settings page and the QR dialog. Both call the same functions in
 * `lib/manage-zalo-personal.ts`.
 */
export const zaloPersonalAPI = {
  list: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/zalo-personal",
      summary: "List Zalo personal accounts",
      tags: ["Zalo personal"],
    })
    .input(workspaceRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(zaloPersonalAccountResource) }))
    .handler(async ({ input }) => ({
      data: await integrationZaloPersonalService.listWithStatus({
        workspaceId: input.workspaceId,
      }),
    })),

  startQrLogin: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/zalo-personal/qr-logins",
      summary: "Start Zalo personal QR login",
      tags: ["Zalo personal"],
    })
    .input(workspaceRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(zaloPersonalQrLoginResource)
    .handler(async ({ input, context }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await startZaloPersonalQrLogin({
        workspaceId: input.workspaceId,
        user: context.user,
      })
    }),

  getQrLogin: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/zalo-personal/qr-logins/{id}",
      summary: "Get Zalo personal QR login",
      tags: ["Zalo personal"],
    })
    .input(workspaceRequest.merge(zaloPersonalQrLoginIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(zaloPersonalQrLoginResource)
    .handler(async ({ input }) => {
      // The QR signs an account into this workspace: channel admins only.
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await getZaloPersonalQrLogin({
        workspaceId: input.workspaceId,
        id: input.id,
      })
    }),

  cancelQrLogin: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/zalo-personal/qr-logins/{id}/cancel",
      summary: "Cancel Zalo personal QR login",
      tags: ["Zalo personal"],
    })
    .input(workspaceRequest.merge(zaloPersonalQrLoginIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(zaloPersonalQrLoginResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await cancelZaloPersonalQrLogin({
        workspaceId: input.workspaceId,
        id: input.id,
      })
    }),

  reconnect: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/zalo-personal/{id}/reconnect",
      summary: "Reconnect Zalo personal account",
      tags: ["Zalo personal"],
    })
    .input(workspaceRequest.merge(zaloPersonalAccountIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(zaloPersonalAccountResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await reconnectZaloPersonalAccount({
        workspaceId: input.workspaceId,
        id: input.id,
      })
    }),

  getHistorySync: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/zalo-personal/{id}/history-sync",
      summary: "Get Zalo personal old message sync",
      tags: ["Zalo personal"],
    })
    .input(workspaceRequest.merge(zaloPersonalAccountIdRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(zaloPersonalHistorySyncResource)
    .handler(({ input }) =>
      getZaloPersonalHistorySync({
        workspaceId: input.workspaceId,
        id: input.id,
      }),
    ),

  setHistorySync: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/zalo-personal/{id}/history-sync",
      summary: "Set Zalo personal old message sync",
      tags: ["Zalo personal"],
    })
    .input(workspaceRequest.merge(zaloPersonalSetHistorySyncRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(zaloPersonalHistorySyncResource)
    .handler(async ({ input }) => {
      await assertWorkspaceSuperAdmin(input.workspaceId)
      return await setZaloPersonalHistorySync({
        workspaceId: input.workspaceId,
        id: input.id,
        enabled: input.enabled,
        aiReadsSyncedHistory: input.aiReadsSyncedHistory,
      })
    }),
}
