import {
  connectLinkPurposes,
  connectLinkStatuses,
  integrationTypes,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const connectLinkResource = z.object({
  id: z.string(),
  provider: integrationTypes,
  purpose: connectLinkPurposes,
  status: connectLinkStatuses.describe(
    "`pending` (not opened), `in_progress` (authorization started), `connected`, `expired` or `revoked`.",
  ),
  reconnectConnectionId: z.string().nullable(),
  tokenPrefix: z.string(),
  callbackUrl: z.string().nullable(),
  callbackStatus: z
    .enum(["pending", "delivered", "failed"])
    .nullable()
    .describe(
      "Delivery of the terminal (`connected` / `expired`) callback; null when the link has no callback URL. `failed` means every retry was used up and the event was dropped: read the link's `status` instead.",
    ),
  callbackAttempts: z
    .number()
    .int()
    .describe("Delivery attempts made so far (failed ones only)."),
  callbackLastError: z
    .string()
    .nullable()
    .describe(
      "Why the latest callback attempt failed (`http_<status>`, `blocked_or_unresolved`, `request_failed`, ...); null when none failed. A 404 or 410 answer is final: no further attempts.",
    ),
  callbackSettledAt: z
    .string()
    .nullable()
    .describe("When the callback was delivered or given up on."),
  expiresAt: z.string(),
  createdAt: z.string(),
  connectedAt: z.string().nullable(),
  connectionId: z
    .string()
    .nullable()
    .describe("Resulting connection once `status` is `connected`."),
  inboxId: z.string().nullable(),
  externalAccountId: z.string().nullable(),
})
export type ConnectLinkResource = z.infer<typeof connectLinkResource>

export const createdConnectLinkResource = connectLinkResource.extend({
  url: z
    .string()
    .nullable()
    .describe(
      "Shareable link. Shown once — it is the credential. Send it to the person who owns the account. Null when the response is an idempotent replay: the URL is never stored, so revoke the link and create a new one if you lost it.",
    ),
  callbackSecret: z
    .string()
    .nullable()
    .describe("HMAC key for callback signatures. Shown once."),
})

export const connectLinkListResource = z.object({
  data: z.array(connectLinkResource),
  nextCursor: z.string().nullable(),
})
