import {
  CONNECT_LINK_DEFAULT_TTL_DAYS,
  CONNECT_LINK_MAX_TTL_DAYS,
  integrationTypes,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

const connectLinkIdField = z
  .string()
  .describe("Connect link id, returned as `id` by `connectLinks.create`.")

export const createConnectLinkRequest = z.object({
  provider: integrationTypes.describe(
    "OAuth provider the person will authorize (e.g. `instagram`, `tiktok`). One link authorizes one provider and one external account; issue a separate link per provider.",
  ),
  reconnectConnectionId: z
    .string()
    .optional()
    .describe(
      "Existing connection to re-authorize instead of adding a new one. The re-granted account must match it; its inbox, flows and history are preserved.",
    ),
  expiresInDays: z
    .number()
    .int()
    .min(1)
    .max(CONNECT_LINK_MAX_TTL_DAYS)
    .default(CONNECT_LINK_DEFAULT_TTL_DAYS)
    .describe(
      `Link lifetime in days (default ${CONNECT_LINK_DEFAULT_TTL_DAYS}, maximum ${CONNECT_LINK_MAX_TTL_DAYS}).`,
    ),
  callbackUrl: z
    .url()
    .max(2048)
    .optional()
    .describe(
      "HTTPS URL notified when the link is connected or expires. Deliveries carry an HMAC-SHA256 signature of the body, keyed by the `callbackSecret` returned once at creation, and a stable `eventId`.",
    ),
})

export const getConnectLinkRequest = z.object({ id: connectLinkIdField })

export const listConnectLinksRequest = z.object({
  cursor: z
    .string()
    .optional()
    .describe("`nextCursor` from the previous page."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(25)
    .describe("Links per page, up to 100."),
})
