import { replyByOutboundAutomatedResponse } from "@chatbotx.io/automated-response"
import type { ChatJobCheckOutboundAutomatedResponse } from "@chatbotx.io/worker-config"
import { checkReviewChatJob } from "../utils/review-chat-guard"

export const checkOutboundAutomatedResponse = async (
  data: ChatJobCheckOutboundAutomatedResponse["data"],
): Promise<void> => {
  if (
    checkReviewChatJob({
      action: "checkOutboundAutomatedResponse",
      conversation: data.conversation,
    })
  ) {
    return
  }
  await replyByOutboundAutomatedResponse(data)
}
