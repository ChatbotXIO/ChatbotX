import { Queue } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

const AdsAttributionJobAction = {
  message: "message",
  recount: "recount",
  order: "order",
  contactOrders: "contactOrders",
} as const

/** An inbound message that may have started a conversation or carried a phone number. */
export type AdsAttributionMessageJobData = {
  type: typeof AdsAttributionJobAction.message
  data: {
    workspaceId: string
    contactInboxId: string
    messageId: string
    /** The stored time of the message (ISO). */
    messageCreatedAt: string
    /** The message may have started a conversation (the contact had been quiet for 7 days). */
    conversationCandidate: boolean
    /** The message text holds a phone number. */
    phone: boolean
  }
}

/** Where the next page of a recount resumes: the last message handled. */
export type AdsAttributionRecountCursor = { createdAt: string; id: string }

/** Re-derives the facts of a contact inbox's messages in a time range (ISO). */
export type AdsAttributionRecountJobData = {
  type: typeof AdsAttributionJobAction.recount
  data: {
    workspaceId: string
    contactInboxId: string
    from: string
    to: string
    cursor?: AdsAttributionRecountCursor
  }
}

/** Re-derives the fact of one order from its current state (created, changed or deleted). */
export type AdsAttributionOrderJobData = {
  type: typeof AdsAttributionJobAction.order
  data: { workspaceId: string; orderId: string }
}

/** Where the next page of a contact's orders resumes: the last order id handled. */
export type AdsAttributionContactOrdersCursor = { orderId: string }

/** Re-derives the facts of a contact's orders created in a time range (ISO). */
export type AdsAttributionContactOrdersJobData = {
  type: typeof AdsAttributionJobAction.contactOrders
  data: {
    workspaceId: string
    contactId: string
    from: string
    to: string
    cursor?: AdsAttributionContactOrdersCursor
  }
}

export type AdsAttributionJobData =
  | AdsAttributionMessageJobData
  | AdsAttributionRecountJobData
  | AdsAttributionOrderJobData
  | AdsAttributionContactOrdersJobData

const ADS_ATTRIBUTION_ATTEMPTS = 5
const ADS_ATTRIBUTION_BACKOFF_MS = 10_000

/** One job per message; BullMQ custom ids must not contain ":". */
export const adsAttributionMessageJobId = (messageId: string): string =>
  `msg-${messageId}`

const adsAttributionJobOptions = {
  ...defaultJobOptions,
  attempts: ADS_ATTRIBUTION_ATTEMPTS,
  backoff: { type: "exponential", delay: ADS_ATTRIBUTION_BACKOFF_MS },
  // Retained (not `true`) so a redelivered event with the same id is dropped.
  removeOnComplete: { age: 24 * 60 * 60, count: 50_000 },
  removeOnFail: { age: 24 * 60 * 60, count: 5000 },
}

export const adsAttributionQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<AdsAttributionJobData>(queueNames.enum.adsAttribution, {
      connection: getQueueConnection(queueNames.enum.adsAttribution),
      defaultJobOptions: adsAttributionJobOptions,
    })

export const buildAdsAttributionMessageJob = (
  data: AdsAttributionMessageJobData["data"],
): {
  name: typeof AdsAttributionJobAction.message
  data: AdsAttributionMessageJobData
  opts: { jobId: string }
} => ({
  name: AdsAttributionJobAction.message,
  data: { type: AdsAttributionJobAction.message, data },
  opts: { jobId: adsAttributionMessageJobId(data.messageId) },
})

/** No custom id: a duplicate recount is harmless, and an id would drop a later chunk or touch. */
export const buildAdsAttributionRecountJob = (
  data: AdsAttributionRecountJobData["data"],
): {
  name: typeof AdsAttributionJobAction.recount
  data: AdsAttributionRecountJobData
} => ({
  name: AdsAttributionJobAction.recount,
  data: { type: AdsAttributionJobAction.recount, data },
})

/** No custom id: a later change of the same order must queue its own recount. */
export const buildAdsAttributionOrderJob = (
  data: AdsAttributionOrderJobData["data"],
): {
  name: typeof AdsAttributionJobAction.order
  data: AdsAttributionOrderJobData
} => ({
  name: AdsAttributionJobAction.order,
  data: { type: AdsAttributionJobAction.order, data },
})

/** No custom id, like the message recount. */
export const buildAdsAttributionContactOrdersJob = (
  data: AdsAttributionContactOrdersJobData["data"],
): {
  name: typeof AdsAttributionJobAction.contactOrders
  data: AdsAttributionContactOrdersJobData
} => ({
  name: AdsAttributionJobAction.contactOrders,
  data: { type: AdsAttributionJobAction.contactOrders, data },
})
