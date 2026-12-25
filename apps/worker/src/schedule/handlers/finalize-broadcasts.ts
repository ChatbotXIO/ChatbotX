import {
  type BroadcastAwaitingFinalization,
  broadcastService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import type { BroadcastTerminalStatus } from "@chatbotx.io/database/partials"
import {
  isBroadcastOutcomeGraceElapsed,
  resolveBroadcastTerminalStatus,
} from "@chatbotx.io/database/partials"
import { distributedLock } from "@chatbotx.io/redis"
import {
  type BroadcastContactSendKind,
  broadcastContactSendJobId,
  broadcastContactSendKinds,
  chatQueue,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"

const LOCK_KEY = "schedule:finalize-broadcasts"
const AUDIT_SOURCE = "schedule:finalizeBroadcasts"
const LOCK_TTL_SECONDS = 55
const MAX_MISSING_CONTACTS_FOR_THRESHOLD = 100
const MISSING_RATE_THRESHOLD = 0.01
/**
 * Recipients without an outcome whose send jobs are looked up, per broadcast
 * and finalization run. Up to this many, every one is checked; beyond it only
 * a sample is.
 * Missing an unchecked queued job only reports the broadcast finished early:
 * the send guards let a finalized broadcast's queued work run.
 */
const QUEUED_SEND_CHECK_LIMIT = 200
/**
 * Job lookups run at once (recipients × send kinds × dispatch epochs), so a
 * broadcast resumed many times cannot fan out unbounded Redis calls; a
 * broadcast with a queued job usually stops after the first round.
 */
const QUEUED_SEND_LOOKUP_BATCH = 100

/**
 * A job lookup by id: one hash read. `getJobState` is avoided on purpose: for
 * a missing id it scans the queue's waiting lists, which hold every job of a
 * backed-up queue.
 */
type SendJobLookup = {
  getJob: (jobId: string) => Promise<{ finishedOn?: number } | undefined>
}

const SEND_JOB_QUEUES: Record<BroadcastContactSendKind, SendJobLookup> = {
  flow: integrationQueue,
  template: chatQueue,
}

/**
 * Finalization is the single terminal owner for a broadcast, so it is also the
 * single place the terminal audit entry is emitted. Keyed by the resolved
 * status so adding a terminal status forces an entry here instead of growing a
 * ternary chain.
 */
const TERMINAL_AUDIT: Record<
  BroadcastTerminalStatus,
  { action: string; detail: (broadcastId: string) => string }
> = {
  sent: {
    action: "broadcast_sent",
    detail: (broadcastId) => `sent a broadcast (#${broadcastId})`,
  },
  failed: {
    action: "broadcast_failed",
    detail: (broadcastId) => `broadcast failed (#${broadcastId})`,
  },
}

/** A job that exists and has not finished: waiting, delayed, retrying or active. */
const isUnfinishedJob = async (
  queue: SendJobLookup,
  jobId: string,
): Promise<boolean> => {
  const job = await queue.getJob(jobId)
  return job !== undefined && job.finishedOn === undefined
}

/**
 * Whether a recipient without an outcome may still get one: a send job of
 * either kind, from any dispatch epoch (a job handed off before a stop/resume
 * still runs after it), is unfinished. Finalizing then would report the
 * broadcast finished while it is still sending — and take the Stop action
 * away, which only a `sending` broadcast offers.
 */
const hasQueuedSendJob = async (
  broadcast: BroadcastAwaitingFinalization,
): Promise<boolean> => {
  const contactIds = await broadcastService.listUnresolvedRecipientContactIds({
    broadcastId: broadcast.id,
    limit: QUEUED_SEND_CHECK_LIMIT,
  })
  const epochs = Array.from(
    { length: broadcast.resumeCount + 1 },
    (_, epoch) => epoch,
  )
  const lookups = contactIds.flatMap((contactId) =>
    broadcastContactSendKinds.options.flatMap((kind) =>
      epochs.map((epoch) => ({
        queue: SEND_JOB_QUEUES[kind],
        jobId: broadcastContactSendJobId(broadcast.id, contactId, kind, epoch),
      })),
    ),
  )

  for (
    let start = 0;
    start < lookups.length;
    start += QUEUED_SEND_LOOKUP_BATCH
  ) {
    const round = lookups.slice(start, start + QUEUED_SEND_LOOKUP_BATCH)
    const unfinished = await Promise.all(
      round.map(({ queue, jobId }) => isUnfinishedJob(queue, jobId)),
    )
    if (unfinished.some(Boolean)) {
      return true
    }
  }
  return false
}

/**
 * Resolves `sending → sent | failed` for broadcasts whose hand-off completed,
 * once every recipient has an outcome (within the existing tolerance) or the
 * outcome grace window elapsed — but not while a recipient without an outcome
 * still has its send job queued. Terminal writes are conditional on the row
 * still being `sending` in the inspected dispatch epoch with hand-off set, so
 * concurrent runs cannot double-apply.
 * A thrown error leaves every row untouched; the next minute's run retries.
 */
export const finalizeBroadcasts = async () =>
  distributedLock.runExclusive({
    key: LOCK_KEY,
    timeoutInSeconds: LOCK_TTL_SECONDS,
    fn: async () => {
      const broadcasts = await broadcastService.listAwaitingFinalization()
      const now = new Date()
      let finalized = 0
      let failed = 0

      for (const broadcast of broadcasts) {
        const total = broadcast.contactCount
        const hasContacts = total !== null && total > 0

        // Legacy/edge rows hand off with a null or zero contactCount; there is
        // nothing to count outcomes for, so treat them as immediately complete
        // and let resolveBroadcastTerminalStatus (which already maps this
        // input to "sent") settle the status below.
        let outcomes = hasContacts
          ? await broadcastService.countRecipientOutcomes({
              broadcastId: broadcast.id,
            })
          : { completed: 0, failed: 0 }
        const missingCount = hasContacts ? total - outcomes.completed : 0
        const isMissingThreshold =
          hasContacts &&
          missingCount <= MAX_MISSING_CONTACTS_FOR_THRESHOLD &&
          missingCount / total <= MISSING_RATE_THRESHOLD
        const isComplete =
          !hasContacts || outcomes.completed >= total || isMissingThreshold
        const graceElapsed = isBroadcastOutcomeGraceElapsed({
          handoffCompletedAt: broadcast.handoffCompletedAt,
          now,
        })

        if (!(isComplete || graceElapsed)) {
          continue
        }

        // Wait for send jobs still in the queue, so the broadcast is not
        // reported finished (and loses its Stop action) before they run; a
        // lost job no longer exists and does not hold the broadcast.
        if (missingCount > 0) {
          if (await hasQueuedSendJob(broadcast)) {
            continue
          }
          // A job may have finished while it was looked up: resolve from
          // outcomes read after the lookup, not before it.
          outcomes = await broadcastService.countRecipientOutcomes({
            broadcastId: broadcast.id,
          })
        }

        const status = resolveBroadcastTerminalStatus({
          contactCount: total,
          failedCount: outcomes.failed,
        })
        const applied = await broadcastService.completeSending({
          broadcastId: broadcast.id,
          resumeCount: broadcast.resumeCount,
          status,
        })
        if (!applied) {
          continue
        }

        // `completeSending` is conditional on the row still being `sending`, so
        // a losing racer returns false above and never double-audits.
        const audit = TERMINAL_AUDIT[status]
        await auditService.record({
          action: audit.action,
          detail: audit.detail(broadcast.id),
          workspaceId: broadcast.workspaceId,
          source: AUDIT_SOURCE,
        })

        if (status === "failed") {
          failed++
        } else {
          finalized++
        }
      }

      logger.info({ finalized, failed }, "finalizeBroadcasts completed")
      return { skipped: false, finalized, failed }
    },
  })
