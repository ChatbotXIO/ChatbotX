import type {
  SendAudioStepSchema,
  SendFileStepSchema,
  SendImageStepSchema,
  SendMultipleImagesStepSchema,
  SendVideoStepSchema,
} from "@chatbotx.io/flow-config"
import type { MessageHandlers, SendFlowStepData } from "@chatbotx.io/sdk"
import { MAX_INLINE_BUTTONS_PER_ROW } from "../../../constants"
import { toTelegramCaption } from "../../../lib/caption"
import type {
  TelegramAuthValue,
  TelegramInlineKeyboardMarkup,
  TelegramSendAudioRequest,
  TelegramSendDocumentRequest,
  TelegramSendMediaGroupRequest,
  TelegramSendMessageRequest,
  TelegramSendPhotoRequest,
  TelegramSendVideoNoteRequest,
  TelegramSendVideoRequest,
  TelegramSendVoiceRequest,
} from "../../../schema"
import {
  buildCanonicalInlineButton,
  buildInlineButton,
  buildInlineKeyboardFromButtons,
} from "./send-button"

type StepProps<Step extends SendFlowStepData> = Parameters<
  MessageHandlers<TelegramAuthValue, Step>["sendFlowStep"]
>[0]

/** The step's buttons followed by the node's quick replies, as one keyboard. */
const buildStepKeyboard = (
  props: StepProps<
    SendImageStepSchema | SendVideoStepSchema | SendAudioStepSchema
  >,
): TelegramInlineKeyboardMarkup | undefined => {
  const {
    data: { step, flowId, quickReplies },
  } = props
  const buttons = [
    ...step.buttons.map((button) => buildInlineButton({ flowId, button })),
    ...(quickReplies ?? []).map(buildCanonicalInlineButton),
  ]
  return buttons.length > 0
    ? buildInlineKeyboardFromButtons(buttons, MAX_INLINE_BUTTONS_PER_ROW)
    : undefined
}

export function* convertFlowStepImage(
  props: StepProps<SendImageStepSchema>,
): Generator<TelegramSendPhotoRequest> {
  const chatId = props.data.contact.sourceId
  if (!chatId) {
    return
  }
  const caption = toTelegramCaption(props.data.step.caption)
  const keyboard = buildStepKeyboard(props)

  yield {
    chat_id: chatId,
    photo: props.data.step.url,
    ...(caption ? { caption } : {}),
    ...(keyboard ? { reply_markup: keyboard } : {}),
  }
}

/**
 * A video, or with `asNote` a round video message. A round video message has
 * no caption, so the caption follows it as a text message and carries the
 * buttons, which then sit under the words they belong to.
 */
export function* convertFlowStepVideo(
  props: StepProps<SendVideoStepSchema>,
): Generator<
  | TelegramSendVideoRequest
  | TelegramSendVideoNoteRequest
  | TelegramSendMessageRequest
> {
  const chatId = props.data.contact.sourceId
  if (!chatId) {
    return
  }
  const { step } = props.data
  const caption = toTelegramCaption(step.caption)
  const keyboard = buildStepKeyboard(props)

  if (!step.asNote) {
    yield {
      chat_id: chatId,
      video: step.url,
      ...(caption ? { caption } : {}),
      ...(keyboard ? { reply_markup: keyboard } : {}),
    }
    return
  }

  if (!caption) {
    yield {
      chat_id: chatId,
      video_note: step.url,
      ...(keyboard ? { reply_markup: keyboard } : {}),
    }
    return
  }

  yield { chat_id: chatId, video_note: step.url }
  yield {
    chat_id: chatId,
    text: caption,
    ...(keyboard ? { reply_markup: keyboard } : {}),
  }
}

/** An audio file, or with `asNote` a voice message. */
export function* convertFlowStepAudio(
  props: StepProps<SendAudioStepSchema>,
): Generator<TelegramSendAudioRequest | TelegramSendVoiceRequest> {
  const chatId = props.data.contact.sourceId
  if (!chatId) {
    return
  }
  const { step } = props.data
  const keyboard = buildStepKeyboard(props)
  const markup = keyboard ? { reply_markup: keyboard } : {}

  if (step.asNote) {
    yield { chat_id: chatId, voice: step.url, ...markup }
    return
  }
  yield { chat_id: chatId, audio: step.url, ...markup }
}

export function* convertFlowStepMultipleImages(
  props: Parameters<
    MessageHandlers<
      TelegramAuthValue,
      SendMultipleImagesStepSchema
    >["sendFlowStep"]
  >[0],
): Generator<TelegramSendMediaGroupRequest> {
  const {
    data: { step, contact },
  } = props

  const chatId = contact.sourceId
  if (!chatId) {
    return
  }

  // Telegram's sendMediaGroup does not support reply_markup/buttons.
  yield {
    chat_id: chatId,
    media: step.images.map((image) => ({
      type: "photo" as const,
      media: image.url,
    })),
  }
}

export function* convertFlowStepFile(
  props: Parameters<
    MessageHandlers<TelegramAuthValue, SendFileStepSchema>["sendFlowStep"]
  >[0],
): Generator<TelegramSendDocumentRequest> {
  const {
    data: { step, contact, flowId },
  } = props

  const chatId = contact.sourceId
  if (!chatId) {
    return
  }
  const buttons = [
    ...step.buttons.map((button) => buildInlineButton({ flowId, button })),
    ...(props.data.quickReplies ?? []).map(buildCanonicalInlineButton),
  ]

  if (buttons.length === 0) {
    yield { chat_id: chatId, document: step.url }
    return
  }

  const keyboard = buildInlineKeyboardFromButtons(
    buttons,
    MAX_INLINE_BUTTONS_PER_ROW,
  )

  yield {
    chat_id: chatId,
    document: step.url,
    reply_markup: keyboard,
  }
}
