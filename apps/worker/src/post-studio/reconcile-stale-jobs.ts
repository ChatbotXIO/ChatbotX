import { aiMediaJobService, socialPostPlanService } from "@chatbotx.io/business"
import {
  AI_MEDIA_JOB_RESULT_UNKNOWN,
  AI_MEDIA_JOB_WORKER_UNAVAILABLE,
  aiMediaJobKindPolicy,
  isAiMediaJobAbandoned,
} from "@chatbotx.io/database/partials"
import type { StaleAiMediaJob } from "@chatbotx.io/database/repositories"
import {
  enqueuePostStudioJob,
  postStudioActionByMediaKind,
} from "@chatbotx.io/worker-config"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../lib/logger"

/** Rows read per round trip; the tick reads at most `MAX_BATCHES` of them. */
const STALE_BATCH = 100
const MAX_BATCHES = 5
/** Plans a tick takes up again; a plan is one job at a time, so a few per minute is plenty. */
const MAX_STALLED_PLANS = 10

type StaleDecision<Action extends string> =
  | { to: "requeue"; action: Action }
  | { to: "fail"; errorCode: string }

const fail = (errorCode: string): { to: "fail"; errorCode: string } => ({
  to: "fail",
  errorCode,
})

/**
 * What one overdue row needs, by its kind's policy (`aiMediaJobKindPolicy`),
 * never by naming a kind here.
 * - `queued` that no worker claimed: enqueue again, unless it has waited so
 *   long since it entered the queue that the worker is missing, not slow (readers already treat that as
 *   failed).
 * - `running` whose lease ran out (the worker died): paid work is resumed only
 *   if the provider's task id was stored (the run then only polls); without it
 *   nobody knows whether the provider has the request, so it is NOT submitted
 *   again. Unpaid work runs again. Either way at most `maxClaims` claims.
 */
export function decideStaleJob<Action extends string>(
  job: Pick<
    StaleAiMediaJob,
    | "attempt"
    | "kind"
    | "leaseExpiresAt"
    | "providerTaskId"
    | "queuedAt"
    | "status"
  >,
  now: Date,
  actionByKind: Partial<Record<StaleAiMediaJob["kind"], Action>>,
): StaleDecision<Action> {
  const policy = aiMediaJobKindPolicy[job.kind]
  const action = actionByKind[job.kind]
  if (job.status === "queued") {
    return isAiMediaJobAbandoned(job, now) || !action
      ? fail(AI_MEDIA_JOB_WORKER_UNAVAILABLE)
      : { to: "requeue", action }
  }
  if (policy.paid && !job.providerTaskId) {
    return fail(AI_MEDIA_JOB_RESULT_UNKNOWN)
  }
  if (job.attempt >= policy.maxClaims || !action) {
    return fail(AI_MEDIA_JOB_WORKER_UNAVAILABLE)
  }
  return { to: "requeue", action }
}

async function settleStaleJob(job: StaleAiMediaJob, now: Date): Promise<void> {
  const decision = decideStaleJob(job, now, postStudioActionByMediaKind)
  if (decision.to === "fail") {
    // Only the sweeper whose write lands logs; the others lost the race.
    if (await aiMediaJobService.failStale({ job, now, ...decision })) {
      logger.warn(
        { jobId: job.id, kind: job.kind, errorCode: decision.errorCode },
        "Stale AI media job failed",
      )
    }
    return
  }
  // Written before enqueued, so a lost enqueue leaves a `queued` row that the
  // next tick finds again once its new grace period has run out.
  if (await aiMediaJobService.requeueStale({ job, now })) {
    await enqueuePostStudioJob({
      action: decision.action,
      // The claim generation the row has now: the dead worker's job carries
      // the one before, so this id is not dropped behind it.
      attempt: job.attempt,
      jobId: job.id,
      workspaceId: job.workspaceId,
    })
    logger.info(
      { jobId: job.id, kind: job.kind, attempt: job.attempt },
      "Stale AI media job enqueued again",
    )
  }
}

/**
 * Runs every minute (`register-schedules.ts`). Writes the conclusion the
 * readers already draw at read time (a lost worker, a job nobody claimed) and
 * re-enqueues what can still be saved. Bounded: a few batches per tick, and
 * safe beside another sweeper because every write is conditional on the row
 * still being overdue.
 */
export async function reconcileStaleAiMediaJobs(
  now: Date = new Date(),
): Promise<void> {
  await reconcileMediaJobs(now)
  await reconcileStalledPlans()
}

/**
 * A content plan whose drafting job died (its lease ran out and nothing renews
 * it) is taken up again: ended when it has nothing left to write, otherwise
 * released and started with a new job. Bounded, and safe beside another sweeper
 * (every write is conditional on the plan still being stalled).
 */
async function reconcileStalledPlans(): Promise<void> {
  try {
    const restarted = await socialPostPlanService.reconcileStalled({
      limit: MAX_STALLED_PLANS,
    })
    if (restarted > 0) {
      logger.info({ restarted }, "Stalled plan drafts started again")
    }
  } catch (err) {
    logger.error(
      { err: normalizeError(err) },
      "Reconciling stalled plan drafts failed",
    )
  }
}

async function reconcileMediaJobs(now: Date): Promise<void> {
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const stale = await aiMediaJobService.findStale({
      limit: STALE_BATCH,
      now,
    })
    for (const job of stale) {
      try {
        await settleStaleJob(job, now)
      } catch (err) {
        logger.error(
          { err: normalizeError(err), jobId: job.id },
          "Reconciling a stale AI media job failed",
        )
      }
    }
    if (stale.length < STALE_BATCH) {
      return
    }
  }
}
