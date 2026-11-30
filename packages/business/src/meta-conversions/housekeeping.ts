import { metaCapiEventRepository } from "@chatbotx.io/database/repositories"
import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import { logger } from "../logger"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import { metaCapiSweepErrors } from "./failure-reason"
import { enqueueSend, isSendJobLive } from "./send-queue"
import {
  PENDING_EXPIRES_AFTER_MS,
  STALE_CLAIM_AFTER_MS,
  STRANDED_PENDING_AFTER_MS,
  SWEEP_LIMIT,
} from "./timing"

type Event = MetaCapiEventModel

/** Stored when the sweep ends a pending manual event; reads as `deliveryFailed`. */
const MANUAL_NOT_DELIVERED_ERROR = "manualEventNotDelivered"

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
 * Ends a pending event without a send: claims its generation first so a job
 * that runs at the same moment finds nothing to claim.
 */
const failPending = async (event: Event, capiError: string): Promise<void> => {
  const lease = {
    id: event.id,
    workspaceId: event.workspaceId,
    claimToken: crypto.randomUUID(),
  }
  const claimed = await metaCapiEventRepository.claimForSending({
    ...lease,
    attempt: event.attempt,
  })
  if (claimed) {
    await metaCapiEventRepository.finishSending({
      ...lease,
      to: "failed",
      capiError,
    })
  }
}

/**
 * A lease older than the stale window belongs to a crashed worker, and the
 * request may or may not have reached Meta. Meta does not de-duplicate
 * business-messaging events, so the event is never sent again: it ends as
 * `outcomeUnknown`. Fenced by the observed token, so a worker that finished in
 * the meantime wins.
 */
const failStaleSending = async (event: Event): Promise<void> => {
  if (!event.claimToken) {
    return
  }
  const finished = await metaCapiEventRepository.finishSending({
    id: event.id,
    workspaceId: event.workspaceId,
    claimToken: event.claimToken,
    to: "failed",
    capiError: metaCapiSweepErrors.outcomeUnknown,
  })
  if (finished) {
    logger.warn(
      { eventId: event.id, workspaceId: event.workspaceId },
      "meta capi: stale send lease ended as outcomeUnknown, not resent",
    )
  }
}

const redrivePending = async (event: Event): Promise<void> => {
  const redriven = await metaCapiEventRepository.redrive({
    id: event.id,
    workspaceId: event.workspaceId,
    expectedAttempt: event.attempt,
  })
  if (redriven) {
    await enqueueSend(redriven, redriven.attempt)
  }
}

const sweepPending = async (
  event: Event,
  now: Date,
  cache: ActiveWorkspaceCache,
): Promise<void> => {
  if (now.getTime() - event.createdAt.getTime() > PENDING_EXPIRES_AFTER_MS) {
    await failPending(event, metaCapiSweepErrors.expired)
    return
  }
  // A manual event must never be redriven through the queue: the manual path
  // inserts its rows already claimed, so one is never pending. This branch only
  // guards against future misuse, ending such a row instead of sending it.
  if (event.source === "manual") {
    await failPending(event, MANUAL_NOT_DELIVERED_ERROR)
    return
  }
  // Rotate rows that are fine (live job) or deliberately skipped (blocked
  // owner) behind the rows that still need work, so they cannot occupy the
  // window run after run.
  if (
    (await isSendJobLive(event.id, event.attempt)) ||
    !(await isWorkspaceActive(event.workspaceId, cache))
  ) {
    await metaCapiEventRepository.touchStranded(event)
    return
  }
  await redrivePending(event)
}

/**
 * Finds events whose send job is gone (lost enqueue, crashed worker) and ends
 * or moves them: a stale `sending` row becomes `outcomeUnknown`, a pending row
 * past the attribution window `expired`, any other pending row without a live
 * job a new generation with a new job. One bounded pass per run.
 */
export const sweepStrandedMetaCapiEvents = async (
  now: Date = new Date(),
): Promise<void> => {
  const stranded = await metaCapiEventRepository.listStranded({
    pendingOlderThan: new Date(now.getTime() - STRANDED_PENDING_AFTER_MS),
    sendingOlderThan: new Date(now.getTime() - STALE_CLAIM_AFTER_MS),
    limit: SWEEP_LIMIT,
  })
  const cache: ActiveWorkspaceCache = new Map()
  for (const event of stranded) {
    try {
      await (event.capiStatus === "sending"
        ? failStaleSending(event)
        : sweepPending(event, now, cache))
    } catch (error) {
      logger.warn(
        { err: error, eventId: event.id },
        "meta capi: stranded event could not be swept",
      )
    }
  }
}
