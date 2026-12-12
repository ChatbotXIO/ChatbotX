import {
  type DatabaseClient,
  db,
  eq,
  type PgTable,
  sql,
} from "@chatbotx.io/database/client"
import { cacheConnections, distributedStore } from "@chatbotx.io/redis"
import {
  cacheKeyFor,
  liveKeyFor,
  RAISE_LIVE_COUNTER_LUA,
} from "@chatbotx.io/utils"
import { getColumns } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import { logger } from "../logger"

/**
 * The metrics tracked at both quota levels. Lives here (not in a service) so the
 * shared counter store and both owning services agree on the closed set, and a
 * new metric is a single edit that the exhaustive upsert below forces you to map
 * to a column.
 */
export type QuotaMetric =
  | "workspaces"
  | "channels"
  | "teamMembers"
  | "subAccounts"
  | "contacts"
  | "mac"
  | "botMessages"
  | "monthlyBotMessages"

const CACHE_TTL = 60 // seconds

/**
 * Both quota tables name their counter columns `${metric}Used`
 * (`macUsed`, `contactsUsed`, …), so the metric is also the insert-values key
 * stem. Centralized so the store and any reconcile share one convention.
 */
const usedColumnKey = (metric: QuotaMetric): `${QuotaMetric}Used` =>
  `${metric}Used`

/**
 * Parse a Redis live-counter field. Fails CLOSED on a corrupt / non-numeric
 * value by returning `null` (treated by callers as "no usable live value, fall
 * back to the DB"), so a bad counter can never silently coerce to `NaN` and
 * disable a hard limit (`NaN >= limit` is always false).
 *
 * A usable value is clamped to a non-negative integer: an over-released
 * counter can drift below zero, and the counts are reported to the license
 * vendor, whose schema accepts non-negative integers only.
 */
export function parseLiveCount(value: string | null): number | null {
  if (value === null) {
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : null
}

/**
 * Names the period marker of a live hash and the counters it governs: while
 * the marker names another period, those counters read as 0, and a cold seed
 * of one of them also seeds the marker (`HSETNX`), so a Redis flush cannot
 * carry them into the next period.
 */
interface LivePeriodMarker {
  /** ISO start of the current period. */
  currentIso: () => string
  field: string
  metrics: readonly QuotaMetric[]
}

/** One raise of {@link LiveCounterStore.raiseMany}. */
interface LiveRaise {
  field: string
  /** Raise only while the hash's `periodField` still equals `periodIso`. */
  periodField?: string
  periodIso?: string
  value: number
}

export interface LiveCounterConfig<TRow> {
  /** Fetch the row for an id from the DB (cold-start seed + reconcile source). */
  fetchRow: (id: string) => Promise<TRow | null>
  /** Read the DB-synced used value off a fetched row (`null` row → 0). */
  getUsed: (row: TRow | null, metric: QuotaMetric) => number
  /** The unique id column used as the upsert conflict target. */
  idColumn: PgColumn
  /** Insert-values key for the id column, e.g. `"userId"` / `"tenantId"`. */
  idKey: string
  /** Log label + Redis key namespace, e.g. `"user-quota"`. */
  label: string
  /** The live hash's period marker, when some counters restart each period. */
  period?: LivePeriodMarker
  /** The table the counters live on (insert/upsert target). */
  table: PgTable
  /**
   * metric → its `${metric}Used` Drizzle column, for the SET `+ 1` expression.
   * Partial: a caller whose table only tracks a subset of metrics simply omits
   * the rest, instead of aliasing them onto an unrelated column to satisfy an
   * exhaustive shape (that aliasing previously made `getLiveCounts` cold-seed
   * Redis fields from the wrong column — see `WorkspaceUsageService`).
   */
  usedColumns: Partial<Record<QuotaMetric, PgColumn>>
}

/**
 * Shared Redis-live-counter + row-cache + atomic single-column upsert mechanics
 * for the two quota levels (per-user and pooled-tenant). Owns the parts that
 * were duplicated verbatim between `UserQuotaService` and `TenantQuotaService` —
 * key building, the cold-start-seeded live counter (HINCRBY), the row cache, and
 * the dynamic per-metric upsert — so a fix or a new metric lands in one place
 * with one exhaustive guard. Decision logic (limits, default-plan overlay,
 * access state, owner delegation) stays in the owning services.
 */
export class LiveCounterStore<TRow> {
  private readonly config: LiveCounterConfig<TRow>

  private dateKeysInstance: readonly string[] | undefined

  constructor(config: LiveCounterConfig<TRow>) {
    this.config = config
  }

  /** The row keys of the table's `Date`-mode timestamp columns. */
  private get dateKeys(): readonly string[] {
    this.dateKeysInstance ??= Object.entries(getColumns(this.config.table))
      .filter(([, column]) => column.dataType === "object date")
      .map(([key]) => key)
    return this.dateKeysInstance
  }

  /**
   * The cached row comes back from `JSON.parse` with its timestamps as ISO
   * strings: turn them back into `Date`s so callers can use the row exactly
   * as a DB read.
   */
  private reviveRow(row: TRow): TRow {
    const record = row as Record<string, unknown>
    for (const key of this.dateKeys) {
      const value = record[key]
      if (typeof value === "string") {
        record[key] = new Date(value)
      }
    }
    return row
  }

  cacheKey(id: string): string {
    return cacheKeyFor(this.config.label, id)
  }

  liveKey(id: string): string {
    return liveKeyFor(this.config.label, id)
  }

  /** Seeds the period marker when a cold seed touched one of its counters. */
  private async seedPeriodMarker(
    client: Awaited<ReturnType<typeof cacheConnections.useExisting>>,
    key: string,
    seeded: readonly QuotaMetric[],
  ): Promise<void> {
    const period = this.config.period
    if (period && seeded.some((metric) => period.metrics.includes(metric))) {
      await client.hsetnx(key, period.field, period.currentIso())
    }
  }

  /**
   * Live counter for `metric`, cold-started from the DB row so HINCRBY never
   * begins at 0 for an existing scope. Returns the DB value on any Redis error
   * or corrupt field (fail closed via {@link parseLiveCount}).
   */
  async getLiveCount(id: string, metric: QuotaMetric): Promise<number> {
    try {
      const client = await cacheConnections.useExisting()
      const field = metric
      const key = this.liveKey(id)

      const live = parseLiveCount(await client.hget(key, field))
      if (live !== null) {
        return live
      }

      // Cold start (or corrupt field): seed from the DB so the counter resumes
      // from the authoritative value rather than 0.
      const dbValue = this.config.getUsed(
        await this.config.fetchRow(id),
        metric,
      )
      await client.hsetnx(key, field, String(dbValue))
      await this.seedPeriodMarker(client, key, [metric])

      const seeded = parseLiveCount(await client.hget(key, field))
      return seeded ?? dbValue
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: getLiveCount failed, falling back to DB`,
      )
      return this.config.getUsed(await this.config.fetchRow(id), metric)
    }
  }

  /**
   * Near-real-time live counts for every metric in one round-trip. A single
   * HMGET reads all `${QuotaMetric}` fields; any field that is missing or
   * corrupt (cold start) is cold-seeded from a SINGLE DB row fetch and resolved
   * to that row's DB value, so the result is always at least as fresh as the DB
   * column. Returns the DB values for all metrics on any Redis error (fail
   * closed via {@link parseLiveCount}). Unlike {@link getLiveCount} this never
   * fetches the row more than once, making it cheap on the usage-display path.
   *
   * Cold-seeding uses `hsetnx`, so a concurrent in-flight increment is never
   * clobbered; in the rare race the display value can trail the live counter by
   * the racing event for one read and self-corrects on the next.
   *
   * With a {@link LiveCounterConfig.period} marker, the marker rides in the
   * same HMGET: while it names another period, its counters read as 0.
   */
  async getLiveCounts(id: string): Promise<Record<QuotaMetric, number>> {
    const metrics = Object.keys(this.config.usedColumns) as QuotaMetric[]
    const period = this.config.period
    try {
      const client = await cacheConnections.useExisting()
      const key = this.liveKey(id)

      const fields = period ? [...metrics, period.field] : metrics
      const raw = await client.hmget(key, ...fields)
      const marker = period ? (raw[metrics.length] ?? null) : null
      const stale =
        period !== undefined &&
        marker !== null &&
        marker !== period.currentIso()
      const live = metrics.map((metric, i) =>
        stale && period?.metrics.includes(metric)
          ? 0
          : parseLiveCount(raw[i] ?? null),
      )

      if (live.every((value) => value !== null)) {
        return this.toUsedRecord(metrics, live as number[])
      }

      // Cold start (or a corrupt field): seed the missing fields from one DB
      // row fetch so each counter resumes from the authoritative value.
      const row = await this.config.fetchRow(id)
      const result = {} as Record<QuotaMetric, number>
      const seeded: QuotaMetric[] = []
      for (let i = 0; i < metrics.length; i++) {
        const metric = metrics[i] as QuotaMetric
        const value = live[i]
        if (value !== null) {
          result[metric] = value
          continue
        }
        const dbValue = this.config.getUsed(row, metric)
        await client.hsetnx(key, metric, String(dbValue))
        seeded.push(metric)
        result[metric] = dbValue
      }
      await this.seedPeriodMarker(client, key, seeded)
      return result
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: getLiveCounts failed, falling back to DB`,
      )
      const row = await this.config.fetchRow(id)
      return this.toUsedRecord(
        metrics,
        metrics.map((metric) => this.config.getUsed(row, metric)),
      )
    }
  }

  private toUsedRecord(
    metrics: QuotaMetric[],
    values: number[],
  ): Record<QuotaMetric, number> {
    const result = {} as Record<QuotaMetric, number>
    for (let i = 0; i < metrics.length; i++) {
      result[metrics[i] as QuotaMetric] = values[i] as number
    }
    return result
  }

  async getCachedRow(id: string): Promise<TRow | null> {
    try {
      const row = await distributedStore.get<TRow>(this.cacheKey(id))
      return row ? this.reviveRow(row) : null
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: Redis read failed, falling back to DB`,
      )
      return null
    }
  }

  async putCachedRow(id: string, row: TRow): Promise<void> {
    try {
      await distributedStore.put(this.cacheKey(id), row, CACHE_TTL)
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: Redis write failed, continuing without cache`,
      )
    }
  }

  async invalidate(id: string): Promise<void> {
    try {
      await distributedStore.delete(this.cacheKey(id))
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: Redis delete failed, stale cache may persist until TTL`,
      )
    }
  }

  /**
   * Forget all volatile state for a scope: delete the live-counter hash and the
   * cached row. Use when the underlying entity no longer exists (e.g. a deleted
   * user), so a stale live key can't keep a reconcile job walking a ghost id.
   * Never throws.
   */
  async clearLive(id: string): Promise<void> {
    try {
      const client = await cacheConnections.useExisting()
      await client.del(this.liveKey(id))
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: clearLive failed to delete the live key`,
      )
    }
    await this.invalidate(id)
  }

  /**
   * Atomically admit one live unit within `limit`. A missing field is cold-seeded
   * through the existing DB-backed path and retried once. Refusals return
   * `null`; Redis failures and a second missing result propagate to the caller.
   */
  async admit(
    id: string,
    metric: QuotaMetric,
    limit: number | null,
  ): Promise<number | null> {
    const key = this.liveKey(id)
    let result = await distributedStore.admitWithinLimit(key, metric, limit)

    if (result.status === "missing") {
      await this.getLiveCount(id, metric)
      result = await distributedStore.admitWithinLimit(key, metric, limit)
    }

    if (result.status === "missing") {
      throw new Error(
        `${this.config.label}: live counter missing after cold seed for ${metric}`,
      )
    }

    const valueByStatus = {
      admitted: result.value,
      refused: null,
    } as const
    return valueByStatus[result.status]
  }

  /** Raises one live field to `value` only when it is behind (see {@link raiseMany}). */
  async raise(id: string, input: LiveRaise): Promise<void> {
    await this.raiseMany(id, [input])
  }

  /**
   * Raises live fields to their values only when behind (see
   * `RAISE_LIVE_COUNTER_LUA`), in one pipelined round trip. A raise with
   * `periodField`/`periodIso` applies only while the counter still belongs to
   * the period read by the caller. Throws when any raise fails.
   */
  async raiseMany(id: string, raises: readonly LiveRaise[]): Promise<void> {
    if (raises.length === 0) {
      return
    }
    const client = await cacheConnections.useExisting()
    const pipeline = client.pipeline()
    for (const input of raises) {
      pipeline.eval(
        RAISE_LIVE_COUNTER_LUA,
        1,
        this.liveKey(id),
        input.periodField ?? "",
        input.periodIso ?? "",
        input.field,
        String(input.value),
      )
    }
    const results = (await pipeline.exec()) ?? []
    const failed = results.find(([err]) => err)
    if (failed) {
      throw failed[0]
    }
  }

  /**
   * Increment the live counter (cold-seeding first so it starts from the DB
   * base). Resolves `true` when Redis took the increment, `false` when the
   * best-effort write was swallowed — so a caller that later has to undo it
   * knows whether there is anything to undo.
   */
  async incrementBy(
    id: string,
    metric: QuotaMetric,
    count: number,
  ): Promise<boolean> {
    if (count <= 0) {
      return false
    }
    try {
      const client = await cacheConnections.useExisting()
      await this.getLiveCount(id, metric)
      await client.hincrby(this.liveKey(id), metric, count)
      return true
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: Redis increment failed for ${metric}, counter will reconcile on next sync`,
      )
      return false
    }
  }

  /**
   * Decrement the live counter, cold-seeding it from the DB first and flooring
   * the result at zero. Redis is best-effort; the scheduled reconcile remains
   * the durable backstop when it is unavailable.
   */
  async decrementBy(
    id: string,
    metric: QuotaMetric,
    count: number,
  ): Promise<void> {
    if (count <= 0) {
      return
    }
    try {
      await this.getLiveCount(id, metric)
      const next = await distributedStore.decrementFloor(
        this.liveKey(id),
        metric,
        count,
      )
      if (next === null) {
        logger.warn(
          { id, metric },
          `${this.config.label}: live counter missing after cold seed; decrement ignored`,
        )
      }
    } catch (err) {
      logger.warn(
        { err },
        `${this.config.label}: Redis decrement failed for ${metric}, counter will reconcile on next sync`,
      )
    }
  }

  /** Persist a +1 usage increment to the DB row. {@link upsertMetricBy} by 1. */
  async upsertMetric(id: string, metric: QuotaMetric): Promise<void> {
    await this.upsertMetricBy(id, metric, 1)
  }

  /**
   * Persist a `+count` usage increment for `metric` to the DB row
   * (insert-or-update), targeting the single `${metric}Used` column. Throws on
   * an unmapped metric rather than silently incrementing the wrong column, and
   * on a non-positive `count` rather than writing a no-op / negative seed.
   *
   * `tx` defaults to the global `db`. Pass the caller's transaction when the
   * row's parent (e.g. a `Workspace` created earlier in the same uncommitted
   * transaction) is invisible to any other connection — the FK check on this
   * insert would otherwise fail.
   */
  async upsertMetricBy(
    id: string,
    metric: QuotaMetric,
    count: number,
    tx: DatabaseClient = db,
  ): Promise<void> {
    if (count <= 0) {
      return
    }
    const column = this.config.usedColumns[metric]
    if (!column) {
      throw new Error(`Unhandled quota metric: ${String(metric)}`)
    }
    const usedKey = usedColumnKey(metric)

    // The values/set keys are dynamic (one of five fixed `${metric}Used`
    // columns), so this single localized cast bridges the generic store to
    // Drizzle's per-table insert typing. The column set is closed and validated
    // above, so the runtime shape is always a valid row fragment.
    const values = {
      [this.config.idKey]: id,
      [usedKey]: count,
      syncedAt: new Date(),
    } as Record<string, unknown>

    await tx
      .insert(this.config.table)
      .values(values as never)
      .onConflictDoUpdate({
        target: this.config.idColumn,
        set: {
          [usedKey]: sql`${column} + ${count}`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        } as never,
      })
  }

  /**
   * Persist a `-count` usage release without creating a missing quota row.
   * The DB floor prevents stale or racing releases from producing negatives.
   */
  async releaseMetricBy(
    id: string,
    metric: QuotaMetric,
    count: number,
  ): Promise<void> {
    if (count <= 0) {
      return
    }
    const column = this.config.usedColumns[metric]
    if (!column) {
      throw new Error(`Unhandled quota metric: ${String(metric)}`)
    }
    const usedKey = usedColumnKey(metric)

    await db
      .update(this.config.table)
      .set({
        [usedKey]: sql`GREATEST(0, ${column} - ${count})`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      } as never)
      .where(eq(this.config.idColumn, id))
  }

  /**
   * Write-through a `+count` consumption to BOTH stores so every reader agrees:
   * the authoritative DB `${metric}Used` column AND the Redis live counter, then
   * busts the row cache. This is the single place that keeps the two stores in
   * lockstep — the historical split (DB-only `consume` vs. Redis-only
   * `incrementBy`) let the display and the gate read different numbers until the
   * scheduled reconcile.
   *
   * The live increment runs first: it cold-seeds the counter from the CURRENT DB
   * row before applying `+count`, so seeding then bumping the DB would otherwise
   * double-count a cold counter. The live step is best-effort (swallowed on a
   * Redis error, re-grounded on the next reconcile); the DB upsert is
   * authoritative and a real failure throws and surfaces to the caller — so a
   * Redis outage can never lose a durable count. When the durable write is the
   * one that fails, the live `+count` is taken back first so the two stores
   * do not drift until the next reconcile. Resolves whether the live counter
   * took the increment, so a caller whose `tx` later rolls back knows whether
   * {@link rollbackLive} has anything to undo.
   */
  async consume(
    id: string,
    metric: QuotaMetric,
    count = 1,
    tx?: DatabaseClient,
  ): Promise<boolean> {
    if (count <= 0) {
      return false
    }
    const liveIncremented = await this.incrementBy(id, metric, count)
    try {
      await this.upsertMetricBy(id, metric, count, tx)
    } catch (err) {
      // Only undo a live +count that actually landed; without this the
      // counter would sit one above the durable row until the reconcile.
      if (liveIncremented) {
        await this.decrementBy(id, metric, count)
      }
      throw err
    }
    await this.invalidate(id)
    return liveIncremented
  }

  /**
   * Undo only the Redis half of a {@link consume} whose durable write was made
   * on a transaction that has since rolled back. The row is already gone with
   * the transaction, so decrementing it again would leave the DB one below the
   * live counter.
   */
  async rollbackLive(
    id: string,
    metric: QuotaMetric,
    count = 1,
  ): Promise<void> {
    if (count <= 0) {
      return
    }
    await this.decrementBy(id, metric, count)
    await this.invalidate(id)
  }

  /** Write-through a `-count` release to Redis and the durable quota row. */
  async release(id: string, metric: QuotaMetric, count = 1): Promise<void> {
    if (count <= 0) {
      return
    }
    await this.decrementBy(id, metric, count)
    await this.releaseMetricBy(id, metric, count)
    await this.invalidate(id)
  }
}
