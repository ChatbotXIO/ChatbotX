import { listVoiceChannels } from "../lib/connect-twilio"
import type { VoiceChannelResource } from "../schema/resource"

/** Returns the public projection only: this feeds a client component, so rows must never carry `auth`. */
export const listIntegrationVoices = async ({
  where,
}: {
  where: { workspaceId: string }
}): Promise<{ data: VoiceChannelResource[] }> => ({
  data: await listVoiceChannels(where.workspaceId),
})
