import {
  clearExpiredAutoTakenWatches,
  inboxService,
  listStaleReplyWatches,
  type StaleReplyWatch,
  settleWatchFlagged,
} from "@chatbotx.io/business"
import {
  enqueueMetaReplyWatch,
  hasMetaReplyWatchJob,
} from "@chatbotx.io/worker-config"
import { isBlockedWorkspace } from "../lib/is-blocked-workspace"
import { logger } from "../lib/logger"
import { runSweepExclusive } from "../lib/sweep-exclusive"

const RECOVERY_LOCK_KEY = "schedule:recover-reply-watches"
const RETENTION_LOCK_KEY = "schedule:purge-reply-watches"
/** The locks renew while a run works; these only bound a crashed holder. */
const RECOVERY_LOCK_TIMEOUT_SECONDS = 240
const RETENTION_LOCK_TIMEOUT_SECONDS = 1800
/** A watch is armed with its job; one still `pending` this long after the 5 minute delay has lost its job. */
const STALE_AFTER_MS = 6 * 60 * 1000
const SWEEP_BATCH_SIZE = 500
/** Pages one run reads (10 000 watches); older ones still waiting are reached by the next run. */
const SWEEP_MAX_PAGES = 20
const RETENTION_MAX_BATCHES = 200

/**
 * A `pending` watch whose job is missing (the enqueue after arming failed, or
 * the job was lost): queues it again, to run now. The replay payload lived only
 * in the lost job, so this one has none: the take still happens, nothing is
 * replayed, and the thread ends `flagged` ("Taken over - please reply"). A watch
 * whose job exists in any state is left alone (a failed job is kept a day; the
 * next run after that queues it again). The job of a blocked workspace is a
 * no-op that leaves the watch `pending`, so that watch is settled `flagged`
 * instead of queued again and again. Idempotent: the job id is the watch's
 * generation, so two runs cannot queue two jobs.
 */
const requeueIfJobMissing = async (
  watch: StaleReplyWatch,
  workspaceIdByInbox: Map<string, string | null>,
): Promise<boolean> => {
  if (await hasMetaReplyWatchJob(watch.contactInboxId, watch.generation)) {
    return false
  }
  if (!workspaceIdByInbox.has(watch.inboxId)) {
    const inbox = await inboxService.find({ where: { id: watch.inboxId } })
    workspaceIdByInbox.set(watch.inboxId, inbox?.workspaceId ?? null)
  }
  const workspaceId = workspaceIdByInbox.get(watch.inboxId)
  if (!workspaceId) {
    return false
  }
  if (await isBlockedWorkspace(workspaceId)) {
    await settleWatchFlagged({
      workspaceId,
      contactInboxId: watch.contactInboxId,
      generation: watch.generation,
    })
    return false
  }
  await enqueueMetaReplyWatch(
    {
      workspaceId,
      inboxId: watch.inboxId,
      contactInboxId: watch.contactInboxId,
      contactId: watch.contactId,
      generation: watch.generation,
    },
    { delayMs: 0 },
  )
  return true
}

/** Every 5 minutes: re-queues the jobs of stale `pending` reply watches (bounded pages, oldest id first). */
export async function recoverStaleReplyWatches(
  now = new Date(),
): Promise<void> {
  await runSweepExclusive(
    RECOVERY_LOCK_KEY,
    RECOVERY_LOCK_TIMEOUT_SECONDS,
    async () => {
      const armedBefore = new Date(now.getTime() - STALE_AFTER_MS)
      const workspaceIdByInbox = new Map<string, string | null>()
      let requeued = 0
      let afterId: string | undefined
      for (let page = 0; page < SWEEP_MAX_PAGES; page += 1) {
        const watches = await listStaleReplyWatches({
          armedBefore,
          afterId,
          limit: SWEEP_BATCH_SIZE,
        })
        for (const watch of watches) {
          try {
            if (await requeueIfJobMissing(watch, workspaceIdByInbox)) {
              requeued += 1
            }
          } catch (err) {
            logger.error(
              { err, contactInboxId: watch.contactInboxId },
              "Reply watch recovery step failed",
            )
          }
        }
        const last = watches.at(-1)
        if (watches.length < SWEEP_BATCH_SIZE || !last) {
          break
        }
        afterId = last.contactInboxId
      }
      if (requeued > 0) {
        logger.info({ requeued }, "recoverStaleReplyWatches: jobs queued again")
      }
    },
  )
}

/**
 * Daily: clears the `autoTaken` outcomes older than 7 days, a bounded batch at a
 * time until one comes back short (the partial index holds only rows with an
 * outcome, so no batch scans the table).
 */
export async function clearExpiredReplyWatchOutcomes(
  now = new Date(),
): Promise<void> {
  await runSweepExclusive(
    RETENTION_LOCK_KEY,
    RETENTION_LOCK_TIMEOUT_SECONDS,
    async () => {
      let cleared = 0
      for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch += 1) {
        const count = await clearExpiredAutoTakenWatches({
          now,
          limit: SWEEP_BATCH_SIZE,
        })
        cleared += count
        if (count < SWEEP_BATCH_SIZE) {
          break
        }
      }
      if (cleared > 0) {
        logger.info({ cleared }, "clearExpiredReplyWatchOutcomes: cleared")
      }
    },
  )
}
