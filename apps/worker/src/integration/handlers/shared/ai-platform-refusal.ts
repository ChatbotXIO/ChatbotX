import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { logProviderError } from "@chatbotx.io/business/error-log"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { logger } from "../../../lib/logger"

type RefusalContext = {
  conversation: Pick<ConversationModel, "id" | "workspaceId" | "contactId">
  contactInbox: Pick<ContactInboxModel, "sourceId">
  agentId?: string
}

/**
 * Records why AI Platform could not answer an AI Agent reply (no credits,
 * turned off, ...) to the Error Log; the caller goes on to the next model of
 * the agent's chain. Never throws.
 */
export const logAiPlatformRefusal = async (
  context: RefusalContext,
  error: unknown,
): Promise<void> => {
  logger.warn(
    {
      err: error,
      workspaceId: context.conversation.workspaceId,
      conversationId: context.conversation.id,
      agentId: context.agentId,
    },
    "[ai-agent] AI Platform could not answer, trying the next model",
  )
  await logProviderError({
    provider: "ai-platform",
    workspaceId: context.conversation.workspaceId,
    contactId: context.conversation.contactId,
    sourceId: context.contactInbox.sourceId,
    error,
  })
}

/**
 * A `streamText` `onError` that writes an AI Platform refusal to the Error
 * Log once per stream (the text stream itself drops `error` parts, so the
 * reply comes out empty and the chain moves on). Other errors are logged.
 */
export const aiPlatformStreamOnError = (
  context: RefusalContext & { provider: string; modelId: string },
) => {
  let logged = false
  return async ({ error }: { error: unknown }) => {
    if (!isAiPlatformError(error)) {
      logger.error(
        {
          err: error,
          provider: context.provider,
          modelId: context.modelId,
          conversationId: context.conversation.id,
        },
        "[ai-agent] stream error",
      )
      return
    }
    if (logged) {
      return
    }
    logged = true
    await logAiPlatformRefusal(context, error)
  }
}
