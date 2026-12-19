import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSettingZaloPersonalHistorySync,
  possibleErrorsOnSettingZaloPersonalProxy,
  possibleErrorsOnStartingZaloPersonalQrLogin,
  possibleErrorsOnTestingZaloPersonalProxy,
  possibleErrorsOnZaloPersonalRequest,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  cancelZaloPersonalQrLogin,
  disconnectZaloPersonalAccount,
  findZaloPersonalUser,
  getZaloPersonalAccount,
  getZaloPersonalHistorySync,
  getZaloPersonalQrLogin,
  listZaloPersonalAccounts,
  reconnectZaloPersonalAccount,
  sendZaloPersonalFriendRequest,
  setZaloPersonalHistorySync,
  setZaloPersonalProxy,
  setZaloPersonalProxyRetry,
  startZaloPersonalQrLogin,
  testZaloPersonalProxy,
} from "../lib/manage-zalo-personal"
import {
  zaloPersonalAccountIdRequest,
  zaloPersonalFindUserRequest,
  zaloPersonalFriendRequestRequest,
  zaloPersonalQrLoginIdRequest,
  zaloPersonalSetHistorySyncRequest,
  zaloPersonalSetProxyRequest,
  zaloPersonalSetProxyRetryRequest,
  zaloPersonalStartQrLoginRequest,
  zaloPersonalTestProxyRequest,
} from "../schema/request"
import {
  zaloPersonalAccountResource,
  zaloPersonalFoundUserResource,
  zaloPersonalHistorySyncResource,
  zaloPersonalProxyTestResource,
  zaloPersonalQrLoginResource,
} from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

export const zaloPersonalPublicRouter = {
  startQrLogin: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal/qr-logins",
      summary: "Start Zalo personal QR login",
      description:
        "Starts connecting a personal Zalo account (not a Zalo OA) by QR code. Poll `zaloPersonal.getQrLogin` every 2-3 seconds: within a few seconds `status` becomes `qr` and `qrImage` holds a base64 PNG to show the account owner, who scans it in the Zalo app (Settings → QR scanner) and confirms on the phone. The QR expires after about 100 seconds; then start again. Scanning an account this workspace already has renews its login instead of adding an inbox; pass its `accountId` so the login goes through the account's own proxy (`zaloPersonal.setProxy`). Zalo allows one Zalo Web session per account: connecting signs the account out of chat.zalo.me (the phone and desktop apps are unaffected). This is an unofficial integration; sending a lot or to strangers can get the account restricted by Zalo.",
      successStatus: 201,
      tags: ["Channels"],
    })
    .input(zaloPersonalStartQrLoginRequest)
    .output(zaloPersonalQrLoginResource)
    .errors(possibleErrorsOnStartingZaloPersonalQrLogin)
    .handler(({ context, input }) =>
      startZaloPersonalQrLogin({
        workspaceId: context.workspace.id,
        user: null,
        accountId: input.accountId,
      }),
    ),

  getQrLogin: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal/qr-logins/{id}",
      summary: "Get Zalo personal QR login",
      description:
        "Returns the progress of a QR login from `zaloPersonal.startQrLogin`: the QR image to show, whether it was scanned, and the connected inbox once done. A login is kept for 10 minutes.",
      tags: ["Channels"],
    })
    .input(zaloPersonalQrLoginIdRequest)
    .output(zaloPersonalQrLoginResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      getZaloPersonalQrLogin({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  cancelQrLogin: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal/qr-logins/{id}/cancel",
      summary: "Cancel Zalo personal QR login",
      description:
        "Stops a QR login that has not finished. A scan already confirmed on the phone may still complete.",
      tags: ["Channels"],
    })
    .input(zaloPersonalQrLoginIdRequest)
    .output(zaloPersonalQrLoginResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      cancelZaloPersonalQrLogin({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal",
      summary: "List Zalo personal accounts",
      description:
        "Lists the personal Zalo accounts connected to this workspace, with their inbox id, whether messages are flowing (`status`, `lastError`) and the host and port of their own proxy (`proxy`). The login and the proxy URL are never returned.",
      tags: ["Channels"],
    })
    .output(z.object({ data: z.array(zaloPersonalAccountResource) }))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await listZaloPersonalAccounts({
        workspaceId: context.workspace.id,
      }),
    })),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal/{id}",
      summary: "Get Zalo personal account",
      description:
        "Returns one connected personal Zalo account. Get its id from `zaloPersonal.list`.",
      tags: ["Channels"],
    })
    .input(zaloPersonalAccountIdRequest)
    .output(zaloPersonalAccountResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      getZaloPersonalAccount({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  testProxy: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal/proxy-tests",
      summary: "Test Zalo personal proxy",
      description:
        "Checks whether Zalo can be reached through forward proxies before you set them on a channel: for each (`proxyUrls`, up to 10, or one `proxyUrl`) opens a tunnel to Zalo and reports `ok` with the time it took, or why it failed (`reason`), in `results` in the order given. Top-level `ok` is true when at least one answered. URLs are never echoed back. Proxies on private or internal addresses are refused (`blocked`). Limited to 30 proxy tests per minute per workspace (each proxy counts), shared with `zaloPersonal.setProxy` and `zaloPersonal.reconnect`.",
      tags: ["Channels"],
    })
    .input(zaloPersonalTestProxyRequest)
    .output(zaloPersonalProxyTestResource)
    .errors(possibleErrorsOnTestingZaloPersonalProxy)
    .handler(({ context, input }) =>
      testZaloPersonalProxy({
        workspaceId: context.workspace.id,
        proxyUrls: input.proxyUrls,
        proxyUrl: input.proxyUrl,
      }),
    ),

  setProxy: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/zalo-personal/{id}/proxy",
      summary: "Set Zalo personal proxy",
      description:
        "Sets the channel's own proxies (`proxyUrls`, up to 10, in order of preference), or removes them (`null`). Every Zalo call of the account goes through the first working one: receiving, sending, old message sync, lookups and friend requests. When it dies, the channel moves to the next working one by itself (Zalo may then ask for a new QR scan, as for any address change). Old message sync needs a proxy in Vietnam (Zalo refuses it from foreign addresses). Every proxy is tested first: a malformed one or one on a private address fails the call, a proxy that is merely down is kept as a spare, and at least one must work (`zaloPersonalProxyFailed`; check them with `zaloPersonal.testProxy`). Then the stored login is checked with Zalo through the chosen proxy. If Zalo no longer accepts the login from the new address, the proxies are kept and this fails with `zaloPersonalSessionExpired`: start a QR login with this `accountId` (it goes through the proxy). Saving working proxies resumes a channel stopped with `lastError: proxy_unreachable`. Removing them stops a running old message sync. `proxyUrl` (one proxy) still works but is deprecated.",
      tags: ["Channels"],
    })
    .input(zaloPersonalSetProxyRequest)
    .output(zaloPersonalAccountResource)
    .errors(possibleErrorsOnSettingZaloPersonalProxy)
    .handler(({ context, input }) =>
      setZaloPersonalProxy({
        workspaceId: context.workspace.id,
        id: input.id,
        proxyUrls: input.proxyUrls,
        proxyUrl: input.proxyUrl,
      }),
    ),

  setProxyRetry: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/zalo-personal/{id}/proxy-retry",
      summary: "Set Zalo personal proxy retry",
      description:
        "Sets how often a channel whose proxies are all dead (`lastError: proxy_unreachable`) tests them again: every `retryAfterMinutes` (5, 15, 30 or 60; new channels start at 15), resuming by itself on the first proxy that answers. `null` turns it off: the channel then waits until its proxies are fixed (`zaloPersonal.setProxy`) or `zaloPersonal.reconnect` finds a working one. A retry already scheduled keeps its time.",
      tags: ["Channels"],
    })
    .input(zaloPersonalSetProxyRetryRequest)
    .output(zaloPersonalAccountResource)
    .errors(possibleErrorsOnZaloPersonalRequest)
    .handler(({ context, input }) =>
      setZaloPersonalProxyRetry({
        workspaceId: context.workspace.id,
        id: input.id,
        retryAfterMinutes: input.retryAfterMinutes,
      }),
    ),

  reconnect: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal/{id}/reconnect",
      summary: "Reconnect Zalo personal account",
      description:
        "Resumes an account whose messages stopped (`status: needs_reauth`) with the login it already has: after `lastError: session_replaced` (Zalo Web was opened elsewhere; resuming signs that session out again) or `proxy_unreachable`. When the channel has proxies, they are tested first (the one in use, then the next ones) and it moves to the first that works; none working fails with `zaloPersonalProxyFailed`. Each proxy tested counts towards the proxy test rate limit. If Zalo no longer accepts the login this fails with `zaloPersonalSessionExpired`: start a new QR login instead.",
      tags: ["Channels"],
    })
    .input(zaloPersonalAccountIdRequest)
    .output(zaloPersonalAccountResource)
    .errors(possibleErrorsOnSettingZaloPersonalProxy)
    .handler(({ context, input }) =>
      reconnectZaloPersonalAccount({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/zalo-personal/{id}",
      summary: "Disconnect Zalo personal account",
      description:
        "Disconnects a personal Zalo account and its inbox and deletes its stored login. Get the id from `zaloPersonal.list`.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(zaloPersonalAccountIdRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await disconnectZaloPersonalAccount({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),

  findUser: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal/{id}/find-user",
      summary: "Find Zalo user by phone",
      description:
        "Looks a phone number up on Zalo with this personal account and returns the Zalo user it belongs to (`found: false` when none, or when the owner hides their number). Zalo limits how many lookups an account may do; use it for people who expect contact, not for scanning lists.",
      tags: ["Channels"],
    })
    .input(zaloPersonalFindUserRequest)
    .output(zaloPersonalFoundUserResource)
    .errors(possibleErrorsOnZaloPersonalRequest)
    .handler(({ context, input }) =>
      findZaloPersonalUser({
        workspaceId: context.workspace.id,
        id: input.id,
        phoneNumber: input.phoneNumber,
      }),
    ),

  sendFriendRequest: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal/{id}/friend-requests",
      summary: "Send Zalo friend request",
      description:
        "Sends a friend request with a greeting from this personal account to a Zalo user id (a contact's channel id, or one found with `zaloPersonal.findUser`). Zalo limits how many requests an account may send.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(zaloPersonalFriendRequestRequest)
    .errors(possibleErrorsOnZaloPersonalRequest)
    .handler(async ({ context, input }) => {
      await sendZaloPersonalFriendRequest({
        workspaceId: context.workspace.id,
        id: input.id,
        userId: input.userId,
        message: input.message,
      })
    }),

  getHistorySync: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal/{id}/history-sync",
      summary: "Get Zalo personal old message sync",
      description:
        "Returns whether old message sync is on for a personal Zalo account and its newest run with progress counters (`run: null` if it never ran). Poll it after `zaloPersonal.setHistorySync`.",
      tags: ["Channels"],
    })
    .input(zaloPersonalAccountIdRequest)
    .output(zaloPersonalHistorySyncResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      getZaloPersonalHistorySync({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),

  setHistorySync: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/zalo-personal/{id}/history-sync",
      summary: "Set Zalo personal old message sync",
      description:
        "Turns old message sync on or off for a personal Zalo account. On: imports the account's 1:1 chats of the last 90 days into its inbox (contacts and messages, at their original times; group chats are skipped). Imported messages never start flows, keyword rules, AI replies or notifications, and messages already in the inbox are not duplicated. The channel must have its own proxy in Vietnam first (`zaloPersonal.setProxy`), or this fails with `zaloPersonalProxyRequired`. The account's listener runs the sync, so it starts within a minute while the account is connected (`status: connected` in `zaloPersonal.get`) and waits otherwise. How far back Zalo answers is up to Zalo. Off: stops a running sync; what was imported stays. Read progress with `zaloPersonal.getHistorySync`.",
      tags: ["Channels"],
    })
    .input(zaloPersonalSetHistorySyncRequest)
    .output(zaloPersonalHistorySyncResource)
    .errors(possibleErrorsOnSettingZaloPersonalHistorySync)
    .handler(({ context, input }) =>
      setZaloPersonalHistorySync({
        workspaceId: context.workspace.id,
        id: input.id,
        enabled: input.enabled,
        aiReadsSyncedHistory: input.aiReadsSyncedHistory,
      }),
    ),
}
