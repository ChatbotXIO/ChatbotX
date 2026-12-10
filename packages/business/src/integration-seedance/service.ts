import { db, eq } from "@chatbotx.io/database/client"
import {
  integrationModel,
  integrationSeedanceModel,
} from "@chatbotx.io/database/schema"
import {
  AI_VIDEO_RESOLUTIONS,
  aiVideoResolutionRefusalOf,
  isSeedanceModel,
} from "@chatbotx.io/utils/video-models"
import { BaseService } from "../base.service"
import { notFoundException, validationException } from "../errors"

/**
 * A workspace's Seedance account. It is connected through the Connection
 * engine (`seedanceConnectionProvider` and its store binding), which creates
 * the rows; this service reads and disconnects it.
 */
class IntegrationSeedanceService extends BaseService {
  findByWorkspaceId(workspaceId: string) {
    return db.query.integrationSeedanceModel.findFirst({
      where: { workspaceId },
    })
  }

  /**
   * Saves the seller's defaults for new AI videos. The resolution must be one
   * the model makes, and it is checked against the model that will be saved
   * (a model change with a resolution it lacks is refused, not silently
   * rewritten). A create-media request may still override the resolution.
   */
  async updateSettings(input: {
    model?: string
    resolution?: string
    watermark?: boolean
    workspaceId: string
  }) {
    // Read, validate and write under a row lock: a concurrent partial update
    // waits and then merges onto the saved values instead of overwriting them.
    const row = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(integrationSeedanceModel)
        .where(eq(integrationSeedanceModel.workspaceId, input.workspaceId))
        .for("update")
      if (!existing) {
        throw notFoundException("Seedance is not connected to this workspace")
      }
      const model = input.model ?? existing.model
      const resolution = input.resolution ?? existing.resolution
      if (!isSeedanceModel(model)) {
        throw validationException(
          "model",
          `The video model ${model} is unknown.`,
        )
      }
      if (!AI_VIDEO_RESOLUTIONS.some((value) => value === resolution)) {
        throw validationException(
          "resolution",
          `${resolution} is not a resolution.`,
        )
      }
      const refusal = aiVideoResolutionRefusalOf(model, resolution)
      if (refusal) {
        throw validationException("resolution", refusal)
      }
      const [updated] = await tx
        .update(integrationSeedanceModel)
        .set({
          model,
          resolution,
          watermark: input.watermark ?? existing.watermark,
        })
        .where(eq(integrationSeedanceModel.id, existing.id))
        .returning()
      return updated
    })
    await this.audit("update", "changed the Seedance video settings")
    return row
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
