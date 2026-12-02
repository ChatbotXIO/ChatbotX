import { type StepType, stepTypes } from "@chatbotx.io/flow-config"
import {
  ChannelError,
  ChannelErrorCategory,
  type Context,
  type MessageHandlers,
  type OutgoingAttachment,
} from "@chatbotx.io/sdk"
import { type AttachmentSource, ThreadType } from "zca-js"
import { toZaloPersonalChannelError } from "../../lib/error-mapper"
import {
  loadOutgoingAttachment,
  type OutgoingMediaKind,
} from "../../lib/outgoing-media"
import { OWN_SEND_TTL_SECONDS, ownSendKey } from "../../lib/own-sends"
import { withUploadRelay } from "../../lib/upload-relay"
import { withZaloApi } from "../../lib/with-api"
import type { ZaloPersonalAuthValue } from "../../schema"

/**
 * Zalo Web refuses very long messages; longer text (an AI reply, an agent's
 * paste) goes out as several messages split at line or word breaks.
 */
export const ZALO_PERSONAL_SEND_CHUNK = 2000

/** The flow steps `sendFlowStep` sends; pinned to the channel policy by a test. */
export const handledFlowStepTypes = [
  stepTypes.enum.sendText,
  stepTypes.enum.sendImage,
  stepTypes.enum.sendMultipleImages,
  stepTypes.enum.sendGif,
  stepTypes.enum.sendFile,
  stepTypes.enum.sendVideo,
  stepTypes.enum.sendAudio,
] as const satisfies readonly StepType[]

/** Images per Zalo message (a photo album). */
export const ZALO_PERSONAL_IMAGES_PER_MESSAGE = 10

export const splitText = (
  text: string,
  max = ZALO_PERSONAL_SEND_CHUNK,
): string[] => {
  const chunks: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const window = rest.slice(0, max)
    const breakAt = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "))
    // A break in the first half would leave a tiny chunk: cut hard instead.
    const cut = breakAt > max / 2 ? breakAt : max
    chunks.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest) {
    chunks.push(rest)
  }
  return chunks
}

const toMessageIds = (response: {
  message: { msgId: number | string } | null
  attachment: { msgId: number | string }[]
}): string[] => [
  ...(response.message ? [String(response.message.msgId)] : []),
  ...response.attachment.map((item) => String(item.msgId)),
]

const requireThreadId = (sourceId: string | null | undefined): string => {
  if (!sourceId) {
    throw new ChannelError(
      "The contact has no Zalo user id",
      ChannelErrorCategory.INVALID_RECIPIENT,
      { type: "zaloPersonalError" },
    )
  }
  return sourceId
}

type SendPlan = {
  text: string[]
  attachments: { url: string; kind: OutgoingMediaKind }[]
}

/** Images go out as albums of up to ten; everything else one per message. */
const groupAttachments = (
  attachments: Exclude<AttachmentSource, string>[],
  kinds: OutgoingMediaKind[],
): Exclude<AttachmentSource, string>[][] => {
  const groups: Exclude<AttachmentSource, string>[][] = []
  let album: Exclude<AttachmentSource, string>[] = []
  attachments.forEach((attachment, index) => {
    if (kinds[index] === "image") {
      album.push(attachment)
      if (album.length === ZALO_PERSONAL_IMAGES_PER_MESSAGE) {
        groups.push(album)
        album = []
      }
      return
    }
    if (album.length > 0) {
      groups.push(album)
      album = []
    }
    groups.push([attachment])
  })
  if (album.length > 0) {
    groups.push(album)
  }
  return groups
}

/**
 * Sends the text chunks, then the attachments. All media is downloaded first,
 * so a broken link fails the send before anything reaches the contact.
 */
const sendPlan = async (
  ctx: Context<ZaloPersonalAuthValue>,
  threadId: string,
  plan: SendPlan,
): Promise<string[]> => {
  const loaded = await Promise.all(
    plan.attachments.map((item) => loadOutgoingAttachment(item.url, item.kind)),
  )
  const groups = groupAttachments(
    loaded,
    plan.attachments.map((item) => item.kind),
  )
  if (plan.text.length === 0 && groups.length === 0) {
    throw new ChannelError(
      "Nothing to send to Zalo",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { type: "zaloPersonalError" },
    )
  }
  return await withZaloApi(ctx, async (api) => {
    const messageIds: string[] = []
    const record = async (
      response: Parameters<typeof toMessageIds>[0],
    ): Promise<void> => {
      const ids = toMessageIds(response)
      messageIds.push(...ids)
      await rememberOwnSends(ctx, ids)
    }
    try {
      for (const text of plan.text) {
        await record(
          await api.sendMessage({ msg: text }, threadId, ThreadType.User),
        )
      }
      for (const attachments of groups) {
        await record(
          await withUploadRelay({
            api,
            store: ctx.ephemeral,
            send: () =>
              // `msg: ""` is required: zca-js reads `msg.length` when attachments are set.
              api.sendMessage(
                { msg: "", attachments },
                threadId,
                ThreadType.User,
              ),
          }),
        )
      }
    } catch (error) {
      throw messageIds.length > 0 ? partialSendError(error) : error
    }
    return messageIds
  })
}

/**
 * A plan that failed after some of it reached the contact must not be
 * retried: a retry sends the whole plan again, so the contact would get the
 * delivered parts twice.
 */
const partialSendError = (error: unknown): ChannelError => {
  const mapped = toZaloPersonalChannelError(error)
  if (!mapped.isRetryable) {
    return mapped
  }
  return new ChannelError(
    `Zalo send stopped partway: ${mapped.message}`,
    ChannelErrorCategory.UNKNOWN,
    { type: "zaloPersonalError" },
  ).setOriginError(error) as ChannelError
}

/**
 * Zalo echoes every message the account sends, ChatbotX's own included.
 * Remembering what we sent lets the receive path drop that echo before it
 * downloads the media again. Best effort: a missed echo is still deduplicated
 * by its message id when stored.
 */
const rememberOwnSends = async (
  ctx: Context<ZaloPersonalAuthValue>,
  messageIds: string[],
): Promise<void> => {
  if (!ctx.ephemeral) {
    return
  }
  await Promise.all(
    messageIds.map((id) =>
      ctx.ephemeral
        ?.put(ownSendKey(id), "1", OWN_SEND_TTL_SECONDS)
        .catch(() => undefined),
    ),
  )
}

const kindOfAttachment = (
  attachment: OutgoingAttachment,
): OutgoingMediaKind => {
  if (attachment.fileType !== "image") {
    return "file"
  }
  return attachment.mimeType === "image/gif" ? "gif" : "image"
}

export const sendMessage: MessageHandlers<ZaloPersonalAuthValue>["sendMessage"] =
  async ({ ctx, data: { contact, message } }) => {
    const threadId = requireThreadId(contact.sourceId)
    const messageIds = await sendPlan(ctx, threadId, {
      text: message.text ? splitText(message.text) : [],
      attachments: (message.attachments ?? [])
        .filter((attachment) => Boolean(attachment.url))
        .map((attachment) => ({
          url: attachment.url,
          kind: kindOfAttachment(attachment),
        })),
    })
    return { messageIds, sentCount: messageIds.length }
  }

/**
 * Flow steps. Zalo personal accounts have no buttons or quick replies, so
 * the flow policy marks these steps `noButtons` and buttons are not sent.
 * Video, audio and file steps go out as files: Zalo Web's video message
 * needs a thumbnail URL and its voice message a Zalo-hosted file.
 */
const planFlowStep = (
  step: Parameters<
    MessageHandlers<ZaloPersonalAuthValue>["sendFlowStep"]
  >[0]["data"]["step"],
): SendPlan => {
  switch (step.stepType) {
    case stepTypes.enum.sendText:
      return { text: splitText(step.text), attachments: [] }
    case stepTypes.enum.sendImage:
      return { text: [], attachments: [{ url: step.url, kind: "image" }] }
    case stepTypes.enum.sendGif:
      return { text: [], attachments: [{ url: step.url, kind: "gif" }] }
    case stepTypes.enum.sendMultipleImages:
      return {
        text: [],
        attachments: step.images.map((image) => ({
          url: image.url,
          kind: "image" as const,
        })),
      }
    case stepTypes.enum.sendFile:
    case stepTypes.enum.sendVideo:
    case stepTypes.enum.sendAudio:
      return { text: [], attachments: [{ url: step.url, kind: "file" }] }
    default:
      throw new ChannelError(
        `Zalo personal cannot send a ${step.stepType} step`,
        ChannelErrorCategory.PAYLOAD_INVALID,
        { type: "zaloPersonalError" },
      )
  }
}

export const sendFlowStep: MessageHandlers<ZaloPersonalAuthValue>["sendFlowStep"] =
  async ({ ctx, data: { contact, step } }) => {
    const threadId = requireThreadId(contact.sourceId)
    const messageIds = await sendPlan(ctx, threadId, planFlowStep(step))
    return { messageIds, sentCount: messageIds.length }
  }
