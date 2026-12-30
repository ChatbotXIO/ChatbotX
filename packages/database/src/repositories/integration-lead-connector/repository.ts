import type { DatabaseClient } from "../../client"
import { and, db, eq } from "../../client"
import { connectionModel, integrationLeadConnectorModel } from "../../schema"

export const integrationLeadConnectorRepository = {
  /**
   * The workspace's row with its connection status. The `auth` column is never
   * selected.
   */
  async findSummaryByWorkspaceId(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({
        id: integrationLeadConnectorModel.id,
        integrationId: integrationLeadConnectorModel.integrationId,
        locationName: integrationLeadConnectorModel.locationName,
        connectionStatus: connectionModel.status,
      })
      .from(integrationLeadConnectorModel)
      .leftJoin(
        connectionModel,
        and(
          eq(
            connectionModel.integrationId,
            integrationLeadConnectorModel.integrationId,
          ),
          eq(
            connectionModel.workspaceId,
            integrationLeadConnectorModel.workspaceId,
          ),
        ),
      )
      .where(eq(integrationLeadConnectorModel.workspaceId, input.workspaceId))
      .limit(1)
    return row ?? null
  },
}
