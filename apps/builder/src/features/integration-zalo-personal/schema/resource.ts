import {
  zaloPersonalQrErrorCodes,
  zaloPersonalQrStatuses,
} from "@chatbotx.io/business"
import { connectionStatuses } from "@chatbotx.io/database/partials"
import { z } from "zod"

/** Never includes the stored Zalo session. */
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
    .enum(["session_expired", "session_replaced"])
    .nullable()
    .describe(
      "Why messages stopped: `session_expired` = Zalo no longer accepts the login (scan a new QR with `zaloPersonal.startQrLogin`); `session_replaced` = Zalo Web was opened elsewhere (`zaloPersonal.reconnect` can resume). Null when fine.",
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
