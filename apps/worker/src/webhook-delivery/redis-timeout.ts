/** Redis is an optimisation here; a slow one must not slow deliveries (the cache client waits up to 10s). */
const REDIS_TIMEOUT_MS = 1000

export const withRedisTimeout = async <T>(work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Redis timed out")),
          REDIS_TIMEOUT_MS,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
