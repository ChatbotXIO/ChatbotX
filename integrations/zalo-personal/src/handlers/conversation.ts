import type { ConversationHandlers } from "@chatbotx.io/sdk"
import { DestType, ThreadType } from "zca-js"
import { logger } from "../lib/logger"
import { withZaloApi } from "../lib/with-api"
import type { ZaloPersonalAuthValue } from "../schema"

/**
 * Shows "typing…" to the contact. Zalo clears it by itself after a few
 * seconds, so `typing: false` has nothing to call. A failure is only logged:
 * a missing typing dot must never stop the reply that follows it.
 */
const sendTyping: ConversationHandlers<ZaloPersonalAuthValue>["sendTyping"] =
  async ({ ctx, data: { contact, typing } }) => {
    if (!(typing && contact.sourceId)) {
      return { shown: false }
    }
    try {
      await withZaloApi(ctx, (api) =>
        api.sendTypingEvent(contact.sourceId, ThreadType.User, DestType.User),
      )
      return { shown: true }
    } catch (error) {
      logger.warn({ err: error }, "Zalo personal typing indicator failed")
      return { shown: false }
    }
  }

export const conversationHandlers: Partial<
  ConversationHandlers<ZaloPersonalAuthValue>
> = { sendTyping }
