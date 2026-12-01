// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    incrWithWindow: vi.fn(),
  },
}))

const { checkApiRateLimit, assertApiNotRateLimited } = await import(
  "../src/lib/rate-limit/api-rate-limit"
)

const WINDOW_MS = 10_000
const REQUEST_LIMIT = 120

// Mirrors `INCR_WITH_WINDOW_LUA`'s contract (see packages/redis) in a single
// call, matching the real `incrWithWindow` store method's signature.
function createFakeStore() {
  const counters = new Map<string, number>()
  return {
    counters,
    incrWithWindow: vi.fn((key: string) => {
      const next = (counters.get(key) ?? 0) + 1
      counters.set(key, next)
      return Promise.resolve(next)
    }),
  }
}

describe("checkApiRateLimit", () => {
  let store: ReturnType<typeof createFakeStore>

  beforeEach(() => {
    store = createFakeStore()
  })

  test("counts requests within the fixed window and reports retryAfter", async () => {
    const now = 0
    const result = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "inbox-1",
      store,
      now,
    })

    expect(result.limited).toBe(false)
    expect(result.retryAfter).toBeGreaterThan(0)
    expect(store.incrWithWindow).toHaveBeenCalledTimes(1)
  })

  test("limits once the count exceeds REQUEST_LIMIT within the same window", async () => {
    const now = 0
    await Promise.all(
      Array.from({ length: REQUEST_LIMIT }, () =>
        checkApiRateLimit({
          scope: "channel-api-rate-limit",
          key: "inbox-2",
          store,
          now,
        }),
      ),
    )

    const result = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "inbox-2",
      store,
      now,
    })

    expect(result.limited).toBe(true)
  })

  test("scope isolation: the same key under different scopes gets independent counters", async () => {
    const now = 0
    await Promise.all(
      Array.from({ length: REQUEST_LIMIT }, () =>
        checkApiRateLimit({
          scope: "channel-api-rate-limit",
          key: "shared-key",
          store,
          now,
        }),
      ),
    )

    const channelResult = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "shared-key",
      store,
      now,
    })
    const workspaceResult = await checkApiRateLimit({
      scope: "workspace-token-rate-limit",
      key: "shared-key",
      store,
      now,
    })

    expect(channelResult.limited).toBe(true)
    expect(workspaceResult.limited).toBe(false)
  })

  test("a new window resets the counter", async () => {
    await Promise.all(
      Array.from({ length: REQUEST_LIMIT }, () =>
        checkApiRateLimit({
          scope: "channel-api-rate-limit",
          key: "inbox-3",
          store,
          now: 0,
        }),
      ),
    )

    const nextWindowResult = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "inbox-3",
      store,
      now: WINDOW_MS,
    })

    expect(nextWindowResult.limited).toBe(false)
  })

  test("falls back to the in-memory counter when the store throws", async () => {
    const failingStore = {
      incrWithWindow: vi.fn().mockRejectedValue(new Error("redis down")),
    }

    const result = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "fallback-key",
      store: failingStore,
      now: 0,
    })

    expect(result.limited).toBe(false)
  })

  test("the in-memory fallback still enforces the limit once the store is down", async () => {
    const failingStore = {
      incrWithWindow: vi.fn().mockRejectedValue(new Error("redis down")),
    }

    const results = await Promise.all(
      Array.from({ length: REQUEST_LIMIT + 1 }, () =>
        checkApiRateLimit({
          scope: "channel-api-rate-limit",
          key: "fallback-key-2",
          store: failingStore,
          now: 0,
        }),
      ),
    )

    expect(results.at(-1)?.limited).toBe(true)
  })

  test("expired fallback entries are evicted instead of accumulating forever", async () => {
    const { memoryCounters } = await import(
      "../src/lib/rate-limit/api-rate-limit"
    )
    const failingStore = {
      incrWithWindow: vi.fn().mockRejectedValue(new Error("redis down")),
    }
    // Far in the future so this test's clock outruns any sweep scheduled by
    // earlier fallback tests (module-level state), letting the sweep run.
    const base = Date.now() + 86_400_000
    vi.useFakeTimers()
    try {
      vi.setSystemTime(base)
      await checkApiRateLimit({
        scope: "channel-api-rate-limit",
        key: "evict-old",
        store: failingStore,
        now: base,
      })
      expect(
        [...memoryCounters.keys()].some((key) => key.includes("evict-old")),
      ).toBe(true)

      // Two windows later the first entry is expired; the next fallback hit
      // must sweep it out rather than leave it behind for good.
      vi.setSystemTime(base + 2 * WINDOW_MS)
      await checkApiRateLimit({
        scope: "channel-api-rate-limit",
        key: "evict-new",
        store: failingStore,
        now: base + 2 * WINDOW_MS,
      })
      expect(
        [...memoryCounters.keys()].some((key) => key.includes("evict-old")),
      ).toBe(false)
      expect(
        [...memoryCounters.keys()].some((key) => key.includes("evict-new")),
      ).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("checkApiRateLimit windowSeconds", () => {
  const HOUR = 3600

  test("defaults to the 10 s window: the counter resets after 10 s", async () => {
    const store = createFakeStore()
    const first = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "default-window",
      limit: 1,
      store,
      now: 0,
    })
    const second = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "default-window",
      limit: 1,
      store,
      now: 1000,
    })
    const nextWindow = await checkApiRateLimit({
      scope: "channel-api-rate-limit",
      key: "default-window",
      limit: 1,
      store,
      now: WINDOW_MS,
    })

    expect(first).toEqual({ limited: false, retryAfter: 10 })
    expect(second).toEqual({ limited: true, retryAfter: 9 })
    expect(nextWindow.limited).toBe(false)
    expect(store.incrWithWindow).toHaveBeenCalledWith(
      expect.any(String),
      WINDOW_MS / 1000,
    )
  })

  test("a custom window passes its length to the store and reports retryAfter within it", async () => {
    const store = createFakeStore()
    const result = await checkApiRateLimit({
      scope: "meta-business-agent-test",
      key: "inbox-hour",
      limit: 60,
      windowSeconds: HOUR,
      store,
      now: 600_000,
    })

    expect(result).toEqual({ limited: false, retryAfter: HOUR - 600 })
    expect(store.incrWithWindow).toHaveBeenCalledWith(expect.any(String), HOUR)
  })

  test("a custom window keeps counting past the default 10 s and expires at its own boundary", async () => {
    const store = createFakeStore()
    const hit = (now: number) =>
      checkApiRateLimit({
        scope: "meta-business-agent-test",
        key: "inbox-expiry",
        limit: 2,
        windowSeconds: HOUR,
        store,
        now,
      })

    await hit(0)
    await hit(30_000)
    const stillSameWindow = await hit(30 * 60_000)
    const nextWindow = await hit(HOUR * 1000)

    expect(stillSameWindow.limited).toBe(true)
    expect(nextWindow.limited).toBe(false)
  })

  test("the in-memory fallback honours the custom window and its expiry", async () => {
    const failingStore = {
      incrWithWindow: vi.fn().mockRejectedValue(new Error("redis down")),
    }
    // Start of an hour window two days ahead: an unaligned base lands in the
    // last minute of a window when the suite runs at hh:59, so base + 60 s
    // would open a fresh window and the "still limited" hit would pass.
    const hourMs = HOUR * 1000
    const base = (Math.floor(Date.now() / hourMs) + 48) * hourMs
    vi.useFakeTimers()
    try {
      vi.setSystemTime(base)
      const hit = (now: number) =>
        checkApiRateLimit({
          scope: "meta-business-agent-test",
          key: "inbox-memory",
          limit: 1,
          windowSeconds: HOUR,
          store: failingStore,
          now,
        })

      await hit(base)
      // Past the default 10 s window but inside the custom one: still limited.
      vi.setSystemTime(base + 60_000)
      const limited = await hit(base + 60_000)
      // After the custom window the entry has expired and the count restarts.
      vi.setSystemTime(base + HOUR * 1000 + 1000)
      const afterExpiry = await hit(base + HOUR * 1000 + 1000)

      expect(limited.limited).toBe(true)
      expect(afterExpiry.limited).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([
    0,
    -1,
    1.5,
    86_401,
    Number.NaN,
  ])("rejects an invalid windowSeconds (%s)", async (windowSeconds) => {
    await expect(
      checkApiRateLimit({
        scope: "meta-business-agent-test",
        key: "invalid-window",
        windowSeconds,
        store: createFakeStore(),
        now: 0,
      }),
    ).rejects.toThrow(RangeError)
  })
})

describe("assertApiNotRateLimited", () => {
  let store: ReturnType<typeof createFakeStore>

  beforeEach(() => {
    store = createFakeStore()
  })

  test("resolves without throwing when not limited", async () => {
    await expect(
      assertApiNotRateLimited({
        scope: "channel-api-rate-limit",
        key: "inbox-ok",
        store,
        now: 0,
      }),
    ).resolves.toBeUndefined()
  })

  test("throws a tooManyRequests exception with a 429 status and retry header when limited", async () => {
    await Promise.all(
      Array.from({ length: REQUEST_LIMIT }, () =>
        checkApiRateLimit({
          scope: "channel-api-rate-limit",
          key: "inbox-limited",
          store,
          now: 0,
        }),
      ),
    )

    const resHeaders = new Headers()
    await expect(
      assertApiNotRateLimited({
        scope: "channel-api-rate-limit",
        key: "inbox-limited",
        store,
        now: 0,
        resHeaders,
      }),
    ).rejects.toMatchObject({
      code: "tooManyRequests",
      httpStatusCode: 429,
    })
    expect(resHeaders.get("Retry-After")).toBe("10")
  })
})
