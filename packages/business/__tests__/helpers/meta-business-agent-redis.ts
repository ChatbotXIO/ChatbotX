/**
 * An in-memory stand-in for `@chatbotx.io/redis` as the Meta Business Agent
 * services use it: `withCache` with tags, a same-key-serialising lock that can be
 * made busy, and the sorted-set calls of the test conversation list.
 */
import { vi } from "vitest"

type CacheEntry = { value: unknown; tags: string[]; ttl: number | undefined }

export type RedisState = {
  cache: Map<string, CacheEntry>
  lockChains: Map<string, Promise<unknown>>
  lockedKeys: string[]
  lockBusy: Set<string>
  zsets: Map<string, Map<string, number>>
  expires: Map<string, number>
  invalidateCacheByTags: ReturnType<typeof vi.fn>
}

export const createRedisState = (): RedisState => ({
  cache: new Map(),
  lockChains: new Map(),
  lockedKeys: [],
  lockBusy: new Set(),
  zsets: new Map(),
  expires: new Map(),
  invalidateCacheByTags: vi.fn(),
})

export const resetRedisState = (state: RedisState): void => {
  state.cache.clear()
  state.lockChains.clear()
  state.lockedKeys.length = 0
  state.lockBusy.clear()
  state.zsets.clear()
  state.expires.clear()
  state.invalidateCacheByTags.mockReset().mockResolvedValue(undefined)
}

class FakeLockAcquisitionError extends Error {
  readonly key: string

  constructor(key: string) {
    super("lock")
    this.key = key
  }
}

export const createRedisModule = (state: RedisState) => ({
  withCache: async (
    key: string,
    fn: () => Promise<unknown>,
    options?: { tags?: string[]; ttl?: number },
  ) => {
    const hit = state.cache.get(key)
    if (hit) {
      return hit.value
    }
    const value = await fn()
    if (value !== null && value !== undefined) {
      state.cache.set(key, {
        value,
        tags: options?.tags ?? [],
        ttl: options?.ttl,
      })
    }
    return value
  },
  invalidateCacheByTags: (tags: string[]) => {
    for (const [key, entry] of state.cache) {
      if (entry.tags.some((tag) => tags.includes(tag))) {
        state.cache.delete(key)
      }
    }
    return state.invalidateCacheByTags(tags)
  },
  distributedLock: {
    runExclusive: ({
      key,
      fn,
    }: {
      key: string
      fn: () => Promise<unknown>
    }) => {
      state.lockedKeys.push(key)
      if (state.lockBusy.has(key)) {
        return Promise.reject(new FakeLockAcquisitionError(key))
      }
      const previous = state.lockChains.get(key) ?? Promise.resolve()
      const run = previous.then(() => fn())
      state.lockChains.set(
        key,
        run.catch(() => undefined),
      )
      return run
    },
  },
  isLockAcquisitionError: (error: unknown, key?: string) =>
    error instanceof FakeLockAcquisitionError &&
    (key === undefined || error.key === key),
  distributedStore: {
    zadd: (key: string, score: number, member: string) => {
      const set = state.zsets.get(key) ?? new Map<string, number>()
      set.set(member, score)
      state.zsets.set(key, set)
      return Promise.resolve()
    },
    zrem: (key: string, member: string) => {
      state.zsets.get(key)?.delete(member)
      return Promise.resolve()
    },
    zrangebyscore: (key: string, min: number, max: number) =>
      Promise.resolve(
        [...(state.zsets.get(key) ?? new Map<string, number>())]
          .filter(([, score]) => score >= min && score <= max)
          .sort((left, right) => left[1] - right[1])
          .map(([member]) => member),
      ),
    expire: (key: string, ttlSeconds: number) => {
      state.expires.set(key, ttlSeconds)
      return Promise.resolve(1)
    },
  },
})
