import { tiktokEventsRepository } from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import { queueTiktokEventSend } from "./record-event"

/** A pending event untouched this long may have lost its send job. */
export const TIKTOK_STRANDED_PENDING_AFTER_MS = 10 * 60 * 1000

/** TikTok's Events API refuses an event whose `event_time` is older than this. */
export const TIKTOK_MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000

const SWEEP_LIMIT = 200

/** One owner check per workspace per run, not per event. */
type ActiveWorkspaceCache = Map<string, Promise<boolean>>

const isWorkspaceActive = (
  workspaceId: string,
  cache: ActiveWorkspaceCache,
): Promise<boolean> => {
  let active = cache.get(workspaceId)
  if (!active) {
    active = resolveWorkspaceFreezeReasonById(workspaceId).then(
      ({ freezeReason }) => freezeReason === null,
    )
    cache.set(workspaceId, active)
  }
  return active
}

/**
 * Rescues `pending` TikTok events whose send job is gone (the enqueue failed,
 * or a worker crashed): one past TikTok's age limit ends `failed`, any other
 * gets its send queued again (`queueTiktokEventSend` leaves a live job alone).
 * A blocked workspace's events wait. Every row looked at is touched, so a wall
 * of rows that need no work cannot fill the next batch. One bounded pass.
 */
export const sweepStrandedTiktokEvents = async (
  now: Date = new Date(),
): Promise<void> => {
  const stranded = await tiktokEventsRepository.listStalePending({
    olderThan: new Date(now.getTime() - TIKTOK_STRANDED_PENDING_AFTER_MS),
    limit: SWEEP_LIMIT,
  })
  const cache: ActiveWorkspaceCache = new Map()
  for (const event of stranded) {
    try {
      if (now.getTime() - event.createdAt.getTime() > TIKTOK_MAX_EVENT_AGE_MS) {
        await tiktokEventsRepository.setEventStatus({
          id: event.id,
          workspaceId: event.workspaceId,
          status: "failed",
          error: "expired",
        })
        continue
      }
      if (await isWorkspaceActive(event.workspaceId, cache)) {
        await queueTiktokEventSend(event)
      }
      await tiktokEventsRepository.touchPending(event)
    } catch (error) {
      logger.warn(
        { err: error, eventRowId: event.id },
        "[tiktok-events] stranded event could not be swept",
      )
    }
  }
}
