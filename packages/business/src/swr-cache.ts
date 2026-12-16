import {
  distributedLock,
  invalidateCacheKeys,
  isLockAcquisitionError,
  withCache,
} from "@chatbotx.io/redis"
import { logger } from "./logger"

// A per-key lock coalesces concurrent cold-miss fetches AND near-expiry
// background refreshes for the SAME cache key — without it, N concurrent
// requests hitting an empty/stale entry would each fire their own provider call.
const REFRESH_LOCK_TIMEOUT_SECONDS = 20

type CacheEnvelope<T> = {
  value: T
  cachedAt: number
  generation: number
}

const isFreshEnvelope = (
  envelope: CacheEnvelope<unknown>,
  staleAfterSeconds: number,
): boolean => Date.now() - envelope.cachedAt < staleAfterSeconds * 1000

/**
 * A routine, expected way for a cached read to fail (a gate, a provider
 * refusal): background refreshes log it at warn, anything else at error.
 */
export class SwrExpectedFailureError extends Error {}

/** The provider call was blocked by `isBlocked` and no cached value exists to serve instead. */
export class SwrBlockedError extends SwrExpectedFailureError {
  constructor(key: string) {
    super(`Provider call blocked and nothing cached for ${key}`)
    this.name = "SwrBlockedError"
  }
}

/** Read-only peek: the cached envelope, or `null` on a genuine miss — never computes (`withCache` skips the write for `null`). */
function peek<T>(key: string): Promise<CacheEnvelope<T> | null> {
  return withCache<CacheEnvelope<T> | null>(key, async () => null, {})
}

export type SwrReadInput<T> = {
  key: string
  ttlSeconds: number
  staleAfterSeconds: number
  tags?: string[]
  fetch: () => Promise<T>
  /** How long a cold caller that lost the refresh lock keeps waiting for the holder's write (default 20 s): for a read that can itself take longer. */
  lockWaitSeconds?: number
  /** Explicit force-refresh: always calls `fetch` (unless blocked), never short-circuits on a fresh entry. */
  forceRefresh?: boolean
  /**
   * Invalidation generation of the scope this key belongs to. A fetch that
   * finishes after the generation moved is returned to its caller but never
   * cached. Omit for keys that are invalidated by key/tag only.
   */
  readGeneration?: () => Promise<number>
  /** Checked right before every provider call (under the lock). When true: serve the cached value if there is one, else throw `SwrBlockedError`. */
  isBlocked?: () => Promise<boolean>
}

const NO_GENERATION = (): Promise<number> => Promise.resolve(0)

function lockedComputeAndStore<T>(
  input: SwrReadInput<T>,
  skipFreshnessCheck: boolean,
): Promise<CacheEnvelope<T>> {
  const readGeneration = input.readGeneration ?? NO_GENERATION
  return distributedLock.runExclusive({
    key: `lock:${input.key}`,
    timeoutInSeconds: REFRESH_LOCK_TIMEOUT_SECONDS,
    retryTimeoutInSeconds:
      input.lockWaitSeconds ?? REFRESH_LOCK_TIMEOUT_SECONDS,
    fn: async () => {
      const generationAtStart = await readGeneration()
      // Double-check now that we hold the lock: a sibling request may have
      // already refreshed this key while we were waiting.
      const existing = await peek<T>(input.key)
      if (
        !skipFreshnessCheck &&
        existing &&
        existing.generation >= generationAtStart &&
        isFreshEnvelope(existing, input.staleAfterSeconds)
      ) {
        return existing
      }

      if (await input.isBlocked?.()) {
        if (existing) {
          return existing
        }
        throw new SwrBlockedError(input.key)
      }

      const value = await input.fetch()
      const generationAfterFetch = await readGeneration()
      const envelope: CacheEnvelope<T> = {
        value,
        cachedAt: Date.now(),
        generation: generationAfterFetch,
      }

      if (generationAfterFetch !== generationAtStart) {
        // An invalidation landed while the provider call was in flight — this
        // result may predate it. Correct to hand back to THIS caller, but must
        // not be cached over the newer invalidation.
        return envelope
      }

      await invalidateCacheKeys(input.key)
      await withCache(input.key, async () => envelope, {
        ttl: input.ttlSeconds,
        tags: input.tags ?? [],
      })
      return envelope
    },
  })
}

/**
 * `lockedComputeAndStore`, except that a caller that lost the lock wait while
 * another holder was still building (a long paged read) looks at the cache
 * again before failing: the holder's write answers it.
 */
async function computeOrAwaitWinner<T>(
  input: SwrReadInput<T>,
): Promise<CacheEnvelope<T>> {
  try {
    return await lockedComputeAndStore(input, false)
  } catch (err) {
    if (!isLockAcquisitionError(err)) {
      throw err
    }
    const current = await peek<T>(input.key)
    if (current && isFreshEnvelope(current, input.staleAfterSeconds)) {
      return current
    }
    throw err
  }
}

const isExpectedRefreshFailure = (error: unknown): boolean =>
  error instanceof SwrExpectedFailureError || isLockAcquisitionError(error)

/**
 * Stale-while-revalidate read over a provider resource: serves the cached value
 * immediately (even once past `staleAfterSeconds`) while kicking a non-blocking,
 * lock-coalesced background refresh; only blocks the caller on a genuine cold
 * miss or an explicit `forceRefresh`. The background refresh NEVER throws into
 * the request path (caught + logged here).
 */
export async function getOrRevalidate<T>(input: SwrReadInput<T>): Promise<T> {
  if (input.forceRefresh) {
    return (await lockedComputeAndStore(input, true)).value
  }

  const cached = await peek<T>(input.key)
  if (cached && isFreshEnvelope(cached, input.staleAfterSeconds)) {
    return cached.value
  }

  if (!cached) {
    // Cold miss: the caller needs data now.
    return (await computeOrAwaitWinner(input)).value
  }

  // Stale but present: serve immediately, refresh in the background.
  lockedComputeAndStore(input, false).catch((error) => {
    const context = { err: error, key: input.key }
    if (isExpectedRefreshFailure(error)) {
      logger.warn(context, "Cache background refresh failed")
      return
    }
    logger.error(context, "Cache background refresh failed")
  })
  return cached.value
}
