import { dispatchStagedInstalls } from "@chatbotx.io/business/template-install-dispatch"
import {
  compensateWorkspaceQuotaConsumption,
  type WorkspaceQuotaConsumption,
} from "@chatbotx.io/business/workspace"
import { type DatabaseClient, db } from "@chatbotx.io/database/client"

export async function withFirstConnectWorkspace<W extends { id: string }, T>(
  createWorkspace: (
    tx: DatabaseClient,
    quota: WorkspaceQuotaConsumption,
  ) => Promise<W>,
  start: (workspace: W, tx: DatabaseClient) => Promise<T>,
): Promise<T> {
  const quota: WorkspaceQuotaConsumption = { consumed: false }
  let result: { workspaceId: string; value: T }
  try {
    result = await db.transaction(async (tx) => {
      const workspace = await createWorkspace(tx, quota)
      return { workspaceId: workspace.id, value: await start(workspace, tx) }
    })
  } catch (err) {
    await compensateWorkspaceQuotaConsumption(quota)
    throw err
  }
  // An abandoned provider dialog leaves this workspace available for reuse.
  await dispatchStagedInstalls(result.workspaceId)
  return result.value
}
