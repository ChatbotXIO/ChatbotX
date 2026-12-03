import type {
  TemporaryFileSweepPage,
  TemporaryFileSweepResult,
} from "@chatbotx.io/database/repositories"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import { logger } from "../lib/logger"

/** Rows one sweep page reads. */
const SWEEP_BATCH_SIZE = 500
/** Pages one sweep run reads (10 000 rows); older rows still waiting are reached by the next run. */
const SWEEP_MAX_PAGES = 20

/**
 * Walks one sweep list a bounded page at a time, in deadline order, each page
 * starting after the last row of the previous one: a row that stays in its list
 * (a delete that failed, a job still running) is passed over, not retried in a
 * loop. Returns how many rows were visited.
 */
export const forEachSweepRow = async <TCursor>(
  list: (
    page: TemporaryFileSweepPage<TCursor>,
  ) => Promise<TemporaryFileSweepResult<TCursor>>,
  visit: (row: TemporaryFileModel) => Promise<void>,
): Promise<number> => {
  let visited = 0
  let after: TCursor | undefined
  for (let page = 0; page < SWEEP_MAX_PAGES; page += 1) {
    const result = await list({ limit: SWEEP_BATCH_SIZE, after })
    for (const row of result.rows) {
      try {
        await visit(row)
      } catch (err) {
        logger.error(
          { err, uploadId: row.id },
          "Temporary file sweep step failed",
        )
      }
    }
    visited += result.rows.length
    if (!result.next) {
      return visited
    }
    after = result.next
  }
  return visited
}
