import {
  getInboundOrder,
  getWhatsappCallEntity,
  isMessageChannelOrderEntity,
  isMessageChannelPostEntity,
  isMessageUnsupportedContentEntity,
  resolveWhatsappCallActivityLabelKey,
  type WhatsappCallActivityLabelKey,
} from "@chatbotx.io/sdk"
import type { useTranslations } from "next-intl"
import { formatCallDurationSeconds } from "@/features/messages/lib/format-call-duration"
import {
  formatThreadControlActivity,
  getThreadControlActivity,
  getThreadControlContextCard,
} from "@/features/messages/lib/thread-control-content"
import type { MessageResourceWithRelations } from "@/features/messages/schema/resource"

const EMPTY_PREVIEW = " "

/**
 * The icon-selection discriminator for a call message in the conversation list
 * — the four non-completed outcomes are the label key itself; `completed`
 * splits by direction, since it renders no label in the preview but still needs
 * its own icon (`completedInbound`/`completedOutbound`).
 */
export type CallPreviewKind =
  | "completedInbound"
  | "completedOutbound"
  | WhatsappCallActivityLabelKey

/**
 * Centralizes the one `getWhatsappCallEntity` guard so
 * `resolveLastMessagePreview` and `resolveCallPreviewKind` can never check the
 * shape differently.
 */
const resolveCallEntity = (message: MessageResourceWithRelations | undefined) =>
  getWhatsappCallEntity(message?.contentAttributes)

/**
 * Which icon `conversation-item.tsx` should show next to a call preview —
 * `undefined` for any non-call message, so callers can `??` past it into their
 * own icon lookup.
 */
export function resolveCallPreviewKind(
  message: MessageResourceWithRelations | undefined,
): CallPreviewKind | undefined {
  const callEntity = resolveCallEntity(message)
  if (!callEntity) {
    return
  }
  if (callEntity.status === "completed") {
    return callEntity.direction === "businessInitiated"
      ? "completedOutbound"
      : "completedInbound"
  }
  return resolveWhatsappCallActivityLabelKey(
    callEntity.status,
    callEntity.direction,
  )
}

export function resolveLastMessagePreview(
  message: MessageResourceWithRelations | undefined,
  t: ReturnType<typeof useTranslations>,
  brand = "",
): string {
  // An unsent message keeps its text in the database, so the list must not show
  // it: it reads the same placeholder the open timeline renders.
  if (message?.deletedAt) {
    return t("messages.messageDeleted")
  }

  // A call activity message stores its English fallback in `message.text` (see
  // `buildCallActivityText`) so it can never come out empty for a legacy client
  // — but the inbox list must localize it via next-intl, not show that stored
  // English string, so this check runs before the `message.text` fallback
  // below.
  const callEntity = resolveCallEntity(message)
  if (callEntity) {
    if (callEntity.status !== "completed") {
      return t(
        `messages.${resolveWhatsappCallActivityLabelKey(callEntity.status, callEntity.direction)}`,
      )
    }
    return callEntity.durationSeconds === undefined
      ? t("messages.voiceCall")
      : t("messages.voiceCallDuration", {
          duration: formatCallDurationSeconds(callEntity.durationSeconds),
        })
  }

  // Conversation-routing rows store a brand-neutral English fallback too;
  // the list shows the same localized sentence as the timeline.
  const threadControlActivity = getThreadControlActivity(
    message?.contentAttributes,
  )
  if (threadControlActivity) {
    return formatThreadControlActivity(threadControlActivity, t, brand)
  }
  if (getThreadControlContextCard(message?.contentAttributes)) {
    return t("conversationRouting.context.title")
  }

  // A cart's stored text is a multi-line summary, so the list shows a count.
  const inboundOrder = getInboundOrder(message?.contentAttributes)
  if (inboundOrder) {
    return t("messages.inboundOrder.preview", {
      count: inboundOrder.items.length,
    })
  }

  // A channel order stores no text; the list shows its amount.
  const channelOrder = message?.contentAttributes
  if (isMessageChannelOrderEntity(channelOrder)) {
    return t("messages.channelOrder.title", {
      amountText: channelOrder.amountText,
    })
  }

  if (message?.text) {
    return message.text
  }

  // An Instagram (nativeMedia) post share stores no text and no attachments:
  // fall back to the post's caption, then to a generic label.
  const contentAttributes = message?.contentAttributes
  if (isMessageChannelPostEntity(contentAttributes)) {
    const firstCaptionLine = contentAttributes.caption
      ?.split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0)
    return firstCaptionLine ?? t("messages.sentPost")
  }

  const attachmentCount =
    message?.attachmentCount ?? message?.attachments?.length ?? 0
  if (attachmentCount > 0) {
    return t("messages.sentAttachments", { count: attachmentCount })
  }

  // A TikTok GIF or voice message arrives with no content at all; the list
  // names it instead of showing a blank line.
  if (isMessageUnsupportedContentEntity(contentAttributes)) {
    return contentAttributes.title ?? t("messages.unsupportedContentPreview")
  }

  return EMPTY_PREVIEW
}
