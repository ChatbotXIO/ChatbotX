import { createId } from "@chatbotx.io/utils"
import type { DatabaseClient } from "../../client"
import { and, db, eq } from "../../client"
import { integrationModel, integrationTiktokAdsModel } from "../../schema"

type IntegrationTiktokAdsModel = typeof integrationTiktokAdsModel.$inferSelect

export const integrationTiktokAdsRepository = {
  async findByWorkspaceId(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<IntegrationTiktokAdsModel | null> {
    const row = await tx.query.integrationTiktokAdsModel.findFirst({
      where: { workspaceId },
    })
    return row ?? null
  },

  /** Inserts the parent Integration and the workspace's grant in one transaction. */
  async insertForWorkspace(
    workspaceId: string,
    values: Pick<
      typeof integrationTiktokAdsModel.$inferInsert,
      "auth" | "scopes" | "advertisers"
    >,
    client: DatabaseClient = db,
  ): Promise<void> {
    await client.transaction(async (tx) => {
      const [integration] = await tx
        .insert(integrationModel)
        .values({ id: createId(), workspaceId, integrationType: "tiktokAds" })
        .returning({ id: integrationModel.id })
      await tx.insert(integrationTiktokAdsModel).values({
        id: createId(),
        workspaceId,
        integrationId: integration.id,
        ...values,
      })
    })
  },

  /**
   * Replaces the workspace's grant and returns the authorization it replaced
   * (null when there was none), so the caller can revoke the old token. The
   * old value is read under a row lock in the same transaction as the update.
   */
  async replaceGrantForWorkspace(
    workspaceId: string,
    values: Pick<
      typeof integrationTiktokAdsModel.$inferInsert,
      "auth" | "scopes" | "advertisers"
    >,
    client: DatabaseClient = db,
  ): Promise<{ previousAuth: unknown } | null> {
    return await client.transaction(async (tx) => {
      const [previous] = await tx
        .select({ auth: integrationTiktokAdsModel.auth })
        .from(integrationTiktokAdsModel)
        .where(eq(integrationTiktokAdsModel.workspaceId, workspaceId))
        .for("update")
      if (!previous) {
        return null
      }
      await tx
        .update(integrationTiktokAdsModel)
        .set(values)
        .where(eq(integrationTiktokAdsModel.workspaceId, workspaceId))
      return { previousAuth: previous.auth }
    })
  },

  /**
   * Deletes the workspace's authorization and its parent Integration in one
   * transaction and returns the row that was actually deleted (null when there
   * was none), so the caller revokes the token of exactly that row.
   */
  async deleteForWorkspace(
    workspaceId: string,
    client: DatabaseClient = db,
  ): Promise<IntegrationTiktokAdsModel | null> {
    return await client.transaction(async (tx) => {
      const [row] = await tx
        .delete(integrationTiktokAdsModel)
        .where(eq(integrationTiktokAdsModel.workspaceId, workspaceId))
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
