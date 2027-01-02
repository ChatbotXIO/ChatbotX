import { conversationIntelligenceService } from "@chatbotx.io/business"
import {
  type AIJobAcceptIntelligence,
  enqueueConversationIntelligence,
} from "@chatbotx.io/worker-config"

/** Errors propagate: BullMQ retries the acceptance with backoff. */
export async function handleAcceptIntelligence(
  data: AIJobAcceptIntelligence["data"],
) {
  const job = await conversationIntelligenceService.acceptStored(data)
  if (job) {
    await enqueueConversationIntelligence(job)
  }
}
