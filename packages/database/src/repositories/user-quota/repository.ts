import { type DatabaseClient, db, eq, sql } from "../../client"
import { userQuotaModel } from "../../schema"

/**
 * AI credit amounts as exact numeric strings with 3 decimals (`"7654.322"`).
 * The columns are `numeric(20,3)` read as JS numbers elsewhere; here every
 * value is cast to text in SQL so no float rounding (`10000 - 2345.678` =
 * `7654.321999…` in JS) can creep in.
 */
export type AiCredits = {
  limit: string
  used: string
  /** `limit - used`, computed in SQL; may be negative after a long run. */
  remaining: string
}

/** A positive credit amount with at most 3 decimals, as a string. */
const CREDITS_PATTERN = /^\d{1,17}(\.\d{1,3})?$/

/**
 * SQL access to the AI credit columns of `UserQuota`. Writers are split:
 * enterprise `publishEntitlements` alone writes `aiCreditLimit`; OSS only adds
 * to `aiCreditUsed` here. Never creates a `UserQuota` row, never caches, never
 * invalidates a cache (the service does).
 */
class UserQuotaRepository {
  /** Straight from the database (not the quota cache). `undefined` = no row. */
  async getAiCredits(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<AiCredits | undefined> {
    const [row] = await tx
      .select({
        limit: sql<string>`${userQuotaModel.aiCreditLimit}::text`,
        used: sql<string>`${userQuotaModel.aiCreditUsed}::text`,
        remaining: sql<string>`(${userQuotaModel.aiCreditLimit} - ${userQuotaModel.aiCreditUsed})::text`,
      })
      .from(userQuotaModel)
      .where(eq(userQuotaModel.userId, userId))
      .limit(1)
    return row
  }

  /**
   * Adds `credits` (a string with at most 3 decimals, e.g. `"7.800"`) to
   * `aiCreditUsed` in one atomic `UPDATE` (no read-modify-write, no row lock
   * held across statements) and returns the new amounts. `undefined` when the
   * user has no `UserQuota` row; no row is created.
   */
  async incrementAiCreditUsed(
    userId: string,
    credits: string,
    tx: DatabaseClient = db,
  ): Promise<AiCredits | undefined> {
    if (!CREDITS_PATTERN.test(credits)) {
      throw new Error(`Invalid AI credit amount: ${credits}`)
    }
    const [row] = await tx
      .update(userQuotaModel)
      .set({
        aiCreditUsed: sql`${userQuotaModel.aiCreditUsed} + ${credits}::numeric`,
      })
      .where(eq(userQuotaModel.userId, userId))
      .returning({
        limit: sql<string>`${userQuotaModel.aiCreditLimit}::text`,
        used: sql<string>`${userQuotaModel.aiCreditUsed}::text`,
        remaining: sql<string>`(${userQuotaModel.aiCreditLimit} - ${userQuotaModel.aiCreditUsed})::text`,
      })
    return row
  }
}

export const userQuotaRepository = new UserQuotaRepository()
