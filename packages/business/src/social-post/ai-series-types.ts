import type { SocialPostLedgerOutcome } from "@chatbotx.io/database/partials"
import type { AiSeriesSchedule } from "@chatbotx.io/utils/ai-series-schedule"
import type { SocialPostRecurrenceState } from "./types"

export const AI_SERIES_LIMIT_REACHED_CODE = "aiSeriesLimitReached"
export const AI_SERIES_ENDED_CODE = "aiSeriesEnded"
/** How long a claimed preparation is protected from another worker; a worker that dies frees it after this. */
export const AI_SERIES_PREPARE_LEASE_MS = 10 * 60 * 1000
/**
 * Claims a run may use: the first try and at most two retries. The count is
 * the run's `attempt`; every job that starts adds one (a claim that never starts adds none), so a
 * run that reaches this many is settled as `prepareFailed` without another try.
 */
export const AI_SERIES_PREPARE_MAX_ATTEMPTS = 3
/** How long a run of a frozen workspace is left alone before it is looked at again. */
export const AI_SERIES_FROZEN_RECHECK_MS = 5 * 60 * 1000
/**
 * How long a run whose AI cannot work right now (the day's limit is used up,
 * the integration does not answer) is left alone before it is tried again.
 */
export const AI_SERIES_AI_BLOCKED_RECHECK_MS = 30 * 60 * 1000

export const AI_SERIES_CLAIM_BATCH = 50

export type AiSeriesDto = {
  destinationIds: string[]
  id: string
  /** The language the runs are written in (a BCP-47 code), or null for the page's. */
  language: string | null
  nextRunAt: Date | null
  prepareLeadHours: number
  schedule: AiSeriesSchedule
  socialPostId: string
  state: SocialPostRecurrenceState
  timezone: string
  topic: string
  /** The next few runs, so the seller sees what the schedule means. */
  upcoming: Date[]
}

/**
 * A run due for preparation.
 * - `attempt`: the attempt this claim is once its job starts (1 the first time).
 *   The claim counts nothing itself: the job counts the attempt when it starts
 *   (`renewClaim`), so a claim that waits and expires burns nothing. An attempt
 *   above the limit (at most 2 retries) becomes a `prepareFailed` run instead
 *   of another try.
 * - `fence`: hand it back to `settleRunInTx`. It goes up with every claim and
 *   every edit, so a worker holding an older one can no longer settle.
 * - `workspaceId`: for the worker's blocked-owner guard.
 *
 * - `leaseToken`: the lease this claim set. When `settleRunInTx` returns `false`
 *   because the fence went stale (an edit, a pause), Task 28 must call
 *   `releaseClaim` with it, so the next scan can claim the run at once instead
 *   of waiting for the lease to run out.
 *
 * The claim lasts {@link AI_SERIES_PREPARE_LEASE_MS}. A preparation that runs
 * longer loses it: another worker may take the run, and the first worker's
 * `settleRunInTx` then returns `false`. The lease is set well above the longest
 * expected preparation (a text call, an image and the saves).
 */
export type ClaimedPreparation = {
  attempt: number
  fence: number
  leaseToken: string
  recurrenceId: string
  slot: Date
  workspaceId: string
}

export type AiSeriesRunDto = {
  errorCode: string | null
  id: string
  /**
   * A prepared run whose post has no picture and no image job on the way: the
   * seller has to choose one. Read from the post at the time of the read, so it
   * holds whatever ended the drawing (a limit, a failure, a cancel, a lost worker).
   */
  needsMedia: boolean
  outcome: SocialPostLedgerOutcome
  slot: Date
  socialPostId: string | null
}

export type AiSeriesPage = {
  items: AiSeriesDto[]
  nextCursor?: string
}

export type AiSeriesRunPage = {
  items: AiSeriesRunDto[]
  nextCursor?: { id: string; occurrenceAt: string }
}
