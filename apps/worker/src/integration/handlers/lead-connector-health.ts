import { connectionStateService } from "@chatbotx.io/business/connection"
import { connectionService } from "@chatbotx.io/connections"
import { ACTIVE_CONNECTION_STATUSES } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

const INTERVAL_SECONDS = 600

const checkConnection = async (workspaceId: string): Promise<void> => {
  const { data } = await connectionStateService.list({
    workspaceId,
    provider: "leadConnector",
    // A disconnected or dead connection cannot be checked.
    status: [...ACTIVE_CONNECTION_STATUSES],
  })
  const [connection] = data
  if (!connection) {
    return
  }
  // `SET NX EX`: one check per connection and window, across all workers.
  const claimed = await distributedStore.claimKey(
    `lead-connector:health-check:${connection.id}`,
    "1",
    INTERVAL_SECONDS,
  )
  if (claimed) {
    await connectionService.verify({
      connectionId: connection.id,
      workspaceId,
    })
  }
}

/**
 * Starts the connection's health check after the CRM answered 401, which means
 * either a dead token or a missing permission: the check decides. Returns at
 * once and never fails the caller.
 */
export const startLeadConnectorHealthCheck = (workspaceId: string): void => {
  checkConnection(workspaceId).catch((error: unknown) => {
    // Only the name: a provider error can carry the token.
    logger.warn(
      {
        workspaceId,
        errorName: error instanceof Error ? error.name : typeof error,
      },
      "LeadConnector health check failed",
    )
  })
}
