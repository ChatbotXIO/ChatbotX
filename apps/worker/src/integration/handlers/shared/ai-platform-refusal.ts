import { findApiCallError } from "@chatbotx.io/ai"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { logProviderError } from "@chatbotx.io/business/error-log"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { logger } from "../../../lib/logger"
import {
  type AIStepProvider,
  aiErrorLogProvider,
  aiProviderRefusalMessage,
} from "./ai-error-log-provider"

type RefusalContext = {
  conversation: Pick<ConversationModel, "id" | "workspaceId" | "contactId">
  contactInbox: Pick<ContactInboxModel, "sourceId">
  agentId?: string
}

// The SDK may report the same failure through onError and the stream reader.
// Never pass its messages, request, response, or causes to a log transport.
export const aiPlatformStreamOnError = (
  context: RefusalContext & { provider: AIStepProvider; modelId: string },
) => {
  let logged = false
  return async ({ error }: { error: unknown }) => {
    if (logged) {
      return
    }
    logged = true
    const { conversation, contactInbox, provider, modelId, agentId } = context
    const { workspaceId, contactId } = conversation
    if (isAiPlatformError(error)) {
      await logProviderError({
        provider: "ai-platform",
        workspaceId,
        contactId,
        sourceId: contactInbox.sourceId,
        error,
      })
      return
    }
    const statusCode = findApiCallError(error)?.statusCode
    const refusal = aiProviderRefusalMessage(error)
    if (refusal) {
      await logProviderError({
        provider: aiErrorLogProvider(provider),
        workspaceId,
        contactId,
        sourceId: contactInbox.sourceId,
        httpCode: statusCode?.toString(),
        error: refusal,
      })
      return
    }
    logger.error(
      {
        workspaceId,
        conversationId: conversation.id,
        agentId,
        provider,
        modelId,
        statusCode,
      },
      "[ai-agent] stream error",
    )
  }
}
