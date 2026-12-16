import {
  aiMediaJobService,
  attachFinishedMediaToDraft,
  filesMadeByAiMediaJob,
} from "@chatbotx.io/business"
import {
  AI_MEDIA_JOB_INTERNAL_ERROR,
  AI_MEDIA_JOB_LEASE_MS,
} from "@chatbotx.io/database/partials"
import type { AiMediaJobModel } from "@chatbotx.io/database/types"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../lib/logger"
import { ClaimLostError } from "./library-image"

/** Renew three times per lease, so two missed beats still keep it. */
const HEARTBEAT_MS = AI_MEDIA_JOB_LEASE_MS / 3

export type ClaimedAiMediaJob = {
  /** The claim number: the fence every write of this run states. */
  attempt: number
  job: AiMediaJobModel
  /** Aborted when this run is no longer the latest claim (its lease could not be renewed). */
  signal: AbortSignal
  /**
   * Call with the id of every library file this run creates, right after it
   * exists. The helper then knows them even when `work` throws, and deletes
   * the ones the job does not end up using.
   */
  track: (fileId: string) => void
  /**
   * Fails the row for an expected reason (`errorCode`) and announces it, once,
   * only when this run's write landed. `work` then returns no files.
   */
  fail: (errorCode: string, errorDetail?: string) => Promise<void>
}

/**
 * The shared start and end of every media handler.
 * - Takes the `queued` row (once: a duplicate job, a canceled job or a
 *   finished one finds nothing and returns).
 * - Renews the lease while `work` runs, so one long model call or render is not
 *   mistaken for a dead worker; a renewal that finds the claim gone aborts
 *   `signal`.
 * - `ref.resume` continues claim `attempt` instead of taking the row (a later
 *   step of one claim, such as an AI video's poll); a claim that is gone
 *   returns quietly.
 * - `work` returns the ids of the whole result; the helper `finish`es the row.
 *   `null` leaves the row `running` (work for a later step is already queued).
 *   Whatever the outcome (finish refused, claim lost, `work` threw), the files
 *   `work` tracked that the row does not use are deleted, once, here.
 * - A `work` that throws `ClaimLostError` (a write refused for the fence)
 *   returns no files: the `finish` is refused and the files are cleaned up.
 * - Claim lost (aborted): the row belongs to a newer claim, so it is neither
 *   failed nor is the error rethrown. Any other throw marks the row failed
 *   (`internalError`, so a bug never reads as an unknown result of paid work)
 *   and is rethrown. `work` settles expected failures itself (`fail`) and
 *   returns no files.
 */
export async function runClaimedAiMediaJob(
  ref: {
    jobId: string
    resume?: { attempt: number }
    workspaceId: string
  },
  work: (claimed: ClaimedAiMediaJob) => Promise<string[] | null>,
): Promise<void> {
  const row = { id: ref.jobId, workspaceId: ref.workspaceId }
  const claim = ref.resume
    ? await aiMediaJobService.resume({ ...row, attempt: ref.resume.attempt })
    : await aiMediaJobService.claim(row)
  if (!claim) {
    logger.info(row, "AI media job not claimable: already taken or settled")
    return
  }
  const { job } = claim
  const fence = { ...row, attempt: claim.attempt }
  const abort = new AbortController()
  // Files an earlier claim of this job made (a scene's voice-over or AI picture) are this
  // job's too: they go with it unless the result keeps them.
  const tracked = new Set<string>(filesMadeByAiMediaJob(job))
  const failRow = async (
    errorCode: string,
    errorDetail?: string,
  ): Promise<void> => {
    await aiMediaJobService.fail({ ...fence, errorCode, errorDetail })
  }
  const heartbeat = setInterval(() => {
    aiMediaJobService
      .renewLease(fence)
      .then((renewed) => {
        if (!renewed) {
          abort.abort(new Error("AI media job lost its claim"))
        }
      })
      .catch((err: unknown) => {
        // A database blip: the next beat retries, the lease has slack.
        logger.warn(
          { err: normalizeError(err), ...row },
          "Lease renewal failed",
        )
      })
  }, HEARTBEAT_MS)
  try {
    const resultFileIds = await work({
      attempt: claim.attempt,
      job,
      signal: abort.signal,
      track: (fileId) => tracked.add(fileId),
      fail: failRow,
    }).catch((err: unknown) => {
      // A write refused for the fence: the row is no longer this run's, so
      // the result is empty and the `finish` below is refused too.
      if (err instanceof ClaimLostError) {
        return []
      }
      throw err
    })
    if (resultFileIds === null) {
      return
    }
    const accepted = await aiMediaJobService.finish({
      ...fence,
      resultFileIds,
    })
    if (accepted) {
      // A job made for a draft post (`createDraftPost`) hands its files to the
      // draft, unless the seller picked other media meanwhile. Never throws.
      await attachFinishedMediaToDraft({ ...job, resultFileIds })
    }
    // Accepted: the files the run made on the way (a scene's voice-over) that
    // the result does not include go too. Refused (canceled or failed
    // meanwhile, whoever wrote that announced it): the ones the row does not use.
    await aiMediaJobService.deleteUnusedFiles({
      ...row,
      trackedFileIds: tracked,
    })
  } catch (err) {
    if (abort.signal.aborted) {
      logger.warn(
        { err: normalizeError(err), ...row },
        "AI media job lost its claim while running",
      )
    } else {
      await failRow(AI_MEDIA_JOB_INTERNAL_ERROR)
    }
    await aiMediaJobService.deleteUnusedFiles({
      ...row,
      trackedFileIds: tracked,
    })
    if (!abort.signal.aborted) {
      throw err
    }
  } finally {
    clearInterval(heartbeat)
  }
}
