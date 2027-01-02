import { conversationIntelligenceService } from "@chatbotx.io/business"
import { logger } from "../logger"
import type { ContactVariableContext } from "../schema"

type InsightValues = Awaited<
  ReturnType<typeof conversationIntelligenceService.variableValues>
>

// One lookup per render: a message using several `conversation_*` fields reads
// the analysis once. Keyed by the render's context object, so a later render
// (a new context) always sees the newest analysis.
const loaded = new WeakMap<object, Promise<InsightValues>>()

/**
 * The latest AI insights analysis for the `conversation_*` system fields: of
 * the running conversation when known, else of the contact's newest analyzed
 * conversation. Null when there is none; a lookup failure renders blank
 * rather than aborting the whole message.
 */
export function getConversationInsights(
  context: ContactVariableContext,
): Promise<InsightValues> {
  const cached = loaded.get(context)
  if (cached) {
    return cached
  }
  const { contact, conversation } = context
  const promise = conversationIntelligenceService
    .variableValues({
      workspaceId: contact.workspaceId,
      contactId: contact.id,
      conversationId: conversation?.id,
    })
    .catch((err: unknown) => {
      logger.error(
        { err, contactId: contact.id },
        "Failed to load the conversation insights for variables",
      )
      return null
    })
  loaded.set(context, promise)
  return promise
}
