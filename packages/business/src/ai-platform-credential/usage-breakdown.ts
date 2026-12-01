import type { PlatformAiCapability } from "@chatbotx.io/database/partials"
import {
  type PlatformAiUsageDailyDelta,
  platformAiUsageRepository,
} from "@chatbotx.io/database/repositories"
import type { PlatformAiUsageChargeMode } from "@chatbotx.io/database/schema"
import {
  cacheConnections,
  distributedLock,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import { logger } from "../logger"

/** Counters accumulate here between flushes. */
const PENDING_KEY = "platform-ai-usage:pending"
/** The batch being written; survives a crash so the next flush finishes it. */
const FLUSHING_KEY = "platform-ai-usage:flushing"
const FLUSH_LOCK_KEY = "platform-ai-usage:flush"
const FLUSH_LOCK_TIMEOUT_SECONDS = 30

export type PlatformAiBreakdownDims = {
  ownerId: string
  credentialId: string
  chargeMode: PlatformAiUsageChargeMode
  provider: string
  model: string
  capability: PlatformAiCapability
}

export type PlatformAiBreakdownCounters = {
  chargedRequests?: number
  releasedRequests?: number
  unknownRequests?: number
  deductionTotal?: number
}

const COUNTER_NAMES = [
  "chargedRequests",
  "releasedRequests",
  "unknownRequests",
  "deductionTotal",
] as const

type CounterName = (typeof COUNTER_NAMES)[number]

const isCounterName = (value: unknown): value is CounterName =>
  COUNTER_NAMES.some((name) => name === value)

/** Rows older than this are deleted by the daily purge. */
export const PLATFORM_AI_USAGE_RETENTION_DAYS = 400
/** Batches (5000 rows each) one purge run may delete; a backlog drains later. */
const PURGE_MAX_BATCHES = 20

const utcDay = (now: Date): string => now.toISOString().slice(0, 10)

/**
 * The per-day breakdown of platform-key AI surcharges (`PlatformAiUsageDaily`):
 * each call adds its counts to a Redis hash (one `HINCRBY` per counter), and a
 * scheduled flush folds the hash into the table with one additive upsert per
 * batch. Best effort by design: the quota itself is charged on `UserQuota`, so
 * a Redis loss or a crash between the upsert and the `DEL` only skews this
 * display-only breakdown (drops or repeats at most one flush interval).
 */
class PlatformAiUsageBreakdown {
  /** Deletes rows older than the retention window; returns how many. */
  purgeExpired(now: Date): Promise<number> {
    const cutoff = new Date(
      now.getTime() - PLATFORM_AI_USAGE_RETENTION_DAYS * 86_400_000,
    )
    return platformAiUsageRepository.deleteBefore(
      utcDay(cutoff),
      PURGE_MAX_BATCHES,
    )
  }

  /** Adds counts for today (UTC). Never throws. */
  async record(
    dims: PlatformAiBreakdownDims,
    counters: PlatformAiBreakdownCounters,
    now = new Date(),
  ): Promise<void> {
    try {
      const client = await cacheConnections.useExisting()
      const day = utcDay(now)
      const pipeline = client.pipeline()
      for (const name of COUNTER_NAMES) {
        const value = counters[name]
        if (value) {
          pipeline.hincrby(
            PENDING_KEY,
            JSON.stringify([
              day,
              dims.ownerId,
              dims.credentialId,
              dims.chargeMode,
              dims.provider,
              dims.model,
              dims.capability,
              name,
            ]),
            value,
          )
        }
      }
      await pipeline.exec()
    } catch (err) {
      logger.warn(
        { err, credentialId: dims.credentialId },
        "Platform AI usage breakdown: counter write failed (display-only data lost)",
      )
    }
  }

  /**
   * Folds the pending hash into `PlatformAiUsageDaily`. Returns the number of
   * distinct daily rows written. A batch left by a crashed flush is finished
   * first. Two workers never flush at once (a held lock skips this tick).
   */
  async flush(): Promise<number> {
    try {
      return await distributedLock.runExclusive({
        key: FLUSH_LOCK_KEY,
        timeoutInSeconds: FLUSH_LOCK_TIMEOUT_SECONDS,
        fn: () => this.flushLocked(),
      })
    } catch (err) {
      if (isLockAcquisitionError(err, FLUSH_LOCK_KEY)) {
        return 0
      }
      throw err
    }
  }

  private async flushLocked(): Promise<number> {
    const client = await cacheConnections.useExisting()
    if (!(await client.exists(FLUSHING_KEY))) {
      try {
        await client.rename(PENDING_KEY, FLUSHING_KEY)
      } catch (err) {
        if (err instanceof Error && err.message.includes("no such key")) {
          return 0
        }
        throw err
      }
    }
    const entries = await client.hgetall(FLUSHING_KEY)
    const rows = this.aggregate(entries)
    if (rows.length > 0) {
      await platformAiUsageRepository.addDailyCounts(rows)
    }
    await client.del(FLUSHING_KEY)
    return rows.length
  }

  private aggregate(entries: Record<string, string>) {
    const rows = new Map<string, PlatformAiUsageDailyDelta>()
    for (const [field, raw] of Object.entries(entries)) {
      const value = Number(raw)
      const parsed = this.parseField(field)
      if (!(parsed && Number.isFinite(value))) {
        logger.warn({ field }, "Platform AI usage breakdown: bad field skipped")
        continue
      }
      const { name, ...dims } = parsed
      const key = JSON.stringify(dims)
      const row = rows.get(key) ?? {
        ...dims,
        chargedRequests: 0,
        releasedRequests: 0,
        unknownRequests: 0,
        deductionTotal: 0,
      }
      row[name] += value
      rows.set(key, row)
    }
    return [...rows.values()]
  }

  private parseField(
    field: string,
  ):
    | (Omit<PlatformAiUsageDailyDelta, CounterName> & { name: CounterName })
    | null {
    let parts: unknown
    try {
      parts = JSON.parse(field)
    } catch {
      return null
    }
    if (!(Array.isArray(parts) && parts.length === 8)) {
      return null
    }
    const [
      day,
      ownerId,
      credentialId,
      chargeMode,
      provider,
      model,
      capability,
      name,
    ] = parts
    const strings = [
      day,
      ownerId,
      credentialId,
      chargeMode,
      provider,
      model,
      capability,
    ]
    if (!(isCounterName(name) && strings.every((v) => typeof v === "string"))) {
      return null
    }
    return {
      day,
      ownerId,
      credentialId,
      chargeMode,
      provider,
      model,
      capability,
      name,
    }
  }
}

export const platformAiUsageBreakdown = new PlatformAiUsageBreakdown()
