import { adsCreateRepository } from "@chatbotx.io/database/repositories/ads-create"
import type { AdsCreateRequestModel } from "@chatbotx.io/database/types"
import {
  adsCreateQueue,
  buildAdsCreateRunJob,
} from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import { DISPATCH_BATCH_SIZE, REDISPATCH_AFTER_MS } from "./constants"

async function enqueue(request: AdsCreateRequestModel): Promise<void> {
  const job = buildAdsCreateRunJob({
    workspaceId: request.workspaceId,
    requestId: request.id,
    dispatchCount: request.dispatchCount,
  })
  await adsCreateQueue.add(job.name, job.data, job.opts)
}

/**
 * Hands a just-accepted request to the queue (the outbox's fast path). The
 * request row already says "not dispatched" until this stamps it, so a failure
 * of the queue add here is covered by the sweep.
 */
export async function dispatchRequest(
  request: Pick<AdsCreateRequestModel, "workspaceId" | "id">,
): Promise<void> {
  const claimed = await adsCreateRepository.claimDispatch({
    workspaceId: request.workspaceId,
    id: request.id,
  })
  if (claimed) {
    await enqueue(claimed)
  }
}

/**
 * The outbox sweep (schedule `adsCreateDispatch`, every minute): hands the
 * queue every request a worker may take that was never dispatched, or whose
 * last dispatch is older than `REDISPATCH_AFTER_MS` (a lost add, a lost job, a
 * request waiting for its next look, a worker that died holding it). The job id
 * carries the dispatch generation, so a finished job never blocks the next one.
 */
export async function dispatchDueCreateRequests(): Promise<number> {
  const due = await adsCreateRepository.claimDue({
    now: new Date(),
    limit: DISPATCH_BATCH_SIZE,
    redispatchAfterMs: REDISPATCH_AFTER_MS,
  })
  let dispatched = 0
  for (const request of due) {
    try {
      await enqueue(request)
      dispatched += 1
    } catch (err) {
      // `dispatchedAt` is stamped: it is taken again after the re-dispatch window.
      logger.warn(
        { err, requestId: request.id },
        "Ads create: queue add failed; the next sweep retries",
      )
    }
  }
  return dispatched
}
