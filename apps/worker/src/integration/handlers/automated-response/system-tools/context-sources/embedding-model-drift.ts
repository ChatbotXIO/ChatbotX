import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { aiConversationSourceStatuses } from "@chatbotx.io/database/partials"

/**
 * A processed source whose chunks were embedded with another model than the
 * one the workspace embeds with now: its vectors cannot be compared with a
 * query's, so search skips it. The caller puts it back to `pending`, which
 * re-processes it (all chunks replaced and embedded with the current model).
 * A source embedded before the key existed (NULL) is kept as it is.
 */
export async function hasEmbeddingModelDrift(source: {
  status: string
  embeddingModelKey: string | null
  workspaceId: string
}): Promise<boolean> {
  if (
    source.status !== aiConversationSourceStatuses.enum.success ||
    source.embeddingModelKey === null
  ) {
    return false
  }
  const availability =
    await aiPlatformWorkspaceService.getEmbeddingAvailability(
      source.workspaceId,
    )
  return (
    availability.kind !== "none" &&
    availability.modelKey !== source.embeddingModelKey
  )
}
