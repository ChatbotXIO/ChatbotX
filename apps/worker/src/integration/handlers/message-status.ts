import {
  buildContext,
  contactService,
  conversationService,
} from "@chatbotx.io/business"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import {
  contactInboxRepository,
  createMessageRepository,
  getSafeSinceTime,
} from "@chatbotx.io/database/repositories"
import { emit } from "@chatbotx.io/event-bus"
import {
  isProactiveOutboundMetadata,
  type MetadataPayload,
  messageEventTypeSchema,
  UPDATE_STATUS_PAYLOAD_TYPE,
  WA_TEMPLATE_STATUS_BUTTON_LABELS,
} from "@chatbotx.io/flow-config"
import { isSmsCarrierOptOutCode } from "@chatbotx.io/integration-sms/consent"
import {
  resolveSourceScopedIdentityMatch,
  SdkException,
} from "@chatbotx.io/sdk"
import {
  IntegrationJobAction,
  type IntegrationJobMessageStatus,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import {
  recordOutgoingWebhookEvent,
  settleFailedOutgoingMessage,
} from "../../chat/handlers/send-message"
import { findSmsDirectMessage } from "../../chat/utils/sms-direct"
import { jobScheduledAt } from "../../lib/job-scheduled-at"
import { logger } from "../../lib/logger"
import {
  allIntegrations,
  integrationService,
} from "../../services/integrations"
import { normalizeEpochTimestamp } from "../utils/message"
import { runFlowPostback } from "./flow"

const isCarrierOptOutError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  isSmsCarrierOptOutCode(Reflect.get(error, "code"))

type StatusContactInboxWhere = { inboxId: string } & (
  | { sourceId: string }
  | { sourceUserId: string }
  | { sourceParentUserId: string }
)

const findStatusContactInbox = (where: StatusContactInboxWhere) =>
  contactInboxRepository.findWithConversationAndContact({ where })

/**
 * Resolves the ContactInbox a delivery/read status belongs to. The status
 * payload's recipient identity is a phone number for classic sends, or a
 * channel-scoped user id (e.g. a WhatsApp BSUID) for scoped-id sends — the
 * shared fallback contract probes both in the same order as inbound matching.
 */
const resolveStatusContactInbox = async (
  inboxId: string,
  recipientIdentity: string,
) => {
  // A status with no recipient identity at all must never resolve: querying
  // sourceId="" could attach the status (read receipts, delivered postbacks)
  // to an anomalous empty-keyed row belonging to a different contact.
  if (!recipientIdentity) {
    return
  }
  const match = await resolveSourceScopedIdentityMatch(
    { sourceId: recipientIdentity, sourceUserId: recipientIdentity },
    (where) => findStatusContactInbox({ inboxId, ...where }),
  )
  return match?.row
}

/** A direct SMS's contact inbox, scoped to the status's workspace. */
const findStatusContactInboxById = async (id: string, workspaceId: string) => {
  const row = await contactInboxRepository.findWithConversationAndContact({
    where: { id },
  })
  return row?.contact.workspaceId === workspaceId ? row : undefined
}

export const handleMessageStatus = async (
  job: IntegrationJobMessageStatus["data"],
  parentJob?: Job,
) => {
  const { integrationType, integrationIdentifier, payload } = job

  const dbIntegration =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )
  const { inbox, integrationRow } = dbIntegration
  const integration = allIntegrations[integrationType]
  if (!integration) {
    throw new SdkException(
      `No integration registered for channel: ${integrationType}`,
    )
  }

  const ctx = await buildContext({
    workspaceId: inbox.workspaceId,
    integrationType,
    integration: integrationRow,
  })

  const parsedMessage = await integration.runChannelHandler(
    "message",
    "handleMessageStatus",
    {
      ctx,
      data: job,
    },
  )

  if (!parsedMessage) {
    throw new SdkException("Unable to parse received message")
  }

  const { contact } = parsedMessage

  const eventStatus = String(payload.status).toLowerCase()

  try {
    // A flow's direct SMS (no SMS contact inbox for the recipient) is found
    // by its Twilio SID; every other status by the recipient identity.
    const smsDirect =
      inbox.channel === "sms" && payload.messageId
        ? await findSmsDirectMessage(String(payload.messageId))
        : null
    const contactInbox =
      smsDirect && smsDirect.workspaceId === inbox.workspaceId
        ? await findStatusContactInboxById(
            smsDirect.contactInboxId,
            inbox.workspaceId,
          )
        : await resolveStatusContactInbox(inbox.id, contact.sourceId)

    if (!contactInbox?.conversation) {
      throw new SdkException("Unable to find conversation")
    }

    const messageRepository = await createMessageRepository()
    const message = await messageRepository.findBySourceId(
      payload.messageId,
      contactInbox.conversation.id,
      inbox.workspaceId,
      getSafeSinceTime(contactInbox.lastMessageAt, 365 * 24 * 60 * 60 * 1000),
    )

    // read/failed carry the provider's reported time; delivered keeps "now"
    // (its reported time rides on `providerOccurredAt`). A reported time ahead
    // of ours (client clock) is clamped to now, because `markReadByContact`
    // only moves forward and a future value would pin `contactLastReadAt`.
    const now = new Date()
    const reported =
      eventStatus === "read" || eventStatus === "failed"
        ? normalizeEpochTimestamp(payload.timestamp)
        : null
    const reportedAt = reported && reported < now ? reported : now

    const eventLog = {
      context: {
        workspaceId: inbox.workspaceId,
        contactId: contactInbox.contact.id,
        conversationId: contactInbox.conversation.id,
        channel: inbox.channel,
        contactInboxId: contactInbox.id,
        sourceId: contactInbox.sourceId,
      },
      action: {
        messageId: message?.id,
        flowId: message?.contentAttributes?.flowId as string | undefined,
        flowVersionId: message?.contentAttributes?.flowVersionId as
          | string
          | undefined,
      },
      occurredAt: reportedAt,
      nodeId: (message?.contentAttributes?.nodeId ?? "") as string,
      metadata: {
        type: UPDATE_STATUS_PAYLOAD_TYPE,
      } as MetadataPayload,
      errorData: {},
    }

    if (message?.contentAttributes?.metadata) {
      eventLog.metadata = message.contentAttributes.metadata as MetadataPayload
    }

    if (eventStatus === "delivered") {
      await emit(messageEventTypeSchema.enum["message:delivered"], {
        ...eventLog,
        providerOccurredAt:
          normalizeEpochTimestamp(payload.timestamp) ?? undefined,
      })

      emit(messageEventTypeSchema.enum["message:received"], {
        workspaceId: inbox.workspaceId,
        contactId: contactInbox.contactId,
        contactInboxId: contactInbox.id,
        channel: inbox.channel,
        inboxId: inbox.id,
        occurredAt: message?.createdAt ?? new Date(),
        sourceId: message?.sourceId ?? undefined,
      })
    }

    if (eventStatus === "read") {
      await conversationService.markReadByContact({
        workspaceId: contactInbox.conversation.workspaceId,
        conversationId: contactInbox.conversation.id,
        contactInboxId: contactInbox.id,
        contactId: contactInbox.contactId,
        seenAt: reportedAt,
      })

      await emit(messageEventTypeSchema.enum["message:seen"], eventLog)
      if (message?.messageType === "outgoing") {
        await recordOutgoingWebhookEvent(
          { conversation: contactInbox.conversation, contactInbox, message },
          { event: "read" },
          reportedAt,
        )
      }
    }

    if (eventStatus === "failed") {
      // The carrier says the recipient opted out: mirror it on the contact so
      // later sends are refused up front. Before the event, so a failed write
      // retries the whole job without having emitted twice. Only ever `false`.
      if (inbox.channel === "sms" && isCarrierOptOutError(payload.error)) {
        await contactService.recordSmsOptOut({
          workspaceId: inbox.workspaceId,
          contactId: contactInbox.contactId,
          phoneNumber: contact.sourceId,
          source: "carrierOptOut",
        })
      }
      eventLog.errorData = payload.error ?? {}
      await emit(messageEventTypeSchema.enum["message:failed"], {
        ...eventLog,
        // The provider has already decided: an async delivery status is the
        // final word on a send that left this worker long ago, so nothing will
        // re-attempt it whatever the error body claims about retryability.
        willRetry: false,
      })
      // Before `settleFailedOutgoingMessage` below deletes the row.
      if (message?.messageType === "outgoing") {
        await recordOutgoingWebhookEvent(
          { conversation: contactInbox.conversation, contactInbox, message },
          { event: "failed", error: payload.error },
          reportedAt,
        )
      }
    }

    if (!message || (eventStatus !== "delivered" && eventStatus !== "failed")) {
      return
    }

    await runTemplateStatusBranch({
      message,
      eventStatus,
      contactInboxId: contactInbox.id,
      parentJob,
    })

    // After the status branch, so a branch that throws (and is retried) still
    // finds the message on the next attempt.
    if (eventStatus === "failed" && message.messageType === "outgoing") {
      await settleFailedOutgoingMessage({
        message,
        conversationId: message.conversationId,
        workspaceId: inbox.workspaceId,
        errorMessage: resolveStatusErrorMessage(payload.error),
        silent: isProactiveOutboundMetadata(
          message.contentAttributes?.metadata,
        ),
      })
    }
  } catch (error) {
    logger.error(
      error,
      `Error handling message status for messageId: ${payload.messageId}`,
    )
    throw error
  }
}

/** A provider's `error` body, as the text shown on a kept message. */
const resolveStatusErrorMessage = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const message = Reflect.get(error, "message")
    if (typeof message === "string" && message.length > 0) {
      return message
    }
  }
  return "The channel reported that the message was not delivered"
}

/**
 * A WhatsApp template's "Delivered" / "Failed" status button leads its flow
 * somewhere: run that postback.
 */
const runTemplateStatusBranch = async (props: {
  message: {
    conversationId: string
    contentAttributes?: Record<string, unknown> | null
  }
  eventStatus: "delivered" | "failed"
  contactInboxId: string
  parentJob?: Job
}): Promise<void> => {
  const { message, eventStatus, parentJob } = props
  const contentAttributes = message.contentAttributes as {
    type?: string
    payload?: {
      buttons?: Array<{
        id: string
        label: string
        postback?: string
      }>
    }
    [key: string]: unknown
  }

  if (contentAttributes?.type !== "whatsapp_template") {
    return
  }

  const buttons = contentAttributes.payload?.buttons
  if (!(buttons && Array.isArray(buttons))) {
    return
  }

  const buttonLabel =
    eventStatus === "delivered"
      ? WA_TEMPLATE_STATUS_BUTTON_LABELS.delivered
      : WA_TEMPLATE_STATUS_BUTTON_LABELS.failed
  const button = buttons.find((b) => b.label === buttonLabel)
  if (!button?.postback) {
    return
  }

  await runFlowPostback(
    {
      conversationId: message.conversationId,
      action: button.postback,
      ref: null,
      contactInboxId: props.contactInboxId,
      webhookType: IntegrationJobAction.messageStatus,
    },
    {
      flowExecutionKey: parentJob?.id,
      scheduledAt: parentJob ? jobScheduledAt(parentJob) : undefined,
    },
  )
}
