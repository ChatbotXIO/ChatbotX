import { type ChannelType, channelTypes } from "@chatbotx.io/utils/channel"
import { z } from "zod"
import { actionSteps } from "../shared"
import {
  STEP_INPUT_RESOLUTION_PAYLOAD_TYPE,
  stepInputResolutionReasons,
} from "../step-input-resolution"
import { buttonStepSchema, refineReplyOnlyButtons } from "../steps/button"
import {
  chooseChannelStepDefaultFn,
  chooseChannelStepSchema,
} from "../steps/choose-channel"
import { getUserDataStepSchema } from "../steps/get-user-data"
import {
  quickReplySettingsDefaultFn,
  quickReplySettingsSchema,
  refineQuickReplySettings,
} from "../steps/quick-reply-settings"
import { sendAudioStepSchema } from "../steps/send-audio"
import { sendCardStepSchema } from "../steps/send-card"
import { sendCarouselStepSchema } from "../steps/send-carousel"
import { sendChannelPostStepSchema } from "../steps/send-channel-post"
import { sendCollectionStepSchema } from "../steps/send-collection"
import { sendFileStepSchema } from "../steps/send-file"
import { sendGifStepSchema } from "../steps/send-gif"
import { sendImageStepSchema } from "../steps/send-image"
import { sendMessengerTemplateMessageStepSchema } from "../steps/send-messenger-message-template"
import { sendMultipleImagesStepSchema } from "../steps/send-multiple-images"
import { sendProductsStepSchema } from "../steps/send-products"
import { MAX_QUICK_REPLIES } from "../steps/send-quick-reply"
import { sendTextStepSchema } from "../steps/send-text"
import { sendVideoStepSchema } from "../steps/send-video"
import { sendViewCatalogStepSchema } from "../steps/send-view-catalog"
import { sendWaTemplateMessageStepSchema } from "../steps/send-wa-message-template"
import { typingStepSchema } from "../steps/typing"
import { whatsappCallButtonStepSchema } from "../steps/whatsapp-call-button"
import { whatsappFlowStepSchema } from "../steps/whatsapp-flow"
import { whatsappLocationStepSchema } from "../steps/whatsapp-location"
import { whatsappOptionListStepSchema } from "../steps/whatsapp-option-list"
import {
  baseNodeDataSchema,
  baseNodeSchema,
  type DefaultNodeProps,
  defaultNodeData,
  nodeTypeSchema,
} from "./base"

export const sendMessageNodeSchema = baseNodeSchema.extend({
  type: z
    .literal(nodeTypeSchema.enum.sendMessage)
    .describe(
      'Node type "sendMessage": sends messages. `data.details.beforeStep` selects the channel, `steps` are the messages/actions in order, `quickReplies` are quick-reply buttons shown after the last message.',
    ),
  data: baseNodeDataSchema.extend({
    details: z
      .object({
        beforeStep: chooseChannelStepSchema,
        steps: z.array(
          z.discriminatedUnion("stepType", [
            sendAudioStepSchema,
            sendFileStepSchema,
            sendImageStepSchema,
            sendMultipleImagesStepSchema,
            sendTextStepSchema,
            sendVideoStepSchema,
            sendCardStepSchema,
            sendCarouselStepSchema,
            getUserDataStepSchema,
            sendGifStepSchema,
            typingStepSchema,
            sendWaTemplateMessageStepSchema,
            sendMessengerTemplateMessageStepSchema,
            whatsappOptionListStepSchema,
            sendViewCatalogStepSchema,
            whatsappCallButtonStepSchema,
            whatsappFlowStepSchema,
            sendProductsStepSchema,
            sendCollectionStepSchema,
            sendChannelPostStepSchema,
            whatsappLocationStepSchema,
            ...actionSteps,
          ]),
        ),
        quickReplies: z
          .array(buttonStepSchema)
          .superRefine(refineReplyOnlyButtons)
          .max(MAX_QUICK_REPLIES)
          .describe(
            `Quick-reply buttons shown after the last message (max ${MAX_QUICK_REPLIES}); use [] for none.`,
          ),
        quickReplySettings: quickReplySettingsSchema.optional(),
      })
      .superRefine(refineQuickReplySettings),
  }),
})
export type SendMessageNodeSchema = z.infer<typeof sendMessageNodeSchema>

/**
 * Returns the configured channel, falling back to omnichannel for stored
 * legacy values that predate the current channel enum.
 */
export const getSendMessageChannel = (
  node: SendMessageNodeSchema,
): ChannelType => {
  const parsed = channelTypes.safeParse(node.data.details.beforeStep.channel)
  return parsed.success ? parsed.data : channelTypes.enum.omnichannel
}

export const sendMessageNodeDefaultFn = (
  props: DefaultNodeProps,
): SendMessageNodeSchema => ({
  ...defaultNodeData(),
  type: nodeTypeSchema.enum.sendMessage,
  ...props.nodeProps,
  data: {
    name: "Send Message",
    isStartNode: false,
    ...props.dataProps,
    details: {
      beforeStep: chooseChannelStepDefaultFn(),
      steps: [],
      quickReplies: [],
      quickReplySettings: quickReplySettingsDefaultFn(),
      ...props.detailProps,
    },
  },
})

export const BROADCAST_PAYLOAD_TYPE = "broadcast"
export const SEQUENCE_SCHEDULE_PAYLOAD_TYPE = "sequenceSchedule"
export const isBulkOutboundMetadata = (
  metadata: unknown,
  isBulkBroadcast = false,
): boolean =>
  typeof metadata === "object" &&
  metadata !== null &&
  "type" in metadata &&
  (metadata.type === SEQUENCE_SCHEDULE_PAYLOAD_TYPE ||
    (metadata.type === BROADCAST_PAYLOAD_TYPE && isBulkBroadcast))

/**
 * Proactive sends (broadcast / sequence schedule) are not replies to the
 * contact's last message, so they must not close the waiting-for-human window.
 */
export const isProactiveOutboundMetadata = (metadata: unknown): boolean =>
  isBulkOutboundMetadata(metadata, true)

export const COMMENT_AUTOMATION_PAYLOAD_TYPE = "commentAutomation"
export const POST_COMMENT_PAYLOAD_TYPE = "postComment"
export const UPDATE_STATUS_PAYLOAD_TYPE = "updateStatus"
export const FLOW_NODE_PAYLOAD_TYPE = "flowNode"
export const APPOINTMENT_WEBVIEW_SELECTION_PAYLOAD_TYPE =
  "appointmentWebviewSelection"
export const APPOINTMENT_AVAILABILITY_RANGE_SELECTION_PAYLOAD_TYPE =
  "appointmentAvailabilityRangeSelection"
export const APPOINTMENT_AVAILABILITY_RANGE_SKIPPED_PAYLOAD_TYPE =
  "appointmentAvailabilityRangeSkipped"
export const GET_USER_DATA_WEBVIEW_SELECTION_PAYLOAD_TYPE =
  "getUserDataWebviewSelection"

export const baseMetadataPayload = z.object({
  stepId: z.string().optional(),
  contactInboxId: z.string().optional(),
})
export type BaseMetadataPayload = z.infer<typeof baseMetadataPayload>

export const broadcastMetadataPayload = baseMetadataPayload.extend({
  type: z.literal(BROADCAST_PAYLOAD_TYPE),
  broadcastId: z.string(),
  contactInboxId: z.string(),
  // The inbox/channel whose in-flight ledger holds this job's place, so any
  // terminal path can release it without a lookup. Absent on jobs enqueued
  // before the ledger existed (nothing was claimed for them).
  inboxId: z.string().optional(),
  channel: channelTypes.optional(),
  // The messages this job is expected to send, the weight its start-of-job
  // pacing check asks for (only with a claim; no database call per job).
  weight: z.number().optional(),
  // The wakeup slot the pacing gate returned when it deferred this job; handed
  // back to the gate on the next attempt and never read for anything else.
  heldSlotAt: z.number().optional(),
  // How many times the pacing gate parked this job. BullMQ counts every park
  // in `attemptsStarted`; the other deferral gates subtract this so the gate's
  // parks do not spend their own budget.
  paceDeferrals: z.number().optional(),
})

export const sequenceScheduleMetadataPayload = baseMetadataPayload.extend({
  type: z.literal(SEQUENCE_SCHEDULE_PAYLOAD_TYPE),
  sequenceStepId: z.string(),
  sequenceId: z.string(),
  dispatchId: z.string(),
  contactInboxId: z.string(),
})

/**
 * Set on the `sendFlow` job when a comment automation answers with a `flow`
 * reply, so the buttons that flow sends can be attributed back to the
 * automation when the contact taps one.
 *
 * This rides in `metadata` rather than on `CommentAnchor`, even though the
 * anchor already names the automation, because the anchor never reaches the
 * code that encodes the button payload: `sendFlowStep` hands the channel the
 * RAW step and each integration re-encodes from it, seeing only `metadata`.
 * The anchor is also dropped for non-message steps, withheld from
 * `instagramFacebook`, and lost across a Wait — while `metadata` survives all
 * three (`ContactOnSmartDelay.metadata` is a real column).
 *
 * `commentAutomationId` must keep that exact name: `extractMetadata` is a bare
 * `metadata[key]` lookup, and the channel encoders read it by that key.
 */
export const commentAutomationMetadataPayload = baseMetadataPayload.extend({
  type: z.literal(COMMENT_AUTOMATION_PAYLOAD_TYPE),
  commentAutomationId: z.string(),
  commentId: z.string(),
  replyChannel: z.enum(["public", "private"]),
})

/**
 * Set on the `sendFlow` job when a post-comment trigger starts a flow, so the
 * flow's steps can render `{{post.*}}` and `{{comment.*}}` for that one
 * comment. Only ids: the post and the stored comment are read back when a
 * message renders. It rides in `metadata` because that is what survives every
 * continuation and a Wait.
 */
export const postCommentMetadataPayload = baseMetadataPayload.extend({
  type: z.literal(POST_COMMENT_PAYLOAD_TYPE),
  channelPostId: z.string(),
  commentMessageId: z.string(),
  commentMessageCreatedAt: z.iso.datetime(),
})
export type PostCommentMetadataPayload = z.infer<
  typeof postCommentMetadataPayload
>

/** The comment a flow run is about, when a post-comment trigger started it. */
export const postCommentRefFromMetadata = (
  metadata: { type: string } | null | undefined,
): Pick<
  PostCommentMetadataPayload,
  "channelPostId" | "commentMessageId" | "commentMessageCreatedAt"
> | null => {
  const parsed = postCommentMetadataPayload.safeParse(metadata)
  return parsed.success
    ? {
        channelPostId: parsed.data.channelPostId,
        commentMessageId: parsed.data.commentMessageId,
        commentMessageCreatedAt: parsed.data.commentMessageCreatedAt,
      }
    : null
}

export const updateStatusPayload = baseMetadataPayload.extend({
  type: z.literal(UPDATE_STATUS_PAYLOAD_TYPE),
})

export const appointmentWebviewSelectionPayload = baseMetadataPayload.extend({
  type: z.literal(APPOINTMENT_WEBVIEW_SELECTION_PAYLOAD_TYPE),
  stepId: z.string(),
  selectedStartAt: z.iso.datetime(),
  appointmentId: z.string().optional(),
})

export const appointmentAvailabilityRangeSelectionPayload =
  baseMetadataPayload.extend({
    type: z.literal(APPOINTMENT_AVAILABILITY_RANGE_SELECTION_PAYLOAD_TYPE),
    stepId: z.string(),
    startDate: z.iso.datetime({ local: true }),
    endDate: z.iso.datetime({ local: true }),
  })

export const appointmentAvailabilityRangeSkippedPayload =
  baseMetadataPayload.extend({
    type: z.literal(APPOINTMENT_AVAILABILITY_RANGE_SKIPPED_PAYLOAD_TYPE),
    stepId: z.string(),
  })

export const getUserDataWebviewSelectionPayload = baseMetadataPayload.extend({
  type: z.literal(GET_USER_DATA_WEBVIEW_SELECTION_PAYLOAD_TYPE),
  stepId: z.string(),
  challengeId: z.string(),
  selectedValue: z.iso.datetime(),
})

/**
 * Stored in the `metadata` column of a `stepInputTimeout` smart-delay row. It
 * is never passed as flow-run metadata: run metadata propagates to every
 * continuation and would re-resolve the step if the flow loops back to it.
 */
export const stepInputResolutionPayload = baseMetadataPayload.extend({
  type: z.literal(STEP_INPUT_RESOLUTION_PAYLOAD_TYPE),
  stepId: z.string(),
  challengeId: z.string(),
  reason: stepInputResolutionReasons,
})

export type BroadcastMetadataPayload = z.infer<typeof broadcastMetadataPayload>

export type SequenceScheduleMetadataPayload = z.infer<
  typeof sequenceScheduleMetadataPayload
>

export type CommentAutomationMetadataPayload = z.infer<
  typeof commentAutomationMetadataPayload
>

export const metadataSchema = z.discriminatedUnion("type", [
  broadcastMetadataPayload,
  sequenceScheduleMetadataPayload,
  commentAutomationMetadataPayload,
  postCommentMetadataPayload,
  updateStatusPayload,
  appointmentWebviewSelectionPayload,
  appointmentAvailabilityRangeSelectionPayload,
  appointmentAvailabilityRangeSkippedPayload,
  getUserDataWebviewSelectionPayload,
  stepInputResolutionPayload,
])

export type MetadataPayload = z.infer<typeof metadataSchema>

export type GetUserDataWebviewSelectionPayload = z.infer<
  typeof getUserDataWebviewSelectionPayload
>
