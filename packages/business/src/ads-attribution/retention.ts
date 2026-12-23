import { adsOutcomeTypes } from "@chatbotx.io/database/partials"
import { advertisingAttributionFactRepository } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import { factRetentionCutoff } from "./constants"

export const RETENTION_BATCH_SIZE = 1000
const WORKSPACE_PAGE_SIZE = 200

export type RetentionBudget = {
  /** Where the last run stopped; a workspace id. */
  after?: string
  maxBatches: number
  maxMilliseconds: number
  /** Waits between batches so the table is never hammered. */
  pause: () => Promise<void>
}

export type RetentionResult = {
  deleted: number
  batches: number
  /** Where to continue; undefined when every workspace was visited. */
  next: string | undefined
  /** The run stopped on its budget with work possibly left. */
  budgetReached: boolean
}

/**
 * Deletes facts older than the retention cutoff, workspace by workspace in id
 * order, in batches of {@link RETENTION_BATCH_SIZE}, until the budget runs
 * out. The cutoff is fixed at the start so one run has one definition of old.
 */
export const deleteExpiredFacts = async (
  budget: RetentionBudget,
  now: Date = new Date(),
): Promise<RetentionResult> => {
  const before = factRetentionCutoff(now)
  // The time budget is the run's own: counted from the real clock, never from
  // `now`, which only says how old is old (a `now` in the past is no budget spent).
  const deadline = Date.now() + budget.maxMilliseconds
  let after = budget.after
  let deleted = 0
  let batches = 0
  for (;;) {
    const workspaceIds =
      await advertisingAttributionFactRepository.listWorkspaceIdsAfter({
        after,
        limit: WORKSPACE_PAGE_SIZE,
      })
    for (const workspaceId of workspaceIds) {
      for (const outcomeType of adsOutcomeTypes.options) {
        for (;;) {
          if (batches >= budget.maxBatches || Date.now() >= deadline) {
            return { deleted, batches, next: after, budgetReached: true }
          }
          const count =
            await advertisingAttributionFactRepository.deleteOccurredBefore({
              workspaceId,
              outcomeType,
              before,
              limit: RETENTION_BATCH_SIZE,
            })
          if (count === 0) {
            break
          }
          batches++
          deleted += count
          await budget.pause()
          if (count < RETENTION_BATCH_SIZE) {
            break
          }
        }
      }
      after = workspaceId
    }
    if (workspaceIds.length < WORKSPACE_PAGE_SIZE) {
      return { deleted, batches, next: undefined, budgetReached: false }
    }
  }
}
