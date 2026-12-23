import {
  tiktokPersonalQrErrorCodes,
  tiktokPersonalQrStatuses,
} from "@chatbotx.io/business"
import { connectionStatuses } from "@chatbotx.io/database/partials"
import { z } from "zod"

/** The channel's proxy as it may be shown: never the password or full URL. */
export const tiktokPersonalProxySummaryResource = z.object({
  host: z.string().describe("Proxy host name or IP."),
  port: z.number().int().describe("Proxy port."),
  hasAuth: z
    .boolean()
    .describe("Whether the proxy URL carries a user name and password."),
})

/** One proxy of the channel's list, with whether it is the one in use. */
export const tiktokPersonalProxyListItemResource =
  tiktokPersonalProxySummaryResource.extend({
    active: z
      .boolean()
      .describe("Whether the channel goes out through this proxy now."),
  })

/** Never includes the stored TikTok session or the proxy URLs. */
export const tiktokPersonalAccountResource = z.object({
  id: z.string().describe("TikTok personal account (integration) id."),
  inboxId: z.string().describe("Inbox this account feeds. See `inboxes.list`."),
  tiktokUserId: z.string().describe("The account's own TikTok user id."),
  name: z.string().describe("TikTok display name."),
  username: z
    .string()
    .nullable()
    .describe("TikTok `@username`, without the `@`."),
  avatar: z.string().nullable().describe("TikTok avatar URL."),
  status: connectionStatuses.describe(
    "`connected`: messages flow. `needs_reauth`: TikTok closed the session; see `lastError` and use `tiktokPersonal.reconnect` or a new QR login. `paused`/`disconnected`: not in use.",
  ),
  lastError: z
    .enum(["session_expired", "proxy_unreachable"])
    .nullable()
    .describe(
      "Why messages stopped: `session_expired` = TikTok no longer accepts the login (scan a new QR with `tiktokPersonal.startQrLogin`, passing `accountId`); `proxy_unreachable` = none of the channel's proxies works (the channel keeps retrying and resumes by itself once one answers; or set working ones with `tiktokPersonal.setProxy`). Null when fine.",
    ),
  proxy: tiktokPersonalProxySummaryResource
    .nullable()
    .describe(
      "The proxy the channel goes out through now: every TikTok call of the account uses it. Null only for an account connected before proxies were required (set some with `tiktokPersonal.setProxy`).",
    ),
  proxies: z
    .array(tiktokPersonalProxyListItemResource)
    .describe(
      "Every proxy of the channel in order; the others are spares it moves to when the one in use dies.",
    ),
  lastConnectedAt: z
    .date()
    .nullable()
    .describe("When the account last started receiving messages."),
  createdAt: z.date(),
})
export type TiktokPersonalAccountResource = z.infer<
  typeof tiktokPersonalAccountResource
>

export const tiktokPersonalQrLoginResource = z.object({
  id: z
    .string()
    .describe("QR login id; poll it with `tiktokPersonal.getQrLogin`."),
  status: tiktokPersonalQrStatuses.describe(
    "`pending`: preparing the QR. `qr`: show `qrImage` to the account owner, who scans it in the TikTok app (search bar → scan icon, or Profile → menu → QR code → scan). `scanned`: waiting for them to confirm on the phone. `connected`: done, see `inboxId`. `expired`/`cancelled`/`failed`: start a new login.",
  ),
  qrImage: z
    .string()
    .nullable()
    .describe(
      "QR code as a base64 PNG (no `data:` prefix), present while `status` is `qr`. A new one replaces it when it expires (about a minute).",
    ),
  qrExpiresAt: z
    .string()
    .nullable()
    .describe(
      "While `qr`: when this QR expires. While `scanned`: the deadline for confirming the login on the phone, after which the login ends as `expired`.",
    ),
  inboxId: z
    .string()
    .nullable()
    .describe("The inbox of the connected account, once `connected`."),
  accountId: z
    .string()
    .nullable()
    .describe(
      "The TikTok personal account id, once `connected`. See `tiktokPersonal.get`.",
    ),
  reconnected: z
    .boolean()
    .describe(
      "True when the scan renewed an account this workspace already had (no new inbox).",
    ),
  errorCode: tiktokPersonalQrErrorCodes
    .nullable()
    .describe(
      "Why it `failed`: `channelDuplicated` = the account is connected to another workspace; `channelLimitReached` = no room for another channel on this plan; `qrNotReady` = no QR came in time (the server could not reach TikTok or its background worker is down); `browserMissing` = the server has no Chrome to show TikTok's QR page; `ticketGuardMissing` = TikTok did not hand over its message-signing keys, start again; `proxyFailed` = none of the login's proxies answered (check them with `tiktokPersonal.testProxy`).",
    ),
})
export type TiktokPersonalQrLoginResource = z.infer<
  typeof tiktokPersonalQrLoginResource
>

const tiktokPersonalProxyTestOutcomeResource = z.object({
  ok: z.boolean().describe("Whether TikTok answered through the proxy."),
  latencyMs: z
    .number()
    .nullable()
    .describe("Time to open a tunnel and reach TikTok, when `ok`."),
  reason: z
    .enum([
      "invalidUrl",
      "blocked",
      "unreachable",
      "authFailed",
      "rejected",
      "tiktokUnreachable",
      "timeout",
    ])
    .nullable()
    .describe(
      "Why it failed: `invalidUrl` (not http(s)://host:port), `blocked` (a private or internal address), `unreachable` (nothing answers at the proxy), `authFailed` (wrong user name or password, 407), `rejected` (the proxy refused a tunnel to TikTok), `tiktokUnreachable` (the tunnel did not reach TikTok), `timeout` (no answer within 10 seconds).",
    ),
})

export const tiktokPersonalProxyTestResource =
  tiktokPersonalProxyTestOutcomeResource.extend({
    ok: z
      .boolean()
      .describe("Whether TikTok answered through at least one of the proxies."),
    results: z
      .array(tiktokPersonalProxyTestOutcomeResource)
      .describe(
        "One result per proxy tested, in the order given. `latencyMs`/`reason` above are those of the first that answered, or of the first proxy when none did.",
      ),
  })
export type TiktokPersonalProxyTestResource = z.infer<
  typeof tiktokPersonalProxyTestResource
>
export type TiktokPersonalProxyTestOutcomeResource = z.infer<
  typeof tiktokPersonalProxyTestOutcomeResource
>
