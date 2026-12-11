import { integrationSeedanceService } from "@chatbotx.io/business"
import {
  AI_VIDEO_RESOLUTIONS,
  isSeedanceModel,
  SEEDANCE_MODEL_CAPABILITIES,
} from "@chatbotx.io/utils/video-models"
import type { IntegrationSeedanceResource } from "../schema/resource"

/** Whether Seedance is connected, with which model and the saved video defaults. The API key never leaves the server. */
export const findIntegrationSeedance = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationSeedanceResource> => {
  const row = await integrationSeedanceService.findByWorkspaceId(workspaceId)
  if (!row) {
    return {
      connected: false,
      model: null,
      resolution: null,
      resolutions: [],
      watermark: null,
    }
  }
  return {
    connected: true,
    model: row.model,
    resolution:
      AI_VIDEO_RESOLUTIONS.find((value) => value === row.resolution) ?? null,
    resolutions: isSeedanceModel(row.model)
      ? [...SEEDANCE_MODEL_CAPABILITIES[row.model].resolutions]
      : [],
    watermark: row.watermark,
  }
}
