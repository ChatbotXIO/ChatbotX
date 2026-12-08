import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import {
  enqueueIntegrationJob,
  enqueueIntegrationJobs,
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"

type EventRef = Pick<MetaCapiEventModel, "id" | "workspaceId">

/** BullMQ job states in which a job will still run (a retained completed/failed job will not). */
const LIVE_JOB_STATES: ReadonlySet<string> = new Set([
  "waiting",
  "delayed",
  "active",
  "prioritized",
  "waiting-children",
])

export const isLiveJobState = (state: string): boolean =>
  LIVE_JOB_STATES.has(state)

/**
 * One id per `{event, generation}`; contains no `:` (BullMQ rejects it).
 * Generation 0 keeps the id jobs queued before generations existed carry, so a
 * job still live from a previous deploy deduplicates against it instead of
 * running beside it.
 */
export const sendJobId = (eventId: string, attempt: number): string =>
  attempt === 0
    ? `meta-capi-send-${eventId}`
    : `meta-capi-send-${eventId}-a${attempt}`

/**
 * Enqueues the send job of ONE generation. Enqueueing the same generation
 * twice reuses the job BullMQ already holds; a redrive first moves the event to
 * a new generation, so retained-job deduplication never swallows it.
 */
export const enqueueSend = async (
  event: EventRef,
  attempt: number,
): Promise<void> => {
  await enqueueIntegrationJob(
    {
      type: IntegrationJobAction.sendMetaCapiEvent,
      data: {
        metaCapiEventId: event.id,
        workspaceId: event.workspaceId,
        attempt,
      },
    },
    { jobId: sendJobId(event.id, attempt) },
  )
}

/** `enqueueSend` for many events in one round trip; each keeps its own generation's job id. */
export const enqueueSendBulk = async (
  events: (EventRef & { attempt: number })[],
): Promise<void> => {
  await enqueueIntegrationJobs(
    events.map((event) => ({
      job: {
        type: IntegrationJobAction.sendMetaCapiEvent,
        data: {
          metaCapiEventId: event.id,
          workspaceId: event.workspaceId,
          attempt: event.attempt,
        },
      },
      opts: { jobId: sendJobId(event.id, event.attempt) },
    })),
  )
}

/** Whether the job of this generation can still run (so no redrive is needed). */
export const isSendJobLive = async (
  eventId: string,
  attempt: number,
): Promise<boolean> => {
  const job = await integrationQueue.getJob(sendJobId(eventId, attempt))
  return job ? isLiveJobState(await job.getState()) : false
}

/**
 * Backpressure for the file import. The integration queue carries every channel's
 * jobs, so an import of 100,000 rows must not bury it: past this many waiting
 * jobs the import stops and requeues itself (see `CONTINUATION_DELAY_MS` in the
 * import service) instead of holding a worker slot.
 */
export const SEND_QUEUE_BACKLOG_LIMIT = 5000

export type SendCapacityOptions = { limit?: number }

/** Whether the send queue has room for more sends (at most `limit` jobs waiting). */
export const sendQueueHasRoom = async (
  options: SendCapacityOptions = {},
): Promise<boolean> =>
  (await integrationQueue.getWaitingCount()) <=
  (options.limit ?? SEND_QUEUE_BACKLOG_LIMIT)
