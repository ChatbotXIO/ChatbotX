import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  getTableColumns,
  gte,
  lte,
  type SQL,
  sql,
} from "../../client"
import { platformAiUsageDailyModel } from "../../schema"
import type { PlatformAiUsageDailyModel } from "../../types"

const t = platformAiUsageDailyModel

/** The primary key of one Daily row. */
export type PlatformAiUsageDailyKey = Pick<
  PlatformAiUsageDailyModel,
  "day" | "tenantId" | "ownerId" | "workspaceId" | "provider"
> & { model: string }

/** Amounts to add to one Daily row; `creditsCharged` is a numeric string. */
export type PlatformAiUsageDailyIncrement = PlatformAiUsageDailyKey & {
  calls: number
  inputTokens: number
  outputTokens: number
  audioDurationMs: number
  costMicroUsd: number
  creditsCharged: string
}

/** Keyset position inside one tenant: the rest of the primary key. */
export type PlatformAiUsageCursor = Pick<
  PlatformAiUsageDailyModel,
  "day" | "ownerId" | "workspaceId" | "provider"
> & { model: string }

export const PLATFORM_AI_USAGE_PAGE_MAX = 500

/** Filters shared by the usage list and its totals. Days are inclusive. */
export type PlatformAiUsageFilter = {
  tenantId: string
  from: string
  to: string
  ownerId?: string
  workspaceId?: string
  provider?: string
  model?: string
}

/** Sums of the rows a filter matches. */
export type PlatformAiUsageTotals = {
  calls: number
  inputTokens: number
  outputTokens: number
  audioDurationMs: number
  costMicroUsd: number
  /** Exact numeric string, 3 decimals. */
  creditsCharged: string
}

/** Always starts with the tenant, so every read stays inside one tenant. */
const filterConditions = (
  props: PlatformAiUsageFilter,
): (SQL | undefined)[] => [
  eq(t.tenantId, props.tenantId),
  gte(t.day, props.from),
  lte(t.day, props.to),
  props.ownerId === undefined ? undefined : eq(t.ownerId, props.ownerId),
  props.workspaceId === undefined
    ? undefined
    : eq(t.workspaceId, props.workspaceId),
  props.provider === undefined ? undefined : eq(t.provider, props.provider),
  props.model === undefined ? undefined : eq(t.modelKey, props.model),
]

/**
 * SQL access to `PlatformAiUsageDaily`, the retained AI Platform usage
 * rollup. No caching here.
 */
class PlatformAiUsageRepository {
  /**
   * Adds to the row of this key, creating it on first use. Atomic and safe
   * under concurrency: `ON CONFLICT DO UPDATE SET x = x + excluded.x`.
   */
  async addDaily(
    row: PlatformAiUsageDailyIncrement,
    tx: DatabaseClient = db,
  ): Promise<void> {
    const { model, ...amounts } = row
    await tx
      .insert(t)
      .values({ ...amounts, modelKey: model })
      .onConflictDoUpdate({
        target: [
          t.day,
          t.tenantId,
          t.ownerId,
          t.workspaceId,
          t.provider,
          t.modelKey,
        ],
        set: {
          calls: sql`${t.calls} + excluded."calls"`,
          inputTokens: sql`${t.inputTokens} + excluded."inputTokens"`,
          outputTokens: sql`${t.outputTokens} + excluded."outputTokens"`,
          audioDurationMs: sql`${t.audioDurationMs} + excluded."audioDurationMs"`,
          costMicroUsd: sql`${t.costMicroUsd} + excluded."costMicroUsd"`,
          creditsCharged: sql`${t.creditsCharged} + excluded."creditsCharged"`,
          updatedAt: sql`now()`,
        },
      })
  }

  /**
   * One page of a tenant's rows in `[from, to]` (inclusive `YYYY-MM-DD`),
   * newest day first, then by the rest of the primary key (all descending, so
   * one row comparison is the keyset). `nextCursor` is set when more rows
   * follow.
   */
  async listForTenant(
    props: PlatformAiUsageFilter & {
      cursor?: PlatformAiUsageCursor
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<{
    rows: (Omit<PlatformAiUsageDailyModel, "modelKey"> & { model: string })[]
    nextCursor: PlatformAiUsageCursor | undefined
  }> {
    const limit = Math.min(Math.max(1, props.limit), PLATFORM_AI_USAGE_PAGE_MAX)
    const { cursor } = props
    const conditions: (SQL | undefined)[] = [
      ...filterConditions(props),
      cursor === undefined
        ? undefined
        : sql`(${t.day}, ${t.ownerId}, ${t.workspaceId}, ${t.provider}, ${t.modelKey}) < (${cursor.day}::date, ${cursor.ownerId}::bigint, ${cursor.workspaceId}::bigint, ${cursor.provider}, ${cursor.model})`,
    ]

    const { modelKey, ...columns } = getTableColumns(t)
    const rows = await tx
      .select({ ...columns, model: modelKey })
      .from(t)
      .where(and(...conditions))
      .orderBy(
        desc(t.day),
        desc(t.ownerId),
        desc(t.workspaceId),
        desc(t.provider),
        desc(t.modelKey),
      )
      .limit(limit + 1)

    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      rows: page,
      nextCursor:
        rows.length > limit && last
          ? {
              day: last.day,
              ownerId: last.ownerId,
              workspaceId: last.workspaceId,
              provider: last.provider,
              model: last.model,
            }
          : undefined,
    }
  }

  /**
   * Sums of a tenant's rows matching the same filters as `listForTenant` (one
   * aggregate over the `(tenantId, day)` index range). Zeros when none match.
   */
  async summarizeForTenant(
    props: PlatformAiUsageFilter,
    tx: DatabaseClient = db,
  ): Promise<PlatformAiUsageTotals> {
    const [totals] = await tx
      .select({
        calls: sql<string>`coalesce(sum(${t.calls}), 0)::text`,
        inputTokens: sql<string>`coalesce(sum(${t.inputTokens}), 0)::text`,
        outputTokens: sql<string>`coalesce(sum(${t.outputTokens}), 0)::text`,
        audioDurationMs: sql<string>`coalesce(sum(${t.audioDurationMs}), 0)::text`,
        costMicroUsd: sql<string>`coalesce(sum(${t.costMicroUsd}), 0)::text`,
        creditsCharged: sql<string>`coalesce(sum(${t.creditsCharged}), 0)::numeric(20, 3)::text`,
      })
      .from(t)
      .where(and(...filterConditions(props)))
    return {
      calls: Number(totals?.calls ?? 0),
      inputTokens: Number(totals?.inputTokens ?? 0),
      outputTokens: Number(totals?.outputTokens ?? 0),
      audioDurationMs: Number(totals?.audioDurationMs ?? 0),
      costMicroUsd: Number(totals?.costMicroUsd ?? 0),
      creditsCharged: totals?.creditsCharged ?? "0.000",
    }
  }

  /**
   * Deletes rows with `day < beforeDay` in batches of `batchSize`, each its
   * own short statement (selected by primary key, oldest first), stopping
   * after `maxBatches`. `done` is false when rows older than the cutoff may
   * remain, so the next run continues.
   */
  async deleteBefore(props: {
    beforeDay: string
    batchSize: number
    maxBatches: number
  }): Promise<{ deleted: number; batches: number; done: boolean }> {
    let deleted = 0
    let batches = 0
    while (batches < props.maxBatches) {
      // The batch is picked once (`MATERIALIZED`): as an `IN (subquery)` the
      // planner ran it as the inner side of a nested-loop semi join, re-running
      // the LIMIT per outer row, so one statement deleted far more than
      // `batchSize` rows.
      const result = await db.execute<Record<string, unknown>>(sql`
        WITH batch AS MATERIALIZED (
          SELECT ctid
          FROM ${t}
          WHERE ${t.day} < ${props.beforeDay}::date
          ORDER BY ${t.day}
          LIMIT ${props.batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM ${t}
        USING batch
        WHERE ${t}.ctid = batch.ctid
      `)
      batches += 1
      const count = result.rowCount ?? 0
      deleted += count
      if (count < props.batchSize) {
        return { deleted, batches, done: true }
      }
    }
    return { deleted, batches, done: false }
  }
}

export const platformAiUsageRepository = new PlatformAiUsageRepository()
