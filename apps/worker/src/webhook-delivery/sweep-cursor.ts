import type { DueScanCursor } from "@chatbotx.io/database/repositories"
import { cacheConnections } from "@chatbotx.io/redis"
import { logger } from "../lib/logger"
import { withRedisTimeout } from "./redis-timeout"

/** A cursor nobody advanced this long is stale (the sweeper stopped): start over. */
const SWEEP_CURSOR_TTL_SECONDS = 60 * 60

const SWEEP_CURSOR_KEY = "webhook-delivery:sweep-cursor"

/**
 * Where the sweeper's last scan stopped; `undefined` (scan from the start)
 * when there is none or Redis is unavailable: the scan is bounded either way,
 * so losing the cursor only costs the progress through a large backlog.
 */
export async function loadSweepCursor(): Promise<DueScanCursor | undefined> {
  try {
    const redis = await cacheConnections.useExisting()
    const value = await withRedisTimeout(redis.get(SWEEP_CURSOR_KEY))
    return value ? (JSON.parse(value) as DueScanCursor) : undefined
  } catch (err) {
    logger.warn({ err }, "Webhook sweep cursor unavailable (load)")
  }
}

/** Remembers where the next scan continues; `null` (the end was reached) clears it so the next scan starts over. */
export async function saveSweepCursor(
  next: DueScanCursor | null,
): Promise<void> {
  try {
    const redis = await cacheConnections.useExisting()
    if (next) {
      await withRedisTimeout(
        redis.set(
          SWEEP_CURSOR_KEY,
          JSON.stringify(next),
          "EX",
          SWEEP_CURSOR_TTL_SECONDS,
        ),
      )
      return
    }
    await withRedisTimeout(redis.del(SWEEP_CURSOR_KEY))
  } catch (err) {
    logger.warn({ err }, "Webhook sweep cursor unavailable (save)")
  }
}
