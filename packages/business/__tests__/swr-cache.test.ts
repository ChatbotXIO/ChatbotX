import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// getOrRevalidate — the shared stale-while-revalidate
// cache over Graph reads. Fakes `@chatbotx.io/redis`'s cache primitives with a
// simple in-memory store (not the real Redis client) so cache-hit/stale/
// miss/invalidation behavior is asserted deterministically —
// mirrors `packages/redis/__tests__/cache-utils.test.ts`'s approach of
// exercising real cache SEMANTICS against a fake backing store, rather than
// mocking `getOrRevalidate` itself.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  const tagIndex = new Map<string, Set<string>>()

  class LockError extends Error {}
  return {
    LockError,
    store,
    tagIndex,
    withCache: vi.fn(
      async (
        key: string,
        fn: () => Promise<unknown>,
        options?: { tags?: string[] },
      ) => {
        if (store.has(key)) {
          return store.get(key)
        }
        const result = await fn()
        if (result === null || result === undefined) {
          return result
        }
        store.set(key, result)
        for (const tag of options?.tags ?? []) {
          if (!tagIndex.has(tag)) {
            tagIndex.set(tag, new Set())
          }
          tagIndex.get(tag)?.add(key)
        }
        return result
      },
    ),
    invalidateCacheKeys: vi.fn((keys: string | string[]) => {
      const keysArray = Array.isArray(keys) ? keys : [keys]
      for (const key of keysArray) {
        store.delete(key)
      }
      return Promise.resolve()
    }),
    invalidateCacheByTags: vi.fn((tags: string[]) => {
      for (const tag of tags) {
        const keys = tagIndex.get(tag) ?? new Set()
        for (const key of keys) {
          store.delete(key)
        }
        tagIndex.delete(tag)
      }
      return Promise.resolve()
    }),
    distributedLock: {
      runExclusive: vi.fn(({ fn }: { fn: () => Promise<unknown> }) => fn()),
    },
  }
})

vi.mock("@chatbotx.io/redis", () => ({
  withCache: mocks.withCache,
  invalidateCacheKeys: mocks.invalidateCacheKeys,
  invalidateCacheByTags: mocks.invalidateCacheByTags,
  distributedLock: mocks.distributedLock,
  isLockAcquisitionError: (error: unknown) => error instanceof mocks.LockError,
}))

vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
}))

const { getOrRevalidate, SwrBlockedError, SwrExpectedFailureError } =
  await import("../src/swr-cache")

beforeEach(() => {
  mocks.store.clear()
  mocks.tagIndex.clear()
  vi.clearAllMocks()
})

const baseInput = {
  key: "ads:list:1",
  ttlSeconds: 3600,
  staleAfterSeconds: 60,
  tags: ["tag:1"],
}

describe("getOrRevalidate", () => {
  test("cold miss fetches synchronously and caches the result", async () => {
    const fetch = vi.fn(async () => ({ accounts: ["act_1"] }))

    const result = await getOrRevalidate({ ...baseInput, fetch })

    expect(result).toEqual({ accounts: ["act_1"] })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test("serves the cached value on a fresh (not-yet-stale) hit without refetching", async () => {
    const fetch = vi.fn(async () => ({ accounts: ["act_1"] }))
    await getOrRevalidate({ ...baseInput, fetch })

    const result = await getOrRevalidate({ ...baseInput, fetch })

    expect(result).toEqual({ accounts: ["act_1"] })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test("near-expiry: serves the stale cached value immediately and refreshes in the background", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ accounts: ["act_1"] })
      .mockResolvedValueOnce({ accounts: ["act_1", "act_2"] })
    // staleAfterSeconds: 0 — the entry is "stale" the instant it's read back.
    const input = { ...baseInput, staleAfterSeconds: 0, fetch }
    await getOrRevalidate(input)

    const result = await getOrRevalidate(input)

    // Still the FIRST value — the refresh is fired but not awaited.
    expect(result).toEqual({ accounts: ["act_1"] })
    // Let the detached background refresh's microtasks settle.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(mocks.store.get(baseInput.key)).toMatchObject({
      value: { accounts: ["act_1", "act_2"] },
    })
  })

  test("a failed background refresh is caught and logged, never thrown into the request path", async () => {
    const { logger } = await import("../src/logger")
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ accounts: ["act_1"] })
      .mockRejectedValueOnce(new Error("Graph timeout"))
    const input = { ...baseInput, staleAfterSeconds: 0, fetch }
    await getOrRevalidate(input)

    const result = await getOrRevalidate(input)
    expect(result).toEqual({ accounts: ["act_1"] })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(logger.error).toHaveBeenCalled()
    expect(logger.warn).not.toHaveBeenCalled()
  })

  test.each([
    ["an expected read failure", () => new SwrExpectedFailureError("refused")],
    ["a blocked provider call", () => new SwrBlockedError("k")],
    ["a lock acquisition timeout", () => new mocks.LockError("timeout")],
  ])("a background refresh failing with %s logs at warn", async (_name, makeError) => {
    const { logger } = await import("../src/logger")
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ accounts: ["act_1"] })
      .mockRejectedValueOnce(makeError())
    const input = { ...baseInput, staleAfterSeconds: 0, fetch }
    await getOrRevalidate(input)
    await getOrRevalidate(input)

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(logger.warn).toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })

  test("forceRefresh always re-fetches even when the cache is fresh", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ accounts: ["act_1"] })
      .mockResolvedValueOnce({ accounts: ["act_1", "act_2"] })
    await getOrRevalidate({ ...baseInput, fetch })

    const result = await getOrRevalidate({
      ...baseInput,
      fetch,
      forceRefresh: true,
    })

    expect(result).toEqual({ accounts: ["act_1", "act_2"] })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe("getOrRevalidate gate", () => {
  test("blocked with a cached value: serves it stale and never calls the provider", async () => {
    const fetch = vi.fn(async () => "v1")
    await getOrRevalidate({ ...baseInput, staleAfterSeconds: 0, fetch })

    const result = await getOrRevalidate({
      ...baseInput,
      staleAfterSeconds: 0,
      fetch,
      isBlocked: () => Promise.resolve(true),
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(result).toBe("v1")
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test("blocked on a cold cache: throws SwrBlockedError without calling the provider", async () => {
    const fetch = vi.fn(async () => "v1")

    await expect(
      getOrRevalidate({
        ...baseInput,
        fetch,
        isBlocked: () => Promise.resolve(true),
      }),
    ).rejects.toBeInstanceOf(SwrBlockedError)
    expect(fetch).not.toHaveBeenCalled()
  })

  test("not blocked: the gate does not stop the fetch", async () => {
    const result = await getOrRevalidate({
      ...baseInput,
      fetch: async () => "v1",
      isBlocked: () => Promise.resolve(false),
    })

    expect(result).toBe("v1")
  })
})

describe("getOrRevalidate cold miss that loses the lock wait", () => {
  test("serves the holder's write instead of failing", async () => {
    mocks.distributedLock.runExclusive.mockImplementationOnce(() => {
      mocks.store.set(baseInput.key, {
        value: "winner",
        cachedAt: Date.now(),
        generation: 0,
      })
      return Promise.reject(new mocks.LockError("lock timeout"))
    })
    const fetch = vi.fn(async () => "own")

    const result = await getOrRevalidate({ ...baseInput, fetch })

    expect(result).toBe("winner")
    expect(fetch).not.toHaveBeenCalled()
  })

  test("fails when nothing was written, and waits as long as lockWaitSeconds says", async () => {
    mocks.distributedLock.runExclusive.mockRejectedValueOnce(
      new mocks.LockError("lock timeout"),
    )

    await expect(
      getOrRevalidate({
        ...baseInput,
        fetch: async () => "own",
        lockWaitSeconds: 60,
      }),
    ).rejects.toBeInstanceOf(mocks.LockError)
    expect(mocks.distributedLock.runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({ retryTimeoutInSeconds: 60 }),
    )
  })
})
