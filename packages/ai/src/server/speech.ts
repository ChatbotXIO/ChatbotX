import { createElevenLabs } from "@ai-sdk/elevenlabs"
import { integrationElevenLabsService } from "@chatbotx.io/business/integration-elevenlabs/service"
import { aiAgentProviders } from "@chatbotx.io/database/partials"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import {
  ELEVENLABS_DEFAULT_MODEL,
  isElevenLabsModel,
} from "@chatbotx.io/utils/elevenlabs"
import type { SpeechModel } from "ai"
import { getCachedAIIntegration } from "./cache"
import { getAIModel } from "./factory"

/** A speech model object (not a gateway model id string). */
export type SpeechModelInstance = Exclude<SpeechModel, string>

/** Builds the model that reads text for one workspace, or `null` when it has no usable account. */
type SpeechProvider = (props: {
  /**
   * The model the job fixed when it was made (the "AI in use" voice choice).
   * ElevenLabs falls back to its default model when this is not a known one.
   */
  model: string
  workspaceId: string
}) => Promise<SpeechModelInstance | null>

/** The providers that can read a voice-over, by the `integrationId` of the voice choice. */
export const speechProviders: Partial<Record<string, SpeechProvider>> = {
  elevenlabs: async ({ model, workspaceId }) => {
    const row =
      await integrationElevenLabsService.findByWorkspaceId(workspaceId)
    const auth = secretTextAuthSchema.safeParse(row?.auth)
    return row && auth.success
      ? createElevenLabs({ apiKey: auth.data.secretText }).speech(
          isElevenLabsModel(model) ? model : ELEVENLABS_DEFAULT_MODEL,
        )
      : null
  },
  openai: async ({ model, workspaceId }) => {
    const config = await getCachedAIIntegration({
      provider: aiAgentProviders.enum.openai,
      workspaceId,
    })
    if (!config) {
      return null
    }
    const instance = getAIModel(config, aiAgentProviders.enum.openai)
    return "speech" in instance ? instance.speech(model) : null
  },
}
