import type { DueScanCursor } from "@chatbotx.io/database/repositories"
import { WEBHOOK_SWEEP_CURSOR_KEY } from "@chatbotx.io/worker-config"
import { bestEffortRedis } from "./redis-timeout"

/** A cursor nobody advanced this long is stale (the sweeper stopped): start over. */
const SWEEP_CURSOR_TTL_SECONDS = 60 * 60

/**
 * Where the sweeper's last scan stopped; `undefined` (scan from the start)
 * when there is none or Redis is unavailable: the scan is bounded either way,
 * so losing the cursor only costs the progress through a large backlog.
 */
export async function loadSweepCursor(): Promise<DueScanCursor | undefined> {
  return await bestEffortRedis(
    async (redis) => {
      const value = await redis.get(WEBHOOK_SWEEP_CURSOR_KEY)
      return value ? (JSON.parse(value) as DueScanCursor) : undefined
    },
    {},
    "Webhook sweep cursor unavailable (load)",
  )
}

/** Remembers where the next scan continues; `null` (the end was reached) clears it so the next scan starts over. */
export async function saveSweepCursor(
  next: DueScanCursor | null,
): Promise<void> {
  await bestEffortRedis(
    async (redis) => {
      if (next) {
        await redis.set(
          WEBHOOK_SWEEP_CURSOR_KEY,
          JSON.stringify(next),
          "EX",
          SWEEP_CURSOR_TTL_SECONDS,
        )
        return
      }
      await redis.del(WEBHOOK_SWEEP_CURSOR_KEY)
    },
    {},
    "Webhook sweep cursor unavailable (save)",
  )
}
