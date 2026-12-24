import { rescue, TelegramAPIException } from "../exception"
import {
  formatTelegramText,
  type TelegramFormattedText,
} from "../lib/format-text"
import { createTelegramClient } from "../lib/http-client"
import { logger } from "../lib/logger"
import type {
  TelegramApiResponse,
  TelegramAuthValue,
  TelegramBotInfo,
  TelegramGetFileResponse,
  TelegramSendAudioRequest,
  TelegramSendChatActionRequest,
  TelegramSendDocumentRequest,
  TelegramSendMediaGroupRequest,
  TelegramSendMessageRequest,
  TelegramSendPhotoRequest,
  TelegramSendVideoNoteRequest,
  TelegramSendVideoRequest,
  TelegramSendVoiceRequest,
  TelegramWebhookInfo,
} from "../schema"

const ENTITY_PARSE_ERROR_PATTERN = /can't parse entities/i

const isEntityParseError = (error: unknown): boolean =>
  error instanceof TelegramAPIException &&
  ENTITY_PARSE_ERROR_PATTERN.test(error.message)

/**
 * Sends `rawText` with its WhatsApp-style formatting turned into Telegram
 * HTML. Should Telegram still refuse the HTML, the message goes out once more
 * as the original text with no parse mode, so the contact always receives it.
 */
const sendWithFormatting = async (
  rawText: string | undefined,
  send: (formatted: TelegramFormattedText | undefined) => Promise<number>,
): Promise<number> => {
  const formatted = rawText ? formatTelegramText(rawText) : undefined
  if (!formatted?.parseMode) {
    return send(formatted)
  }
  try {
    return await send(formatted)
  } catch (error) {
    if (!isEntityParseError(error)) {
      throw error
    }
    logger.warn(
      { err: error },
      "Telegram refused formatted text, resending it unformatted",
    )
    return send({ text: rawText as string })
  }
}

/** Posts one send request and returns the id of the message it created. */
const postSend = (
  auth: TelegramAuthValue,
  endpoint: string,
  payload: object,
): Promise<number> =>
  rescue(endpoint, async () => {
    const client = createTelegramClient(auth.secretText)
    const response = await client.post<
      TelegramApiResponse<{ message_id: number }>
    >(endpoint, { json: payload })
    return response.result.message_id
  })

/** Sends media whose optional caption carries the author's formatting. */
const sendCaptioned = (
  auth: TelegramAuthValue,
  endpoint: string,
  payload: { caption?: string },
): Promise<number> =>
  sendWithFormatting(payload.caption, (formatted) =>
    postSend(auth, endpoint, {
      ...payload,
      caption: formatted?.text ?? payload.caption,
      parse_mode: formatted?.parseMode,
    }),
  )

export const sendTelegramMessage = (
  auth: TelegramAuthValue,
  payload: TelegramSendMessageRequest,
): Promise<number> =>
  sendWithFormatting(payload.text, (formatted) =>
    postSend(auth, "sendMessage", {
      ...payload,
      text: formatted?.text ?? payload.text,
      parse_mode: formatted?.parseMode,
    }),
  )

export const sendTelegramPhoto = (
  auth: TelegramAuthValue,
  payload: TelegramSendPhotoRequest,
): Promise<number> => sendCaptioned(auth, "sendPhoto", payload)

export const sendTelegramMediaGroup = (
  auth: TelegramAuthValue,
  payload: TelegramSendMediaGroupRequest,
): Promise<number[]> =>
  rescue("sendMediaGroup", async () => {
    const client = createTelegramClient(auth.secretText)
    const response = await client.post<
      TelegramApiResponse<Array<{ message_id: number }>>
    >("sendMediaGroup", { json: payload })
    return response.result.map((message) => message.message_id)
  })

export const sendTelegramDocument = (
  auth: TelegramAuthValue,
  payload: TelegramSendDocumentRequest,
): Promise<number> => sendCaptioned(auth, "sendDocument", payload)

export const sendTelegramAudio = (
  auth: TelegramAuthValue,
  payload: TelegramSendAudioRequest,
): Promise<number> => sendCaptioned(auth, "sendAudio", payload)

export const sendTelegramVideo = (
  auth: TelegramAuthValue,
  payload: TelegramSendVideoRequest,
): Promise<number> => sendCaptioned(auth, "sendVideo", payload)

export const sendTelegramVoice = (
  auth: TelegramAuthValue,
  payload: TelegramSendVoiceRequest,
): Promise<number> => sendCaptioned(auth, "sendVoice", payload)

export const sendTelegramVideoNote = (
  auth: TelegramAuthValue,
  payload: TelegramSendVideoNoteRequest,
): Promise<number> => postSend(auth, "sendVideoNote", payload)

export const sendChatAction = (
  auth: TelegramAuthValue,
  payload: TelegramSendChatActionRequest,
): Promise<void> =>
  rescue("sendChatAction", async () => {
    const client = createTelegramClient(auth.secretText)
    await client.post<TelegramApiResponse<unknown>>("sendChatAction", {
      json: payload,
    })
  })

export const answerCallbackQuery = (
  auth: TelegramAuthValue,
  callbackQueryId: string,
): Promise<void> =>
  rescue("answerCallbackQuery", async () => {
    const client = createTelegramClient(auth.secretText)
    await client.post<TelegramApiResponse<unknown>>("answerCallbackQuery", {
      json: { callback_query_id: callbackQueryId },
    })
  })

export const getMe = (auth: TelegramAuthValue): Promise<TelegramBotInfo> =>
  rescue("getMe", async () => {
    const client = createTelegramClient(auth.secretText)
    const response =
      await client.get<TelegramApiResponse<TelegramBotInfo>>("getMe")
    return response.result
  })

/**
 * The bot's webhook status: URL, pending updates and the last delivery error.
 * Docs: https://core.telegram.org/bots/api#getwebhookinfo
 */
export const getWebhookInfo = (
  auth: TelegramAuthValue,
): Promise<TelegramWebhookInfo> =>
  rescue("getWebhookInfo", async () => {
    const client = createTelegramClient(auth.secretText)
    const response =
      await client.get<TelegramApiResponse<TelegramWebhookInfo>>(
        "getWebhookInfo",
      )
    return response.result
  })

export const deleteWebhook = (botToken: string): Promise<void> =>
  rescue("deleteWebhook", async () => {
    const client = createTelegramClient(botToken)
    await client.post<TelegramApiResponse<boolean>>("deleteWebhook", {
      json: { drop_pending_updates: false },
    })
    logger.debug("Deleted Telegram webhook")
  })

/**
 * Update types the bot subscribes to. `chat_member` is NOT delivered unless
 * listed explicitly; `my_chat_member` tells us which groups/channels the bot
 * administers (the leaderboard's group picker); `business_message` carries the
 * private chats of a business account the bot is connected to (Telegram
 * Business). Bots connected before an entry was added keep their old
 * subscription until the webhook is re-registered
 * (`pnpm --filter worker backfill:telegram-webhooks`).
 */
export const TELEGRAM_ALLOWED_UPDATES = [
  "message",
  "callback_query",
  "my_chat_member",
  "chat_member",
  "business_message",
] as const

export const setWebhook = (
  botToken: string,
  webhookUrl: string,
  secretToken?: string,
): Promise<void> =>
  rescue("setWebhook", async () => {
    const client = createTelegramClient(botToken)
    await client.post<TelegramApiResponse<boolean>>("setWebhook", {
      json: {
        url: webhookUrl,
        allowed_updates: TELEGRAM_ALLOWED_UPDATES,
        ...(secretToken ? { secret_token: secretToken } : {}),
      },
    })
  })

export const connect = ({
  botToken,
}: {
  botToken: string
}): Promise<TelegramBotInfo> =>
  rescue("getMe", async () => {
    const client = createTelegramClient(botToken)
    const response =
      await client.get<TelegramApiResponse<TelegramBotInfo>>("getMe")

    if (!response.ok) {
      throw new TelegramAPIException("Invalid bot token")
    }

    return response.result
  })

export const registerWebhook = ({
  botToken,
  webhookUrl,
  secretToken,
}: {
  botToken: string
  webhookUrl: string
  /** Echoed by Telegram in `X-Telegram-Bot-Api-Secret-Token`. */
  secretToken?: string
}): Promise<void> =>
  rescue("setWebhook", async () => {
    const client = createTelegramClient(botToken)
    await client.post<TelegramApiResponse<boolean>>("setWebhook", {
      json: {
        url: webhookUrl,
        allowed_updates: TELEGRAM_ALLOWED_UPDATES,
        ...(secretToken ? { secret_token: secretToken } : {}),
      },
    })
    logger.debug(`Registered Telegram webhook: ${webhookUrl}`)
  })

/** A user's membership status in a group/channel (`getChatMember`). */
export const getTelegramChatMemberStatus = (
  auth: TelegramAuthValue,
  props: { chatId: string; userId: string },
): Promise<{ status: string; isMember?: boolean }> =>
  rescue("getChatMember", async () => {
    const client = createTelegramClient(auth.secretText)
    const response = await client.get<
      TelegramApiResponse<{ status: string; is_member?: boolean }>
    >("getChatMember", {
      searchParams: { chat_id: props.chatId, user_id: props.userId },
    })
    return {
      status: response.result.status,
      isMember: response.result.is_member,
    }
  })

export const getTelegramFileUrl = async (
  auth: TelegramAuthValue,
  fileId: string,
): Promise<string | undefined> => {
  try {
    return await rescue("getFile", async () => {
      const client = createTelegramClient(auth.secretText)
      const response = await client.get<
        TelegramApiResponse<TelegramGetFileResponse>
      >("getFile", { searchParams: { file_id: fileId } })
      const filePath = response.result.file_path
      if (!filePath) {
        return
      }
      return `https://api.telegram.org/file/bot${auth.secretText}/${filePath}`
    })
  } catch (error) {
    // getFile only serves files up to 20 MB: a larger one can never be
    // downloaded, so it is skipped like a missing file.
    if (
      error instanceof TelegramAPIException &&
      (error.httpStatusCode === 404 ||
        error.message.includes("file is too big"))
    ) {
      return
    }
    throw error
  }
}
