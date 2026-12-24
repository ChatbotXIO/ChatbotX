import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSettingTiktokPersonalHistorySync,
  possibleErrorsOnSettingTiktokPersonalProxy,
  possibleErrorsOnStartingTiktokPersonalQrLogin,
  possibleErrorsOnTestingTiktokPersonalProxy,
  possibleErrorsOnVerifyingTiktokPersonalQrLogin,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  cancelTiktokPersonalQrLogin,
  disconnectTiktokPersonalAccount,
  getTiktokPersonalAccount,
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

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

export const tiktokPersonalPublicRouter = {
  startQrLogin: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-personal/qr-logins",
      summary: "Start TikTok personal QR login",
      description:
        "Starts connecting a TikTok account (personal or Business, through TikTok Web instead of TikTok's business API) by QR code. A proxy is required (`proxyUrls`, a list of one, in the account owner's country): the QR login and every later TikTok call of the account go out through it, because TikTok holds a login from the server's foreign data centre for review and it never completes. Have the owner connect the same proxy on the phone and sign in to TikTok there first, so TikTok knows the address and does not ask to verify them. Test it first with `tiktokPersonal.testProxy`; a malformed one, one on a private address, or one that does not work fails the call (`tiktokPersonalProxyFailed`). A re-scan of an account (`accountId`) may leave it out to use the account's own. Poll `tiktokPersonal.getQrLogin` every 2-3 seconds: within about ten seconds `status` becomes `qr` and `qrImage` holds a base64 PNG to show the account owner, who scans it in the TikTok app and confirms on the phone. A QR lives about a minute and is renewed twice; then start again. Scanning an account this workspace already has renews its login instead of adding an inbox. The account can only reply in conversations that already have a message (TikTok Web cannot open a new one), and sends text and photos only. This is an unofficial integration that may break when TikTok changes its web app, and automating an account can get it restricted by TikTok.",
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
        "Checks whether TikTok can be reached through a forward proxy before you connect an account through it or set it on a channel: for the proxy (`proxyUrls`, a list of one) opens a tunnel to TikTok and reports `ok` with the time it took, or why it failed (`reason`), in `results` in the order given. Top-level `ok` is true when at least one answered. URLs are never echoed back. Proxies on private or internal addresses are refused (`blocked`). Limited to 30 proxy tests per minute per workspace (each proxy counts), shared with `tiktokPersonal.startQrLogin`, `tiktokPersonal.setProxy` and `tiktokPersonal.reconnect`.",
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
        "Replaces the channel's proxy (`proxyUrls`, a list of one). Every TikTok call of the account goes through it: receiving, sending, media and session checks. It is tested first: a malformed one, one on a private address, or one that does not work fails the call (`tiktokPersonalProxyFailed`; check it with `tiktokPersonal.testProxy`). Then the stored login is checked with TikTok through the chosen proxy. If TikTok no longer accepts the login from the new address, the proxies are kept and this fails with `tiktokPersonalSessionExpired`: start a QR login with this `accountId` (it goes through the new proxies). Saving working proxies clears `lastError: proxy_unreachable`.",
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

  verifyQrLogin: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-personal/qr-logins/{id}/verify",
      summary: "Verify TikTok personal QR login",
      description:
        "Answers TikTok's identity check of a QR login. After the scan TikTok may ask to verify the owner before it lets the login in (a new device or address): the login's `status` is then `verify` and `verify.methods` lists the ways TikTok offers (a code sent to the email or phone, the password, an authenticator code). Send one step at a time and poll `tiktokPersonal.getQrLogin` until `verify.pending` is false: `choose` a method (`method` = its `index`; for an email or a phone TikTok sends a code, `verify.step.codeSent`), ask the account owner for the code, then `submit` it (`value`); `resend` asks for a new code, `back` returns to the list. A wrong code sets `verify.error.reason` to `rejected` (try again); when TikTok accepts it, `verify.step.accepted` is true and the login finishes by itself (`connected`). The value is used once to answer TikTok and never stored or returned. A step that does not fit the login's state fails with `tiktokPersonalQrVerifyUnavailable`.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalVerifyQrLoginRequest)
    .output(tiktokPersonalQrLoginResource)
    .errors(possibleErrorsOnVerifyingTiktokPersonalQrLogin)
    .handler(({ context, input }) =>
      verifyTiktokPersonalQrLogin({
        workspaceId: context.workspace.id,
        id: input.id,
        action: input.action,
        method: input.method,
        value: input.value,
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

  getHistorySync: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-personal/{id}/history-sync",
      summary: "Get TikTok personal old message sync",
      description:
        "Returns whether old message sync is on for a TikTok account connected by QR code and its newest run with progress counters (`run: null` if it never ran). Poll it after `tiktokPersonal.setHistorySync`.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalAccountIdRequest)
    .output(tiktokPersonalHistorySyncResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      getTiktokPersonalHistorySync({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  setHistorySync: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/tiktok-personal/{id}/history-sync",
      summary: "Set TikTok personal old message sync",
      description:
        "Turns old message sync on or off for a TikTok account connected by QR code. On: imports the account's 1:1 chats with a message in the last 90 days (the 500 most recent at most) into its inbox: contacts (name, @username, avatar) and messages at their original times; group chats are skipped. Imported messages never start flows, keyword rules, AI replies or notifications, and messages already in the inbox are not duplicated; replies to an imported chat work like a live one. The account's listener runs the sync through the account's proxy, pausing between TikTok calls, so it starts within a minute while the account is connected (`status: connected` in `tiktokPersonal.get`), waits otherwise, and can take a while for many chats. Off: stops a running sync; what was imported stays. Read progress with `tiktokPersonal.getHistorySync`.",
      tags: ["Channels"],
    })
    .input(tiktokPersonalSetHistorySyncRequest)
    .output(tiktokPersonalHistorySyncResource)
    .errors(possibleErrorsOnSettingTiktokPersonalHistorySync)
    .handler(({ context, input }) =>
      setTiktokPersonalHistorySync({
        workspaceId: context.workspace.id,
        id: input.id,
        enabled: input.enabled,
        aiReadsSyncedHistory: input.aiReadsSyncedHistory,
      }),
    ),
}
