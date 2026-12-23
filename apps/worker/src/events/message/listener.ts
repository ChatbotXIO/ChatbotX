import type {
  MacMessageInPayload,
  MacMessageOutPayload,
} from "@chatbotx.io/analytics"
import {
  broadcastAnalyticsService,
  commentAutomationAnalyticsService,
  contactAnalyticsService,
  flowAnalyticsService,
  macTrackingService,
  sequenceAnalyticsService,
} from "@chatbotx.io/analytics"
import {
  contactActivityService,
  contactInboxService,
  isAdsAttributionEnabled,
  workspaceUsageService,
} from "@chatbotx.io/business"
import type {
  EventBusMessageMetadata,
  MessageDeliveredPayload,
  MessageEvenTypeMap,
  MessageFailedPayload,
  MessagePayload,
  MessageReceivedPayload,
} from "@chatbotx.io/event-bus"
import { EVENT_BUS_MESSAGE_ID } from "@chatbotx.io/event-bus"
import { messageEventTypeSchema } from "@chatbotx.io/flow-config"
import { withTimeout } from "@chatbotx.io/utils"
import {
  adsAttributionQueue,
  buildAdsAttributionMessageJob,
  buildContactInfoCaptureJob,
  contactInfoCaptureQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { recordProviderErrorLog } from "./handlers/record-provider-error-log"

/**
 * Mirrors the per-workspace MAC deltas `macTrackingService.trackMessage{In,Out}`
 * actually persisted (post dedup) onto `WorkspaceUsage.macUsed`, the same
 * display-only breakdown `quotaEnforcementService.createNewContactWithMac`
 * write-throughs at the sync chokepoint. Best-effort: a failure here never
 * affects the authoritative `UserQuota.macUsed`/`WorkspaceMac.macCount`
 * counters, which `track()` already persisted before returning.
 */
async function mirrorWorkspaceUsageMac(
  deltas: Map<string, number>,
): Promise<void> {
  await Promise.all(
    Array.from(deltas.entries()).map(([workspaceId, delta]) =>
      workspaceUsageService
        .increment(workspaceId, "mac", delta)
        .catch((err) => {
          logger.warn(
            { err, workspaceId, delta },
            "workspace usage mac increment failed",
          )
        }),
    ),
  )
}

async function trackMessageOutAndMirror(payloads: MacMessageOutPayload[]) {
  const deltas = await macTrackingService.trackMessageOut(payloads)
  await mirrorWorkspaceUsageMac(deltas)
}

async function trackMessageInAndMirror(payloads: MacMessageInPayload[]) {
  const deltas = await macTrackingService.trackMessageIn(payloads)
  await mirrorWorkspaceUsageMac(deltas)
}

function formatSendFailureError(errorData: unknown): string {
  if (errorData instanceof Error) {
    return errorData.message
  }

  if (typeof errorData === "string") {
    return errorData
  }

  if (errorData && typeof errorData === "object" && "message" in errorData) {
    const message = (errorData as { message?: unknown }).message
    if (typeof message === "string" && message.length > 0) {
      return message
    }
  }

  try {
    const serialized = JSON.stringify(errorData)
    if (serialized) {
      return serialized
    }
  } catch {
    return "Failed to send message"
  }

  return "Failed to send message"
}

/**
 * Upper bound on the capture enqueue: the event batch is acked only after every
 * listener returns, so a slow Redis here must not hold the whole batch. The
 * statistic may be late or miss a message, the batch must not.
 */
const CONTACT_INFO_CAPTURE_ENQUEUE_TIMEOUT_MS = 2000

/** Same bound for the ad attribution enqueue. */
const ADS_ATTRIBUTION_ENQUEUE_TIMEOUT_MS = 2000

/**
 * "Left a phone / email" attribution. Hands the inbound messages in which a
 * phone/email was extracted to the dedicated `contactInfoCapture` queue; the
 * attribution itself (a history read) runs there, off this batch. Batches
 * without such a message cost one in-memory filter. Never throws: a lost or
 * late job only undercounts the statistic, and the job id makes a redelivered
 * event a no-op.
 */
async function enqueueContactInfoCaptures(
  payloads: MessageReceivedPayload[],
): Promise<void> {
  const jobs = payloads.flatMap((payload) => {
    const { contactInfoCapture, messageId } = payload
    const messageCreatedAt = new Date(payload.occurredAt)
    if (
      payload.origin !== "inbound" ||
      !contactInfoCapture ||
      !messageId ||
      Number.isNaN(messageCreatedAt.getTime())
    ) {
      return []
    }
    return [
      buildContactInfoCaptureJob(
        {
          contactId: payload.contactId,
          contactInboxId: payload.contactInboxId,
          conversationCreatedAt: contactInfoCapture.conversationCreatedAt,
          conversationId: contactInfoCapture.conversationId,
          inboxId: payload.inboxId,
          infoTypes: contactInfoCapture.infoTypes,
          messageCreatedAt: messageCreatedAt.toISOString(),
          messageId,
          workspaceId: payload.workspaceId,
        },
        "s0",
      ),
    ]
  })
  if (jobs.length === 0) {
    return
  }

  // The failure is logged here, so a rejection that arrives after the timeout
  // abandoned the wait is still visible, and the wait itself never rejects.
  const enqueued: Promise<unknown> = contactInfoCaptureQueue.addBulk(jobs)
  const work = enqueued.catch((err: unknown) => {
    logger.warn(
      { err, count: jobs.length },
      "contact-info-capture: enqueue failed",
    )
  })
  try {
    await withTimeout(work, CONTACT_INFO_CAPTURE_ENQUEUE_TIMEOUT_MS)
  } catch (err) {
    logger.warn(
      { err, count: jobs.length },
      "contact-info-capture: enqueue did not finish in time; the batch is not held",
    )
  }
}

/**
 * Ad attribution facts. Hands only the inbound messages that may have started a
 * conversation or carry a phone number to the `adsAttribution` queue; the rest
 * of the batch costs one in-memory filter. Never throws: a lost or late job
 * only undercounts a statistic, and the job id makes a redelivered event a
 * no-op. Off with the kill switch.
 */
async function enqueueAdsAttribution(
  payloads: MessageReceivedPayload[],
): Promise<void> {
  if (!isAdsAttributionEnabled()) {
    return
  }
  const jobs = payloads.flatMap((payload) => {
    const { messageId } = payload
    if (
      payload.origin !== "inbound" ||
      !messageId ||
      !(payload.mayStartConversation || payload.hasPhone)
    ) {
      return []
    }
    return [
      buildAdsAttributionMessageJob({
        workspaceId: payload.workspaceId,
        contactInboxId: payload.contactInboxId,
        messageId,
        messageCreatedAt: new Date(payload.occurredAt).toISOString(),
        conversationCandidate: payload.mayStartConversation === true,
        phone: payload.hasPhone === true,
      }),
    ]
  })
  if (jobs.length === 0) {
    return
  }

  // The failure is logged here, so a rejection that arrives after the timeout
  // abandoned the wait is still visible, and the wait itself never rejects.
  const enqueued: Promise<unknown> = adsAttributionQueue.addBulk(jobs)
  const work = enqueued.catch((err: unknown) => {
    logger.warn({ err, count: jobs.length }, "ads-attribution: enqueue failed")
  })
  try {
    await withTimeout(work, ADS_ATTRIBUTION_ENQUEUE_TIMEOUT_MS)
  } catch (err) {
    logger.warn(
      { err, count: jobs.length },
      "ads-attribution: enqueue did not finish in time; the batch is not held",
    )
  }
}

type FailedPayloadWithMetadata = MessageFailedPayload & EventBusMessageMetadata

async function recordContactInboxSendFailure(payloads: MessagePayload[]) {
  const failedMessageIds: string[] = []

  for (const payload of payloads as FailedPayloadWithMetadata[]) {
    const contactInboxId = payload.context.contactInboxId
    if (!contactInboxId) {
      continue
    }

    try {
      await contactInboxService.recordSendFailure({
        contactInboxId,
        contactId: payload.context.contactId,
        workspaceId: payload.context.workspaceId,
        error: formatSendFailureError(payload.errorData),
      })
    } catch (err) {
      const eventBusMessageId = payload[EVENT_BUS_MESSAGE_ID]
      if (!eventBusMessageId) {
        throw err
      }
      failedMessageIds.push(eventBusMessageId)
    }
  }

  if (failedMessageIds.length > 0) {
    return { failedMessageIds }
  }
}

type DeliveredPayloadWithMetadata = MessageDeliveredPayload &
  EventBusMessageMetadata

/**
 * A receipt can carry the provider's delivery time; fall back to when it was
 * processed. Payloads cross the Redis stream as JSON, so the dates arrive as
 * strings. A provider clock ahead of ours is clamped, because `lastDeliveredAt`
 * only moves forward and a future value would pin it there.
 */
const deliveredAt = (payload: DeliveredPayloadWithMetadata): Date => {
  const raw = new Date(payload.providerOccurredAt ?? payload.occurredAt)
  const now = new Date()
  return Number.isNaN(raw.getTime()) || raw > now ? now : raw
}

/**
 * "Last Delivered" contact state. One fenced transaction per workspace group,
 * with each contact collapsed to its latest delivery by the service.
 *
 * Best-effort: `messageEventBus` runs without `enableSelectiveRetry`, so the
 * whole batch is acked whatever this returns or throws and a failed group is
 * never redelivered. It is logged at error level instead; the value is
 * monotonic, so the contact's next delivery corrects it.
 */
async function recordLastDelivered(payloads: MessagePayload[]): Promise<void> {
  const recordsByWorkspace = new Map<
    string,
    { contactId: string; deliveredAt: Date }[]
  >()

  for (const payload of payloads as DeliveredPayloadWithMetadata[]) {
    const records = recordsByWorkspace.get(payload.context.workspaceId) ?? []
    records.push({
      contactId: payload.context.contactId,
      deliveredAt: deliveredAt(payload),
    })
    recordsByWorkspace.set(payload.context.workspaceId, records)
  }

  for (const [workspaceId, records] of recordsByWorkspace) {
    try {
      await contactActivityService.recordDelivered({ records, workspaceId })
    } catch (err) {
      logger.error(
        { err, workspaceId, count: records.length },
        "last-delivered: failed to record a delivery receipt batch",
      )
    }
  }
}

export const messageListeners: Partial<MessageEvenTypeMap> = {
  [messageEventTypeSchema.enum["message:sent"]]: [
    {
      name: "broadcast-ops",
      handler: broadcastAnalyticsService.onMessageSent.bind(
        broadcastAnalyticsService,
      ),
    },
    {
      name: "sequence-ops",
      handler: sequenceAnalyticsService.onMessageSent.bind(
        sequenceAnalyticsService,
      ),
    },
    {
      name: "flow-ops",
      handler: flowAnalyticsService.onMessageSent.bind(flowAnalyticsService),
    },
    {
      name: "mac-tracking",
      handler: trackMessageOutAndMirror,
    },
    {
      name: "active-hourly",
      handler:
        macTrackingService.trackMessageOutHourly.bind(macTrackingService),
    },
  ],
  [messageEventTypeSchema.enum["message:failed"]]: [
    {
      name: "broadcast-ops",
      handler: broadcastAnalyticsService.onFailed.bind(
        broadcastAnalyticsService,
      ),
    },
    {
      name: "sequence-ops",
      handler: sequenceAnalyticsService.onFailed.bind(sequenceAnalyticsService),
    },
    {
      name: "flow-ops",
      handler: flowAnalyticsService.onMessageFailed.bind(flowAnalyticsService),
    },
    {
      name: "contact-blocked-detection",
      handler: contactAnalyticsService.handleBlocked.bind(
        contactAnalyticsService,
      ),
    },
    {
      name: "contact-inbox-send-failure",
      handler: recordContactInboxSendFailure,
    },
    {
      name: "error-log",
      handler: recordProviderErrorLog,
    },
  ],
  [messageEventTypeSchema.enum["message:delivered"]]: [
    {
      name: "broadcast-ops",
      handler: broadcastAnalyticsService.onDelivered.bind(
        broadcastAnalyticsService,
      ),
    },
    {
      name: "sequence-ops",
      handler: sequenceAnalyticsService.onDelivered.bind(
        sequenceAnalyticsService,
      ),
    },
    {
      name: "flow-ops",
      handler:
        flowAnalyticsService.onMessageDelivered.bind(flowAnalyticsService),
    },
    {
      name: "last-delivered",
      handler: recordLastDelivered,
    },
  ],
  [messageEventTypeSchema.enum["message:seen"]]: [
    {
      name: "broadcast-ops",
      handler: broadcastAnalyticsService.onSeen.bind(broadcastAnalyticsService),
    },
    {
      name: "sequence-ops",
      handler: sequenceAnalyticsService.onSeen.bind(sequenceAnalyticsService),
    },
    {
      // The only comment-automation outcome that cannot be settled at the
      // dispatch site: a read receipt names the inbox, never the reply.
      name: "comment-automation-ops",
      handler: commentAutomationAnalyticsService.onSeen.bind(
        commentAutomationAnalyticsService,
      ),
    },
  ],
  [messageEventTypeSchema.enum["message:received"]]: [
    {
      name: "mac-tracking",
      handler: trackMessageInAndMirror,
    },
    {
      name: "active-hourly",
      handler: macTrackingService.trackMessageInHourly.bind(macTrackingService),
    },
    {
      name: "contact-info-capture",
      handler: enqueueContactInfoCaptures,
    },
    {
      name: "ads-attribution",
      handler: enqueueAdsAttribution,
    },
  ],
}
