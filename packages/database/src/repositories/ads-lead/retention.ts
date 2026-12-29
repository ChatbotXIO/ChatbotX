import { db, sql } from "../../client"
import { ERASED_CLICK_ID } from "./signals"

const BATCH_LOCK_TIMEOUT = "2s"
const BATCH_STATEMENT_TIMEOUT = "10s"

/**
 * Retention of lead answers: a lead older than the period keeps its ids, status, value and
 * counts, and loses the answers and the consent answers it holds. Not an erasure: no tombstone,
 * and the identity stays, so a redelivery of the lead is not mistaken for a new one.
 */
export const adsLeadRetentionRepository = {
  /**
   * Redacts the rows of one id window after `cursor` that are older than `months`, by the
   * lead's own time (received or created time when the network gave none). Idempotent.
   */
  async redactBatch(input: {
    cursor: string | null
    batchSize: number
    months: number
  }): Promise<{ lastId: string | null; scanned: number; redacted: number }> {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('lock_timeout', ${BATCH_LOCK_TIMEOUT}, true), set_config('statement_timeout', ${BATCH_STATEMENT_TIMEOUT}, true)`,
      )
      const result = await tx.execute<{
        lastId: string | null
        scanned: number
        redacted: number
      }>(sql`
        WITH scanned AS (
          SELECT "id" FROM "FacebookLeadAdsLead"
          WHERE "id" > ${input.cursor ?? "0"}::bigint
          ORDER BY "id" LIMIT ${input.batchSize}
        ),
        redacted AS (
          UPDATE "FacebookLeadAdsLead" AS lead
          SET "answers" = NULL, "consent" = NULL, "clickId" = NULL,
              "steps" = lead."steps" || jsonb_build_object('redactedAt', now()), "updatedAt" = now()
          FROM scanned
          WHERE lead."id" = scanned."id" AND lead."state" <> 'legacy'
            AND (lead."answers" IS NOT NULL OR lead."consent" IS NOT NULL OR lead."clickId" IS NOT NULL)
            AND COALESCE(lead."submittedAt", lead."receivedAt", lead."createdAt")
                < now() - make_interval(months => ${input.months})
          RETURNING lead."id"
        ),
        scrubbed AS (
          UPDATE "AdsLeadSignal" AS signal
          SET "clickId" = NULL, "updatedAt" = now()
          FROM redacted
          WHERE signal."leadId" = redacted."id" AND signal."clickId" IS NOT NULL
          RETURNING signal."id"
        ),
        scrubbed_events AS (
          UPDATE "GoogleAdsConversionEvent" AS event
          SET "clickId" = ${ERASED_CLICK_ID}, "updatedAt" = now()
          FROM "AdsLeadSignal" AS signal
          JOIN redacted ON signal."leadId" = redacted."id"
          WHERE signal."deliveryRef" = event."id" AND event."source" = 'lead'
            AND event."clickId" <> ${ERASED_CLICK_ID}
          RETURNING event."id"
        )
        SELECT (SELECT max("id") FROM scanned)::text AS "lastId",
          (SELECT count(*) FROM scanned)::int AS "scanned",
          (SELECT count(*) FROM redacted)::int AS "redacted"
      `)
      const row = result.rows[0]
      return {
        lastId: row?.lastId ?? null,
        scanned: Number(row?.scanned ?? 0),
        redacted: Number(row?.redacted ?? 0),
      }
    })
  },
}
