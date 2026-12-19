import {
  zaloPersonalQrErrorCodes,
  zaloPersonalQrStatuses,
} from "@chatbotx.io/business"
import { connectionStatuses } from "@chatbotx.io/database/partials"
import { z } from "zod"

/** The channel's proxy as it may be shown: never the password or full URL. */
export const zaloPersonalProxySummaryResource = z.object({
  host: z.string().describe("Proxy host name or IP."),
  port: z.number().int().describe("Proxy port."),
  hasAuth: z
    .boolean()
    .describe("Whether the proxy URL carries a user name and password."),
})

/** One proxy of the channel's list, with whether it is the one in use. */
export const zaloPersonalProxyListItemResource =
  zaloPersonalProxySummaryResource.extend({
    active: z
      .boolean()
      .describe("Whether the channel goes out through this proxy now."),
  })

/** Never includes the stored Zalo session or the proxy URL. */
export const zaloPersonalAccountResource = z.object({
  id: z.string().describe("Zalo personal account (integration) id."),
  inboxId: z.string().describe("Inbox this account feeds. See `inboxes.list`."),
  zaloUserId: z.string().describe("The account's own Zalo user id."),
  name: z.string().describe("Zalo display name."),
  avatar: z.string().nullable().describe("Zalo avatar URL."),
  phoneNumber: z.string().nullable().describe("Phone number of the account."),
  status: connectionStatuses.describe(
    "`connected`: messages flow. `needs_reauth`: Zalo closed the session; see `lastError` and use `zaloPersonal.reconnect` or a new QR login. `paused`/`disconnected`: not in use.",
  ),
  lastError: z
    .enum(["session_expired", "session_replaced", "proxy_unreachable"])
    .nullable()
    .describe(
      "Why messages stopped: `session_expired` = Zalo no longer accepts the login (scan a new QR with `zaloPersonal.startQrLogin`, passing `accountId`); `session_replaced` = Zalo Web was opened elsewhere (`zaloPersonal.reconnect` can resume); `proxy_unreachable` = none of the channel's proxies works (it resumes by itself every `proxyRetryMinutes` once one answers; `zaloPersonal.reconnect` tries now; or set working ones with `zaloPersonal.setProxy`). Null when fine.",
    ),
  proxy: zaloPersonalProxySummaryResource
    .nullable()
    .describe(
      "The proxy the channel goes out through now: every Zalo call of the account uses it (required for old message sync). Null: the server's own address.",
    ),
  proxies: z
    .array(zaloPersonalProxyListItemResource)
    .describe(
      "Every proxy of the channel in order; the others are spares it moves to when the one in use dies. Empty without a proxy.",
    ),
  proxyRetryMinutes: z
    .number()
    .int()
    .nullable()
    .describe(
      "When every proxy is dead, they are tested again every this many minutes and the channel resumes on the first that answers. Null: off. Change it with `zaloPersonal.setProxyRetry`.",
    ),
  lastConnectedAt: z
    .date()
    .nullable()
    .describe("When the account last started receiving messages."),
  createdAt: z.date(),
})
export type ZaloPersonalAccountResource = z.infer<
  typeof zaloPersonalAccountResource
>

export const zaloPersonalQrLoginResource = z.object({
  id: z
    .string()
    .describe("QR login id; poll it with `zaloPersonal.getQrLogin`."),
  status: zaloPersonalQrStatuses.describe(
    "`pending`: preparing the QR. `qr`: show `qrImage` to the account owner, who scans it in the Zalo app (Settings → QR scanner). `scanned`: waiting for them to confirm on the phone. `connected`: done, see `inboxId`. `expired`/`declined`/`cancelled`/`failed`: start a new login.",
  ),
  qrImage: z
    .string()
    .nullable()
    .describe(
      "QR code as a base64 PNG (no `data:` prefix), present while `status` is `qr`. It expires at `qrExpiresAt` (about 100 seconds).",
    ),
  qrExpiresAt: z.string().nullable(),
  scannedName: z
    .string()
    .nullable()
    .describe("Zalo name of the account that scanned, once `scanned`."),
  inboxId: z
    .string()
    .nullable()
    .describe("The inbox of the connected account, once `connected`."),
  accountId: z
    .string()
    .nullable()
    .describe(
      "The Zalo personal account id, once `connected`. See `zaloPersonal.get`.",
    ),
  reconnected: z
    .boolean()
    .describe(
      "True when the scan renewed an account this workspace already had (no new inbox).",
    ),
  errorCode: zaloPersonalQrErrorCodes
    .nullable()
    .describe(
      "Why it `failed`: `channelDuplicated` = the account is connected to another workspace; `channelLimitReached` = no room for another channel on this plan; `qrNotReady` = no QR came within about a minute (the server could not reach Zalo or its background worker is down), start again later.",
    ),
})
export type ZaloPersonalQrLoginResource = z.infer<
  typeof zaloPersonalQrLoginResource
>

export const zaloPersonalFoundUserResource = z.object({
  found: z.boolean(),
  user: z
    .object({
      userId: z
        .string()
        .describe("Zalo user id; pass it to `zaloPersonal.sendFriendRequest`."),
      displayName: z.string(),
      avatar: z.string().nullable(),
    })
    .nullable(),
})

export const zaloPersonalHistorySyncResource = z.object({
  enabled: z.boolean().describe("Whether old message sync is on."),
  aiReadsSyncedHistory: z
    .boolean()
    .describe(
      "Whether the AI may read the synced old messages. When false, an AI agent starts from the first new message.",
    ),
  run: z
    .object({
      id: z.string(),
      status: z
        .string()
        .describe(
          "`init`: waiting for the account's listener (starts within a minute when the account is connected). `running`, then `succeeded`, `partial` (some chats failed, see `error`) or `failed`.",
        ),
      phase: z
        .enum(["waiting_listener", "waiting_phone", "syncing", "done"])
        .describe(
          "Where a run is: `waiting_listener` (the account's listener has not picked it up), `waiting_phone` (the user must open the Zalo app on the phone and tap “Đồng bộ ngay” / “Sync now”; asked again for each group of 30 chats unless the phone skips it), `syncing` (messages are arriving), `done` (the run ended; see `status`).",
        ),
      startedAt: z.date().nullable(),
      finishedAt: z.date().nullable(),
      chatsTotal: z
        .number()
        .describe("1:1 chats on the phone within the window."),
      chatsDone: z.number().describe("Chats whose messages were imported."),
      importedContactCount: z.number(),
      importedMessageCount: z.number(),
      skippedCount: z
        .number()
        .describe(
          "Messages already in the inbox, older than 90 days, or without a time.",
        ),
      failedCount: z.number().describe("Chats that could not be written."),
      error: z
        .string()
        .nullable()
        .describe(
          "Why the run stopped. `phone:<reason>` when the phone ended it: `rejected` (the user cancelled on the phone), `phone_busy`, `phone_low_storage`, `phone_logged_out`, `confirm_timeout` (nobody tapped “Đồng bộ ngay” within 5 minutes), `batch_timeout`, `transfer_error`.",
        ),
    })
    .nullable()
    .describe("The newest sync run, or null when none has run."),
})
export type ZaloPersonalHistorySyncResource = z.infer<
  typeof zaloPersonalHistorySyncResource
>

const zaloPersonalProxyTestOutcomeResource = z.object({
  ok: z.boolean().describe("Whether Zalo answered through the proxy."),
  latencyMs: z
    .number()
    .nullable()
    .describe("Time to open a tunnel and reach Zalo, when `ok`."),
  reason: z
    .enum([
      "invalidUrl",
      "blocked",
      "unreachable",
      "authFailed",
      "rejected",
      "zaloUnreachable",
      "timeout",
    ])
    .nullable()
    .describe(
      "Why it failed: `invalidUrl` (not http(s)://host:port), `blocked` (a private or internal address), `unreachable` (nothing answers at the proxy), `authFailed` (wrong user name or password, 407), `rejected` (the proxy refused a tunnel to Zalo), `zaloUnreachable` (the tunnel did not reach Zalo), `timeout` (no answer within 10 seconds).",
    ),
})

export const zaloPersonalProxyTestResource =
  zaloPersonalProxyTestOutcomeResource.extend({
    ok: z
      .boolean()
      .describe(
        "Whether Zalo answered through the proxy (with several, through at least one of them).",
      ),
    results: z
      .array(zaloPersonalProxyTestOutcomeResource)
      .describe(
        "One result per proxy tested, in the order given. `latencyMs`/`reason` above are those of the first that answered, or of the first proxy when none did.",
      ),
  })
export type ZaloPersonalProxyTestResource = z.infer<
  typeof zaloPersonalProxyTestResource
>
export type ZaloPersonalProxyTestOutcomeResource = z.infer<
  typeof zaloPersonalProxyTestOutcomeResource
>
