import { conversionStatRepository } from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import { foldBeforeDate, statRetentionCutoffDate } from "./local-days"

/** Rows deleted per statement past the 10-year retention. */
export const RETENTION_DELETE_BATCH_SIZE = 5000

/** Stop starting new work after this; the lock TTL of the schedule is longer. */
export const HOUSEKEEPING_TIME_BUDGET_MS = 45 * 60 * 1000

export type ConversionHousekeepingSummary = {
  foldedMonths: number
  deletedRows: number
}

/**
 * Daily stat retention: folds day rows older than the raw retention into
 * monthly rows, oldest month first (its workspaces are listed once from that
 * month's range of the index; one transaction per workspace-month, serialized
 * per workspace-month; a rerun finds the days consumed) and deletes rows older than 10 years in bounded batches. A month
 * that fails to fold stops the fold phase (the same month would head the next
 * list); the delete phase still runs, then the error is rethrown.
 */
export async function runConversionHousekeeping(
  now: () => Date = () => new Date(),
  timeBudgetMs: number = HOUSEKEEPING_TIME_BUDGET_MS,
): Promise<ConversionHousekeepingSummary> {
  const deadline = now().getTime() + timeBudgetMs
  const summary: ConversionHousekeepingSummary = {
    foldedMonths: 0,
    deletedRows: 0,
  }
  let foldError: unknown

  fold: while (now().getTime() < deadline) {
    const month = await conversionStatRepository.findOldestFoldableMonth({
      beforeLocalDate: foldBeforeDate(now()),
    })
    if (!month) {
      break
    }
    const workspaceIds = await conversionStatRepository.listMonthWorkspaces({
      month,
    })
    for (const workspaceId of workspaceIds) {
      if (now().getTime() >= deadline) {
        break fold
      }
      try {
        await conversionStatRepository.foldMonth({ workspaceId, month })
        summary.foldedMonths += 1
      } catch (err) {
        logger.error(
          { err, workspaceId, month },
          "conversion housekeeping: fold failed",
        )
        foldError = err
        break fold
      }
    }
  }

  while (now().getTime() < deadline) {
    const deleted = await conversionStatRepository.deleteOlderThan({
      beforeLocalDate: statRetentionCutoffDate(now()),
      limit: RETENTION_DELETE_BATCH_SIZE,
    })
    summary.deletedRows += deleted
    if (deleted < RETENTION_DELETE_BATCH_SIZE) {
      break
    }
  }

  if (summary.foldedMonths > 0 || summary.deletedRows > 0) {
    logger.info({ ...summary }, "conversion housekeeping run")
  }
  if (foldError) {
    throw foldError
  }
  return summary
}
