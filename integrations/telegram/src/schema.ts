import type { BaseConfig, SecretTextAuthValue } from "@chatbotx.io/sdk"
import { z } from "zod"

export type TelegramConfig = BaseConfig & {
  webhookSecretToken?: string
  botId?: string
  stateParams?: {
    workspaceId: string
  }
}

export type TelegramAuthValue = SecretTextAuthValue

export type TelegramActions = {
  connect: (props: { botToken: string }) => Promise<{
    id: string
    username: string
  }>
  registerWebhook: (props: {
    botToken: string
    webhookUrl: string
    secretToken?: string
  }) => Promise<void>
}

// ─── Telegram entity schemas ─────────────────────────────────────────────────

export const telegramUserSchema = z.object({
  id: z.number(),
  is_bot: z.boolean(),
  first_name: z.string(),
  last_name: z.string().optional(),
  username: z.string().optional(),
  language_code: z.string().optional(),
})
export type TelegramUser = z.infer<typeof telegramUserSchema>

export const telegramChatSchema = z.object({
  id: z.number(),
  type: z.enum(["private", "group", "supergroup", "channel"]).or(z.string()),
  title: z.string().optional(),
  username: z.string().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
})
export type TelegramChat = z.infer<typeof telegramChatSchema>

export const telegramPhotoSizeSchema = z.object({
  file_id: z.string(),
  file_unique_id: z.string(),
  width: z.number(),
  height: z.number(),
  file_size: z.number().optional(),
})
export type TelegramPhotoSize = z.infer<typeof telegramPhotoSizeSchema>

export const telegramFileSchema = z.object({
  file_id: z.string(),
  file_unique_id: z.string(),
  file_size: z.number().optional(),
  file_name: z.string().optional(),
  mime_type: z.string().optional(),
})
export type TelegramFile = z.infer<typeof telegramFileSchema>

// A static sticker is a .webp, `is_video` a .webm and `is_animated` a Lottie
// .tgs that no browser renders — only its `thumbnail` can be shown for that one.
export const telegramStickerSchema = z.object({
  file_id: z.string(),
  file_unique_id: z.string(),
  width: z.number(),
  height: z.number(),
  is_animated: z.boolean().optional(),
  is_video: z.boolean().optional(),
  thumbnail: telegramPhotoSizeSchema.optional(),
})
export type TelegramSticker = z.infer<typeof telegramStickerSchema>

// Kinds the inbox cannot render: only their presence is read, so the payload is kept opaque.
const opaquePayloadSchema = z.record(z.string(), z.unknown()).optional()

export const telegramMessageSchema = z.object({
  message_id: z.number(),
  from: telegramUserSchema.optional(),
  chat: telegramChatSchema,
  date: z.number(),
  text: z.string().optional(),
  caption: z.string().optional(),
  photo: z.array(telegramPhotoSizeSchema).optional(),
  document: telegramFileSchema.optional(),
  audio: telegramFileSchema.optional(),
  video: telegramFileSchema.optional(),
  voice: telegramFileSchema.optional(),
  /** A GIF (sent as mp4). Telegram also fills `document` for the same file. */
  animation: telegramFileSchema.optional(),
  sticker: telegramStickerSchema.optional(),
  venue: opaquePayloadSchema,
  location: opaquePayloadSchema,
  contact: opaquePayloadSchema,
  poll: opaquePayloadSchema,
  dice: opaquePayloadSchema,
  video_note: opaquePayloadSchema,
  /**
   * Set on a message in a business account's private chat (Telegram
   * Business): the connection the bot must pass to reply in that chat.
   */
  business_connection_id: z.string().optional(),
  /** The bot that sent this business message on the account's behalf. */
  sender_business_bot: telegramUserSchema.optional(),
})
export type TelegramMessage = z.infer<typeof telegramMessageSchema>

export const telegramCallbackQuerySchema = z.object({
  id: z.string(),
  from: telegramUserSchema,
  message: telegramMessageSchema.optional(),
  data: z.string().optional(),
})
export type TelegramCallbackQuery = z.infer<typeof telegramCallbackQuerySchema>

// `ChatMember` is a union keyed by `status` (creator, administrator, member,
// restricted, left, kicked); only the fields every variant shares are read.
export const telegramChatMemberSchema = z.object({
  user: telegramUserSchema,
  status: z.string(),
  // Restricted members only: whether they are still in the chat.
  is_member: z.boolean().optional(),
})
export type TelegramChatMember = z.infer<typeof telegramChatMemberSchema>

export const telegramChatMemberUpdatedSchema = z.object({
  chat: telegramChatSchema,
  from: telegramUserSchema,
  date: z.number(),
  old_chat_member: telegramChatMemberSchema,
  new_chat_member: telegramChatMemberSchema,
})
export type TelegramChatMemberUpdated = z.infer<
  typeof telegramChatMemberUpdatedSchema
>

export const telegramUpdateSchema = z.object({
  update_id: z.number(),
  message: telegramMessageSchema.optional(),
  callback_query: telegramCallbackQuerySchema.optional(),
  // The bot's own membership changed (added/promoted/removed in a group or channel).
  my_chat_member: telegramChatMemberUpdatedSchema.optional(),
  // Another member's status changed; only sent when listed in `allowed_updates`.
  chat_member: telegramChatMemberUpdatedSchema.optional(),
  // A message in a private chat of a business account the bot is connected
  // to, written by the customer or by the account owner.
  business_message: telegramMessageSchema.optional(),
})
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>

// ─── Outgoing message types ───────────────────────────────────────────────────

export type TelegramInlineKeyboardButton = {
  text: string
  callback_data?: string
  url?: string
  /** Bot API 7.11 `CopyTextButton`: a tap copies `text` (1–256 characters). */
  copy_text?: { text: string }
}

export type TelegramInlineKeyboardMarkup = {
  inline_keyboard: TelegramInlineKeyboardButton[][]
}

/**
 * Where a send goes. `business_connection_id` sends on behalf of the business
 * account the bot is connected to (Telegram Business), into that account's
 * private chat with `chat_id`; without it the bot sends as itself.
 */
export type TelegramChatTarget = {
  chat_id: number | string
  business_connection_id?: string
}

// No `parse_mode` on these requests: `text` / `caption` hold the author's raw
// text, and the senders in `apis/bot.ts` turn its WhatsApp-style formatting
// into escaped Telegram HTML (see `lib/format-text.ts`).
export type TelegramSendMessageRequest = TelegramChatTarget & {
  text: string
  reply_markup?: TelegramInlineKeyboardMarkup
}

export type TelegramSendPhotoRequest = TelegramChatTarget & {
  photo: string
  caption?: string
  reply_markup?: TelegramInlineKeyboardMarkup
}

export type TelegramSendMediaGroupRequest = TelegramChatTarget & {
  media: Array<{ type: "photo"; media: string }>
}

export type TelegramSendDocumentRequest = TelegramChatTarget & {
  document: string
  caption?: string
  reply_markup?: TelegramInlineKeyboardMarkup
}

export type TelegramSendAudioRequest = TelegramChatTarget & {
  audio: string
  caption?: string
  reply_markup?: TelegramInlineKeyboardMarkup
}

export type TelegramSendVideoRequest = TelegramChatTarget & {
  video: string
  caption?: string
  reply_markup?: TelegramInlineKeyboardMarkup
}

/** `sendVoice`: a voice message (OGG/Opus, MP3 or M4A). */
export type TelegramSendVoiceRequest = TelegramChatTarget & {
  voice: string
  caption?: string
  reply_markup?: TelegramInlineKeyboardMarkup
}

/**
 * `sendVideoNote`: a round video message. It has no caption. Telegram takes
 * a square MP4 of up to a minute, and rejects some files passed by URL.
 */
export type TelegramSendVideoNoteRequest = TelegramChatTarget & {
  video_note: string
  reply_markup?: TelegramInlineKeyboardMarkup
}

export type TelegramSendChatActionRequest = TelegramChatTarget & {
  action:
    | "typing"
    | "upload_photo"
    | "record_video"
    | "upload_video"
    | "upload_document"
}

export type TelegramApiResponse<T> = {
  ok: boolean
  result: T
}

export type TelegramBotInfo = {
  id: number
  first_name: string
  username?: string
}

/**
 * `getWebhookInfo` result.
 * Docs: https://core.telegram.org/bots/api#webhookinfo
 */
export type TelegramWebhookInfo = {
  url: string
  has_custom_certificate: boolean
  pending_update_count: number
  ip_address?: string
  last_error_date?: number
  last_error_message?: string
  last_synchronization_error_date?: number
  max_connections?: number
  allowed_updates?: string[]
}

export type TelegramGetFileResponse = {
  file_id: string
  file_unique_id: string
  file_size?: number
  file_path?: string
}
