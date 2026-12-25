import { isActiveConnectionStatus } from "@chatbotx.io/business/connection"
import {
  type ConnectedWhere,
  connectedWhereScopes,
} from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import type { ConnectionModel } from "@chatbotx.io/database/types"

/**
 * Where a connection in use holds an account, seen from `workspaceId`; `undefined`
 * for none, or one that is not in use (a disconnected one can be connected again).
 * The one rule behind the picker's "already connected" mark (`attachCandidates`)
 * and the System User preview.
 */
export const activeConnectionScope = (
  connection: Pick<ConnectionModel, "status" | "workspaceId"> | undefined,
  workspaceId: string,
): ConnectedWhere | undefined => {
  if (!(connection && isActiveConnectionStatus(connection.status))) {
    return
  }
  return connection.workspaceId === workspaceId
    ? connectedWhereScopes.enum.this_workspace
    : connectedWhereScopes.enum.other_workspace
}

/**
 * For each of `sourceIds`, where an account of `provider` is already connected, using
 * the same lookup (`findByProviderAndSourceIdsAnyWorkspace`, active row first)
 * and rule as `attachCandidates`. Accounts connected nowhere are absent.
 */
export const findConnectedWhere = async (input: {
  provider: Parameters<
    typeof connectionRepository.findByProviderAndSourceIdsAnyWorkspace
  >[0]["provider"]
  workspaceId: string
  sourceIds: string[]
}): Promise<Map<string, ConnectedWhere>> => {
  const connections =
    await connectionRepository.findByProviderAndSourceIdsAnyWorkspace({
      provider: input.provider,
      sourceIds: input.sourceIds,
    })
  const first = new Map<string, ConnectionModel>()
  for (const connection of connections) {
    if (!first.has(connection.sourceId)) {
      first.set(connection.sourceId, connection)
    }
  }
  const where = new Map<string, ConnectedWhere>()
  for (const [sourceId, connection] of first) {
    const scope = activeConnectionScope(connection, input.workspaceId)
    if (scope) {
      where.set(sourceId, scope)
    }
  }
  return where
}
