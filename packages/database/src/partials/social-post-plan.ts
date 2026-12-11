import { z } from "zod"

/** `drafting` is held by at most one plan per workspace (a partial unique index). */
export const socialPostPlanStatuses = z.enum(["ready", "drafting", "done"])
export type SocialPostPlanStatus = z.infer<typeof socialPostPlanStatuses>

/**
 * `planned`: waiting for a draft. `skipped`: the seller left it out.
 * `drafting`: a worker holds it (lease and `attempt`). `drafted`: its draft
 * exists (`socialPostId`). `failed`: the draft could not be written
 * (`errorCode`).
 */
export const socialPostPlanItemStatuses = z.enum([
  "planned",
  "skipped",
  "drafting",
  "drafted",
  "failed",
])
export type SocialPostPlanItemStatus = z.infer<
  typeof socialPostPlanItemStatuses
>

/**
 * How long a plan stays `drafting` without its worker renewing
 * `draftingLeaseExpiresAt`. After that the plan is stalled: `getPlan` says so
 * and the next `startDrafts` of the workspace releases it.
 */
export const SOCIAL_POST_PLAN_DRAFTING_LEASE_MS = 5 * 60_000

/**
 * Why a line failed when the cause was the system and not the idea: a seller
 * starting the plan again gets these lines written again without changing
 * them. A line the AI or the post check refused for what it says stays
 * `failed` until the seller changes it.
 */
export const SOCIAL_POST_PLAN_RETRYABLE_ERROR_CODES: readonly string[] = [
  "workerLost",
  "integrationUnavailable",
  "aiNotConnected",
  "aiRateLimited",
  "rateLimited",
  "aiRequestInProgress",
  "aiDailyLimitReached",
  // The provider took too long, or an error with no code of its own: not the idea's fault.
  "timeout",
  "draftFailed",
]

/** How long a worker's claim on one plan line lasts before another worker may take the line again. */
export const SOCIAL_POST_PLAN_ITEM_LEASE_MS = 3 * 60_000
