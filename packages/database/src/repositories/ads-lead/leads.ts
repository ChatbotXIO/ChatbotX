import { createId } from "@chatbotx.io/utils"
import { type DatabaseClient, db, sql } from "../../client"
import type {
  AdsLeadSource,
  AdsLeadState,
  AdsLeadStatus,
} from "../../partials/ads-lead"
import { adsLeadErasureRepository } from "./erasure"
import { adsLeadExportRepository } from "./exports"
import { lockLeadIdentity } from "./identity"
import { type AdsLeadListFilters, filterConditions } from "./lead-filters"
import { adsLeadSignalRepository } from "./signals"

type Cursor = { submittedAt: string | null; id: string }

/** The columns a lead is shown with; answers are read by `findOne` only. */
const summaryColumns = () => sql`
  lead."id"::text AS "id", lead."state", lead."source", lead."network", lead."leadgenId",
  lead."formId", lead."formName", lead."adId", lead."adName", lead."adsetId", lead."adsetName",
  lead."campaignId", lead."campaignName", lead."contactId"::text AS "contactId",
  lead."status", lead."value"::text AS "value", lead."currency", lead."version",
  lead."isTest", lead."recovered", lead."erasedAt", lead."submittedAt", lead."receivedAt",
  lead."closedAt", lead."failureReason", lead."createdAt"`

type SummaryRow = {
  id: string
  state: AdsLeadState
  source: AdsLeadSource
  network: string
  leadgenId: string
  formId: string | null
  formName: string | null
  adId: string | null
  adName: string | null
  adsetId: string | null
  adsetName: string | null
  campaignId: string | null
  campaignName: string | null
  contactId: string | null
  status: AdsLeadStatus
  value: string | null
  currency: string | null
  version: number
  isTest: boolean
  recovered: boolean
  erasedAt: Date | null
  submittedAt: Date | null
  receivedAt: Date | null
  closedAt: Date | null
  failureReason: string | null
  createdAt: Date
}

export type AdsLeadSummary = SummaryRow
export type AdsLeadDetail = SummaryRow & {
  answers: unknown
  consent: unknown
  history: {
    fromStatus: string
    toStatus: string
    version: number
    via: string
    actorUserId: string | null
    createdAt: Date
  }[]
}

const requireRow = <T>(rows: T[]): T => {
  const [row] = rows
  if (!row) {
    throw new Error("expected one row")
  }
  return row
}

export type LockedLead = {
  id: string
  state: AdsLeadState
  source: AdsLeadSource
  status: AdsLeadStatus
  value: string | null
  currency: string | null
  version: number
  network: string
  leadgenId: string
  isTest: boolean
  erasedAt: Date | null
  closedAt: Date | null
  /** The click of the ad (Google `gcl_id`). */
  clickId: string | null
  /** The ad account or Page the delivery was accepted for (`route.pageId`). */
  adAccountId: string | null
  submittedAt: Date | null
  receivedAt: Date | null
}

export type StatusChangeResult = {
  leadId: string
  status: AdsLeadStatus
  value: string | null
  currency: string | null
  version: number
}

/** Keyset condition for `submittedAt DESC NULLS LAST, id ASC`; the timestamp stays as text (microseconds). */
const cursorCondition = (cursor: Cursor | null) => {
  if (!cursor) {
    return sql``
  }
  if (!cursor.submittedAt) {
    return sql`AND (lead."submittedAt" IS NULL AND lead."id" > ${cursor.id}::bigint)`
  }
  return sql`AND (lead."submittedAt" < ${cursor.submittedAt}::timestamptz
    OR (lead."submittedAt" = ${cursor.submittedAt}::timestamptz AND lead."id" > ${cursor.id}::bigint)
    OR lead."submittedAt" IS NULL)`
}

/** Reads and writes of one lead through the public operations; every write is one transaction. */
export const adsLeadRepository = {
  /**
   * One page, newest first by the lead's own time (leads not read from the network yet come
   * last). The order key moves while a lead is being processed, so a page is a live view, never
   * a snapshot. The cursor keeps the timestamp as the database printed it (microseconds).
   */
  async list(input: {
    workspaceId: string
    limit: number
    cursor: Cursor | null
    filters: AdsLeadListFilters
  }): Promise<{ rows: SummaryRow[]; next: Cursor | null }> {
    const cursor = input.cursor
    const after = cursorCondition(cursor)
    const result = await db.execute<
      SummaryRow & { submittedAtText: string | null }
    >(sql`
      SELECT ${summaryColumns()}, lead."submittedAt"::text AS "submittedAtText"
      FROM "FacebookLeadAdsLead" AS lead
      WHERE lead."workspaceId" = ${input.workspaceId}::bigint AND ${filterConditions(input.filters)} ${after}
      ORDER BY lead."submittedAt" DESC NULLS LAST, lead."id" ASC
      LIMIT ${input.limit + 1}
    `)
    const rows = result.rows.slice(0, input.limit)
    const last = rows.at(-1)
    return {
      rows: rows.map(({ submittedAtText: _text, ...row }) => row),
      next:
        result.rows.length > input.limit && last
          ? { submittedAt: last.submittedAtText, id: last.id }
          : null,
    }
  },

  async findOne(input: {
    workspaceId: string
    leadId: string
  }): Promise<AdsLeadDetail | null> {
    const result = await db.execute<
      SummaryRow & { answers: unknown; consent: unknown }
    >(sql`
      SELECT ${summaryColumns()}, lead."answers", lead."consent"
      FROM "FacebookLeadAdsLead" AS lead
      WHERE lead."id" = ${input.leadId}::bigint AND lead."workspaceId" = ${input.workspaceId}::bigint
    `)
    const lead = result.rows[0]
    if (!lead) {
      return null
    }
    const history = await db.execute<AdsLeadDetail["history"][number]>(sql`
      SELECT "fromStatus", "toStatus", "version", "via", "actorUserId"::text AS "actorUserId", "createdAt"
      FROM "AdsLeadStatusChange"
      WHERE "leadId" = ${input.leadId}::bigint
      ORDER BY "version" ASC, "id" ASC
    `)
    return { ...lead, history: history.rows }
  },

  /** Locks the lead of the workspace; null when it is not there. */
  async lockOne(
    input: { workspaceId: string; leadId: string },
    tx: DatabaseClient,
  ): Promise<LockedLead | null> {
    const result = await tx.execute<LockedLead>(sql`
      SELECT "id"::text AS "id", "state", "source", "status", "value"::text AS "value", "currency",
        "version", "network", "leadgenId", "isTest", "erasedAt", "closedAt", "clickId",
        "route"->>'pageId' AS "adAccountId", "submittedAt", "receivedAt"
      FROM "FacebookLeadAdsLead"
      WHERE "id" = ${input.leadId}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
      FOR UPDATE
    `)
    return result.rows[0] ?? null
  },

  /**
   * Writes a change of status or value on a locked lead: the version moves by one, the history
   * row is written, and a status change also stores its event (ids only), all in the caller's
   * transaction.
   */
  async applyChange(
    input: {
      lead: LockedLead
      workspaceId: string
      status: AdsLeadStatus
      value: { amount: string | null; currency: string | null } | undefined
      via: "ui" | "api" | "rule"
      actorUserId: string | null
    },
    tx: DatabaseClient,
  ): Promise<StatusChangeResult> {
    const { lead } = input
    const nextValue = input.value ?? {
      amount: lead.value,
      currency: lead.currency,
    }
    const updated = requireRow(
      (
        await tx.execute<{ version: number; value: string | null }>(sql`
          UPDATE "FacebookLeadAdsLead"
          SET "status" = ${input.status}, "value" = ${nextValue.amount}::numeric,
              "currency" = ${nextValue.currency}, "version" = "version" + 1, "updatedAt" = now()
          WHERE "id" = ${lead.id}::bigint
          RETURNING "version", "value"::text AS "value"
        `)
      ).rows,
    )
    await tx.execute(sql`
      INSERT INTO "AdsLeadStatusChange" ("id", "workspaceId", "leadId", "fromStatus", "toStatus", "version", "via", "actorUserId")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${lead.id}::bigint, ${lead.status}, ${input.status},
        ${updated.version}, ${input.via}, ${input.actorUserId}::bigint)
    `)
    // A test lead has no side effects: its status change stores no event.
    if (input.status !== lead.status && !lead.isTest) {
      const payload = {
        leadId: lead.id,
        workspaceId: input.workspaceId,
        network: lead.network,
        leadgenId: lead.leadgenId,
        fromStatus: lead.status,
        toStatus: input.status,
        version: updated.version,
      }
      await tx.execute(sql`
        INSERT INTO "AdsLeadEvent" ("id", "workspaceId", "leadId", "kind", "version", "payload")
        VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${lead.id}::bigint, 'statusChanged',
          ${updated.version}, ${JSON.stringify(payload)}::jsonb)
        ON CONFLICT ("leadId", "kind", "version") DO NOTHING
      `)
    }
    return {
      leadId: lead.id,
      status: input.status,
      value: updated.value,
      currency: nextValue.currency,
      version: updated.version,
    }
  },

  /** Closes an open conversation lead (the next one for the same conversation is a new occurrence). */
  async close(
    input: { leadId: string },
    tx: DatabaseClient,
  ): Promise<{ version: number }> {
    return requireRow(
      (
        await tx.execute<{ version: number }>(sql`
          UPDATE "FacebookLeadAdsLead"
          SET "closedAt" = COALESCE("closedAt", now()), "version" = "version" + 1, "updatedAt" = now()
          WHERE "id" = ${input.leadId}::bigint
          RETURNING "version"
        `)
      ).rows,
    )
  },

  /**
   * Erases one lead identity: the tombstone, then the personal data of every row with that
   * identity (a duplicate linked to another contact included), then the exports that may hold
   * it. Takes the identity lock before it touches any row, the same order as the contact
   * erasure, and never locks the lead row first. Idempotent. Returns false when the lead is
   * not in the workspace.
   */
  async erase(
    input: { workspaceId: string; leadId: string },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const found = await tx.execute<{
      network: string
      leadgenId: string
      createdAt: Date
    }>(sql`
      SELECT "network", "leadgenId", "createdAt" FROM "FacebookLeadAdsLead"
      WHERE "id" = ${input.leadId}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
    `)
    const identity = found.rows[0]
    if (!identity) {
      return false
    }
    await lockLeadIdentity(identity, tx)
    await tx.execute(sql`
      INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId")
      VALUES (${input.workspaceId}::bigint, ${identity.network}, ${identity.leadgenId})
      ON CONFLICT DO NOTHING
    `)
    await tx.execute(sql`
      UPDATE "FacebookLeadAdsLead"
      SET "answers" = NULL, "consent" = NULL, "clickId" = NULL, "erasedAt" = COALESCE("erasedAt", now()),
          "closedAt" = CASE WHEN "source" = 'conversation' THEN COALESCE("closedAt", now()) ELSE "closedAt" END,
          "processingToken" = NULL, "processingLeaseUntil" = NULL, "updatedAt" = now()
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${identity.network}
        AND "leadgenId" = ${identity.leadgenId}
    `)
    await adsLeadSignalRepository.scrubForLeads(
      sql`SELECT "id" FROM "FacebookLeadAdsLead"
        WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${identity.network}
          AND "leadgenId" = ${identity.leadgenId}`,
      tx,
    )
    await adsLeadExportRepository.invalidateForErasure(
      { workspaceId: input.workspaceId, since: identity.createdAt },
      tx,
    )
    return true
  },

  /** The id of a contact of the workspace, locked: the barrier a contact deletion takes first. */
  async lockContact(
    input: { workspaceId: string; contactId: string },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const result = await tx.execute<Record<string, unknown>>(sql`
      SELECT 1 FROM "Contact"
      WHERE "id" = ${input.contactId}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
      FOR UPDATE
    `)
    return result.rows.length > 0
  },

  /** Idempotency of a write: the first result of a key is returned again, a key with other input is refused. */
  async beginRequest(
    input: {
      workspaceId: string
      actorScope: string
      procedure: string
      idempotencyKey: string
      fingerprint: string
    },
    tx: DatabaseClient,
  ): Promise<
    | { kind: "new"; requestId: string }
    | { kind: "replay"; result: unknown }
    | { kind: "reused" }
  > {
    const requestId = createId()
    const inserted = await tx.execute<{ id: string }>(sql`
      INSERT INTO "AdsLeadRequest" ("id", "workspaceId", "actorScope", "procedure", "idempotencyKey", "inputFingerprint")
      VALUES (${requestId}::bigint, ${input.workspaceId}::bigint, ${input.actorScope}, ${input.procedure},
        ${input.idempotencyKey}, ${input.fingerprint})
      ON CONFLICT ("workspaceId", "actorScope", "procedure", "idempotencyKey") DO NOTHING
      RETURNING "id"::text AS "id"
    `)
    if (inserted.rows.length > 0) {
      return { kind: "new", requestId }
    }
    const existing = requireRow(
      (
        await tx.execute<{ inputFingerprint: string; result: unknown }>(sql`
          SELECT "inputFingerprint", "result" FROM "AdsLeadRequest"
          WHERE "workspaceId" = ${input.workspaceId}::bigint AND "actorScope" = ${input.actorScope}
            AND "procedure" = ${input.procedure} AND "idempotencyKey" = ${input.idempotencyKey}
        `)
      ).rows,
    )
    return existing.inputFingerprint === input.fingerprint
      ? { kind: "replay", result: existing.result }
      : { kind: "reused" }
  },

  async finishRequest(
    input: { requestId: string; leadId: string; result: unknown },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE "AdsLeadRequest"
      SET "leadId" = ${input.leadId}::bigint, "result" = ${JSON.stringify(input.result)}::jsonb, "updatedAt" = now()
      WHERE "id" = ${input.requestId}::bigint
    `)
  },

  /** Whether the lead backfill finished: list and export are inert until it did. */
  async isBackfillDone(): Promise<boolean> {
    const result = await db.execute<{ done: boolean }>(
      sql`SELECT "backfillDoneAt" IS NOT NULL AS "done" FROM "AdsLeadRollout" WHERE "id" = 1`,
    )
    return result.rows[0]?.done === true
  },

  /**
   * Erases the leads of a contact that stays: the same function the contact deletion runs,
   * behind the same contact lock. Returns how many identities it reached; null when the
   * contact is not in the workspace.
   */
  async eraseForContact(
    input: { workspaceId: string; contactId: string },
    tx: DatabaseClient,
  ): Promise<number | null> {
    if (!(await adsLeadRepository.lockContact(input, tx))) {
      return null
    }
    return await adsLeadErasureRepository.eraseForContacts(
      { workspaceId: input.workspaceId, contactIds: [input.contactId] },
      tx,
    )
  },
}
