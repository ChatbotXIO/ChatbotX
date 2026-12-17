import { type ConversationHandlers, SdkException } from "@chatbotx.io/sdk"
import { sendChatAction } from "../apis/bot"
import { withBusinessRoute } from "../lib/business-route"
import type { TelegramAuthValue } from "../schema"

const sendTyping: ConversationHandlers<TelegramAuthValue>["sendTyping"] =
  async (props) => {
    const {
      ctx,
      data: { contact, typing },
    } = props

    const chatId = contact.sourceId
    if (!chatId) {
      throw new SdkException("Missing chat ID in conversation")
    }

    if (!typing) {
      return { shown: false }
    }
    await sendChatAction(
      ctx.auth,
      withBusinessRoute(contact)({
        chat_id: chatId,
        action: "typing",
      }),
    )
    return { shown: true }
  }

export const conversationHandlers = {
  sendTyping,
}
