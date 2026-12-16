import { vi } from "vitest"

/**
 * An in-memory stand-in for the Redis calls the post-AI guard makes
 * (`runGuardedAiCall`, the per-day counter media jobs share), backed by the test's own `store` so a test can look at
 * or seed the stored claims. Use inside `vi.mock("@chatbotx.io/redis", …)`.
 */
export const fakePostAiRedis = (store: Map<string, string>) => {
  const counters = new Map<string, number>()
  const runIdOf = (key: string): unknown => {
    const raw = store.get(key)
    return raw === undefined ? undefined : JSON.parse(raw).runId
  }
  return {
    casStore: {
      compareAndDelete: vi.fn(
        (key: string, expected: { runId?: string }): Promise<boolean> => {
          if (runIdOf(key) !== expected.runId) {
            return Promise.resolve(false)
          }
          store.delete(key)
          return Promise.resolve(true)
        },
      ),
      compareAndSwap: vi.fn(
        (
          key: string,
          expected: { runId?: string },
          next: unknown,
        ): Promise<boolean> => {
          if (!store.has(key) || runIdOf(key) !== expected.runId) {
            return Promise.resolve(false)
          }
          store.set(key, JSON.stringify(next))
          return Promise.resolve(true)
        },
      ),
    },
    distributedStore: {
      claimKey: vi.fn((key: string, owner: string) => {
        if (store.has(key)) {
          return Promise.resolve(false)
        }
        store.set(key, owner)
        return Promise.resolve(true)
      }),
      delete: vi.fn((key: string) => {
        store.delete(key)
        return Promise.resolve()
      }),
      get: vi.fn((key: string) => {
        const raw = store.get(key)
        return Promise.resolve(raw === undefined ? null : JSON.parse(raw))
      }),
      getKeyOwner: vi.fn((key: string) =>
        Promise.resolve(store.get(key) ?? null),
      ),
      incrWithWindow: vi.fn((key: string) => {
        const next = (counters.get(key) ?? 0) + 1
        counters.set(key, next)
        return Promise.resolve(next)
      }),
      incrementCounter: vi.fn((key: string, delta: number) => {
        const current = counters.get(key)
        if (current === undefined) {
          return Promise.resolve(null)
        }
        counters.set(key, current + delta)
        return Promise.resolve(current + delta)
      }),
      setNumberIfNotExists: vi.fn((key: string, value: number) => {
        if (counters.has(key)) {
          return Promise.resolve(false)
        }
        counters.set(key, value)
        return Promise.resolve(true)
      }),
      put: vi.fn((key: string, value: unknown) => {
        store.set(key, JSON.stringify(value))
        return Promise.resolve()
      }),
      releaseKeyIfOwner: vi.fn((key: string, owner: string) => {
        if (store.get(key) !== owner) {
          return Promise.resolve(false)
        }
        store.delete(key)
        return Promise.resolve(true)
      }),
      renewKeyIfOwner: vi.fn((key: string, owner: string) =>
        Promise.resolve(store.get(key) === owner),
      ),
    },
    __counterOf: (key: string) => counters.get(key),
    __resetCounters: () => counters.clear(),
  }
}
