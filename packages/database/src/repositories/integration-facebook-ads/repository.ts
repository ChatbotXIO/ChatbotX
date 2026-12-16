import type { DatabaseClient } from "../../client"
import { and, db, eq } from "../../client"
import { integrationFacebookAdsModel, integrationModel } from "../../schema"

type IntegrationFacebookAdsModel =
  typeof integrationFacebookAdsModel.$inferSelect

type WorkspaceIntegrationRef = {
  id: string
  workspaceId: string
}

export const integrationFacebookAdsRepository = {
  async findWorkspaceIntegration(
    input: WorkspaceIntegrationRef,
    tx: DatabaseClient = db,
  ): Promise<IntegrationFacebookAdsModel | null> {
    const row = await tx.query.integrationFacebookAdsModel.findFirst({
      where: {
        id: input.id,
        workspaceId: input.workspaceId,
      },
    })

    return row ?? null
  },

  /**
   * Deletes the workspace's connection and its parent Integration in one
   * transaction and returns the row that was actually deleted (null when there
   * was none), so the caller releases the credentials of exactly that row.
   */
  async deleteForWorkspace(
    workspaceId: string,
    client: DatabaseClient = db,
  ): Promise<IntegrationFacebookAdsModel | null> {
    return await client.transaction(async (tx) => {
      const [row] = await tx
        .delete(integrationFacebookAdsModel)
        .where(eq(integrationFacebookAdsModel.workspaceId, workspaceId))
        .returning()
      if (!row) {
        return null
      }
      await tx
        .delete(integrationModel)
        .where(
          and(
            eq(integrationModel.id, row.integrationId),
            eq(integrationModel.workspaceId, workspaceId),
          ),
        )
      return row
    })
  },
}
