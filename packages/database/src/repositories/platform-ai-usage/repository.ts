import { db, sql } from "../../client"
import type { PlatformAiCapability } from "../../partials/platform-ai-policy"
import { platformAiUsageDailyModel } from "../../schema"
import type { PlatformAiUsageChargeMode } from "../../schema/platform-ai-usage"

/** Counts to add to one `PlatformAiUsageDaily` row (its natural key + deltas). */
export type PlatformAiUsageDailyDelta = {
  day: string
  ownerId: string
  credentialId: string
  chargeMode: PlatformAiUsageChargeMode
  provider: string
  model: string
  capability: PlatformAiCapability
  chargedRequests: number
  releasedRequests: number
  unknownRequests: number
  deductionTotal: number
}

const UPSERT_BATCH_SIZE = 500

const added = (column: string) =>
  sql.raw(`"PlatformAiUsageDaily"."${column}" + EXCLUDED."${column}"`)

const PURGE_BATCH_SIZE = 5000

/**
 * The writers of `PlatformAiUsageDaily`: the additive flush upsert and the
 * bounded retention delete. Rows must be
 * unique by natural key within one call (a repeated key in one statement is a
 * Postgres error), which the flush guarantees by aggregating first.
 */
class PlatformAiUsageRepository {
  async addDailyCounts(rows: PlatformAiUsageDailyDelta[]): Promise<void> {
    for (let start = 0; start < rows.length; start += UPSERT_BATCH_SIZE) {
      await db
        .insert(platformAiUsageDailyModel)
        .values(rows.slice(start, start + UPSERT_BATCH_SIZE))
        .onConflictDoUpdate({
          target: [
            platformAiUsageDailyModel.day,
            platformAiUsageDailyModel.ownerId,
            platformAiUsageDailyModel.credentialId,
            platformAiUsageDailyModel.chargeMode,
            platformAiUsageDailyModel.provider,
            platformAiUsageDailyModel.model,
            platformAiUsageDailyModel.capability,
          ],
          set: {
            chargedRequests: added("chargedRequests"),
            releasedRequests: added("releasedRequests"),
            unknownRequests: added("unknownRequests"),
            deductionTotal: added("deductionTotal"),
            updatedAt: sql`now()`,
          },
        })
    }
  }

  /**
   * Deletes up to `maxBatches` batches of rows older than `cutoffDay` (UTC
   * `YYYY-MM-DD`), oldest first; returns how many it deleted. Bounded, so one
   * run never holds a long lock; a backlog drains over the following runs.
   */
  async deleteBefore(cutoffDay: string, maxBatches: number): Promise<number> {
    let deleted = 0
    for (let batch = 0; batch < maxBatches; batch++) {
      const result = await db.execute<{ day: string }>(sql`
        DELETE FROM "PlatformAiUsageDaily"
        WHERE ctid IN (
          SELECT ctid FROM "PlatformAiUsageDaily"
          WHERE "day" < ${cutoffDay}::date
          LIMIT ${PURGE_BATCH_SIZE}
        )
        RETURNING "day"
      `)
      const count = result.rows.length
      deleted += count
      if (count < PURGE_BATCH_SIZE) {
        break
      }
    }
    return deleted
  }
}

export const platformAiUsageRepository = new PlatformAiUsageRepository()
