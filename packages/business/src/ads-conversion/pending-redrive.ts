import { adsConversionEventRepository } from "@chatbotx.io/database/repositories"
import type { AdsConversionEventModel } from "@chatbotx.io/database/types"
import { integrationQueue } from "@chatbotx.io/worker-config"
import { adsConversionTerminalTransition } from "../conversions/terminal-transition"
import { logger } from "../logger"
import { metaCapiSweepErrors } from "../meta-conversions/failure-reason"
import { settleStaleLease } from "../meta-conversions/send-error-policy"
import { isLiveJobState } from "../meta-conversions/send-queue"
import { maxEventAgeMs, STALE_CLAIM_AFTER_MS } from "../meta-conversions/timing"
import { adsConversionSendJobId, enqueueSendConversionEvent } from "./shared"

/** Stale pending rows claimed (and expired rows ended) per run. */
export const ADS_REDRIVE_BATCH_SIZE = 500

/**
 * A pending row untouched this long has lost its job: the send job retries for
 * about eight minutes (5 attempts, 30 s exponential backoff) before it is
 * given up.
 */
export const ADS_REDRIVE_STALE_AFTER_MS = 10 * 60 * 1000

export type AdsRedriveSummary = {
  /** Pending rows past the window Meta accepts, ended as failed. */
  expired: number
  claimed: number
  enqueued: number
  /** Rows whose send job is still queued or running. */
  alive: number
  failed: number
  /** Stale `sending` leases whose request never started: given back and queued again. */
  staleReleased: number
  /** Stale `sending` leases whose request may have reached Meta: ended as `outcomeUnknown`, never sent again. */
  staleEnded: number
}

/**
 * Ends pending rows older than the window Meta accepts: the send never reached
 * a terminal state (a blocked owner or a gone integration returns without one),
 * and Meta would reject it by `event_time` anyway. They end `failed` through the
 * terminal transition, so history and stats are written, with the same
 * compare-and-set a send uses: a send that wins the race stays `sent`. The
 * Auto send status has no `expired` value, so like Meta's own pending expiry they end
 * `failed` with the `expired` marker, which the UI tells as "too old".
 */
async function expirePending(
  occurredBefore: Date,
  summary: AdsRedriveSummary,
): Promise<void> {
  const expired = await adsConversionEventRepository.listExpiredPending({
    occurredBefore,
    limit: ADS_REDRIVE_BATCH_SIZE,
  })
  for (const event of expired) {
    try {
      const ended = await adsConversionTerminalTransition({
        id: event.id,
        workspaceId: event.workspaceId,
        from: "pending",
        to: "failed",
        capiError: metaCapiSweepErrors.expired,
      })
      summary.expired += ended ? 1 : 0
    } catch (err) {
      summary.failed += 1
      logger.warn(
        { err, eventId: event.id, workspaceId: event.workspaceId },
        "ads conversion redrive: could not expire a pending event",
      )
    }
  }
}

/**
 * Queues the send job of a pending event unless one is still queued or running.
 * A finished job BullMQ still retains under the deterministic id would swallow
 * the add, so it is removed first. True when a job was queued.
 */
async function enqueueUnlessAlive(
  event: Pick<AdsConversionEventModel, "id" | "workspaceId">,
): Promise<boolean> {
  const job = await integrationQueue.getJob(adsConversionSendJobId(event.id))
  if (job && isLiveJobState(await job.getState())) {
    return false
  }
  await job?.remove()
  await enqueueSendConversionEvent(event)

  return true
}

/**
 * A lease older than the stale window belongs to a crashed worker. One whose
 * request never started cannot have reached Meta: it goes back to pending and is
 * queued again. One that had started may have, and Meta does not de-duplicate
 * these events, so it is never sent again: it ends as `outcomeUnknown`. Fenced
 * by the observed token, so a worker that finished in the meantime wins.
 */
async function sweepStaleSending(summary: AdsRedriveSummary): Promise<void> {
  const stale = await adsConversionEventRepository.listStaleSending({
    olderThanMs: STALE_CLAIM_AFTER_MS,
    limit: ADS_REDRIVE_BATCH_SIZE,
  })
  for (const event of stale) {
    const { claimToken } = event
    if (!claimToken) {
      continue
    }
    const lease = { id: event.id, workspaceId: event.workspaceId, claimToken }
    try {
      const outcome = await settleStaleLease({
        requestStarted: event.sendStartedAt !== null,
        releaseUnstarted: () =>
          adsConversionEventRepository.releaseClaim({
            ...lease,
            onlyUnstarted: true,
          }),
        requeue: async (released) => {
          await enqueueUnlessAlive(released)
        },
        endUnknown: () =>
          adsConversionTerminalTransition({
            ...lease,
            from: "sending",
            to: "failed",
            capiError: metaCapiSweepErrors.outcomeUnknown,
          }),
      })
      if (outcome === "released") {
        summary.staleReleased += 1
      } else if (outcome === "endedUnknown") {
        summary.staleEnded += 1
        logger.warn(
          { eventId: event.id, workspaceId: event.workspaceId },
          "ads conversion redrive: stale send lease ended as outcomeUnknown, not resent",
        )
      }
    } catch (err) {
      summary.failed += 1
      logger.warn(
        { err, eventId: event.id, workspaceId: event.workspaceId },
        "ads conversion redrive: could not settle a stale send lease",
      )
    }
  }
}

/**
 * Ends expired pending rows, settles stale send leases, then re-enqueues the send job of the stale ones
 * whose job is gone (an enqueue that failed after the row was stored, a crash, a
 * job given up after its retries). The claim commits before any enqueue and
 * moves the row's `updatedAt`, so concurrent sweepers take disjoint rows and a
 * row is not claimed again until it is stale once more. The job id is the
 * deterministic `ads-conversion-send-{eventId}`; a finished job BullMQ still
 * retains under that id would swallow the add, so it is removed first. The age
 * window is the business-messaging action source's `maxEventAgeDays`, the same
 * policy as the Meta sweep.
 */
export async function redriveStalePendingAdsConversionEvents(
  now: () => Date = () => new Date(),
): Promise<AdsRedriveSummary> {
  const at = now().getTime()
  // Auto send events are business-messaging events.
  const windowStart = new Date(at - maxEventAgeMs("business_messaging"))
  const summary: AdsRedriveSummary = {
    expired: 0,
    claimed: 0,
    enqueued: 0,
    alive: 0,
    failed: 0,
    staleReleased: 0,
    staleEnded: 0,
  }
  await expirePending(windowStart, summary)
  await sweepStaleSending(summary)

  const claimed = await adsConversionEventRepository.claimStalePending({
    staleBefore: new Date(at - ADS_REDRIVE_STALE_AFTER_MS),
    occurredAfter: windowStart,
    limit: ADS_REDRIVE_BATCH_SIZE,
  })
  summary.claimed = claimed.length

  for (const event of claimed) {
    try {
      if (await enqueueUnlessAlive(event)) {
        summary.enqueued += 1
      } else {
        summary.alive += 1
      }
    } catch (err) {
      summary.failed += 1
      logger.warn(
        { err, eventId: event.id, workspaceId: event.workspaceId },
        "ads conversion redrive: could not enqueue; retried when stale again",
      )
    }
  }

  if (Object.values(summary).some((count) => count > 0)) {
    logger.info({ ...summary }, "ads conversion redrive run")
  }
  return summary
}
