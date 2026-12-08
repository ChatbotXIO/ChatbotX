import type { PgColumn, PgTable } from "drizzle-orm/pg-core"
import { and, type DatabaseClient, eq, isNull, type SQL, sql } from "../client"
import type { ConversionOriginStore } from "../partials/conversion-event"
import { conversionEventModel } from "../schema"

/**
 * The send lease shared by every store that sends something to Meta once
 * (`MetaCapiEvent`, `AdsConversionEvent`): one worker holds `sending` under its
 * `claimToken`, only that token may end or release it, and every instant is the
 * DATABASE's `now()`, so worker clock skew never moves a lease in or out of the
 * stale window. A store's repository composes these predicates and values; it adds
 * only what is its own (the Meta generation, the terminal columns).
 */
export type LeaseColumns = {
  id: PgColumn
  workspaceId: PgColumn
  capiStatus: PgColumn
  claimToken: PgColumn
  claimedAt: PgColumn
  sendStartedAt: PgColumn
}

export type LeaseRef = { id: string; workspaceId: string; claimToken: string }

/** The row is claimable: `pending`, plus the store's own condition (Meta passes its generation). */
export const claimable = (
  table: LeaseColumns,
  ref: { id: string; workspaceId: string },
  extra?: SQL,
): SQL | undefined =>
  and(
    eq(table.id, ref.id),
    eq(table.workspaceId, ref.workspaceId),
    eq(table.capiStatus, "pending"),
    extra,
  )

/** The row is `sending` under this token; with `onlyUnstarted`, and its request never started. */
export const leaseHeldBy = (
  table: LeaseColumns,
  ref: LeaseRef,
  options: { onlyUnstarted?: boolean } = {},
): SQL | undefined =>
  and(
    eq(table.id, ref.id),
    eq(table.workspaceId, ref.workspaceId),
    eq(table.capiStatus, "sending"),
    eq(table.claimToken, ref.claimToken),
    options.onlyUnstarted ? isNull(table.sendStartedAt) : undefined,
  )

/**
 * The instant `ms` milliseconds before the database's `now()`. The one place a stale
 * threshold becomes SQL: a value that is not a finite number (an old caller still
 * passing a `Date`, an `undefined`) throws here instead of rendering into the statement.
 */
export const agoMs = (ms: number): SQL => {
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    throw new TypeError(
      `A stale threshold must be a finite number of milliseconds, got ${String(ms)}`,
    )
  }

  return sql`now() - ${ms} * interval '1 millisecond'`
}

/** `sending` rows whose lease is older than `olderThanMs`, compared in SQL. */
export const staleLease = (table: LeaseColumns, olderThanMs: number): SQL =>
  sql`${table.capiStatus} = 'sending' AND ${table.claimedAt} < ${agoMs(olderThanMs)}`

export const leaseValues = {
  claim: (claimToken: string) => ({
    capiStatus: "sending" as const,
    claimToken,
    claimedAt: sql`now()`,
    sendStartedAt: null,
  }),
  /** Keeps the first stamp: a row stored already stamped, or a repeat, is not moved. */
  markStarted: (table: LeaseColumns) => ({
    sendStartedAt: sql`COALESCE(${table.sendStartedAt}, now())`,
  }),
  /** Back to `pending` for the job's retry: the next request is stamped again. */
  release: {
    capiStatus: "pending" as const,
    claimToken: null,
    claimedAt: null,
    sendStartedAt: null,
  },
  /** The lease ends with its terminal status; the stamp stays as the record of the request. */
  finish: { claimToken: null, claimedAt: null },
}

/**
 * Deletes up to `limit` terminal rows that ended before `updatedBefore`, oldest
 * first, in one statement: the batch is locked `FOR UPDATE SKIP LOCKED`, so
 * concurrent prunes take disjoint rows. A row goes only when its history row
 * exists (the guard is in the same statement) or when it is older than the raw
 * retention, which history never keeps. `table` is the store's working table
 * (alias `e` in `extra`, the store's own row filter). Returns the count.
 */
export async function pruneTerminalWithHistory(
  tx: DatabaseClient,
  input: {
    table: PgTable
    originStore: ConversionOriginStore
    updatedBefore: Date
    retentionBefore: Date
    limit: number
    extra?: SQL
  },
): Promise<number> {
  const result = await tx.execute<Record<string, unknown>>(sql`
    WITH batch AS (
      SELECT e."id" FROM ${input.table} e
      LEFT JOIN LATERAL (
        SELECT 1 AS "one" FROM ${conversionEventModel} h
        WHERE h."originStore" = ${sql.raw(`'${input.originStore}'`)}
          AND h."workspaceId" = e."workspaceId"
          AND h."originId" = e."id"::text
          AND h."occurredAt" = e."occurredAt"
        LIMIT 1
      ) hist ON TRUE
      WHERE e."capiStatus" NOT IN ('pending', 'sending')
        ${input.extra ? sql`AND ${input.extra}` : sql``}
        AND e."updatedAt" < ${input.updatedBefore.toISOString()}::timestamptz
        AND (
          e."occurredAt" < ${input.retentionBefore.toISOString()}::timestamptz
          OR hist."one" IS NOT NULL
        )
      ORDER BY e."updatedAt", e."id"
      LIMIT ${input.limit}
      FOR UPDATE OF e SKIP LOCKED
    )
    DELETE FROM ${input.table} d
    USING batch WHERE d."id" = batch."id"
  `)

  return result.rowCount ?? 0
}
