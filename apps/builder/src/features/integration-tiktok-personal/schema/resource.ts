import {
  tiktokPersonalQrErrorCodes,
  tiktokPersonalQrStatuses,
  tiktokPersonalVerifyErrorReasons,
  tiktokPersonalVerifyMethodKinds,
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

const tiktokPersonalVerifyResource = z
  .object({
    methods: z
      .array(
        z.object({
          index: z
            .number()
            .int()
            .describe("Pass it as `method` to `tiktokPersonal.verifyQrLogin`."),
          kind: tiktokPersonalVerifyMethodKinds.describe(
            "`email` / `sms`: a code is sent there; `password`: the account's TikTok password; `totp`: a code from an authenticator app; `pin`; `other`: cannot be done here.",
          ),
          label: z.string().describe("As TikTok shows it, e.g. `Email`."),
          hint: z
            .string()
            .nullable()
            .describe(
              "Where the code goes, masked by TikTok (e.g. `n***5@gmail.com`).",
            ),
        }),
      )
      .describe("The ways TikTok offers to verify the account owner."),
    step: z
      .object({
        method: z.number().int().describe("The method opened."),
        kind: tiktokPersonalVerifyMethodKinds,
        codeSent: z
          .boolean()
          .describe(
            "A code went to the email or phone: ask the owner for it, then `submit` it. False for an email or phone step: `resend` to get one.",
          ),
        accepted: z
          .boolean()
          .describe(
            "TikTok accepted the code or password; the login finishes by itself (keep polling).",
          ),
      })
      .nullable()
      .describe("The method opened; null while choosing."),
    error: z
      .object({
        reason: tiktokPersonalVerifyErrorReasons.describe(
          "`rejected` = wrong code or password, try again; `tooManyAttempts` = TikTok refuses more tries for now (wait, then start a new login); `notSent` = the code could not be sent; `timeout` = TikTok did not answer; `unsupported` / `pageChanged` = this method cannot be done here, choose another.",
        ),
        detail: z
          .string()
          .nullable()
          .describe("TikTok's own message, when it gave one."),
      })
      .nullable()
      .describe("Why the last step did not pass."),
    pending: z
      .boolean()
      .describe(
        "The last step is still running: wait for it before sending another.",
      ),
  })
  .nullable()

export const tiktokPersonalQrLoginResource = z.object({
  id: z
    .string()
    .describe("QR login id; poll it with `tiktokPersonal.getQrLogin`."),
  status: tiktokPersonalQrStatuses.describe(
    "`pending`: preparing the QR. `qr`: show `qrImage` to the account owner, who scans it in the TikTok app (search bar → scan icon, or Profile → menu → QR code → scan). `scanned`: waiting for them to confirm on the phone. `verify`: TikTok asks to verify the owner first (see `verify`; answer with `tiktokPersonal.verifyQrLogin`). `connected`: done, see `inboxId`. `expired`/`cancelled`/`failed`: start a new login.",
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
      "While `qr`: when this QR expires. While `scanned` or `verify`: the deadline for finishing the login, after which it ends as `expired`.",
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
      "Why it `failed`: `channelDuplicated` = the account is connected to another workspace; `channelLimitReached` = no room for another channel on this plan; `qrNotReady` = no QR came in time (the server could not reach TikTok or its background worker is down); `browserMissing` = the server has no Chrome to show TikTok's QR page; `ticketGuardMissing` = TikTok did not hand over its message-signing keys, start again; `proxyFailed` = none of the login's proxies answered (check them with `tiktokPersonal.testProxy`); `captchaRequired` = TikTok asked for a captcha after the scan, which cannot be solved here (try again later or through other proxies); `verifyUnsupported` = TikTok asked for a check that cannot be done here.",
    ),
  verify: tiktokPersonalVerifyResource.describe(
    "While `verify`: TikTok's identity check (methods offered, the one opened, the last error). Null otherwise.",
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

export const tiktokPersonalHistorySyncResource = z.object({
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
        .enum(["waiting_listener", "listing", "syncing", "done"])
        .describe(
          "Where a run is: `waiting_listener` (the account's listener has not picked it up), `listing` (reading the account's chat list), `syncing` (importing each chat's messages), `done` (the run ended; see `status`).",
        ),
      startedAt: z.date().nullable(),
      finishedAt: z.date().nullable(),
      chatsTotal: z
        .number()
        .describe(
          "1:1 chats with a message in the last 90 days (at most 500, newest first).",
        ),
      chatsDone: z.number().describe("Chats whose messages were imported."),
      importedContactCount: z.number(),
      importedMessageCount: z.number(),
      skippedCount: z
        .number()
        .describe(
          "Messages already in the inbox or without a time, and group chats.",
        ),
      failedCount: z.number().describe("Chats that could not be written."),
      error: z
        .string()
        .nullable()
        .describe(
          "Why the run stopped. `session_expired`: TikTok no longer accepts the login; scan a new QR code (`tiktokPersonal.startQrLogin` with `accountId`) and turn the sync on again.",
        ),
    })
    .nullable()
    .describe("The newest sync run, or null when none has run."),
})
export type TiktokPersonalHistorySyncResource = z.infer<
  typeof tiktokPersonalHistorySyncResource
>
