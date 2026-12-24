import type {
  DueScanCursor,
  WebhookDeliveryScope,
} from "@chatbotx.io/database/repositories"
import { Queue } from "bullmq"
import {
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

/**
 * Outbound message webhooks (`docs/outbound-webhooks.md`) have their own queue,
 * consumed inside the `low` worker process (`WEBHOOK_DELIVERY_CONCURRENCY`).
 * One tenant's broadcast fans out one row per message; sharing `low` with
 * receipts would make every tenant's read receipts wait behind it.
 */
export const WebhookDeliveryJobAction = {
  /** Wakes one `WebhookDelivery` row: the consumer claims it and sends. */
  deliver: "deliver",
  /** A paused webhook's pause ended: wake a few waiting rows as a probe. */
  resume: "resume",
  /** After a successful probe: wake the next batch of the webhook's waiting rows. */
  drain: "drain",
  /** A webhook went over its in-flight cap: wake a cap's worth of its due rows, again while some remain. */
  busyDrain: "busyDrain",
} as const

/** Identifies one `WebhookDelivery` row; `createdAt` (part of the hypertable key) travels as an ISO string. */
export type WebhookDeliveryJobRef = Omit<WebhookDeliveryScope, "createdAt"> & {
  createdAt: string
  /** Set on the one re-enqueue of an early wake-up, which never re-enqueues again. */
  isRewake?: boolean
}

/**
 * A row's position in a webhook's waiting rows (`nextAttemptAt`, `id` order), so a
 * drain continues where the previous batch stopped.
 */
export type WebhookDrainCursor = DueScanCursor

export type WebhookDeliveryJobData =
  | {
      type: typeof WebhookDeliveryJobAction.deliver
      data: WebhookDeliveryJobRef
    }
  | {
      type: typeof WebhookDeliveryJobAction.resume
      /** The pause this job was scheduled for (ISO); a webhook paused again later has its own job. */
      data: {
        pausedUntil: string
        webhookId: string
        workspaceId: string
        /** Set on the one re-enqueue of a resume that ran before the database said the pause was over. */
        isRewake?: boolean
      }
    }
  | {
      type: typeof WebhookDeliveryJobAction.busyDrain
      data: {
        webhookId: string
        workspaceId: string
        /** The interval this job was armed for; its re-arm targets a later one, whatever the clock says. */
        bucket?: number
      }
    }
  | {
      type: typeof WebhookDeliveryJobAction.drain
      data: {
        after: WebhookDrainCursor
        webhookId: string
        workspaceId: string
      }
    }

export const webhookDeliveryQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<WebhookDeliveryJobData>(queueNames.enum.webhookDelivery, {
      connection: getQueueConnection(queueNames.enum.webhookDelivery),
    })

/**
 * One attempt: retries are scheduled through the row (`nextAttemptAt`), not
 * BullMQ. Wake-ups are small and replaceable, so nothing is kept.
 */
const WEBHOOK_DELIVERY_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
} as const

/** Claim compares `nextAttemptAt` with the database clock, so a delayed wake-up lands slightly after the due time. */
const DELAYED_WAKE_SLACK_MS = 1000

type DeliveryWake = Pick<
  WebhookDeliveryScope,
  "createdAt" | "id" | "webhookId" | "workspaceId"
> & {
  attemptCount?: number
  isRewake?: boolean
  runAt?: Date
}

/**
 * Wakes the consumer for these rows, after the recording transaction
 * committed. The job id (no `:`, BullMQ refuses it) carries the row's attempt
 * count, so a wake-up for a later attempt is never deduped away by the job of
 * an earlier one; fresh rows have none (0). With `runAt` (a retry or deferral
 * the worker just settled) the job is delayed until then, and the id also
 * carries `runAt`, because a deferral spends no attempt and would otherwise
 * collide with the job still running. `isRewake` marks the one re-enqueue of a
 * wake-up that fired before the database said the row was due; its id gets its
 * own suffix, because the job that asks is still running under the plain one
 * (BullMQ drops an add whose id is still active). Best effort: a failure is the caller's
 * to log, never to rethrow into an accepted send; the sweeper wakes any row
 * whose job was lost.
 */
export const enqueueWebhookDeliveries = async (
  deliveries: readonly DeliveryWake[],
): Promise<void> => {
  if (deliveries.length === 0) {
    return
  }
  await webhookDeliveryQueue.addBulk(
    deliveries.map(
      ({ attemptCount = 0, createdAt, isRewake = false, runAt, ...ref }) => ({
        name: WebhookDeliveryJobAction.deliver,
        data: {
          type: WebhookDeliveryJobAction.deliver,
          data: {
            ...ref,
            createdAt: createdAt.toISOString(),
            ...(isRewake && { isRewake }),
          },
        },
        opts: {
          ...WEBHOOK_DELIVERY_JOB_OPTIONS,
          ...(runAt
            ? {
                jobId: `webhook-delivery-${ref.id}-${attemptCount}-${runAt.getTime()}${isRewake ? "-rewake" : ""}`,
                delay:
                  Math.max(0, runAt.getTime() - Date.now()) +
                  DELAYED_WAKE_SLACK_MS,
              }
            : { jobId: `webhook-delivery-${ref.id}-${attemptCount}` }),
        },
      }),
    ),
  )
}

/** The busy-drain heartbeat of one webhook runs at most once per interval; throughput does not depend on it. */
export const BUSY_DRAIN_INTERVAL_MS = 2000

/**
 * The webhook's one "busy drain" for the next interval: the wake-ups its cap
 * turned away leave their rows untouched, and this job wakes them again, a
 * cap's worth at a time. The id carries the interval's bucket, not just the
 * webhook, because a job's id only dedupes while the job exists: the running
 * drain re-arms itself under the next bucket's id, while any number of
 * over-cap wake-ups (or sweeps) inside one interval share one id. Best
 * effort: the sweeper wakes the rows if it is lost.
 */
export const enqueueWebhookBusyDrain = async (
  input: { webhookId: string; workspaceId: string },
  now: number = Date.now(),
  /** The bucket of the job re-arming itself: the new one is later than it even if that job ran early. */
  afterBucket = Number.NEGATIVE_INFINITY,
): Promise<void> => {
  const bucket = Math.max(
    Math.floor(now / BUSY_DRAIN_INTERVAL_MS) + 1,
    afterBucket + 1,
  )
  await webhookDeliveryQueue.add(
    WebhookDeliveryJobAction.busyDrain,
    {
      type: WebhookDeliveryJobAction.busyDrain,
      data: { ...input, bucket },
    },
    {
      ...WEBHOOK_DELIVERY_JOB_OPTIONS,
      jobId: `webhook-busy-${input.webhookId}-${bucket}`,
      delay: Math.max(0, bucket * BUSY_DRAIN_INTERVAL_MS - now),
    },
  )
}

/**
 * One resume job per webhook and pause, delayed until the pause ends (the id
 * carries `pausedUntil`, so enqueuing it twice is a no-op and a later pause
 * gets its own). Best effort: the sweeper wakes the rows if it is lost.
 */
export const enqueueWebhookResume = async (input: {
  pausedUntil: Date
  webhookId: string
  workspaceId: string
  /** The one re-enqueue of a resume that ran early (clock skew): own id, delayed by `delayMs`. */
  isRewake?: boolean
  delayMs?: number
}): Promise<void> => {
  const { pausedUntil, webhookId, workspaceId, isRewake = false } = input
  await webhookDeliveryQueue.add(
    WebhookDeliveryJobAction.resume,
    {
      type: WebhookDeliveryJobAction.resume,
      data: {
        pausedUntil: pausedUntil.toISOString(),
        webhookId,
        workspaceId,
        ...(isRewake && { isRewake }),
      },
    },
    {
      ...WEBHOOK_DELIVERY_JOB_OPTIONS,
      jobId: `webhook-resume-${webhookId}-${pausedUntil.getTime()}${isRewake ? "-rewake" : ""}`,
      delay:
        input.delayMs ??
        Math.max(0, pausedUntil.getTime() - Date.now()) + DELAYED_WAKE_SLACK_MS,
    },
  )
}

/**
 * The next drain batch of a webhook, after `after`. The id carries the cursor,
 * so a drain asked for twice at one position is one job.
 */
export const enqueueWebhookDrain = async (
  input: {
    after: WebhookDrainCursor
    webhookId: string
    workspaceId: string
  },
  delayMs = 0,
): Promise<void> => {
  await webhookDeliveryQueue.add(
    WebhookDeliveryJobAction.drain,
    { type: WebhookDeliveryJobAction.drain, data: input },
    {
      ...WEBHOOK_DELIVERY_JOB_OPTIONS,
      jobId: `webhook-drain-${input.webhookId}-${input.after.id}`,
      delay: delayMs,
    },
  )
}

export * from "./redis-keys"
