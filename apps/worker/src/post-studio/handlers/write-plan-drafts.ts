import { asProviderFailure, draftFromIdea } from "@chatbotx.io/ai/post-studio"
import {
  AI_DAILY_LIMIT_CODE,
  type ClaimedPlanItem,
  type StudioModelOps,
  type StudioRun,
  socialPostPlanDraftService,
  socialPostPlanService,
} from "@chatbotx.io/business"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  enqueuePlanDraftsStep,
  type PostStudioJobData,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import {
  codeOf,
  isWaitingCode,
  RATE_LIMIT_MAX_WAITS,
  RATE_LIMIT_WAIT_MS,
  resolveCountedWriteModel,
} from "../guarded-model"

/** What a line is marked with when the error has no code of its own. */
const DRAFT_FAILED_CODE = "draftFailed"

type DraftOps = Pick<StudioModelOps, "draftFromIdea">

export type WritePlanDraftsDeps = {
  /** Queues the step that follows (see `enqueuePlanDraftsStep`). */
  enqueueNext: typeof enqueuePlanDraftsStep
  /** The model calls bound to the workspace's AI; throws when none is usable (nothing is paid for then). */
  prepare: (workspaceId: string, paid: () => void) => Promise<DraftOps>
}

const prepareOps = async (
  workspaceId: string,
  paid: () => void,
): Promise<DraftOps> => {
  const model = await resolveCountedWriteModel(workspaceId, paid)
  return {
    draftFromIdea: (input) =>
      asProviderFailure(() => draftFromIdea({ ...input, model })),
  }
}

const defaultDeps: WritePlanDraftsDeps = {
  enqueueNext: enqueuePlanDraftsStep,
  prepare: prepareOps,
}

/**
 * The guard key of one claim's paid call. It carries the idea, not the claim:
 * a line claimed again after a crash (same idea) finds the answer the dead
 * worker already paid for, within the replay window, and a changed idea (the
 * seller pressed Change) is a new call.
 */
const runOf = (
  claim: ClaimedPlanItem,
  deps: WritePlanDraftsDeps,
): StudioRun<DraftOps> => ({
  actorId: `plan:${claim.planId}`,
  choice: null,
  idempotencyKey: `plan:${claim.planId}:${claim.id}:${claim.ideaId}`,
  prepare: (context) => deps.prepare(claim.workspaceId, context.paid),
})

/**
 * ONE step of a plan's drafting: renew the plan's lease, claim one line, write
 * it, settle it, and queue the next step (or end the plan when no line is
 * left). A job that wrote a whole plan would hold the queue's only worker slot
 * for tens of minutes and starve every other workspace's media jobs; a step
 * lets them go in between. What a step does is decided by the database (lease,
 * claim, fence), so a step run twice or two chains never write a line twice.
 *
 * - Written or failed (the AI or the post check refused it; `failed` with the
 *   error's code): the next step follows at once.
 * - The per-minute limit, or another call of the plan in flight: the claim is
 *   RELEASED (the line is `planned` again, so no claim is held while the wait
 *   lasts and any worker may take it), and the next step is queued with a
 *   delay. After one full window of waits the line is `failed` with the limit's
 *   code (the seller starting the plan again retries it).
 * - The day's limit: waiting minutes does not help. The line is `failed` with
 *   `aiDailyLimitReached`, the plan is released to `ready` (its other lines
 *   stay `planned`) and no step follows.
 */
export async function runWritePlanDraftsStep(
  data: PostStudioJobData["data"],
  deps: WritePlanDraftsDeps = defaultDeps,
): Promise<void> {
  const ids = { planId: data.jobId, workspaceId: data.workspaceId }
  const { createdVia } = data
  if (!createdVia) {
    logger.warn(ids, "plan drafts: a job without its origin")
    return
  }
  const waits = data.waits ?? 0
  if (!(await socialPostPlanService.renewDraftingLease(ids))) {
    logger.info(ids, "plan drafts: the plan is no longer drafting, stopping")
    return
  }
  const claim = await socialPostPlanDraftService.claimNextItem(ids)
  if (!claim) {
    await socialPostPlanDraftService.failAbandonedItems(ids)
    await socialPostPlanService.finishDrafting(ids)
    return
  }
  const next = (delayMs?: number, nextWaits?: number) =>
    deps.enqueueNext({
      after: { attempt: claim.attempt, itemId: claim.id, kind: "item" },
      createdVia,
      delayMs,
      planId: ids.planId,
      waits: nextWaits,
      workspaceId: ids.workspaceId,
    })
  try {
    await socialPostPlanDraftService.writeItemDraft({
      claim,
      createdVia,
      run: runOf(claim, deps),
    })
  } catch (error) {
    const code = codeOf(error)
    if (code === AI_DAILY_LIMIT_CODE) {
      await socialPostPlanDraftService.failItem({
        claim,
        errorCode: AI_DAILY_LIMIT_CODE,
      })
      await socialPostPlanService.releaseDrafting(ids)
      return
    }
    if (isWaitingCode(code) && waits < RATE_LIMIT_MAX_WAITS) {
      await socialPostPlanDraftService.releaseItem({ claim })
      await next(RATE_LIMIT_WAIT_MS, waits + 1)
      return
    }
    logger.warn(
      { err: toLogSafeError(error), itemId: claim.id, planId: claim.planId },
      "plan drafts: a line could not be written",
    )
    await socialPostPlanDraftService.failItem({
      claim,
      errorCode: code ?? DRAFT_FAILED_CODE,
    })
  }
  await next()
}
