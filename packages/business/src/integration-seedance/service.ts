import { db, eq } from "@chatbotx.io/database/client"
import { integrationModel } from "@chatbotx.io/database/schema"
import { BaseService } from "../base.service"

/**
 * A workspace's Seedance account. It is connected through the Connection
 * engine (`seedanceConnectionProvider` and its store binding), which creates
 * the rows; this service reads and disconnects it. The video model, resolution
 * and watermark are the Posts "AI in use" choice, not stored here.
 */
class IntegrationSeedanceService extends BaseService {
  findByWorkspaceId(workspaceId: string) {
    return db.query.integrationSeedanceModel.findFirst({
      where: { workspaceId },
    })
  }

  async disconnect(workspaceId: string) {
    const existing = await this.findByWorkspaceId(workspaceId)
    if (!existing) {
      return
    }
    await db
      .delete(integrationModel)
      .where(eq(integrationModel.id, existing.integrationId))
    await this.audit("disconnect", "disconnected the Seedance integration")
  }
}

export const integrationSeedanceService = new IntegrationSeedanceService()
