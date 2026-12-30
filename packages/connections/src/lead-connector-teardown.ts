import type {
  ConnectionTeardownHook,
  FailedConnectReleaseHook,
} from "@chatbotx.io/business/connection"
import { toPublicErrorMessage } from "@chatbotx.io/business/errors"
import type { ConnectionStatus } from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import {
  type LeadConnectorAuthValue,
  uninstallLeadConnectorLocation,
} from "@chatbotx.io/integration-leadconnector"
import { logger } from "./logger"

/**
 * `needs_reauth` does not count: its tokens are dead, and signing in again is
 * only possible once the app is gone, because an account that has it cannot be
 * chosen on the sign-in page.
 */
const HOLDING_STATUSES: ReadonlySet<ConnectionStatus> = new Set([
  "connected",
  "degraded",
  "paused",
] satisfies ConnectionStatus[])

/**
 * Whether a connection still relies on the app being installed on the account.
 * There is one install per account, shared by every workspace on it.
 */
const isAccountHeld = async (input: {
  sourceId: string
  /** The workspace that is letting go of the account. */
  exceptWorkspaceId?: string
}): Promise<boolean> => {
  const connections =
    await connectionRepository.findByProviderAndSourceIdsAnyWorkspace({
      provider: "leadConnector",
      sourceIds: [input.sourceId],
    })
  return connections.some(
    (connection) =>
      HOLDING_STATUSES.has(connection.status) &&
      connection.workspaceId !== input.exceptWorkspaceId,
  )
}

/**
 * Removes the app from the account on disconnect, unless another workspace
 * still uses it. Writes nothing itself, so the engine's own transaction keeps
 * its lock order (Connection, then satellite row).
 */
export const leadConnectorTeardownHook: ConnectionTeardownHook = async ({
  connection,
  auth,
}) => {
  const remoteErrors: string[] = []
  try {
    const isHeld = await isAccountHeld({
      sourceId: connection.sourceId,
      exceptWorkspaceId: connection.workspaceId,
    })
    if (!isHeld) {
      await uninstallLeadConnectorLocation(auth as LeadConnectorAuthValue)
    }
  } catch (err) {
    remoteErrors.push(
      toPublicErrorMessage(err, "Provider-side teardown failed"),
    )
    logger.error(
      { err, connectionId: connection.id, provider: connection.provider },
      "connection disconnect: failed to remove the LeadConnector app",
    )
  }
  return {
    remoteErrors,
    skipGenericRemoteTeardown: true,
    withinTransaction: async () => undefined,
  }
}

/**
 * Removes an install left by a sign-in that connected nothing: an account that
 * already has the app cannot be chosen again on the sign-in page. Kept while
 * any workspace, this one included, holds the account.
 */
export const releaseFailedLeadConnectorConnect: FailedConnectReleaseHook =
  async ({ auth, sourceId }) => {
    if (!(await isAccountHeld({ sourceId }))) {
      await uninstallLeadConnectorLocation(auth as LeadConnectorAuthValue)
    }
  }
