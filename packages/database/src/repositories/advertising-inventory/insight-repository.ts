import { and, type DatabaseClient, db, eq, ne, sql } from "../../client"
import {
  ADVERTISING_INSIGHT_METRIC_SET_VERSION,
  type AdvertisingInsightGrain,
  type AdvertisingInsightLevel,
  type AdvertisingNetwork,
} from "../../partials"
import {
  advertisingInsightCoverageModel,
  advertisingInsightDailyModel,
  advertisingInsightHourlyModel,
  advertisingSyncStateModel,
} from "../../schema"
import { liftDecompressionLimit } from "../../timescale"
import { workspaceRepository } from "../workspace/repository"
import { type ClaimedRun, ownedRunCondition } from "./owned-run"
import { splitIntoBatches } from "./split-into-batches"

/** Rows written per statement: 27 columns each, well under the bind-parameter limit. */
export const INSIGHT_UPSERT_BATCH_SIZE = 500

/** The numbers of one entity in one bucket. NULL = the network did not send it (never 0). */
export type InsightMetrics = {
  spend: string | null
  impressions: number | null
  clicksAll: number | null
  linkClicks: number | null
  messagingConversationsStarted: string | null
  newMessagingConversations: string | null
  leads: string | null
  purchases: string | null
  purchaseValue: string | null
  comments: string | null
  conversions: string | null
  conversionsValue: string | null
  allConversions: string | null
  tiktokDirectMessageConversations: string | null
  tiktokMessagingAppConversations: string | null
  reach: number | null
  frequency: string | null
}

export type InsightBucketRow = {
  entityKey: string
  /** UTC instant of the start of the account-local day or hour. */
  bucketStart: Date
  /** `YYYY-MM-DD`, account-local. */
  localDate: string
  /** 0-23, hourly rows only. */
  localHour: number | null
  metrics: InsightMetrics
}

/** A half-open interval of time, `[from, to)`. */
export type InsightCoverageInterval = { from: Date; to: Date }

/**
 * The new covered interval after a chunk committed. Overlapping or touching
 * intervals join; a disjoint chunk replaces the stored interval only when it
 * is the newer one (later end): the rows of the dropped side stay stored but
 * are no longer claimed, so a gap is never read as zero delivery.
 */
export function unionCoverage(
  stored: InsightCoverageInterval | null,
  chunk: InsightCoverageInterval,
): InsightCoverageInterval {
  if (!stored) {
    return chunk
  }
  const touches =
    chunk.to.getTime() >= stored.from.getTime() &&
    chunk.from.getTime() <= stored.to.getTime()
  if (touches) {
    return {
      from: chunk.from < stored.from ? chunk.from : stored.from,
      to: chunk.to > stored.to ? chunk.to : stored.to,
    }
  }
  return chunk.to > stored.to ? chunk : stored
}

/**
 * What a reader may still claim: the interval cut to the live retention floor
 * (the timescale policies drop whole chunks on their own schedule, so a stored
 * interval can briefly outlive its rows). Null when nothing is left.
 */
export function clampCoverageToRetention(
  coverage: InsightCoverageInterval,
  retentionFloor: Date,
): InsightCoverageInterval | null {
  const from = coverage.from < retentionFloor ? retentionFloor : coverage.from
  return from < coverage.to ? { from, to: coverage.to } : null
}

export type InsightChunkInput = ClaimedRun & {
  network: AdvertisingNetwork
  grain: AdvertisingInsightGrain
  entityLevel: AdvertisingInsightLevel
  accountTimezone: string
  currency: string
  /** `[windowStartUtc, windowEndUtc)` holds every bucket the chunk read (the replacement window). */
  windowStartUtc: Date
  windowEndUtc: Date
  /** What the chunk may claim: the window, cut at the start of the current local hour for hourly. */
  claimed: InsightCoverageInterval
  /** When the read that produced `rows` began: the newer read wins an overlap. */
  dataAsOf: Date
  rows: readonly InsightBucketRow[]
  /** A chunk of a correction pass: the days from this instant up to now are corrected (a refused pass resumes below it). */
  correctionCursorAt: Date | null
  /** The last chunk of a pass that re-read the whole correction window. */
  completesCorrection: boolean
}

export type InsightChunkResult =
  | { applied: true; written: number; removed: number }
  | { applied: false }

const METRIC_COLUMNS = [
  "spend",
  "impressions",
  "clicksAll",
  "linkClicks",
  "messagingConversationsStarted",
  "newMessagingConversations",
  "leads",
  "purchases",
  "purchaseValue",
  "comments",
  "conversions",
  "conversionsValue",
  "allConversions",
  "tiktokDirectMessageConversations",
  "tiktokMessagingAppConversations",
  "reach",
  "frequency",
] as const satisfies readonly (keyof InsightMetrics)[]

const BUCKET_TABLE_NAME = {
  daily: "AdvertisingInsightDaily",
  hourly: "AdvertisingInsightHourly",
} as const satisfies Record<AdvertisingInsightGrain, string>

const toStoredRow = (input: InsightChunkInput, row: InsightBucketRow) => ({
  workspaceId: input.workspaceId,
  network: input.network,
  advertisingAccountId: input.advertisingAccountId,
  entityLevel: input.entityLevel,
  entityKey: row.entityKey,
  bucketStart: row.bucketStart,
  providerLocalDate: row.localDate,
  accountTimezone: input.accountTimezone,
  currency: input.currency,
  metricSetVersion: ADVERTISING_INSIGHT_METRIC_SET_VERSION,
  dataAsOf: input.dataAsOf,
  ...row.metrics,
})

/**
 * What an update takes from the incoming row: every column the read owns. The
 * guard `existing.dataAsOf <= excluded.dataAsOf` (in the WHERE) means an older
 * read never overwrites a newer one.
 */
const conflictSet = (table: "daily" | "hourly") => ({
  network: sql`excluded."network"`,
  providerLocalDate: sql`excluded."providerLocalDate"`,
  accountTimezone: sql`excluded."accountTimezone"`,
  currency: sql`excluded."currency"`,
  metricSetVersion: sql`excluded."metricSetVersion"`,
  dataAsOf: sql`excluded."dataAsOf"`,
  syncedAt: sql`CURRENT_TIMESTAMP`,
  ...(table === "hourly"
    ? { providerLocalHour: sql`excluded."providerLocalHour"` }
    : {}),
  ...Object.fromEntries(
    METRIC_COLUMNS.map((column) => [
      column,
      sql`excluded.${sql.identifier(column)}`,
    ]),
  ),
})

/**
 * When an existing row is rewritten: only by a read that is not older than the
 * row's, and only when something it stores changed. A pass re-reads days that
 * rarely move (yesterday's hours, the correction window), and rewriting a row
 * with the same numbers is pure WAL.
 */
const changedByNewerRead = (grain: AdvertisingInsightGrain) => {
  const table = sql.identifier(BUCKET_TABLE_NAME[grain])
  const compared = [
    ...METRIC_COLUMNS,
    "currency",
    "accountTimezone",
    "metricSetVersion",
    "providerLocalDate",
  ]
  const stored = sql.join(
    compared.map((column) => sql`${table}.${sql.identifier(column)}`),
    sql`, `,
  )
  const incoming = sql.join(
    compared.map((column) => sql`excluded.${sql.identifier(column)}`),
    sql`, `,
  )
  return sql`${table}."dataAsOf" <= excluded."dataAsOf" AND (${stored}) IS DISTINCT FROM (${incoming})`
}

async function upsertBucketRows(
  client: DatabaseClient,
  input: InsightChunkInput,
): Promise<number> {
  let written = 0
  for (const batch of splitIntoBatches(input.rows, INSIGHT_UPSERT_BATCH_SIZE)) {
    if (input.grain === "daily") {
      const stored = await client
        .insert(advertisingInsightDailyModel)
        .values(batch.map((row) => toStoredRow(input, row)))
        .onConflictDoUpdate({
          target: [
            advertisingInsightDailyModel.workspaceId,
            advertisingInsightDailyModel.advertisingAccountId,
            advertisingInsightDailyModel.entityLevel,
            advertisingInsightDailyModel.entityKey,
            advertisingInsightDailyModel.bucketStart,
          ],
          set: conflictSet("daily"),
          setWhere: changedByNewerRead("daily"),
        })
        .returning({ entityKey: advertisingInsightDailyModel.entityKey })
      written += stored.length
    } else {
      const stored = await client
        .insert(advertisingInsightHourlyModel)
        .values(
          batch.map((row) => ({
            ...toStoredRow(input, row),
            providerLocalHour: row.localHour ?? 0,
          })),
        )
        .onConflictDoUpdate({
          target: [
            advertisingInsightHourlyModel.workspaceId,
            advertisingInsightHourlyModel.advertisingAccountId,
            advertisingInsightHourlyModel.entityLevel,
            advertisingInsightHourlyModel.entityKey,
            advertisingInsightHourlyModel.bucketStart,
          ],
          set: conflictSet("hourly"),
          setWhere: changedByNewerRead("hourly"),
        })
        .returning({ entityKey: advertisingInsightHourlyModel.entityKey })
      written += stored.length
    }
  }
  return written
}

/**
 * Rows of the chunk's window that this read did not return and that no newer
 * read wrote: the network no longer reports them, so they are gone (never left
 * stale). Rows this read returned are kept whether or not they changed.
 */
async function removeOmittedRows(
  client: DatabaseClient,
  input: InsightChunkInput,
): Promise<number> {
  const returnedKeys = JSON.stringify(
    input.rows.map((row) => ({
      entityKey: row.entityKey,
      bucketStart: row.bucketStart.toISOString(),
    })),
  )
  const result = await client.execute<Record<string, unknown>>(sql`
    DELETE FROM ${sql.identifier(BUCKET_TABLE_NAME[input.grain])} AS stored
    WHERE stored."workspaceId" = ${input.workspaceId}
      AND stored."advertisingAccountId" = ${input.advertisingAccountId}
      AND stored."entityLevel" = ${input.entityLevel}
      AND stored."bucketStart" >= ${input.windowStartUtc}
      AND stored."bucketStart" < ${input.windowEndUtc}
      AND stored."dataAsOf" < ${input.dataAsOf}
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(${returnedKeys}::jsonb)
          AS returned("entityKey" text, "bucketStart" timestamptz)
        WHERE returned."entityKey" = stored."entityKey"
          AND returned."bucketStart" = stored."bucketStart"
      )
  `)
  return result.rowCount ?? 0
}

/** How long a correction pass in progress may be resumed from its cursor: the days above it are corrected as of the pass, so an older cursor would certify days that moved since. */
export const CORRECTION_CURSOR_MAX_AGE_MS = 24 * 60 * 60 * 1000

/**
 * The correction pass's state after a chunk: the cursor only moves toward
 * older days within one pass; a finished correction clears it; a pass older
 * than `CORRECTION_CURSOR_MAX_AGE_MS` starts over.
 */
function nextCorrectionState(input: {
  stored: { cursorAt: Date | null; startedAt: Date | null }
  incomingCursorAt: Date | null
  isCorrectionComplete: boolean
  now: Date
}): { cursorAt: Date | null; startedAt: Date | null } {
  if (input.isCorrectionComplete) {
    return { cursorAt: null, startedAt: null }
  }
  const { stored, incomingCursorAt, now } = input
  const isStoredFresh =
    stored.cursorAt !== null &&
    stored.startedAt !== null &&
    now.getTime() - stored.startedAt.getTime() < CORRECTION_CURSOR_MAX_AGE_MS
  if (!isStoredFresh) {
    return incomingCursorAt
      ? { cursorAt: incomingCursorAt, startedAt: now }
      : { cursorAt: null, startedAt: null }
  }
  const cursorAt =
    incomingCursorAt && stored.cursorAt && incomingCursorAt < stored.cursorAt
      ? incomingCursorAt
      : stored.cursorAt
  return { cursorAt, startedAt: stored.startedAt }
}

async function extendCoverage(
  client: DatabaseClient,
  input: InsightChunkInput,
  written: number,
): Promise<void> {
  const scope = and(
    eq(
      advertisingInsightCoverageModel.advertisingAccountId,
      input.advertisingAccountId,
    ),
    eq(advertisingInsightCoverageModel.grain, input.grain),
    eq(advertisingInsightCoverageModel.entityLevel, input.entityLevel),
  )
  // One active metric set: this chunk overwrites and deletes rows of its own version, so a
  // claim of another version over the same rows is no longer true.
  await client
    .delete(advertisingInsightCoverageModel)
    .where(
      and(
        scope,
        ne(
          advertisingInsightCoverageModel.metricSetVersion,
          ADVERTISING_INSIGHT_METRIC_SET_VERSION,
        ),
      ),
    )
  const [stored] = await client
    .select({
      id: advertisingInsightCoverageModel.id,
      coveredFromAt: advertisingInsightCoverageModel.coveredFromAt,
      coveredToAt: advertisingInsightCoverageModel.coveredToAt,
      dataAsOf: advertisingInsightCoverageModel.dataAsOf,
      accountTimezone: advertisingInsightCoverageModel.accountTimezone,
      correctionCursorAt: advertisingInsightCoverageModel.correctionCursorAt,
      correctionStartedAt: advertisingInsightCoverageModel.correctionStartedAt,
    })
    .from(advertisingInsightCoverageModel)
    .where(
      and(
        scope,
        eq(
          advertisingInsightCoverageModel.metricSetVersion,
          ADVERTISING_INSIGHT_METRIC_SET_VERSION,
        ),
      ),
    )
    .for("update")
  // Buckets cut in another time zone do not line up with these: the claim restarts.
  const keptStored =
    stored && stored.accountTimezone === input.accountTimezone ? stored : null
  const interval = unionCoverage(
    keptStored
      ? { from: keptStored.coveredFromAt, to: keptStored.coveredToAt }
      : null,
    input.claimed,
  )
  const dataAsOf =
    keptStored && keptStored.dataAsOf > input.dataAsOf
      ? keptStored.dataAsOf
      : input.dataAsOf
  const correctionAt = input.completesCorrection ? input.dataAsOf : null
  // The cursor only moves toward older days; a finished correction clears it; a restarted claim forgets it.
  const correctionState = nextCorrectionState({
    stored: {
      cursorAt: keptStored?.correctionCursorAt ?? null,
      startedAt: keptStored?.correctionStartedAt ?? null,
    },
    incomingCursorAt: input.correctionCursorAt,
    isCorrectionComplete: input.completesCorrection,
    now: input.dataAsOf,
  })
  const fields = {
    correctionCursorAt: correctionState.cursorAt,
    correctionStartedAt: correctionState.startedAt,
    accountTimezone: input.accountTimezone,
    coveredFromAt: interval.from,
    coveredToAt: interval.to,
    dataAsOf,
    lastChunkRowCount: written,
  }
  if (!stored) {
    await client.insert(advertisingInsightCoverageModel).values({
      workspaceId: input.workspaceId,
      advertisingAccountId: input.advertisingAccountId,
      grain: input.grain,
      entityLevel: input.entityLevel,
      metricSetVersion: ADVERTISING_INSIGHT_METRIC_SET_VERSION,
      ...fields,
      lastCorrectionAt: correctionAt,
    })
    return
  }
  await client
    .update(advertisingInsightCoverageModel)
    .set({
      ...fields,
      // A restarted claim forgets the correction it had.
      ...(correctionAt || !keptStored
        ? { lastCorrectionAt: correctionAt }
        : {}),
      updatedAt: input.dataAsOf,
    })
    .where(eq(advertisingInsightCoverageModel.id, stored.id))
}

export const advertisingInsightRepository = {
  /**
   * Commits one chunk of one account, atomically and fenced: the workspace is
   * not being purged, the sync-state row is still owned by this run (token,
   * kind, generation), the read rows are upserted (never over a newer read),
   * rows the network no longer returns inside the chunk's window are removed,
   * and the covered interval grows by the chunk, all in ONE transaction. A
   * worker that lost its claim writes nothing.
   */
  async commitChunk(
    input: InsightChunkInput,
    tx: DatabaseClient = db,
  ): Promise<InsightChunkResult> {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return { applied: false } as const
      }
      const [ownedState] = await client
        .select({ id: advertisingSyncStateModel.id })
        .from(advertisingSyncStateModel)
        .where(ownedRunCondition(input))
        .for("update")
      if (!ownedState) {
        return { applied: false } as const
      }
      // Upserts decompress a compressed chunk they touch, like the delete: lift the cap first.
      await liftDecompressionLimit(client)
      const written = await upsertBucketRows(client, input)
      const removed = await removeOmittedRows(client, input)
      // An hourly chunk read before its first hour closed claims nothing yet.
      if (input.claimed.from < input.claimed.to) {
        await extendCoverage(client, input, written)
      }
      return { applied: true, written, removed } as const
    })
  },

  /** The covered interval of an account's grain and level for the current metric set (null before the first committed chunk). */
  async findCoverage(
    input: {
      advertisingAccountId: string
      grain: AdvertisingInsightGrain
      entityLevel: AdvertisingInsightLevel
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({
        coveredFromAt: advertisingInsightCoverageModel.coveredFromAt,
        coveredToAt: advertisingInsightCoverageModel.coveredToAt,
        accountTimezone: advertisingInsightCoverageModel.accountTimezone,
        dataAsOf: advertisingInsightCoverageModel.dataAsOf,
        lastCorrectionAt: advertisingInsightCoverageModel.lastCorrectionAt,
        correctionCursorAt: advertisingInsightCoverageModel.correctionCursorAt,
        correctionStartedAt:
          advertisingInsightCoverageModel.correctionStartedAt,
      })
      .from(advertisingInsightCoverageModel)
      .where(
        and(
          eq(
            advertisingInsightCoverageModel.advertisingAccountId,
            input.advertisingAccountId,
          ),
          eq(advertisingInsightCoverageModel.grain, input.grain),
          eq(advertisingInsightCoverageModel.entityLevel, input.entityLevel),
          eq(
            advertisingInsightCoverageModel.metricSetVersion,
            ADVERTISING_INSIGHT_METRIC_SET_VERSION,
          ),
        ),
      )
    return row ?? null
  },

  /**
   * Retention, tidied: intervals that start before `floor` are cut to it,
   * intervals that end before it are deleted, coverage of older metric sets
   * goes too. At most `limit` rows per statement. (A reader still clamps to
   * the live floor itself: the policies and this job do not run together.)
   */
  async clipCoverage(
    input: { grain: AdvertisingInsightGrain; floor: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await tx.transaction(async (client) => {
      const dropped = await client.execute<Record<string, unknown>>(sql`
        DELETE FROM ${advertisingInsightCoverageModel}
        WHERE "id" IN (
          SELECT "id" FROM ${advertisingInsightCoverageModel}
          WHERE "grain" = ${input.grain}
            AND ("coveredToAt" <= ${input.floor}
              OR "metricSetVersion" <> ${ADVERTISING_INSIGHT_METRIC_SET_VERSION})
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
        )
      `)
      const cut = await client.execute<Record<string, unknown>>(sql`
        UPDATE ${advertisingInsightCoverageModel}
        SET "coveredFromAt" = ${input.floor}
        WHERE "id" IN (
          SELECT "id" FROM ${advertisingInsightCoverageModel}
          WHERE "grain" = ${input.grain} AND "coveredFromAt" < ${input.floor}
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
        )
      `)
      return (dropped.rowCount ?? 0) + (cut.rowCount ?? 0)
    })
  },

  /**
   * One bounded slice of an account's stored rows, for account deletion (a
   * hypertable has no foreign key to cascade): the oldest `sliceDays` of
   * buckets of each table. Returns how many rows went; zero means none left.
   */
  async deleteAccountSlice(
    input: {
      workspaceId: string
      advertisingAccountId: string
      sliceDays: number
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    await liftDecompressionLimit(tx)
    let deleted = 0
    for (const table of Object.values(BUCKET_TABLE_NAME)) {
      const result = await tx.execute<Record<string, unknown>>(sql`
        DELETE FROM ${sql.identifier(table)}
        WHERE "workspaceId" = ${input.workspaceId}
          AND "advertisingAccountId" = ${input.advertisingAccountId}
          AND "bucketStart" < (
            SELECT min("bucketStart") + make_interval(days => ${input.sliceDays})
            FROM ${sql.identifier(table)}
            WHERE "workspaceId" = ${input.workspaceId}
              AND "advertisingAccountId" = ${input.advertisingAccountId}
          )
      `)
      deleted += result.rowCount ?? 0
    }
    return deleted
  },

  /** True while any stored bucket of the account remains. */
  async hasAccountRows(
    input: { workspaceId: string; advertisingAccountId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    for (const table of Object.values(BUCKET_TABLE_NAME)) {
      const result = await tx.execute<Record<string, unknown>>(sql`
        SELECT 1 FROM ${sql.identifier(table)}
        WHERE "workspaceId" = ${input.workspaceId}
          AND "advertisingAccountId" = ${input.advertisingAccountId}
        LIMIT 1
      `)
      if (result.rows.length > 0) {
        return true
      }
    }
    return false
  },
}
