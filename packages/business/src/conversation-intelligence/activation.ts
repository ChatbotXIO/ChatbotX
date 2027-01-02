import { conversationIntelligenceRepository as repository } from "@chatbotx.io/database/repositories"
import { withCache } from "@chatbotx.io/redis"

/** Whether intelligence is on, and when it was last turned on (kept after a disable). */
export type IntelligenceActivation = {
  enabled: boolean
  enabledAt: Date | null
}

// The send and receive paths read this per message, so it is cached. A stale
// "off" loses the messages sent meanwhile, so it expires sooner than "on"; a
// settings write also drops it at once.
const ACTIVATION_ON_TTL_SECONDS = 60
const ACTIVATION_OFF_TTL_SECONDS = 15
export const activationCacheTag = (workspaceId: string) =>
  `conversation-intelligence-activation:${workspaceId}`

export function intelligenceActivation(
  workspaceId: string,
): Promise<IntelligenceActivation> {
  return withCache(
    activationCacheTag(workspaceId),
    async (): Promise<IntelligenceActivation> => {
      const row = await repository.activation(workspaceId)
      return {
        enabled: !!(row?.enabled && row.enabledAt),
        enabledAt: row?.enabledAt ?? null,
      }
    },
    {
      ttl: ACTIVATION_ON_TTL_SECONDS,
      ttlFor: (value) =>
        value.enabled ? ACTIVATION_ON_TTL_SECONDS : ACTIVATION_OFF_TTL_SECONDS,
      tags: [activationCacheTag(workspaceId)],
    },
  )
}
