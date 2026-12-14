import {
  ChatJobAction,
  type ChatJobSendWhatsappTemplateToConversation,
  chatQueue,
} from "@chatbotx.io/worker-config"

/**
 * Queues one approved WhatsApp template into one conversation. The worker
 * checks the template is approved and belongs to the inbox's number, and the
 * send bypasses the 24-hour window. Used by `messages.sendWhatsappTemplate`
 * and by automations such as the order confirmation (no member).
 */
export const enqueueWhatsappTemplateToConversation = async (
  data: ChatJobSendWhatsappTemplateToConversation["data"],
): Promise<void> => {
  await chatQueue.add(ChatJobAction.sendWhatsappTemplateToConversation, {
    type: ChatJobAction.sendWhatsappTemplateToConversation,
    data,
  })
}
