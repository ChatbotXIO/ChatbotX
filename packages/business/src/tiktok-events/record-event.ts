import type { InsertTiktokConversionEventInput } from "@chatbotx.io/database/repositories"
import { tiktokEventsRepository } from "@chatbotx.io/database/repositories"
import type { TiktokConversionEventModel } from "@chatbotx.io/database/types"
import {
  enqueueIntegrationJob,
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../logger"

/** BullMQ job ids contain no `:`. */
export const tiktokSendJobId = (eventRowId: string) =>
  `tiktok-event-send-${eventRowId}`

/**
 * Where one TikTok event stands after `recordTiktokEvent`:
 * - `queued`: its send job is waiting or running.
 * - `recorded`: it is stored, but its send job could not be queued; the
 *   stranded-send sweeper queues it (`sweepStrandedTiktokEvents`).
 * - `sent` / `failed` / `skipped`: an earlier record of the same event already
 *   finished that way; nothing new is sent.
 */
export type TiktokEventState =
  | "queued"
  | "recorded"
  | "sent"
  | "failed"
  | "skipped"

export type TiktokEventRecord = {
  state: TiktokEventState
  eventRowId: string
  /** False when the event id was already recorded (a repeat or a concurrent run). */
  created: boolean
}

type EventRef = Pick<TiktokConversionEventModel, "id" | "workspaceId">

/** BullMQ job states in which a job will still run (a retained completed/failed job will not). */
const LIVE_JOB_STATES: ReadonlySet<string> = new Set([
  "waiting",
  "delayed",
  "active",
  "prioritized",
  "waiting-children",
])

/**
 * Queues the send of a `pending` event. A retained finished job with the same
 * id would swallow the add, so one that can no longer run is removed first.
 * Answers whether the job is now live; never throws.
 */
export const queueTiktokEventSend = async (
  event: EventRef,
): Promise<boolean> => {
  const jobId = tiktokSendJobId(event.id)
  try {
    const existing = await integrationQueue.getJob(jobId)
    if (existing) {
      if (LIVE_JOB_STATES.has(await existing.getState())) {
        return true
      }
      await existing.remove()
    }
    await enqueueIntegrationJob(
      {
        type: IntegrationJobAction.sendTiktokConversionEvent,
        data: {
          tiktokConversionEventId: event.id,
          workspaceId: event.workspaceId,
        },
      },
      { jobId },
    )
    return true
  } catch (err) {
    logger.warn(
      { err, eventRowId: event.id, workspaceId: event.workspaceId },
      "[tiktok-events] could not queue the send; the sweeper will retry",
    )
    return false
  }
}

const stateOfExisting = async (
  row: TiktokConversionEventModel,
): Promise<TiktokEventState> => {
  if (row.status !== "pending") {
    return row.status
  }
  return (await queueTiktokEventSend(row)) ? "queued" : "recorded"
}

/**
 * The one way a TikTok event is recorded and sent, for an order's `Purchase`
 * and a flow step's event alike. An event id is recorded once (the
 * `(workspaceId, eventId)` key): a repeat reports how the first record stands,
 * and a repeat of a `pending` one whose send job is gone queues it again. A
 * new event is stored `pending`, then its send is queued; a failed enqueue
 * leaves it `recorded` for the sweeper, never lost.
 *
 * `build` runs only for a new event id, so the payload (and its contact and
 * workspace reads) is never built for a repeat. It answers the row to insert,
 * or a refusal the caller passes on. Throws only on a database failure.
 */
export async function recordTiktokEvent<TRefusal>(input: {
  workspaceId: string
  eventId: string
  build: () => Promise<
    | {
        insert: Omit<
          InsertTiktokConversionEventInput,
          "workspaceId" | "eventId"
        >
      }
    | { refused: TRefusal }
  >
}): Promise<TiktokEventRecord | { refused: TRefusal }> {
  const key = { workspaceId: input.workspaceId, eventId: input.eventId }
  const existing = await tiktokEventsRepository.findEventByEventId(key)
  if (existing) {
    return {
      state: await stateOfExisting(existing),
      eventRowId: existing.id,
      created: false,
    }
  }
  const built = await input.build()
  if ("refused" in built) {
    return built
  }
  const row = await tiktokEventsRepository.insertEvent({
    ...built.insert,
    ...key,
  })
  if (!row) {
    // A concurrent run recorded it first; report how that record stands.
    const raced = await tiktokEventsRepository.findEventByEventId(key)
    if (!raced) {
      throw new Error("TikTok event vanished after a conflicting insert")
    }
    return {
      state: await stateOfExisting(raced),
      eventRowId: raced.id,
      created: false,
    }
  }
  return {
    state: (await queueTiktokEventSend(row)) ? "queued" : "recorded",
    eventRowId: row.id,
    created: true,
  }
}
