import { modelFailureFacts } from "@chatbotx.io/ai"
import { asProviderFailure, writeSeriesRun } from "@chatbotx.io/ai/post-studio"
import {
  AI_DAILY_LIMIT_CODE,
  AI_SERIES_PREPARE_MAX_ATTEMPTS,
  aiSeriesService,
  type ClaimedPreparation,
  type SeriesRunOps,
  type StudioRun,
  socialPostAiSeriesRunService,
} from "@chatbotx.io/business"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  enqueuePrepareAiSeriesRun,
  type PostStudioJobData,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import {
  codeOf,
  isAiNotConnected,
  isAiUnavailable,
  isWaitingCode,
  RATE_LIMIT_MAX_WAITS,
  RATE_LIMIT_WAIT_MS,
  resolveCountedWriteModel,
} from "../guarded-model"

/** What a run is marked with when the error has no code of its own. */
const PREPARE_FAILED_CODE = "prepareFailed"
/**
 * A run that was claimed more times than it may be (a worker died, an edit
 * released it): the attempts ran out, which says nothing about the AI.
 */
export const PREPARE_ATTEMPTS_EXHAUSTED_CODE = "prepareAttemptsExhausted"
/** The page's destinations are gone: a retry cannot change that. */
const VALIDATION_CODE = "validation"

export type PrepareAiSeriesRunDeps = {
  /** Queues the same claim again, later (see `enqueuePrepareAiSeriesRun`). */
  enqueueLater: typeof enqueuePrepareAiSeriesRun
  /** The model call bound to the workspace's AI; throws when none is usable (nothing is paid for then). */
  prepare: (workspaceId: string, paid: () => void) => Promise<SeriesRunOps>
}

const prepareOps = async (
  workspaceId: string,
  paid: () => void,
): Promise<SeriesRunOps> => {
  const model = await resolveCountedWriteModel(workspaceId, paid)
  return {
    writeSeriesRun: (input) =>
      asProviderFailure(() => writeSeriesRun({ ...input, model })),
  }
}

const defaultDeps: PrepareAiSeriesRunDeps = {
  enqueueLater: enqueuePrepareAiSeriesRun,
  prepare: prepareOps,
}

const claimOf = (data: PostStudioJobData["data"]): ClaimedPreparation | null =>
  data.claim
    ? {
        attempt: data.claim.attempt,
        fence: data.claim.fence,
        leaseToken: data.claim.leaseToken,
        recurrenceId: data.jobId,
        slot: new Date(data.claim.slot),
        workspaceId: data.workspaceId,
      }
    : null

/**
 * The guard key of one claim's paid call. It carries the attempt: a failure is
 * remembered by the guard for ten minutes, so a retry with the same key would
 * only replay it.
 */
const runOf = (
  claim: ClaimedPreparation,
  deps: PrepareAiSeriesRunDeps,
): StudioRun<SeriesRunOps> => ({
  actorId: `series:${claim.recurrenceId}`,
  choice: null,
  idempotencyKey: `series:${claim.recurrenceId}:${claim.slot.toISOString()}:${claim.attempt}`,
  prepare: (context) => deps.prepare(claim.workspaceId, context.paid),
})

/**
 * ONE job prepares ONE claimed run and ends: no sleeping, so the queue's only
 * worker slot is never held while a limit is waited out.
 *
 * - Start: the lease is renewed and the attempt is counted (`renewClaim`), by
 *   one conditional UPDATE on the claim's fence. A claim that was superseded
 *   while the job waited in the queue (a later claim, an edit, a pause) stops
 *   here, quietly, having counted nothing and called nothing.
 * - Attempts used up (`attempt` above the limit): the run is `prepareFailed`
 *   with `prepareAttemptsExhausted`, without a model call.
 * - The per-minute limit, or another call of the series in flight: the same
 *   claim is queued again with a delay (it keeps its attempt; its lease
 *   outlasts the waits). After one full window the claim is given up with its
 *   attempt given back (nothing was paid for): a later scan tries the run again
 *   while its slot is ahead.
 * - No AI connected, destinations gone: `prepareFailed` with the code at once
 *   (a retry cannot help).
 * - The day's limit, or an AI connection the provider refused: nothing was
 *   paid for and the seller (or tomorrow) fixes it, so the claim is given up
 *   with its attempt given back, like an exhausted wait: a later scan tries
 *   the run again while its slot is ahead.
 * - Any other failure: the claim is given up while tries are left (the next
 *   scan claims it again); on the last try the run is `prepareFailed` with the
 *   error's own code.
 * A lost claim (an edit, a pause) is given up by the service and ends quietly.
 */
export async function runPrepareAiSeriesRun(
  data: PostStudioJobData["data"],
  deps: PrepareAiSeriesRunDeps = defaultDeps,
): Promise<void> {
  const scanned = claimOf(data)
  if (!scanned) {
    logger.warn({ jobId: data.jobId }, "ai series: a job without its claim")
    return
  }
  const waits = data.waits ?? 0
  // A delayed re-run of a claim already counted must not count again.
  const claim = await aiSeriesService.renewClaim(scanned, {
    countAttempt: waits === 0,
  })
  if (!claim) {
    logger.info(
      { recurrenceId: scanned.recurrenceId },
      "ai series: the claim was superseded before its job started",
    )
    await aiSeriesService.releaseClaim(scanned)
    return
  }
  if (claim.attempt > AI_SERIES_PREPARE_MAX_ATTEMPTS) {
    await socialPostAiSeriesRunService.fail({
      claim,
      errorCode: PREPARE_ATTEMPTS_EXHAUSTED_CODE,
    })
    return
  }
  try {
    await socialPostAiSeriesRunService.prepare({
      claim,
      run: runOf(claim, deps),
    })
    return
  } catch (error) {
    const code = codeOf(error)
    if (isWaitingCode(code)) {
      if (waits < RATE_LIMIT_MAX_WAITS) {
        await deps.enqueueLater({
          claim: {
            attempt: claim.attempt,
            fence: claim.fence,
            leaseToken: claim.leaseToken,
            slot: claim.slot.toISOString(),
          },
          delayMs: RATE_LIMIT_WAIT_MS,
          recurrenceId: claim.recurrenceId,
          waits: waits + 1,
          workspaceId: claim.workspaceId,
        })
        return
      }
      await aiSeriesService.releaseClaim({ ...claim, refundAttempt: true })
      return
    }
    logger.warn(
      {
        attempt: claim.attempt,
        err: toLogSafeError(error),
        ...modelFailureFacts(error),
        recurrenceId: claim.recurrenceId,
      },
      "ai series: a run could not be prepared",
    )
    const errorCode = code ?? PREPARE_FAILED_CODE
    if (isAiNotConnected(error) || code === VALIDATION_CODE) {
      await socialPostAiSeriesRunService.fail({ claim, errorCode })
      return
    }
    // The seller can fix a rejected AI connection and tomorrow brings the
    // day's calls back: nothing was paid for, so the claim is given up with
    // its attempt given back (a later scan tries the run again while its slot
    // is ahead), however many tries were used.
    if (code === AI_DAILY_LIMIT_CODE || isAiUnavailable(error)) {
      await aiSeriesService.releaseClaim({
        ...claim,
        hold: "aiBlocked",
        refundAttempt: true,
      })
      return
    }
    if (claim.attempt >= AI_SERIES_PREPARE_MAX_ATTEMPTS) {
      await socialPostAiSeriesRunService.fail({ claim, errorCode })
      return
    }
    await aiSeriesService.releaseClaim(claim)
  }
}
