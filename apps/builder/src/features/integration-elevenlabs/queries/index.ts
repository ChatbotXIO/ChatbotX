import { integrationElevenLabsService } from "@chatbotx.io/business"
import {
  ELEVENLABS_MODEL_IDS,
  isElevenLabsModel,
} from "@chatbotx.io/utils/elevenlabs"
import type { IntegrationElevenLabsResource } from "../schema/resource"

/** Whether ElevenLabs is connected and with which speech model. The API key never leaves the server. */
export const findIntegrationElevenLabs = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationElevenLabsResource> => {
  const row = await integrationElevenLabsService.findByWorkspaceId(workspaceId)
  return {
    connected: Boolean(row),
    model: row && isElevenLabsModel(row.model) ? row.model : null,
    models: row ? [...ELEVENLABS_MODEL_IDS] : [],
  }
}

/** The voices of the connected account (cached 6 hours). */
export const listElevenLabsVoices = async (props: {
  language?: string
  refresh?: boolean
  workspaceId: string
}) => ({
  voices: await integrationElevenLabsService.listVoices(props.workspaceId, {
    language: props.language,
    refresh: props.refresh,
  }),
})
