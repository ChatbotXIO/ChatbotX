import { and, type DatabaseClient, db, eq, sql } from "../../client"
import { userQuotaModel } from "../../schema"

/**
 * AI credit balances as exact numeric strings with 6 decimals (`"7654.322000"`).
 * The columns are `numeric(23,6)` read as JS numbers elsewhere; here every
 * value is cast to text in SQL so no float rounding (`10000 - 2345.678` =
 * `7654.321999…` in JS) can creep in.
 */
export type AiCredits = {
  limit: string
  used: string
  /** `limit - used`, computed in SQL; may be negative after a long run. */
  remaining: string
}

/** Each call is charged in milli-credits, even when the balance has finer precision. */
const CREDITS_PATTERN = /^\d{1,17}(\.\d{1,3})?$/

// The managed AI balance combines the current plan period and lifetime
// top-ups. Keep admission, workspace status and settlement on the same SQL.
export function aiCreditBalanceSql() {
  const limit = sql`(${userQuotaModel.aiCreditLimit} + ${userQuotaModel.monthlyAiCreditsLimit})`
  const used = sql`(${userQuotaModel.aiCreditUsed} + ${userQuotaModel.monthlyAiCreditsUsed})`
  return { limit, used, remaining: sql`(${limit} - ${used})` }
}

function balanceColumns() {
  const { limit, used, remaining } = aiCreditBalanceSql()
  return {
    limit: sql<string>`${limit}::text`,
    used: sql<string>`${used}::text`,
    remaining: sql<string>`${remaining}::text`,
  }
}

/** Billing publishes limits. Only settlement debits credits. */
class UserQuotaRepository {
  /** Straight from the database (not the quota cache). `undefined` = no row. */
  async getAiCredits(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<AiCredits | undefined> {
    const [row] = await tx
      .select(balanceColumns())
      .from(userQuotaModel)
      .where(eq(userQuotaModel.userId, userId))
      .limit(1)
    return row
  }

  /**
   * Adds `credits` (a string with at most 3 decimals, e.g. `"7.800"`) to
   * monthly usage first, then lifetime usage in one atomic `UPDATE` and
   * returns the new amounts. `undefined` when the
   * original quota row disappeared or was replaced; no row is created.
   */
  async incrementAiCreditUsed(
    userId: string,
    credits: string,
    tx: DatabaseClient = db,
    expectedQuotaId?: string,
  ): Promise<AiCredits | undefined> {
    if (!CREDITS_PATTERN.test(credits)) {
      throw new Error(`Invalid AI credit amount: ${credits}`)
    }
    // Each UPDATE sees the current row after any concurrent settlement or
    // billing reset. Both assignments read the same pre-update balances.
    const amount = sql`${credits}::numeric`
    const monthlyDebit = sql`least(${amount}, greatest(0, ${userQuotaModel.monthlyAiCreditsLimit} - ${userQuotaModel.monthlyAiCreditsUsed}))`
    const [row] = await tx
      .update(userQuotaModel)
      .set({
        monthlyAiCreditsUsed: sql`${userQuotaModel.monthlyAiCreditsUsed} + ${monthlyDebit}`,
        aiCreditUsed: sql`${userQuotaModel.aiCreditUsed} + (${amount} - ${monthlyDebit})`,
      })
      .where(
        and(
          eq(userQuotaModel.userId, userId),
          expectedQuotaId === undefined
            ? undefined
            : eq(userQuotaModel.id, expectedQuotaId),
        ),
      )
      .returning(balanceColumns())
    return row
  }
}

export const userQuotaRepository = new UserQuotaRepository()
