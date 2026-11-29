import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import {
  enqueueIntegrationJob,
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

/** Whether the job of this generation can still run (so no redrive is needed). */
export const isSendJobLive = async (
  eventId: string,
  attempt: number,
): Promise<boolean> => {
  const job = await integrationQueue.getJob(sendJobId(eventId, attempt))
  return job ? LIVE_JOB_STATES.has(await job.getState()) : false
}
