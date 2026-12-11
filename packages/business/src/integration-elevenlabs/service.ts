import { db, eq } from "@chatbotx.io/database/client"
import {
  integrationElevenLabsModel,
  integrationModel,
} from "@chatbotx.io/database/schema"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import {
  ELEVENLABS_MODEL_IDS,
  isElevenLabsModel,
} from "@chatbotx.io/utils/elevenlabs"
import { BaseService } from "../base.service"
import { notFoundException, validationException } from "../errors"
import { invalidateElevenLabsVoices, loadElevenLabsVoices } from "./voices"

/**
 * A workspace's ElevenLabs account. It is connected through the Connection
 * engine (`elevenlabsConnectionProvider` and its store binding), which creates
 * the rows; this service reads, configures and disconnects it.
 */
class IntegrationElevenLabsService extends BaseService {
  findByWorkspaceId(workspaceId: string) {
    return db.query.integrationElevenLabsModel.findFirst({
      where: { workspaceId },
    })
  }

  /**
   * Saves the speech model new voice-overs use. Only the models that read
   * Vietnamese are allowed. Read, validate and write under a row lock.
   */
  async updateSettings(input: { model: string; workspaceId: string }) {
    if (!isElevenLabsModel(input.model)) {
      throw validationException(
        "model",
        `Use one of: ${ELEVENLABS_MODEL_IDS.join(", ")}.`,
      )
    }
    const { model } = input
    const row = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(integrationElevenLabsModel)
        .where(eq(integrationElevenLabsModel.workspaceId, input.workspaceId))
        .for("update")
      if (!existing) {
        throw notFoundException("ElevenLabs is not connected to this workspace")
      }
      const [updated] = await tx
        .update(integrationElevenLabsModel)
        .set({ model })
        .where(eq(integrationElevenLabsModel.id, existing.id))
        .returning()
      return updated
    })
    await this.audit("update", "changed the ElevenLabs voice model")
    return row
  }

  /** The voices of the seller's account (cached 6 hours; `refresh` asks again). 404 when not connected. */
  async listVoices(
    workspaceId: string,
    options: { language?: string | null; refresh?: boolean } = {},
  ) {
    const row = await this.findByWorkspaceId(workspaceId)
    if (!row) {
      throw notFoundException("ElevenLabs is not connected to this workspace")
    }
    return await loadElevenLabsVoices({
      apiKey: secretTextAuthSchema.parse(row.auth).secretText,
      language: options.language,
      refresh: options.refresh,
      workspaceId,
    })
  }

  /** Whether the voice is one of the account's (from the cached list, so no call to ElevenLabs once it is warm). */
  async hasVoice(workspaceId: string, voiceId: string) {
    const voices = await this.listVoices(workspaceId)
    return voices.some((voice) => voice.voiceId === voiceId)
  }

  async disconnect(workspaceId: string) {
    const existing = await this.findByWorkspaceId(workspaceId)
    if (!existing) {
      return
    }
    await db
      .delete(integrationModel)
      .where(eq(integrationModel.id, existing.integrationId))
    await invalidateElevenLabsVoices({
      apiKey: secretTextAuthSchema.parse(existing.auth).secretText,
      workspaceId,
    })
    await this.audit("disconnect", "disconnected the ElevenLabs integration")
  }
}

export const integrationElevenLabsService = new IntegrationElevenLabsService()
