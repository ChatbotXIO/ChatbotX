import { deriveConnectLinkStatus } from "@chatbotx.io/business/connect-link"
import type { ConnectLinkModel } from "@chatbotx.io/database/types"
import type { ConnectLinkResource } from "../schema/resource"

/** Never exposes `tokenHash`, the encrypted callback secret or session ids. */
export const toConnectLinkResource = (
  row: ConnectLinkModel,
): ConnectLinkResource => ({
  id: row.id,
  provider: row.provider,
  purpose: row.purpose,
  status: deriveConnectLinkStatus(row),
  reconnectConnectionId: row.reconnectConnectionId,
  tokenPrefix: row.tokenPrefix,
  callbackUrl: row.callbackUrl,
  expiresAt: row.expiresAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
  connectedAt: row.consumedAt?.toISOString() ?? null,
  connectionId: row.resultConnectionId,
  inboxId: row.resultInboxId,
  externalAccountId: row.resultExternalAccountId,
})
