import { type ConversationHandlers, SdkException } from "@chatbotx.io/sdk"
import { lineFetch } from "../apis/client"
import type { LineAuthValue } from "../schema"

const LOADING_SECONDS_STEP = 5
const LOADING_SECONDS_MAX = 60

/** LINE accepts multiples of 5 from 5 to 60; round up so typing never ends early. */
const toLineLoadingSeconds = (seconds: number | undefined): number =>
  seconds === undefined
    ? LOADING_SECONDS_STEP
    : Math.min(
        LOADING_SECONDS_MAX,
        Math.max(
          LOADING_SECONDS_STEP,
          Math.ceil(seconds / LOADING_SECONDS_STEP) * LOADING_SECONDS_STEP,
        ),
      )

const sendTyping: ConversationHandlers<LineAuthValue>["sendTyping"] = async ({
  ctx,
  data: { contact, typing, seconds },
}) => {
  if (!contact.sourceId) {
    throw new SdkException("Missing chat ID in conversation")
  }
  if (!typing) {
    return { shown: false }
  }
  await lineFetch<unknown>(ctx.auth, {
    method: "POST",
    path: "/v2/bot/chat/loading/start",
    body: {
      chatId: contact.sourceId,
      loadingSeconds: toLineLoadingSeconds(seconds),
    },
  })
  return { shown: true }
}

export const conversationHandlers = { sendTyping }
