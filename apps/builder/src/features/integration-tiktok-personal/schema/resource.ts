import {
  tiktokPersonalQrErrorCodes,
  tiktokPersonalQrStatuses,
} from "@chatbotx.io/business"
import { connectionStatuses } from "@chatbotx.io/database/partials"
import { z } from "zod"

/** Never includes the stored TikTok session. */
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
    .enum(["session_expired"])
    .nullable()
    .describe(
      "Why messages stopped: `session_expired` = TikTok no longer accepts the login (scan a new QR with `tiktokPersonal.startQrLogin`). Null when fine.",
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
      "Why it `failed`: `channelDuplicated` = the account is connected to another workspace; `channelLimitReached` = no room for another channel on this plan; `qrNotReady` = no QR came in time (the server could not reach TikTok or its background worker is down); `browserMissing` = the server has no Chrome to show TikTok's QR page; `ticketGuardMissing` = TikTok did not hand over its message-signing keys, start again.",
    ),
})
export type TiktokPersonalQrLoginResource = z.infer<
  typeof tiktokPersonalQrLoginResource
>
