import type {
  SocialPostPlanItemModel,
  SocialPostPlanModel,
} from "@chatbotx.io/database/types"
import type { PlanShortfallReason } from "@chatbotx.io/utils/posting-slots"

export const PLAN_DRAFTS_IN_PROGRESS_CODE = "planDraftsInProgress"
export const PLAN_ITEM_NOT_EDITABLE_CODE = "planItemNotEditable"
export const PLAN_NOTHING_TO_DRAFT_CODE = "planNothingToDraft"
export const PLAN_NO_FREE_SLOT_CODE = "planNoFreeSlot"
export const PLAN_START_PAST_CODE = "planStartInPast"
export const PLAN_START_INVALID_CODE = "planStartInvalid"

/**
 * One line of a plan. `socialPostId` is the draft written for it; it becomes
 * `null` again if that draft is deleted (the line stays `drafted`).
 */
export type PostPlanItem = Pick<
  SocialPostPlanItemModel,
  | "date"
  | "errorCode"
  | "format"
  | "id"
  | "idea"
  | "socialPostId"
  | "status"
  | "time"
>

/**
 * A plan. `stalled` is true while the plan is `drafting` but its worker has
 * not renewed the drafting lease in time (it died): nothing is writing the
 * lines any more, and a new `startDrafts` of the workspace releases the plan.
 *
 * The drafting worker's lease contract (it owns the lease and the end):
 * 1. Renew with `renewDraftingLease` (one `UPDATE ... SET draftingLeaseExpiresAt
 *    = now() + 5 min WHERE id = ? AND status = 'drafting' RETURNING`) and stop
 *    working on 0 rows: the plan was released as stalled or finished.
 * 2. Renew well under the 5 minutes, and at least once per line (a line claim
 *    lasts 3 minutes), so a slow model call never lets the plan look stalled.
 * 3. End with `finishDrafting`: it sets `done` (lease cleared) only `WHERE
 *    status = 'drafting' AND NOT EXISTS (a `planned` line, or a `drafting` line
 *    with a live claim)`. A plan whose lines were all skipped or failed
 *    finishes too. A `drafting` line whose claim ran out does not block it;
 *    `startDrafts` takes that line up again.
 * 4. The plan lease is liveness only (is a worker still on it). What prevents
 *    two workers writing one line twice is the per-line `attempt` fence, never
 *    this lease.
 */
export type PostPlan = Pick<
  SocialPostPlanModel,
  | "days"
  | "destinationIds"
  | "id"
  | "language"
  | "postsPerWeek"
  | "status"
  | "timezone"
> & {
  createdAt: string
  /** While `drafting`: when the worker's hold runs out. The screen reads again then, once. */
  draftingLeaseExpiresAt: string | null
  items: PostPlanItem[]
  /** Lines the plan holds: what the "write drafts" button counts. */
  plannedCount: number
  /** How many posts `days` and `postsPerWeek` asked for. */
  requestedCount: number
  /** Why `plannedCount` is below `requestedCount`; `null` when it is not. */
  shortfallReason: PlanShortfallReason | null
  stalled: boolean
  updatedAt: string
}

export type PostPlanSummary = Omit<
  PostPlan,
  "items" | "plannedCount" | "requestedCount" | "shortfallReason"
>

export type CreatePostPlanResult =
  | { plan: PostPlan }
  | { needsBusinessDescription: true }
