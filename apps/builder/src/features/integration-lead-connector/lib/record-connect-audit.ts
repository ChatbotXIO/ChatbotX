import "server-only"

import { workspaceService } from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import { logger } from "@/lib/log"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"

/**
 * The audit entry of a sign-in that just connected or reconnected the account.
 * The callback has no signed-in user: the session says who started it, and an
 * API session is attributed to the workspace owner. Never throws.
 */
export const recordLeadConnectorConnectAudit = async (
  session: ConnectSessionModel,
  headers: Headers,
): Promise<void> => {
  const { workspaceId, purpose } = session
  try {
    const userId =
      session.actorUserId ??
      (await workspaceService.findById({ id: workspaceId })).ownerId
    const name = await resolveLeadConnectorName(workspaceId)
    const isReconnect = purpose === "reconnect"
    await auditService.record({
      userId,
      workspaceId,
      action: isReconnect ? "update" : "connect",
      detail: isReconnect
        ? `reconnected the ${name} integration`
        : `connected a new ${name} integration`,
      ipAddress: getGuestClientIp(headers),
      userAgent: headers.get("user-agent") ?? undefined,
    })
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id, provider: session.provider },
      "connect audit entry could not be recorded",
    )
  }
}
