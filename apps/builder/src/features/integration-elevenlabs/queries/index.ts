import { integrationElevenLabsService } from "@chatbotx.io/business"
import type { IntegrationElevenLabsResource } from "../schema/resource"

/** Whether ElevenLabs is connected. The API key never leaves the server. */
export const findIntegrationElevenLabs = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationElevenLabsResource> => {
  const row = await integrationElevenLabsService.findByWorkspaceId(workspaceId)
  return { connected: Boolean(row) }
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
