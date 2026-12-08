import {
  metaCapiDestinationRepository,
  metaCapiEventRepository,
} from "@chatbotx.io/database/repositories"
import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import { metaCapiTerminalTransition } from "../conversions/terminal-transition"
import { logger } from "../logger"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import { metaCapiSweepErrors } from "./failure-reason"
import { settleStaleLease } from "./send-error-policy"
import { enqueueSend, isSendJobLive } from "./send-queue"
import {
  maxEventAgeMs,
  STALE_CLAIM_AFTER_MS,
  STRANDED_PENDING_AFTER_MS,
  SWEEP_LIMIT,
} from "./timing"

type Event = MetaCapiEventModel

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
    await metaCapiTerminalTransition({
      ...lease,
      to: "failed",
      capiError,
    })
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

/**
 * A lease older than the stale window belongs to a crashed worker. One whose
 * request never started cannot have reached Meta: it goes back to pending and is
 * redriven. For one that had started, the request may or may not have reached
 * Meta, which does not de-duplicate business-messaging events, so the event is
 * never sent again: it ends as `outcomeUnknown`. Fenced by the observed token,
 * so a worker that finished in the meantime wins.
 */
const settleStaleSending = async (
  event: Event,
  testModeIntegrations: ReadonlySet<string>,
): Promise<void> => {
  const { claimToken } = event
  if (!claimToken) {
    return
  }
  const lease = { id: event.id, workspaceId: event.workspaceId, claimToken }
  const outcome = await settleStaleLease({
    requestStarted: event.sendStartedAt !== null,
    releaseUnstarted: () =>
      metaCapiEventRepository.releaseUnstartedClaim(lease),
    requeue: redrivePending,
    endUnknown: () =>
      metaCapiTerminalTransition({
        ...lease,
        to: "failed",
        capiError: metaCapiSweepErrors.outcomeUnknown,
        // The working row does not record whether the request carried a test code.
        // A crashed send is attributed from the destination's current test mode, so a
        // send that carried the Page-wide code is not reported as production. The
        // approximation: test mode switched on or off during the lease window (a few
        // minutes) can attribute the event the other way.
        carriedTestCode: testModeIntegrations.has(
          `${event.channel}:${event.integrationId}`,
        ),
      }),
  })
  if (outcome === "endedUnknown") {
    logger.warn(
      { eventId: event.id, workspaceId: event.workspaceId },
      "meta capi: stale send lease ended as outcomeUnknown, not resent",
    )
  } else if (outcome === "released") {
    logger.warn(
      { eventId: event.id, workspaceId: event.workspaceId },
      "meta capi: stale send lease never started, redriven",
    )
  }
}

const sweepPending = async (
  event: Event,
  now: Date,
  cache: ActiveWorkspaceCache,
): Promise<void> => {
  // The window runs from the earlier of receipt and the event's own time: Meta
  // rejects by `event_time`, and an in-store event may be received days after
  // the sale. For an ordinary event both are the same instant.
  const startedAt = Math.min(
    event.createdAt.getTime(),
    event.occurredAt.getTime(),
  )
  if (now.getTime() - startedAt > maxEventAgeMs(event.actionSource)) {
    await failPending(event, metaCapiSweepErrors.expired)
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
    sendingOlderThanMs: STALE_CLAIM_AFTER_MS,
    limit: SWEEP_LIMIT,
  })
  const cache: ActiveWorkspaceCache = new Map()
  // One batched read of the stale sends' destinations, never one per event.
  const testModeIntegrations =
    await metaCapiDestinationRepository.listWithTestCode(
      stranded
        .filter((event) => event.capiStatus === "sending")
        .map(({ workspaceId, channel, integrationId }) => ({
          workspaceId,
          channel,
          integrationId,
        })),
    )
  for (const event of stranded) {
    try {
      await (event.capiStatus === "sending"
        ? settleStaleSending(event, testModeIntegrations)
        : sweepPending(event, now, cache))
    } catch (error) {
      logger.warn(
        { err: error, eventId: event.id },
        "meta capi: stranded event could not be swept",
      )
    }
  }
}
