import { beforeEach, describe, expect, test, vi } from "vitest"

const redis = vi.hoisted(() => {
  const store = new Map<string, string>()
  const ttls = new Map<string, unknown[]>()
  const remove = (keys: string[]): number =>
    keys.filter((key) => store.delete(key)).length
  const client = {
    multi: () => {
      const steps: Array<() => unknown> = []
      const chain = {
        incr: (key: string) => {
          steps.push(() => {
            const next = Number(store.get(key) ?? 0) + 1
            store.set(key, String(next))
            return next
          })
          return chain
        },
        expire: () => chain,
        set: (key: string, value: string | number, ...rest: unknown[]) => {
          steps.push(() => {
            ttls.set(key, rest)
            return store.set(key, String(value))
          })
          return chain
        },
        get: (key: string) => {
          steps.push(() => store.get(key) ?? null)
          return chain
        },
        del: (key: string) => {
          steps.push(() => remove([key]))
          return chain
        },
        exec: async () => steps.map((step) => [null, step()]),
      }
      return chain
    },
    // Mirrors TRIP_SCRIPT: the real one runs atomically inside Redis.
    eval: vi.fn(
      (
        _script: string,
        _keyCount: number,
        failures: string,
        probe: string,
        threshold: number,
        counterTtl: number,
        seed: number,
        seedTtl: number,
      ) => {
        const count = Number(store.get(failures) ?? 0) + 1
        store.set(failures, String(count))
        if (count >= threshold) {
          store.set(failures, String(seed))
          ttls.set(failures, ["EX", seedTtl])
          store.delete(probe)
          return Promise.resolve(1)
        }
        ttls.set(failures, ["EX", counterTtl])
        return Promise.resolve(0)
      },
    ),
    del: vi.fn((...keys: string[]) => Promise.resolve(remove(keys))),
    set: vi.fn((key: string, value: string, ...rest: unknown[]) => {
      ttls.set(key, rest)
      store.set(key, String(value))
      return Promise.resolve("OK")
    }),
  }
  return { store, ttls, client, useExisting: vi.fn(async () => client) }
})

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: redis.useExisting },
}))
vi.mock("../src/env", () => ({
  env: {
    WEBHOOK_DELIVERY_BREAKER_THRESHOLD: 3,
    WEBHOOK_DELIVERY_BREAKER_PAUSE_SECONDS: 600,
  },
}))
const warn = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/logger", () => ({ logger: { warn } }))

const { beginProbe, recordDeliveryFailure, recordDeliverySuccess } =
  await import("../src/webhook-delivery/breaker")

const CURSOR = { nextAttemptAt: "2026-01-01 00:00:00+00", id: "7" }

const failTimes = async (count: number, webhookId = "w1") => {
  const verdicts: boolean[] = []
  for (let i = 0; i < count; i++) {
    verdicts.push(await recordDeliveryFailure(webhookId))
  }
  return verdicts
}

beforeEach(() => {
  redis.store.clear()
  redis.ttls.clear()
  redis.useExisting.mockImplementation(async () => redis.client)
  vi.clearAllMocks()
})

describe("delivery circuit breaker", () => {
  test("pauses on the failure that reaches the threshold, and again on every failure after it until a success", async () => {
    expect(await failTimes(4)).toEqual([false, false, true, true])
  })

  test("a success ends the streak, so the threshold starts over", async () => {
    await failTimes(2)
    await recordDeliverySuccess("w1")
    expect(await failTimes(2)).toEqual([false, false])
  })

  test("each webhook counts on its own", async () => {
    await failTimes(2, "w1")
    expect(await failTimes(1, "w2")).toEqual([false])
  })

  test("keeps pausing a webhook that keeps failing; it is never disabled here", async () => {
    expect(await failTimes(9)).toEqual([
      false,
      false,
      ...new Array(7).fill(true),
    ])
  })

  test("a pause leaves the breaker half-open for as long as it lasts plus the usual TTL", async () => {
    await failTimes(3)

    expect(redis.store.get("webhook-breaker:failures:w1")).toBe("2")
    expect(redis.ttls.get("webhook-breaker:failures:w1")).toEqual([
      "EX",
      600 + 60 * 60,
    ])
  })

  test("the first failure after a pause pauses again, whoever woke the row (no probe needed)", async () => {
    await failTimes(3)

    // Every failure of a still-failing endpoint pauses it again.
    expect(await failTimes(2)).toEqual([true, true])
  })

  test("a counter already past the threshold (a failed reseed) still trips, and is reseeded", async () => {
    redis.store.set("webhook-breaker:failures:w1", "9")

    expect(await failTimes(1)).toEqual([true])
    expect(redis.store.get("webhook-breaker:failures:w1")).toBe("2")
  })

  test("a success after a pause closes the breaker: the threshold starts over", async () => {
    await failTimes(3)
    await recordDeliverySuccess("w1")

    expect(await failTimes(3)).toEqual([false, false, true])
  })

  test("beginProbe only arms the drain, it does not touch the failure counter", async () => {
    await failTimes(3)
    await beginProbe("w1", CURSOR)

    expect(redis.store.get("webhook-breaker:failures:w1")).toBe("2")
    expect(await recordDeliverySuccess("w1")).toEqual(CURSOR)
  })

  test("the first success after a probe returns where the drain continues, and only once", async () => {
    await beginProbe("w1", CURSOR)

    expect(await recordDeliverySuccess("w1")).toEqual(CURSOR)
    expect(await recordDeliverySuccess("w1")).toBeUndefined()
  })

  test("a success without a probe has nothing to drain", async () => {
    await failTimes(2)

    expect(await recordDeliverySuccess("w1")).toBeUndefined()
  })

  test("a failure that pauses the webhook again clears the probe, so a late success drains nothing", async () => {
    await failTimes(3)
    await beginProbe("w1", CURSOR)
    await failTimes(1)

    expect(await recordDeliverySuccess("w1")).toBeUndefined()
  })

  test("with Redis down, failures and successes are ignored and never throw", async () => {
    redis.useExisting.mockRejectedValue(new Error("redis down"))
    expect(await failTimes(5)).toEqual(new Array(5).fill(false))
    await expect(recordDeliverySuccess("w1")).resolves.toBeUndefined()
    await expect(beginProbe("w1", CURSOR)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })

  test("a Redis that hangs does not hold the delivery", async () => {
    vi.useFakeTimers()
    redis.useExisting.mockImplementation(() => new Promise(() => undefined))
    const verdict = recordDeliveryFailure("w1")
    await vi.advanceTimersByTimeAsync(1500)
    expect(await verdict).toBe(false)
    vi.useRealTimers()
  })
})
