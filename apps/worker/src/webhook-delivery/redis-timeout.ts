import { cacheConnections } from "@chatbotx.io/redis"
import { logger } from "../lib/logger"
import { withTimeout } from "../lib/with-timeout"

/** Redis is an optimisation here; a slow one must not slow deliveries (the cache client waits up to 10s). */
const REDIS_TIMEOUT_MS = 1000

export type RedisClient = Awaited<
  ReturnType<typeof cacheConnections.useExisting>
>

export const withRedisTimeout = <T>(work: Promise<T>): Promise<T> =>
  withTimeout(work, REDIS_TIMEOUT_MS, "Redis timed out")

/**
 * Runs one Redis operation (connecting included) under the timeout. A failure
 * or a timeout is a warn and `undefined`: Redis is an optimisation, and the
 * sweeper and heartbeats cover what it lost.
 */
export const bestEffortRedis = async <T>(
  run: (redis: RedisClient) => Promise<T>,
  logFields: Record<string, unknown>,
  message: string,
): Promise<T | undefined> => {
  try {
    return await withRedisTimeout(
      cacheConnections.useExisting().then((redis) => run(redis)),
    )
  } catch (err) {
    logger.warn({ err, ...logFields }, message)
  }
}
