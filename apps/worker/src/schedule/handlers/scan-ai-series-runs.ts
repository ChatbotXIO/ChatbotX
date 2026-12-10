import {
  AI_SERIES_CLAIM_BATCH,
  aiSeriesService,
  type ClaimedPreparation,
} from "@chatbotx.io/business"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  countWaitingPostStudioJobs,
  enqueuePrepareAiSeriesRun,
} from "@chatbotx.io/worker-config"
import { isBlockedWorkspace } from "../../lib/is-blocked-workspace"
import { logger } from "../../lib/logger"

/** Jobs that may wait in the post studio queue before the scan stops claiming more runs. */
const MAX_WAITING_PREPARE_JOBS = 20

const enqueueClaim = async (claim: ClaimedPreparation): Promise<void> => {
  try {
    await enqueuePrepareAiSeriesRun({
      claim: {
        attempt: claim.attempt,
        fence: claim.fence,
        leaseToken: claim.leaseToken,
        slot: claim.slot.toISOString(),
      },
      recurrenceId: claim.recurrenceId,
      workspaceId: claim.workspaceId,
    })
  } catch (error) {
    // The claim is given up so the next scan takes the run again at once
    // instead of waiting for the lease. Nothing was counted: a claim counts
    // no attempt, its job does.
    logger.error(
      { err: toLogSafeError(error), recurrenceId: claim.recurrenceId },
      "ai series: a prepare job was not queued",
    )
    await aiSeriesService.releaseClaim(claim)
  }
}

/**
 * Every minute: claims the AI series runs that are due for preparation (one
 * conditional UPDATE, so two workers never get the same run) and queues one
 * `postStudio` job for each. A run is prepared by that job, never here: this
 * scan only claims and queues. A blocked owner's job ends quietly in the
 * queue's blocked-owner guard.
 */
export async function scanAiSeriesRuns(): Promise<number> {
  // Never claim more than the queue can serve soon: a claim's lease runs from
  // the claim, so claims that sit behind a backlog would only expire.
  const room = MAX_WAITING_PREPARE_JOBS - (await countWaitingPostStudioJobs())
  if (room <= 0) {
    return 0
  }
  const claims = await aiSeriesService.claimDuePreparations(
    Math.min(AI_SERIES_CLAIM_BATCH, room),
  )
  const blockedByWorkspace = new Map<string, boolean>()
  for (const claim of claims) {
    let blocked = blockedByWorkspace.get(claim.workspaceId)
    if (blocked === undefined) {
      blocked = await isBlockedWorkspace(claim.workspaceId)
      blockedByWorkspace.set(claim.workspaceId, blocked)
    }
    if (blocked) {
      // Nothing was tried and nothing was counted (a claim counts no attempt,
      // its job does): the run waits for a while, so a frozen workspace
      // neither uses up its retries nor fills every scan.
      await aiSeriesService.releaseClaim({ ...claim, hold: "frozen" })
      continue
    }
    await enqueueClaim(claim)
  }
  return claims.length
}
