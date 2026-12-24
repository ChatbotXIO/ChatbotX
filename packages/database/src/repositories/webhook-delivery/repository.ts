import { createId } from "@chatbotx.io/utils"
import { getTableColumns } from "drizzle-orm"
import {
  and,
  type DatabaseClient,
  desc,
  eq,
  gt,
  inArray,
  isStatementTimeoutError,
  lt,
  lte,
  or,
  sql,
} from "../../client"
import { logger } from "../../logger"
import {
  LIVE_WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_DELIVERY_ERROR_MAX_LENGTH,
  type WebhookDeliveryEventType,
  type WebhookDeliveryStatus,
} from "../../partials/webhook"
import { webhookDeliveryModel } from "../../schema"
import {
  type StatementTimeout,
  setLocalStatementTimeout,
} from "../../statement-timeout"
import type { WebhookDeliveryModel } from "../../types"

/** `(id, createdAt)`: the primary key of the hypertable, carried by every lookup, claim and write. */
export type WebhookDeliveryKey = Pick<WebhookDeliveryModel, "createdAt" | "id">

/** A delivery's key plus the owners every read and write is scoped by. */
export type WebhookDeliveryScope = WebhookDeliveryKey &
  Pick<WebhookDeliveryModel, "webhookId" | "workspaceId">

type RecordedWebhookDelivery = WebhookDeliveryKey &
  Pick<WebhookDeliveryModel, "webhookId">

export type WebhookDeliveryDueIn = Pick<WebhookDeliveryModel, "status"> & {
  /** Milliseconds until `nextAttemptAt` by the database clock; 0 when due. */
  dueInMs: number
}

export type DueWebhookDeliveryRef = WebhookDeliveryScope &
  Pick<WebhookDeliveryModel, "attemptCount">

/**
 * A history row: what the list shows. Not the payload (read on demand with
 * `getWebhookDelivery`) nor the worker's claim token, lease and owner ids.
 */
export type WebhookDeliveryListRow = Pick<
  WebhookDeliveryModel,
  | "attemptCount"
  | "createdAt"
  | "deliveredAt"
  | "eventId"
  | "eventType"
  | "id"
  | "lastError"
  | "lastResponseStatus"
  | "nextAttemptAt"
  | "status"
>

export type WebhookDeliverySettlement =
  | { outcome: "succeeded"; lastResponseStatus: number }
  | { outcome: "failed"; lastResponseStatus: number | null; lastError: string }
  | { outcome: "skipped"; lastError: string | null }
  | {
      outcome: "retry"
      nextAttemptAt: Date
      lastResponseStatus: number | null
      lastError: string
    }
  /** Pushed back without spending the attempt (for example while the webhook is paused). */
  | { outcome: "deferred"; nextAttemptAt: Date }

/**
 * The live statuses as SQL literals, not bind parameters: the partial index
 * `nextAttemptAt_live_idx` has the literal predicate `status IN ('pending',
 * 'processing')`, which a generic (parameterised) plan cannot match. Constants,
 * never user input.
 */
const liveStatusList = () =>
  sql.raw(
    LIVE_WEBHOOK_DELIVERY_STATUSES.map((status) => `'${status}'`).join(", "),
  )

/**
 * Lower bound of the sweeper and expiry scans: the start of the oldest chunk that
 * can still be uncompressed. Chunks are 1-day and UTC-aligned, and a chunk is
 * compressed once its end is more than 1 day old (the migration's policies), so
 * the chunk of yesterday is the oldest left. A bound of "now minus 2 days" would
 * reach into a compressed chunk and fail with "tuple decompression limit
 * exceeded". Used both in the selecting subquery and on the UPDATE target, so
 * the planner excludes the older chunks from the write as well.
 */
const uncompressedWindowStart = () =>
  sql`(date_trunc('day', now(), 'UTC') - interval '1 day')`

// A function, not a constant: tests mock the client module, and a `sql` tag evaluated at import time would break them.
const millisecondNow = () => sql`date_trunc('milliseconds', now())`

const leaseEnd = (leaseSeconds: number) =>
  sql`now() + make_interval(secs => ${leaseSeconds})`

const truncateError = (error: string) =>
  error.slice(0, WEBHOOK_DELIVERY_ERROR_MAX_LENGTH)

// A list of parameters, not one array parameter: drizzle spreads a JS array into a comma list.
const bigintArray = (values: string[]) =>
  sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::bigint[]`

const scopeWhere = (scope: WebhookDeliveryScope) =>
  and(
    eq(webhookDeliveryModel.id, scope.id),
    eq(webhookDeliveryModel.createdAt, scope.createdAt),
    eq(webhookDeliveryModel.workspaceId, scope.workspaceId),
    eq(webhookDeliveryModel.webhookId, scope.webhookId),
  )

type RawKeyRow = { createdAt: string | Date; id: string }

/** A raw row from `tx.execute`, whose `createdAt` arrives as text, with `createdAt` as a `Date`. */
const withDate = <Row extends { createdAt: string | Date }>(
  row: Row,
): Omit<Row, "createdAt"> & { createdAt: Date } => ({
  ...row,
  createdAt: new Date(row.createdAt),
})

type RawDueRow = RawKeyRow &
  Pick<WebhookDeliveryModel, "attemptCount" | "webhookId" | "workspaceId">

/** A raw due row as the exact ref the consumers enqueue: nothing else of the row travels into a job payload. */
const toDueRef = (row: RawDueRow): DueWebhookDeliveryRef => ({
  id: row.id,
  createdAt: new Date(row.createdAt),
  workspaceId: row.workspaceId,
  webhookId: row.webhookId,
  attemptCount: row.attemptCount,
})

const cursorOf = (row: { cursorAt: string; id: string }): DueScanCursor => ({
  nextAttemptAt: row.cursorAt,
  id: row.id,
})

/** `rows` and where the next page continues (`last`, `null` when empty), from raw rows ordered by `(nextAttemptAt, id)`. */
const toWaitingPage = (
  rows: (RawDueRow & { cursorAt: string })[],
): WaitingWebhookDeliveryPage => {
  const lastRow = rows.at(-1)
  return {
    rows: rows.map(toDueRef),
    last: lastRow ? cursorOf(lastRow) : null,
  }
}

/**
 * Serialises everything that records or copies one event: taken on the event id
 * for the rest of the transaction, before the dedupe read.
 */
const lockEvent = async (inner: DatabaseClient, eventId: string) => {
  await inner.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('webhook-delivery:' || ${eventId}, 0))`,
  )
}

/** The workspace purge fence: yields a row only while the workspace is not being purged, and holds a key share on it. Joined into an INSERT. */
const purgeFence = (workspaceId: string) => sql`"fence" AS (
        SELECT 1
        FROM "Workspace"
        WHERE "id" = ${workspaceId}::bigint
          AND "purgeStartedAt" IS NULL
        FOR KEY SHARE
      )`

/**
 * Continues a `(nextAttemptAt, id)` scan strictly after `after`. `>= nextAttemptAt`
 * lets the partial index bound the scan; the row comparison makes it strict.
 * `prefix` qualifies the columns (`delivery.`) when the query aliases the table.
 */
const afterDueCursor = (
  after: DueScanCursor | null | undefined,
  prefix = sql``,
) =>
  after
    ? sql`AND ${prefix}"nextAttemptAt" >= ${after.nextAttemptAt}::timestamptz
      AND (${prefix}"nextAttemptAt", ${prefix}"id") > (${after.nextAttemptAt}::timestamptz, ${after.id}::bigint)`
    : sql``

/**
 * Records one event for each of `webhookIds`, once. Takes the advisory lock on
 * the event id, then inserts only the (event, webhook) pairs that have no row
 * yet in the uncompressed window (a duplicate arrives within minutes, and the
 * compressed chunks have no `eventId` index), so a retried job, an echo or a repeated
 * provider receipt never creates a second row. Duplicate ids in the input count
 * once; webhooks that no longer exist in the workspace are skipped. Returns the
 * rows inserted; empty when all were recorded or the workspace is being purged
 * (the insert holds the workspace purge fence, so no row lands after the drain).
 *
 * Runs in its own transaction (a savepoint when `tx` is already one) because the
 * lock is transaction-scoped and the dedupe read must happen after taking it:
 * that needs READ COMMITTED, where each statement sees rows the previous lock
 * holder committed. Under REPEATABLE READ or SERIALIZABLE it would not dedupe.
 */
export async function recordWebhookDeliveries(
  input: {
    eventId: string
    eventType: WebhookDeliveryEventType
    payload: unknown
    webhookIds: string[]
    workspaceId: string
  },
  tx: DatabaseClient,
): Promise<RecordedWebhookDelivery[]> {
  const webhookIds = [...new Set(input.webhookIds)]
  if (webhookIds.length === 0) {
    return []
  }
  const ids = webhookIds.map(() => createId())
  return await tx.transaction(async (inner) => {
    await lockEvent(inner, input.eventId)
    const result = await inner.execute<RawKeyRow & { webhookId: string }>(sql`
      WITH ${purgeFence(input.workspaceId)}
      INSERT INTO "WebhookDelivery" (
        "id", "createdAt", "workspaceId", "webhookId", "eventType", "eventId",
        "payload", "status", "attemptCount", "nextAttemptAt"
      )
      SELECT
        pair."id", ${millisecondNow()}, ${input.workspaceId}, pair."webhookId",
        ${input.eventType}::"webhookDeliveryEventType", ${input.eventId},
        ${JSON.stringify(input.payload)}::jsonb, 'pending', 0, now()
      FROM unnest(${bigintArray(ids)}, ${bigintArray(webhookIds)}) AS pair("id", "webhookId"), "fence"
      WHERE EXISTS (
        SELECT 1 FROM "Webhook" AS webhook
        WHERE webhook."id" = pair."webhookId"
          AND webhook."workspaceId" = ${input.workspaceId}
      )
      AND NOT EXISTS (
        SELECT 1 FROM "WebhookDelivery" AS existing
        WHERE existing."workspaceId" = ${input.workspaceId}
          AND existing."eventId" = ${input.eventId}
          AND existing."webhookId" = pair."webhookId"
          AND existing."createdAt" >= ${uncompressedWindowStart()}
      )
      RETURNING "id", "createdAt", "webhookId"
    `)
    return result.rows.map(withDate)
  })
}

export type WebhookDeliveryResendRefusal =
  /** No such delivery in this webhook and workspace. */
  | "notFound"
  /** The delivery is still pending or processing: nothing to redo yet. */
  | "notTerminal"
  /** The webhook was deleted, is turned off or was disabled, or its workspace is being purged. */
  | "webhookUnavailable"
  /** Another pending or processing copy of the same event exists for this webhook. */
  | "liveCopyExists"

export type WebhookDeliveryResendResult =
  | { outcome: "created"; key: WebhookDeliveryKey }
  | { outcome: "refused"; reason: WebhookDeliveryResendRefusal }

/**
 * Copies a delivery into a new pending row with the same event id and payload
 * (a manual resend). Reads the original by `(id, createdAt)`, compressed or not.
 *
 * Only a finished delivery (succeeded, failed or skipped) of an active, not
 * disabled webhook is copied, and only while no pending or processing copy of
 * the same event exists for that webhook. The conditions are checked in one
 * read under the same advisory lock as recording (taken on the event id), so
 * two concurrent resends, or a resend racing a recording, cannot both insert;
 * a refusal carries the reason to tell the caller what to say.
 */
export async function insertWebhookDeliveryResend(
  source: WebhookDeliveryScope,
  tx: DatabaseClient,
): Promise<WebhookDeliveryResendResult> {
  return await tx.transaction(async (inner) => {
    const [original] = (
      await inner.execute<{ eventId: string }>(sql`
        SELECT "eventId" FROM "WebhookDelivery"
        WHERE "id" = ${source.id}
          AND "createdAt" = ${source.createdAt}
          AND "workspaceId" = ${source.workspaceId}
          AND "webhookId" = ${source.webhookId}
      `)
    ).rows
    if (!original) {
      return { outcome: "refused", reason: "notFound" }
    }
    await lockEvent(inner, original.eventId)
    // The one place the resend conditions are written. Evaluated under the lock, so no
    // concurrent resend or recording can change the answer before the insert below.
    const [state] = (
      await inner.execute<{
        hasLiveCopy: boolean
        isLive: boolean
        isWebhookAvailable: boolean
      }>(sql`
        SELECT
          original."status" IN (${liveStatusList()}) AS "isLive",
          EXISTS (
            SELECT 1 FROM "Webhook" AS webhook
            WHERE webhook."id" = original."webhookId"
              AND webhook."workspaceId" = original."workspaceId"
              AND webhook."active" = true
              AND webhook."disabledAt" IS NULL
          ) AS "isWebhookAvailable",
          EXISTS (
            SELECT 1 FROM "WebhookDelivery" AS copy
            WHERE copy."workspaceId" = original."workspaceId"
              AND copy."eventId" = original."eventId"
              AND copy."webhookId" = original."webhookId"
              AND copy."status" IN (${liveStatusList()})
              AND copy."createdAt" >= ${uncompressedWindowStart()}
          ) AS "hasLiveCopy"
        FROM "WebhookDelivery" AS original
        WHERE original."id" = ${source.id}
          AND original."createdAt" = ${source.createdAt}
          AND original."workspaceId" = ${source.workspaceId}
          AND original."webhookId" = ${source.webhookId}
      `)
    ).rows
    if (!state) {
      return { outcome: "refused", reason: "notFound" }
    }
    if (state.isLive) {
      return { outcome: "refused", reason: "notTerminal" }
    }
    if (!state.isWebhookAvailable) {
      return { outcome: "refused", reason: "webhookUnavailable" }
    }
    if (state.hasLiveCopy) {
      return { outcome: "refused", reason: "liveCopyExists" }
    }
    const inserted = await inner.execute<RawKeyRow>(sql`
      WITH ${purgeFence(source.workspaceId)}
      INSERT INTO "WebhookDelivery" (
        "id", "createdAt", "workspaceId", "webhookId", "eventType", "eventId",
        "payload", "status", "attemptCount", "nextAttemptAt"
      )
      SELECT
        ${createId()}::bigint, ${millisecondNow()}, original."workspaceId", original."webhookId",
        original."eventType", original."eventId", original."payload", 'pending', 0, now()
      FROM "WebhookDelivery" AS original, "fence"
      WHERE original."id" = ${source.id}
        AND original."createdAt" = ${source.createdAt}
        AND original."workspaceId" = ${source.workspaceId}
        AND original."webhookId" = ${source.webhookId}
      RETURNING "id", "createdAt"
    `)
    // Nothing inserted: the workspace is being purged (the fence found no row).
    if (inserted.rows.length === 0) {
      return { outcome: "refused", reason: "webhookUnavailable" }
    }
    return { outcome: "created", key: withDate(inserted.rows[0]) }
  })
}

/**
 * Claims one delivery for a worker: `pending` and due, or `processing` with an
 * expired lease. Spends an attempt and sets the lease; `nextAttemptAt` moves to
 * the lease end so a crashed worker's row becomes due again. `null` when the row
 * is not claimable (taken, not yet due, or finished).
 */
export async function claimWebhookDelivery(
  input: WebhookDeliveryScope & { claimToken: string; leaseSeconds: number },
  tx: DatabaseClient,
): Promise<WebhookDeliveryModel | null> {
  const [row] = await tx
    .update(webhookDeliveryModel)
    .set({
      status: "processing",
      claimToken: input.claimToken,
      attemptCount: sql`${webhookDeliveryModel.attemptCount} + 1`,
      leaseExpiresAt: leaseEnd(input.leaseSeconds),
      nextAttemptAt: leaseEnd(input.leaseSeconds),
    })
    .where(
      and(
        scopeWhere(input),
        inArray(webhookDeliveryModel.status, [
          ...LIVE_WEBHOOK_DELIVERY_STATUSES,
        ]),
        sql`${webhookDeliveryModel.nextAttemptAt} <= now()`,
      ),
    )
    .returning()
  return row ?? null
}

/** Where a sweep scan continues: strictly after this `(nextAttemptAt, id)`; `nextAttemptAt` is the database's own text, so no precision is lost. */
export type DueScanCursor = { nextAttemptAt: string; id: string }

/** The most due rows one sweep looks at, paused or not: bounds the work however large a paused backlog is. */
export const DUE_SCAN_WINDOW = 2000

/** Bounds the sweep's scan: a slow read must not hold the sweeper; the next run retries. */
const DUE_SCAN_STATEMENT_TIMEOUT: StatementTimeout = "5s"

export type DueWebhookDeliveryPage = {
  rows: DueWebhookDeliveryRef[]
  /** Where the next scan continues; `null` when this one reached the end of what is due (start over). */
  next: DueScanCursor | null
}

type RawDueScanRow = RawDueRow & {
  cursorAt: string
  isEligible: boolean
  windowSize: number | string
}

/**
 * Due rows for the sweeper to enqueue: pending and due, or processing whose
 * lease has expired (a crashed worker's row; `nextAttemptAt` is the lease end
 * while processing). A read, not a claim: nothing is locked or changed, the
 * consumer claims each row by `(id, createdAt)`, so a row listed twice is
 * claimed once. Rows of a webhook that is paused right now are left out (its
 * resume job wakes them when the pause ends); a deleted webhook's rows stay
 * in, so the consumer can settle them. Only the chunks that can still be
 * uncompressed (from the start of yesterday, UTC) are scanned.
 *
 * Bounded work: it looks at no more than `DUE_SCAN_WINDOW` due rows in
 * `(nextAttemptAt, id)` order, strictly after `after`, whatever the number
 * of rows of paused webhooks among them (a re-paused webhook's rows keep the
 * previous pause's, already past, `nextAttemptAt`, so they sit in front of
 * everything newer). `next` is where to continue: after the last row returned
 * when `limit` was reached, after the last row looked at when the window was
 * full, and `null` once the end of the due rows was reached. A scan that runs
 * past the statement timeout returns nothing and the same `next` as `after`,
 * so the next run tries again.
 */
export async function listDueWebhookDeliveries(
  input: { after?: DueScanCursor; limit: number },
  tx: DatabaseClient,
): Promise<DueWebhookDeliveryPage> {
  const { after = null } = input
  try {
    return await tx.transaction(async (inner) => {
      await setLocalStatementTimeout(inner, DUE_SCAN_STATEMENT_TIMEOUT)
      const result = await inner.execute<RawDueScanRow>(sql`
    WITH candidates AS (
      SELECT delivery."id", delivery."createdAt", delivery."workspaceId",
        delivery."webhookId", delivery."attemptCount", delivery."nextAttemptAt",
        delivery."nextAttemptAt"::text AS "cursorAt"
      FROM "WebhookDelivery" AS delivery
      WHERE delivery."status" IN (${liveStatusList()})
        AND delivery."nextAttemptAt" <= now()
        AND delivery."createdAt" >= ${uncompressedWindowStart()}
        ${afterDueCursor(after, sql`delivery.`)}
      ORDER BY delivery."nextAttemptAt" ASC, delivery."id" ASC
      LIMIT ${DUE_SCAN_WINDOW}
    ),
    scanned AS (
      SELECT candidate.*,
        count(*) OVER () AS "windowSize",
        row_number() OVER (ORDER BY candidate."nextAttemptAt", candidate."id") AS "position",
        NOT EXISTS (
          SELECT 1 FROM "Webhook" AS webhook
          WHERE webhook."id" = candidate."webhookId"
            AND webhook."workspaceId" = candidate."workspaceId"
            AND webhook."pausedUntil" > now()
        ) AS "isEligible"
      FROM candidates AS candidate
    ),
    ranked AS (
      SELECT scanned.*,
        count(*) FILTER (WHERE scanned."isEligible")
          OVER (ORDER BY scanned."nextAttemptAt", scanned."id") AS "eligibleRank"
      FROM scanned
    )
    SELECT "id", "createdAt", "workspaceId", "webhookId", "attemptCount",
      "cursorAt", "isEligible", "windowSize"
    FROM ranked
    WHERE ("isEligible" AND "eligibleRank" <= ${input.limit})
      OR "position" = "windowSize"
    ORDER BY "nextAttemptAt" ASC, "id" ASC
  `)
      const scanned = result.rows
      const rows = scanned.filter(({ isEligible }) => isEligible)
      // The statement keeps the first `limit` eligible rows plus the window's last row (the
      // cursor anchor), which is eligible and past `limit` once the window is full.
      const lastReturned = rows[input.limit - 1]
      if (lastReturned) {
        return {
          rows: rows.slice(0, input.limit).map(toDueRef),
          next: cursorOf(lastReturned),
        }
      }
      const lastScanned = scanned.at(-1)
      const isWindowFull =
        lastScanned !== undefined &&
        Number(lastScanned.windowSize) >= DUE_SCAN_WINDOW
      return {
        rows: rows.map(toDueRef),
        next: isWindowFull && lastScanned ? cursorOf(lastScanned) : null,
      }
    })
  } catch (error) {
    if (!isStatementTimeoutError(error)) {
      throw error
    }
    logger.warn(
      { err: error },
      "[webhooks] scanning due deliveries timed out; retrying next run",
    )
    return { rows: [], next: after }
  }
}

/**
 * Up to `limit` pending rows of one webhook that are due now, oldest due first
 * (`nextAttemptAt`, `id`), strictly after `after` when given; `last` is the
 * position of the last row returned (the next `after`), `null` when none. A
 * read: the rows already wait (a pause pushed them back to its end), so waking
 * them needs no write. A row keeps its `nextAttemptAt` until claimed, so paging
 * with `last` visits every row once however many wake-ups run in between, and
 * never returns to a row it passed. The per-webhook partial index
 * `(webhookId, nextAttemptAt, id)` serves the order. Only the chunks that can
 * still be uncompressed are scanned.
 */
export async function listWaitingWebhookDeliveries(
  input: {
    after?: DueScanCursor
    limit: number
    webhookId: string
    workspaceId: string
  },
  tx: DatabaseClient,
): Promise<WaitingWebhookDeliveryPage> {
  const { after } = input
  const result = await tx.execute<RawDueRow & { cursorAt: string }>(sql`
    SELECT "id", "createdAt", "workspaceId", "webhookId", "attemptCount",
      "nextAttemptAt"::text AS "cursorAt"
    FROM "WebhookDelivery"
    WHERE "webhookId" = ${input.webhookId}
      AND "workspaceId" = ${input.workspaceId}
      AND "status" = 'pending'
      AND "nextAttemptAt" <= now()
      AND "createdAt" >= ${uncompressedWindowStart()}
      ${afterDueCursor(after)}
    ORDER BY "nextAttemptAt" ASC, "id" ASC
    LIMIT ${input.limit}
  `)
  return toWaitingPage(result.rows)
}

export type WaitingWebhookDeliveryPage = {
  rows: DueWebhookDeliveryRef[]
  last: DueScanCursor | null
}

const settlementValues = (settlement: WebhookDeliverySettlement) => {
  switch (settlement.outcome) {
    case "succeeded":
      return {
        status: "succeeded",
        lastResponseStatus: settlement.lastResponseStatus,
        lastError: null,
        deliveredAt: new Date(),
      } as const
    case "failed":
      return {
        status: "failed",
        lastResponseStatus: settlement.lastResponseStatus,
        lastError: truncateError(settlement.lastError),
      } as const
    case "skipped":
      return {
        status: "skipped",
        lastError: settlement.lastError && truncateError(settlement.lastError),
      } as const
    case "retry":
      return {
        status: "pending",
        nextAttemptAt: settlement.nextAttemptAt,
        lastResponseStatus: settlement.lastResponseStatus,
        lastError: truncateError(settlement.lastError),
      } as const
    case "deferred":
      return {
        status: "pending",
        nextAttemptAt: settlement.nextAttemptAt,
        attemptCount: sql`GREATEST(${webhookDeliveryModel.attemptCount} - 1, 0)`,
      } as const
    default: {
      const exhaustive: never = settlement
      return exhaustive
    }
  }
}

/**
 * Writes the result of an attempt and releases the claim. Fenced by
 * `claimToken` and `status = 'processing'`: `false` means this worker no longer
 * owns the row (lease expired and reclaimed, or already settled) and must not
 * act on the outcome.
 */
export async function settleWebhookDelivery(
  input: WebhookDeliveryScope & {
    claimToken: string
    settlement: WebhookDeliverySettlement
  },
  tx: DatabaseClient,
): Promise<boolean> {
  const rows = await tx
    .update(webhookDeliveryModel)
    .set({
      ...settlementValues(input.settlement),
      claimToken: null,
      leaseExpiresAt: null,
    })
    .where(
      and(
        scopeWhere(input),
        eq(webhookDeliveryModel.claimToken, input.claimToken),
        eq(webhookDeliveryModel.status, "processing"),
      ),
    )
    .returning({ id: webhookDeliveryModel.id })
  return rows.length > 0
}

/** Bounds the expiry statement: a slow scan must not hold the sweeper; the next round retries. */
const EXPIRE_STATEMENT_TIMEOUT: StatementTimeout = "5s"

/**
 * Fails live rows (pending or processing) created before `createdBefore`, so no
 * live row is ever compressed. At most `limit` rows per call; returns how many
 * were expired. Only chunks that can still be uncompressed are scanned (from
 * the start of yesterday, UTC), so `createdBefore` should be a few hours back
 * (the sweeper uses 6), never a day or more.
 */
export async function expireStaleWebhookDeliveries(
  input: {
    createdBefore: Date
    error: string
    limit: number
  },
  tx: DatabaseClient,
): Promise<number> {
  try {
    return await tx.transaction(async (inner) => {
      await setLocalStatementTimeout(inner, EXPIRE_STATEMENT_TIMEOUT)
      const result = await inner.execute<Record<string, unknown>>(sql`
    UPDATE "WebhookDelivery" AS delivery
    SET "status" = 'failed',
        "lastError" = ${truncateError(input.error)},
        "claimToken" = NULL,
        "leaseExpiresAt" = NULL
    FROM (
      SELECT "id", "createdAt"
      FROM "WebhookDelivery"
      WHERE "status" IN (${liveStatusList()})
        AND "createdAt" >= ${uncompressedWindowStart()}
        AND "createdAt" < ${input.createdBefore}
      LIMIT ${input.limit}
      FOR UPDATE SKIP LOCKED
    ) AS stale
    WHERE delivery."id" = stale."id" AND delivery."createdAt" = stale."createdAt"
      AND delivery."createdAt" >= ${uncompressedWindowStart()}
  `)
      return result.rowCount ?? 0
    })
  } catch (error) {
    if (!isStatementTimeoutError(error)) {
      throw error
    }
    logger.warn(
      { err: error },
      "[webhooks] expiring stale deliveries timed out; retrying next round",
    )
    return 0
  }
}

/**
 * Wakes up to `limit` of a webhook's waiting rows (retries, rows pushed back by
 * a pause, rows an earlier pause left with a past `nextAttemptAt`): every
 * pending row, oldest due first, strictly after `after`. Rows due later are
 * made due now (`LEAST(nextAttemptAt, now())`); rows already due are returned
 * as they are. `last` is the position of the last row returned, by its new due
 * time: pass it as `after` to continue, until a call returns fewer than
 * `limit` rows. One bounded statement per call, so a paused high-volume
 * webhook never holds a million row locks in one transaction. Locked rows are
 * skipped (a worker is settling them). Only the chunks that can still be
 * uncompressed are touched, like the sweeper's scan; the per-webhook partial
 * index `(webhookId, nextAttemptAt, id)` serves the order.
 */
export async function rescheduleWaitingWebhookDeliveries(
  input: {
    after?: DueScanCursor
    limit: number
    webhookId: string
    workspaceId: string
  },
  tx: DatabaseClient,
): Promise<WaitingWebhookDeliveryPage> {
  const { after } = input
  const result = await tx.execute<RawDueRow & { cursorAt: string }>(sql`
    WITH woken AS (
      UPDATE "WebhookDelivery" AS delivery
      SET "nextAttemptAt" = LEAST(delivery."nextAttemptAt", now())
      FROM (
        SELECT "id", "createdAt"
        FROM "WebhookDelivery"
        WHERE "workspaceId" = ${input.workspaceId}
          AND "webhookId" = ${input.webhookId}
          AND "status" = 'pending'
          AND "createdAt" >= ${uncompressedWindowStart()}
          ${afterDueCursor(after)}
        ORDER BY "nextAttemptAt" ASC, "id" ASC
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      ) AS batch
      WHERE delivery."id" = batch."id" AND delivery."createdAt" = batch."createdAt"
        AND delivery."createdAt" >= ${uncompressedWindowStart()}
      RETURNING delivery."id", delivery."createdAt", delivery."workspaceId",
        delivery."webhookId", delivery."attemptCount", delivery."nextAttemptAt"
    )
    SELECT "id", "createdAt", "workspaceId", "webhookId", "attemptCount",
      "nextAttemptAt"::text AS "cursorAt"
    FROM woken
    ORDER BY "nextAttemptAt" ASC, "id" ASC
  `)
  return toWaitingPage(result.rows)
}

/**
 * Status and the time left until due on the database clock, one primary-key
 * read; `null` when the row does not exist. The consumer uses it when a
 * wake-up fires before the database says the row is due (clock skew).
 */
export async function getWebhookDeliveryDueIn(
  input: WebhookDeliveryScope,
  tx: DatabaseClient,
): Promise<WebhookDeliveryDueIn | null> {
  const [row] = await tx
    .select({
      status: webhookDeliveryModel.status,
      dueInMs: sql<number>`GREATEST(0, EXTRACT(EPOCH FROM (${webhookDeliveryModel.nextAttemptAt} - now())) * 1000)::float8`,
    })
    .from(webhookDeliveryModel)
    .where(scopeWhere(input))
    .limit(1)
  return row ?? null
}

/** One delivery with its payload, by `(id, createdAt)`; compressed rows are read too. */
export async function getWebhookDelivery(
  input: WebhookDeliveryScope,
  tx: DatabaseClient,
): Promise<WebhookDeliveryModel | null> {
  const [row] = await tx
    .select()
    .from(webhookDeliveryModel)
    .where(scopeWhere(input))
    .limit(1)
  return row ?? null
}

// A function: importing the repositories must not read the schema at load time.
const listColumns = () => {
  const columns = getTableColumns(webhookDeliveryModel)
  return {
    id: columns.id,
    createdAt: columns.createdAt,
    eventType: columns.eventType,
    eventId: columns.eventId,
    status: columns.status,
    attemptCount: columns.attemptCount,
    nextAttemptAt: columns.nextAttemptAt,
    lastResponseStatus: columns.lastResponseStatus,
    lastError: columns.lastError,
    deliveredAt: columns.deliveredAt,
  }
}

/**
 * A page of a webhook's history, newest first, keyset on `(createdAt, id)`
 * after `cursor`. Only rows newer than `createdAfter` (the retention window).
 */
export async function listWebhookDeliveries(
  input: {
    createdAfter: Date
    cursor?: WebhookDeliveryKey
    eventType?: WebhookDeliveryEventType
    limit: number
    status?: WebhookDeliveryStatus
    webhookId: string
    workspaceId: string
  },
  tx: DatabaseClient,
): Promise<WebhookDeliveryListRow[]> {
  const { cursor } = input
  return await tx
    .select(listColumns())
    .from(webhookDeliveryModel)
    .where(
      and(
        eq(webhookDeliveryModel.workspaceId, input.workspaceId),
        eq(webhookDeliveryModel.webhookId, input.webhookId),
        gt(webhookDeliveryModel.createdAt, input.createdAfter),
        input.status
          ? eq(webhookDeliveryModel.status, input.status)
          : undefined,
        input.eventType
          ? eq(webhookDeliveryModel.eventType, input.eventType)
          : undefined,
        // `<=` is implied by the `or` below, but it is the part that bounds the index scan on
        // `(webhookId, createdAt DESC, id DESC)`; the `or` alone is only a filter, so page N would read N pages.
        cursor
          ? and(
              lte(webhookDeliveryModel.createdAt, cursor.createdAt),
              or(
                lt(webhookDeliveryModel.createdAt, cursor.createdAt),
                and(
                  eq(webhookDeliveryModel.createdAt, cursor.createdAt),
                  lt(webhookDeliveryModel.id, cursor.id),
                ),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(
      desc(webhookDeliveryModel.createdAt),
      desc(webhookDeliveryModel.id),
    )
    .limit(input.limit)
}
