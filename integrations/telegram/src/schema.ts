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

export const telegramMessageSchema = z.object({
  message_id: z.number(),
  /** Set on a message in a chat of a business account the bot is connected to. */
  business_connection_id: z.string().optional(),
  /** The bot that sent this message on behalf of the business account. */
  sender_business_bot: telegramUserSchema.optional(),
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
  // A message in a private chat of a connected business account: from the
  // customer, or written by the account owner in their own app.
  business_message: telegramMessageSchema.optional(),
  // The bot's own membership changed (added/promoted/removed in a group or channel).
  my_chat_member: telegramChatMemberUpdatedSchema.optional(),
  // Another member's status changed; only sent when listed in `allowed_updates`.
  chat_member: telegramChatMemberUpdatedSchema.optional(),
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

/** The chat a request goes to, through a business connection when set. */
export type TelegramChatTarget = {
  chat_id: number | string
  business_connection_id?: string
}

export type TelegramSendMessageRequest = TelegramChatTarget & {
  text: string
  parse_mode?: "HTML" | "Markdown" | "MarkdownV2"
  reply_markup?: TelegramInlineKeyboardMarkup
}

export type TelegramSendPhotoRequest = TelegramChatTarget & {
  photo: string
  caption?: string
  parse_mode?: "HTML" | "Markdown" | "MarkdownV2"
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

export type TelegramGetFileResponse = {
  file_id: string
  file_unique_id: string
  file_size?: number
  file_path?: string
}
