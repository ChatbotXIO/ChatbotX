import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSettingTiktokPersonalProxy,
  possibleErrorsOnStartingTiktokPersonalQrLogin,
  possibleErrorsOnTestingTiktokPersonalProxy,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  cancelTiktokPersonalQrLogin,
  disconnectTiktokPersonalAccount,
  getTiktokPersonalAccount,
  getTiktokPersonalQrLogin,
  listTiktokPersonalAccounts,
  reconnectTiktokPersonalAccount,
  setTiktokPersonalProxy,
  startTiktokPersonalQrLogin,
  testTiktokPersonalProxy,
} from "../lib/manage-tiktok-personal"
import {
  tiktokPersonalAccountIdRequest,
  tiktokPersonalQrLoginIdRequest,
  tiktokPersonalSetProxyRequest,
  tiktokPersonalStartQrLoginRequest,
  tiktokPersonalTestProxyRequest,
} from "../schema/request"
import {
  tiktokPersonalAccountResource,
  tiktokPersonalProxyTestResource,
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
        "Starts connecting a TikTok account (personal or Business, through TikTok Web instead of TikTok's business API) by QR code. Proxies are required (`proxyUrls`, up to 10, ideally in the account owner's country): the QR login and every later TikTok call of the account go out through the first that works, because TikTok holds a login from the server's foreign data centre for review and it never completes. Test them first with `tiktokPersonal.testProxy`; a malformed one or one on a private address fails the call, and at least one must work (`tiktokPersonalProxyFailed`). A re-scan of an account (`accountId`) may leave them out to use the account's own. Poll `tiktokPersonal.getQrLogin` every 2-3 seconds: within about ten seconds `status` becomes `qr` and `qrImage` holds a base64 PNG to show the account owner, who scans it in the TikTok app and confirms on the phone. A QR lives about a minute and is renewed twice; then start again. Scanning an account this workspace already has renews its login instead of adding an inbox. The account can only reply in conversations that already have a message (TikTok Web cannot open a new one), and sends text and photos only. This is an unofficial integration that may break when TikTok changes its web app, and automating an account can get it restricted by TikTok.",
      successStatus: 201,
      tags: ["Channels"],
    })
    .input(tiktokPersonalStartQrLoginRequest)
    .output(tiktokPersonalQrLoginResource)
    .errors(possibleErrorsOnStartingTiktokPersonalQrLogin)
    .handler(({ context, input }) =>
      startTiktokPersonalQrLogin({
        workspaceId: context.workspace.id,
        user: null,
        proxyUrls: input.proxyUrls,
        accountId: input.accountId,
      }),
    ),

  testProxy: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-personal/proxy-tests",
      summary: "Test TikTok personal proxy",
      description:
        "Checks whether TikTok can be reached through forward proxies before you connect an account through them or set them on a channel: for each (`proxyUrls`, up to 10) opens a tunnel to TikTok and reports `ok` with the time it took, or why it failed (`reason`), in `results` in the order given. Top-level `ok` is true when at least one answered. URLs are never echoed back. Proxies on private or internal addresses are refused (`blocked`). Limited to 30 proxy tests per minute per workspace (each proxy counts), shared with `tiktokPersonal.startQrLogin`, `tiktokPersonal.setProxy` and `tiktokPersonal.reconnect`.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalTestProxyRequest)
    .output(tiktokPersonalProxyTestResource)
    .errors(possibleErrorsOnTestingTiktokPersonalProxy)
    .handler(({ context, input }) =>
      testTiktokPersonalProxy({
        workspaceId: context.workspace.id,
        proxyUrls: input.proxyUrls,
      }),
    ),

  setProxy: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/tiktok-personal/{id}/proxy",
      summary: "Set TikTok personal proxy",
      description:
        "Replaces the channel's proxies (`proxyUrls`, up to 10, in order of preference). Every TikTok call of the account goes through the first working one: receiving, sending, media and session checks. When it dies, the channel moves to the next working one by itself. Every proxy is tested first: a malformed one or one on a private address fails the call, one that is merely down is kept as a spare, and at least one must work (`tiktokPersonalProxyFailed`; check them with `tiktokPersonal.testProxy`). Then the stored login is checked with TikTok through the chosen proxy. If TikTok no longer accepts the login from the new address, the proxies are kept and this fails with `tiktokPersonalSessionExpired`: start a QR login with this `accountId` (it goes through the new proxies). Saving working proxies clears `lastError: proxy_unreachable`.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalSetProxyRequest)
    .output(tiktokPersonalAccountResource)
    .errors(possibleErrorsOnSettingTiktokPersonalProxy)
    .handler(({ context, input }) =>
      setTiktokPersonalProxy({
        workspaceId: context.workspace.id,
        id: input.id,
        proxyUrls: input.proxyUrls,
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
        "Lists the TikTok accounts connected to this workspace by QR code, with their inbox id, whether messages are flowing (`status`, `lastError`) and their proxies (host and port only). The login and the proxy URLs are never returned.",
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
        "Resumes an account whose messages stopped (`status: needs_reauth`) with the login it already has: finds a working proxy of its list (moving to it when the one in use is dead; none working fails with `tiktokPersonalProxyFailed`), then checks the login with TikTok through it. If TikTok no longer accepts the login this fails with `tiktokPersonalSessionExpired`: start a new QR login with this `accountId` instead.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalAccountIdRequest)
    .output(tiktokPersonalAccountResource)
    .errors(possibleErrorsOnSettingTiktokPersonalProxy)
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
