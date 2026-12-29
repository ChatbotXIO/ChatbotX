import { db, sql, type Transaction } from "@chatbotx.io/database/client"
import {
  type AdsLeadRoute,
  LEGACY_LEAD_NETWORK,
} from "@chatbotx.io/database/partials"
import {
  AdsLeadLeaseLostError,
  adsLeadRolloutRepository,
  adsLeadSignalRepository,
  isLeadIdentityErased,
  lockLeadIdentity,
} from "@chatbotx.io/database/repositories/ads-lead"
import { createId } from "@chatbotx.io/utils"
import { facebookLeadAdsLeadService } from "../facebook-lead-ads-automation/service"
import { ADS_LEAD_PROTOCOL } from "./protocol"

/** How long a processing lease lasts; the holder renews it while it works. */
export const RECEIPT_LEASE_SECONDS = 300
/** A lead that could not be read for this long (Meta keeps a lead 90 days) is not retried again. */
export const RECEIPT_RETRY_WINDOW_DAYS = 90

/** A receipt this process holds the lease of: every write below is fenced by its token. */
export type ReceiptLease = {
  id: string
  token: string
  workspaceId: string
  network: string
  leadgenId: string
  isTest: boolean
  formId: string | null
  adgroupId: string | null
  route: AdsLeadRoute | null
  contactId: string | null
  steps: Record<string, unknown>
  attempts: number
  receivedAt: Date | string | null
}

export type ReceiptClaim =
  | { kind: "claimed"; lease: ReceiptLease }
  /** Not due, taken by someone else, or no longer eligible. */
  | { kind: "skipped" }
  /** The first processor already handled it (or a quiet period / live attempt asks to wait). */
  | { kind: "handled" }
  | { kind: "waiting" }
  | { kind: "erased" }
  /** This process speaks an older protocol than the rollout requires. */
  | { kind: "refused" }

export type ReceiptDueRow = { id: string; workspaceId: string }

const leaseColumns = () =>
  sql`"id", "workspaceId", "network", "leadgenId", "isTest", "formId", "adgroupId", "route", "contactId", "steps", "attempts", "receivedAt"`

/** The one eligibility predicate: what the scanner, the retry procedure and the drain may pick up. */
const eligible = () => sql`(
  "erasedAt" IS NULL AND (
    ("state" IN ('received', 'partial') AND COALESCE("nextAttemptAt", now()) <= now())
    OR ("state" = 'processing' AND "processingLeaseUntil" < now())
    OR ("state" = 'failed' AND "failureClass" = 'retryable' AND COALESCE("nextAttemptAt", now()) <= now())
  )
)`

/** The lead row is still held by this lease and not erased: the fence of every write. */
const heldBy = (lease: Pick<ReceiptLease, "id" | "token">) =>
  sql`"id" = ${lease.id}::bigint AND "processingToken" = ${lease.token} AND "state" = 'processing' AND "erasedAt" IS NULL`

/** Seconds to wait after the nth failed attempt: 30 s doubling to 6 hours. */
const backoffSeconds = () =>
  sql`LEAST(21600, 30 * power(2, LEAST(GREATEST("attempts", 1), 20) - 1))`

const windowClosed = () =>
  sql`COALESCE("receivedAt", "createdAt") < now() - make_interval(days => ${RECEIPT_RETRY_WINDOW_DAYS})`

const asLease = (
  row: Record<string, unknown>,
  token: string,
): ReceiptLease => ({
  id: String(row.id),
  token,
  workspaceId: String(row.workspaceId),
  network: String(row.network),
  leadgenId: String(row.leadgenId),
  isTest: row.isTest === true,
  formId: (row.formId as string | null) ?? null,
  adgroupId: (row.adgroupId as string | null) ?? null,
  route: (row.route as AdsLeadRoute | null) ?? null,
  contactId: row.contactId === null ? null : String(row.contactId),
  steps: (row.steps as Record<string, unknown>) ?? {},
  attempts: Number(row.attempts),
  receivedAt: (row.receivedAt as Date | string | null) ?? null,
})

const requireOneRow = (result: { rows: unknown[] }): void => {
  if (result.rows.length === 0) {
    throw new AdsLeadLeaseLostError()
  }
}

/** Marks an identity's rows erased (a tombstone appeared while the receipt waited): keeps ids only. */
const scrubErased = async (id: string, tx: Transaction): Promise<void> => {
  await tx.execute(sql`
    UPDATE "FacebookLeadAdsLead"
    SET "answers" = NULL, "consent" = NULL, "clickId" = NULL, "erasedAt" = now(), "processingToken" = NULL,
        "processingLeaseUntil" = NULL, "nextAttemptAt" = NULL, "updatedAt" = now()
    WHERE "id" = ${id}::bigint
  `)
  await adsLeadSignalRepository.scrubForLeads(sql`SELECT ${id}::bigint`, tx)
}

/**
 * The database side of the receipt engine: leasing a receipt, fencing every write by the
 * lease, and finishing it. The orchestration (Graph reads, contact, mapping) is the worker's.
 */
export const adsLeadReceiptService = {
  /** Receipts that are due, oldest first. Selected without locks; `claim` re-checks under them. */
  async listDue(limit: number): Promise<ReceiptDueRow[]> {
    const result = await db.execute<ReceiptDueRow>(sql`
      SELECT "id"::text AS "id", "workspaceId"::text AS "workspaceId"
      FROM "FacebookLeadAdsLead"
      WHERE "workspaceId" IS NOT NULL
        AND "state" IN ('received', 'processing', 'partial', 'failed')
        AND ${eligible()}
      ORDER BY COALESCE("nextAttemptAt", "createdAt")
      LIMIT ${limit}
    `)
    return result.rows
  },

  /**
   * Takes the lease of one receipt, deciding in one transaction whether it may be processed:
   * the rollout row `FOR SHARE` first (the processing floor, the quiet period), then the
   * identity lock (a tombstone ends the lead), then the row `FOR UPDATE SKIP LOCKED`, then
   * the arbitration against a legacy attempt of the same lead.
   */
  async claim(id: string): Promise<ReceiptClaim> {
    return await db.transaction(async (tx): Promise<ReceiptClaim> => {
      const rollout = await adsLeadRolloutRepository.readForShare(tx)
      if (!rollout) {
        return { kind: "skipped" }
      }
      if (rollout.capabilities.processing > ADS_LEAD_PROTOCOL) {
        return { kind: "refused" }
      }
      const peeked = await tx.execute<{
        workspaceId: string
        network: string
        leadgenId: string
      }>(
        sql`SELECT "workspaceId"::text AS "workspaceId", "network", "leadgenId" FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
      )
      const peek = peeked.rows[0]
      if (!peek?.workspaceId) {
        return { kind: "skipped" }
      }
      const identity = {
        workspaceId: peek.workspaceId,
        network: peek.network,
        leadgenId: peek.leadgenId,
      }
      await lockLeadIdentity(identity, tx)
      const locked = await tx.execute<Record<string, unknown>>(sql`
        SELECT ${leaseColumns()} FROM "FacebookLeadAdsLead"
        WHERE "id" = ${id}::bigint AND "state" IN ('received', 'processing', 'partial', 'failed')
          AND ${eligible()}
        FOR UPDATE SKIP LOCKED
      `)
      const row = locked.rows[0]
      if (!row) {
        return { kind: "skipped" }
      }
      if (await isLeadIdentityErased(identity, tx)) {
        await scrubErased(id, tx)
        return { kind: "erased" }
      }
      if (rollout.inQuietPeriod) {
        await tx.execute(sql`
          UPDATE "FacebookLeadAdsLead"
          SET "nextAttemptAt" = ${rollout.quietUntil}::timestamptz,
              "state" = CASE WHEN "state" = 'processing' THEN 'received' ELSE "state" END, "updatedAt" = now()
          WHERE "id" = ${id}::bigint
        `)
        return { kind: "waiting" }
      }
      // Only Meta leads were ever processed by the first processor.
      const arbitration =
        identity.network === LEGACY_LEAD_NETWORK
          ? await facebookLeadAdsLeadService.arbitrateLegacyAttempt(
              identity,
              tx,
            )
          : ({ decision: "process" } as const)
      if (arbitration.decision === "handled") {
        await tx.execute(sql`
          UPDATE "FacebookLeadAdsLead"
          SET "state" = 'ready', "duplicateOf" = ${arbitration.legacyRowId}::bigint, "nextAttemptAt" = NULL,
              "failureClass" = NULL, "failureReason" = NULL, "processingToken" = NULL,
              "processingLeaseUntil" = NULL, "updatedAt" = now()
          WHERE "id" = ${id}::bigint
        `)
        return { kind: "handled" }
      }
      if (arbitration.decision === "wait") {
        await tx.execute(sql`
          UPDATE "FacebookLeadAdsLead"
          SET "nextAttemptAt" = ${arbitration.until}::timestamptz,
              "state" = CASE WHEN "state" = 'processing' THEN 'received' ELSE "state" END, "updatedAt" = now()
          WHERE "id" = ${id}::bigint
        `)
        return { kind: "waiting" }
      }
      const token = createId()
      await tx.execute(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "state" = 'processing', "processingToken" = ${token},
            "processingLeaseUntil" = now() + make_interval(secs => ${RECEIPT_LEASE_SECONDS}),
            "attempts" = "attempts" + 1, "updatedAt" = now()
        WHERE "id" = ${id}::bigint
      `)
      return {
        kind: "claimed",
        lease: asLease({ ...row, attempts: Number(row.attempts) + 1 }, token),
      }
    })
  },

  /** Extends the lease while the holder works; false when it was lost. */
  async renewLease(lease: ReceiptLease): Promise<boolean> {
    const result = await db.execute<Record<string, unknown>>(sql`
      UPDATE "FacebookLeadAdsLead"
      SET "processingLeaseUntil" = now() + make_interval(secs => ${RECEIPT_LEASE_SECONDS})
      WHERE ${heldBy(lease)}
      RETURNING "id"
    `)
    return result.rows.length > 0
  },

  /** Throws `AdsLeadLeaseLostError` unless the lease is still held and the lead not erased. */
  async assertHeld(lease: ReceiptLease): Promise<void> {
    requireOneRow(
      await db.execute<Record<string, unknown>>(
        sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE ${heldBy(lease)}`,
      ),
    )
  },

  /** Stores what the network returned: the answers, the lead's own time, the form's name. */
  async storeFetched(
    lease: ReceiptLease,
    input: { answers: unknown; submittedAt: Date | null; formName?: string },
  ): Promise<void> {
    requireOneRow(
      await db.execute<Record<string, unknown>>(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "answers" = ${JSON.stringify(input.answers)}::jsonb,
            "submittedAt" = COALESCE(${input.submittedAt}::timestamptz, "submittedAt"),
            "formName" = COALESCE(${input.formName ?? null}, "formName"),
            "steps" = "steps" || jsonb_build_object('fetchedAt', now()), "updatedAt" = now()
        WHERE ${heldBy(lease)}
        RETURNING "id"
      `),
    )
  },

  /** The answers the lead was delivered with, read under the lease (a network that delivers the whole lead). */
  async readAnswers(lease: ReceiptLease): Promise<unknown[]> {
    const result = await db.execute<{ answers: unknown }>(sql`
      SELECT "answers" FROM "FacebookLeadAdsLead" WHERE ${heldBy(lease)}
    `)
    requireOneRow(result)
    const answers = result.rows[0]?.answers
    return Array.isArray(answers) ? answers : []
  },

  /** The ad the lead came from, as the attribution step stored it (null when the network did not say). */
  async readAdId(lease: ReceiptLease): Promise<string | null> {
    const result = await db.execute<{ adId: string | null }>(sql`
      SELECT "adId" FROM "FacebookLeadAdsLead" WHERE ${heldBy(lease)}
    `)
    requireOneRow(result)
    return result.rows[0]?.adId ?? null
  },

  /** Remembers that a step finished, so a retry does not repeat it. */
  async markStep(lease: ReceiptLease, step: string): Promise<void> {
    requireOneRow(
      await db.execute<Record<string, unknown>>(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "steps" = "steps" || jsonb_build_object(${step}::text, now()), "updatedAt" = now()
        WHERE ${heldBy(lease)}
        RETURNING "id"
      `),
    )
  },

  /** Reserves one mapped field before it is applied; false when it was already applied (a retry skips it). */
  async reserveMappingField(
    lease: ReceiptLease,
    fieldKey: string,
  ): Promise<boolean> {
    await adsLeadReceiptService.assertHeld(lease)
    const result = await db.execute<Record<string, unknown>>(sql`
      INSERT INTO "AdsLeadMappingOp" ("id", "workspaceId", "leadId", "fieldKey", "appliedAt")
      VALUES (${createId()}::bigint, ${lease.workspaceId}::bigint, ${lease.id}::bigint, ${fieldKey}, now())
      ON CONFLICT ("leadId", "fieldKey") DO NOTHING
      RETURNING "id"
    `)
    return result.rows.length > 0
  },

  /** Gives a reservation back after the field could not be applied, so a retry applies it. */
  async releaseMappingField(
    lease: ReceiptLease,
    fieldKey: string,
  ): Promise<void> {
    await db.execute(sql`
      DELETE FROM "AdsLeadMappingOp"
      WHERE "leadId" = ${lease.id}::bigint AND "fieldKey" = ${fieldKey}
    `)
  },

  /**
   * Ends the lead as `ready`, in one transaction under the lease: the automation's counter
   * once (`steps.counterAt`), the first history row, and the `received` event row (stored
   * undelivered, ids only). `incompleteReason` keeps what a lead that gave up on a field
   * mapping still lacks.
   */
  async complete(
    lease: ReceiptLease,
    input: {
      matchedAutomationId: string | null
      formName?: string
      incompleteReason?: string
    },
  ): Promise<void> {
    await db.transaction(async (tx) => {
      const rollout = await adsLeadRolloutRepository.readForShare(tx)
      if (!rollout || rollout.capabilities.processing > ADS_LEAD_PROTOCOL) {
        throw new AdsLeadLeaseLostError()
      }
      const locked = await tx.execute<{ steps: Record<string, unknown> }>(sql`
        SELECT "steps" FROM "FacebookLeadAdsLead" WHERE ${heldBy(lease)} FOR UPDATE
      `)
      requireOneRow(locked)
      const counted = Boolean(locked.rows[0]?.steps.counterAt)
      if (input.matchedAutomationId && !counted) {
        await tx.execute(sql`
          UPDATE "FacebookLeadAdsAutomation" SET "leadsHandledCount" = "leadsHandledCount" + 1
          WHERE "id" = ${input.matchedAutomationId}::bigint
        `)
      }
      const updated = await tx.execute<{
        id: string
        contactId: string | null
        formId: string | null
        adId: string | null
        submittedAt: Date | null
        recovered: boolean
      }>(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "state" = 'ready', "matchedAutomationId" = ${input.matchedAutomationId}::bigint,
            "formName" = COALESCE(${input.formName ?? null}, "formName"),
            "failureClass" = NULL, "failureReason" = ${input.incompleteReason ?? null},
            "nextAttemptAt" = NULL, "processingToken" = NULL, "processingLeaseUntil" = NULL,
            "steps" = "steps" || jsonb_build_object('completedAt', now()) ${
              input.matchedAutomationId && !counted
                ? sql`|| jsonb_build_object('counterAt', now())`
                : sql``
            },
            "updatedAt" = now()
        WHERE ${heldBy(lease)}
        RETURNING "id"::text AS "id", "contactId"::text AS "contactId", "formId", "adId", "submittedAt", "recovered"
      `)
      const lead = updated.rows[0]
      if (!lead) {
        throw new AdsLeadLeaseLostError()
      }
      await tx.execute(sql`
        INSERT INTO "AdsLeadStatusChange" ("id", "workspaceId", "leadId", "fromStatus", "toStatus", "version", "via")
        SELECT ${createId()}::bigint, ${lease.workspaceId}::bigint, ${lease.id}::bigint, '', 'new', 0, 'rule'
        WHERE NOT EXISTS (SELECT 1 FROM "AdsLeadStatusChange" WHERE "leadId" = ${lease.id}::bigint AND "version" = 0)
      `)
      const payload = {
        leadId: lease.id,
        workspaceId: lease.workspaceId,
        network: lease.network,
        leadgenId: lease.leadgenId,
        formId: lead.formId,
        adId: lead.adId,
        contactId: lead.contactId,
        matchedAutomationId: input.matchedAutomationId,
        submittedAt: lead.submittedAt,
        recovered: lead.recovered,
      }
      // A test lead has no side effects: no event, so no webhook.
      if (lease.isTest) {
        return
      }
      await tx.execute(sql`
        INSERT INTO "AdsLeadEvent" ("id", "workspaceId", "leadId", "kind", "version", "payload")
        VALUES (${createId()}::bigint, ${lease.workspaceId}::bigint, ${lease.id}::bigint, 'received', 1, ${JSON.stringify(payload)}::jsonb)
        ON CONFLICT ("leadId", "kind", "version") DO NOTHING
      `)
    })
  },

  /**
   * The lead is a test lead: kept (answers, history, the Test tag) but with no side effect. Returns
   * the lease to finish with, which now carries the test flag so `complete` writes no event.
   */
  async markTest(lease: ReceiptLease): Promise<ReceiptLease> {
    requireOneRow(
      await db.execute<Record<string, unknown>>(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "isTest" = true, "testStatus" = 'test', "updatedAt" = now()
        WHERE ${heldBy(lease)}
        RETURNING "id"
      `),
    )
    return { ...lease, isTest: true }
  },

  /** A field mapping failed: the lead waits and is tried again (the failing field is named). */
  async markPartial(lease: ReceiptLease, fieldKey: string): Promise<void> {
    requireOneRow(
      await db.execute<Record<string, unknown>>(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "state" = 'partial', "failureClass" = 'retryable', "failureReason" = ${`mapping:${fieldKey}`},
            "steps" = "steps" || jsonb_build_object('mappingFailures', COALESCE(("steps"->>'mappingFailures')::int, 0) + 1),
            "nextAttemptAt" = now() + make_interval(secs => ${backoffSeconds()}),
            "processingToken" = NULL, "processingLeaseUntil" = NULL, "updatedAt" = now()
        WHERE ${heldBy(lease)}
        RETURNING "id"
      `),
    )
  },

  /**
   * The lead could not be read now. Always retryable (a temporary cause never becomes
   * permanent), until the retry window since it was received has closed.
   */
  async markRetryable(lease: ReceiptLease, reason: string): Promise<void> {
    requireOneRow(
      await db.execute<Record<string, unknown>>(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "state" = 'failed',
            "failureClass" = CASE WHEN ${windowClosed()} THEN 'permanent' ELSE 'retryable' END,
            "failureReason" = CASE WHEN ${windowClosed()} THEN 'retryWindowClosed' ELSE ${reason} END,
            "nextAttemptAt" = CASE WHEN ${windowClosed()} THEN NULL ELSE now() + make_interval(secs => ${backoffSeconds()}) END,
            "processingToken" = NULL, "processingLeaseUntil" = NULL, "updatedAt" = now()
        WHERE ${heldBy(lease)}
        RETURNING "id"
      `),
    )
  },

  /** The delivery is not for this Page any more (it moved): final, nothing was fetched. */
  async markPermanent(lease: ReceiptLease, reason: string): Promise<void> {
    requireOneRow(
      await db.execute<Record<string, unknown>>(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "state" = 'failed', "failureClass" = 'permanent', "failureReason" = ${reason},
            "nextAttemptAt" = NULL, "processingToken" = NULL, "processingLeaseUntil" = NULL, "updatedAt" = now()
        WHERE ${heldBy(lease)}
        RETURNING "id"
      `),
    )
  },

  /** The owner is blocked: look again later, without counting an attempt. */
  async deferBlocked(id: string): Promise<void> {
    await db.execute(sql`
      UPDATE "FacebookLeadAdsLead"
      SET "nextAttemptAt" = now() + interval '15 minutes', "updatedAt" = now()
      WHERE "id" = ${id}::bigint AND ${eligible()}
    `)
  },
}
