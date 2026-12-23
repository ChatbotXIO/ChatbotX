import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnStartingTiktokPersonalQrLogin,
  possibleErrorsOnTiktokPersonalRequest,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  cancelTiktokPersonalQrLogin,
  disconnectTiktokPersonalAccount,
  getTiktokPersonalAccount,
  getTiktokPersonalQrLogin,
  listTiktokPersonalAccounts,
  reconnectTiktokPersonalAccount,
  startTiktokPersonalQrLogin,
} from "../lib/manage-tiktok-personal"
import {
  tiktokPersonalAccountIdRequest,
  tiktokPersonalQrLoginIdRequest,
} from "../schema/request"
import {
  tiktokPersonalAccountResource,
  tiktokPersonalQrLoginResource,
} from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

export const tiktokPersonalPublicRouter = {
  startQrLogin: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-personal/qr-logins",
      summary: "Start TikTok personal QR login",
      description:
        "Starts connecting a TikTok account (personal or Business, through TikTok Web instead of TikTok's business API) by QR code. Poll `tiktokPersonal.getQrLogin` every 2-3 seconds: within about ten seconds `status` becomes `qr` and `qrImage` holds a base64 PNG to show the account owner, who scans it in the TikTok app and confirms on the phone. A QR lives about a minute and is renewed twice; then start again. Scanning an account this workspace already has renews its login instead of adding an inbox. The account can only reply in conversations that already have a message (TikTok Web cannot open a new one), and sends text and photos only. This is an unofficial integration that may break when TikTok changes its web app, and automating an account can get it restricted by TikTok.",
      successStatus: 201,
      tags: ["Channels"],
    })
    .output(tiktokPersonalQrLoginResource)
    .errors(possibleErrorsOnStartingTiktokPersonalQrLogin)
    .handler(({ context }) =>
      startTiktokPersonalQrLogin({
        workspaceId: context.workspace.id,
        user: null,
      }),
    ),

  getQrLogin: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-personal/qr-logins/{id}",
      summary: "Get TikTok personal QR login",
      description:
        "Returns the progress of a QR login from `tiktokPersonal.startQrLogin`: the QR image to show, whether it was scanned, and the connected inbox once done. A login is kept for 10 minutes.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalQrLoginIdRequest)
    .output(tiktokPersonalQrLoginResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      getTiktokPersonalQrLogin({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  cancelQrLogin: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-personal/qr-logins/{id}/cancel",
      summary: "Cancel TikTok personal QR login",
      description:
        "Stops a QR login that has not finished. A scan already confirmed on the phone may still complete.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalQrLoginIdRequest)
    .output(tiktokPersonalQrLoginResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      cancelTiktokPersonalQrLogin({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-personal",
      summary: "List TikTok personal accounts",
      description:
        "Lists the TikTok accounts connected to this workspace by QR code, with their inbox id and whether messages are flowing (`status`, `lastError`). The login is never returned.",
      tags: ["Channels"],
    })
    .output(z.object({ data: z.array(tiktokPersonalAccountResource) }))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await listTiktokPersonalAccounts({
        workspaceId: context.workspace.id,
      }),
    })),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-personal/{id}",
      summary: "Get TikTok personal account",
      description:
        "Returns one TikTok account connected by QR code. Get its id from `tiktokPersonal.list`.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalAccountIdRequest)
    .output(tiktokPersonalAccountResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      getTiktokPersonalAccount({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  reconnect: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-personal/{id}/reconnect",
      summary: "Reconnect TikTok personal account",
      description:
        "Resumes an account whose messages stopped (`status: needs_reauth`) with the login it already has, after checking it with TikTok. If TikTok no longer accepts the login this fails with `tiktokPersonalSessionExpired`: start a new QR login instead.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalAccountIdRequest)
    .output(tiktokPersonalAccountResource)
    .errors(possibleErrorsOnTiktokPersonalRequest)
    .handler(({ context, input }) =>
      reconnectTiktokPersonalAccount({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/tiktok-personal/{id}",
      summary: "Disconnect TikTok personal account",
      description:
        "Disconnects a TikTok account connected by QR code and its inbox, and deletes its stored login. Get the id from `tiktokPersonal.list`.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(tiktokPersonalAccountIdRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await disconnectTiktokPersonalAccount({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),
}
