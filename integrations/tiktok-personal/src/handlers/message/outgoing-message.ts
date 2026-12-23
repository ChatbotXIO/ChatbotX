import { type StepType, stepTypes } from "@chatbotx.io/flow-config"
import {
  ChannelError,
  ChannelErrorCategory,
  type Context,
  type MessageHandlers,
} from "@chatbotx.io/sdk"
import type { ConversationRef, ImageInput } from "tca-js"
import { requireConversationRef } from "../../lib/conversation-ref"
import { toTiktokPersonalChannelError } from "../../lib/error-mapper"
import { loadOutgoingImage } from "../../lib/outgoing-media"
import { OWN_SEND_TTL_SECONDS, ownSendKey } from "../../lib/own-sends"
import { withTiktokApi } from "../../lib/with-api"
import type { TiktokPersonalAuthValue } from "../../schema"

/**
 * TikTok Web refuses very long messages; longer text (an AI reply, an agent's
 * paste) goes out as several messages split at line or word breaks.
 */
export const TIKTOK_PERSONAL_SEND_CHUNK = 1000

/** The flow steps `sendFlowStep` sends; pinned to the channel policy by a test. */
export const handledFlowStepTypes = [
  stepTypes.enum.sendText,
  stepTypes.enum.sendImage,
  stepTypes.enum.sendMultipleImages,
] as const satisfies readonly StepType[]

export const splitText = (
  text: string,
  max = TIKTOK_PERSONAL_SEND_CHUNK,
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

type SendPlan = { text: string[]; imageUrls: string[] }

/**
 * A plan that failed after some of it reached the contact must not be
 * retried: a retry sends the whole plan again, so the contact would get the
 * delivered parts twice.
 */
const partialSendError = (error: unknown): ChannelError => {
  const mapped = toTiktokPersonalChannelError(error)
  if (!mapped.isRetryable) {
    return mapped
  }
  return new ChannelError(
    `TikTok send stopped partway: ${mapped.message}`,
    ChannelErrorCategory.UNKNOWN,
    { type: "tiktokPersonalError" },
  ).setOriginError(error) as ChannelError
}

/**
 * TikTok echoes every message the account sends, ChatbotX's own included.
 * Remembering what we sent lets the receive path drop that echo before it
 * downloads the media again. Best effort: a missed echo is still deduplicated
 * by its message id when stored.
 */
const rememberOwnSend = async (
  ctx: Context<TiktokPersonalAuthValue>,
  clientMessageId: string,
): Promise<void> => {
  await ctx.ephemeral
    ?.put(ownSendKey(clientMessageId), "1", OWN_SEND_TTL_SECONDS)
    .catch(() => undefined)
}

/**
 * Sends the text chunks, then the photos, one per message. Every photo is
 * downloaded first, so a broken link fails the send before anything reaches
 * the contact.
 */
const sendPlan = async (
  ctx: Context<TiktokPersonalAuthValue>,
  conversation: ConversationRef,
  plan: SendPlan,
): Promise<string[]> => {
  const images: ImageInput[] = await Promise.all(
    plan.imageUrls.map((url) => loadOutgoingImage(url)),
  )
  if (plan.text.length === 0 && images.length === 0) {
    throw new ChannelError(
      "Nothing to send to TikTok",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { type: "tiktokPersonalError" },
    )
  }
  return await withTiktokApi(ctx, async (api) => {
    const messageIds: string[] = []
    const record = async (sent: { clientMessageId: string }) => {
      messageIds.push(sent.clientMessageId)
      await rememberOwnSend(ctx, sent.clientMessageId)
    }
    try {
      for (const text of plan.text) {
        await record(await api.sendMessage(conversation, text))
      }
      for (const image of images) {
        await record(await api.sendImage(conversation, image))
      }
    } catch (error) {
      throw messageIds.length > 0 ? partialSendError(error) : error
    }
    return messageIds
  })
}

export const sendMessage: MessageHandlers<TiktokPersonalAuthValue>["sendMessage"] =
  async ({ ctx, data: { contact, message } }) => {
    const conversation = requireConversationRef(contact.sourceConversationId)
    const imageUrls = (message.attachments ?? [])
      .filter((attachment) => Boolean(attachment.url))
      .map((attachment) => {
        if (attachment.fileType !== "image") {
          throw new ChannelError(
            "TikTok personal accounts can only send photos",
            ChannelErrorCategory.PAYLOAD_INVALID,
            { type: "tiktokPersonalError" },
          )
        }
        return attachment.url
      })
    const messageIds = await sendPlan(ctx, conversation, {
      text: message.text ? splitText(message.text) : [],
      imageUrls,
    })
    return { messageIds, sentCount: messageIds.length }
  }

/**
 * Flow steps. TikTok personal accounts have no buttons or quick replies, so
 * the flow policy marks these steps `noButtons` and refuses the others.
 */
const planFlowStep = (
  step: Parameters<
    MessageHandlers<TiktokPersonalAuthValue>["sendFlowStep"]
  >[0]["data"]["step"],
): SendPlan => {
  switch (step.stepType) {
    case stepTypes.enum.sendText:
      return { text: splitText(step.text), imageUrls: [] }
    case stepTypes.enum.sendImage:
      return { text: [], imageUrls: [step.url] }
    case stepTypes.enum.sendMultipleImages:
      return { text: [], imageUrls: step.images.map((image) => image.url) }
    default:
      throw new ChannelError(
        `TikTok personal cannot send a ${step.stepType} step`,
        ChannelErrorCategory.PAYLOAD_INVALID,
        { type: "tiktokPersonalError" },
      )
  }
}

export const sendFlowStep: MessageHandlers<TiktokPersonalAuthValue>["sendFlowStep"] =
  async ({ ctx, data: { contact, step } }) => {
    const conversation = requireConversationRef(contact.sourceConversationId)
    const messageIds = await sendPlan(ctx, conversation, planFlowStep(step))
    return { messageIds, sentCount: messageIds.length }
  }
