import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * The wrapper around TRIP_SCRIPT: its arguments, its error paths. The
 * algorithm itself runs on a real Redis in webhook-delivery-breaker-lua.test.ts.
 */
const redis = vi.hoisted(() => {
  const exec = vi.fn()
  const chain = {
    get: vi.fn(() => chain),
    del: vi.fn(() => chain),
    exec,
  }
  const client = {
    eval: vi.fn(),
    del: vi.fn(),
    set: vi.fn(),
    multi: vi.fn(() => chain),
  }
  return { client, chain, exec, useExisting: vi.fn() }
})

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: redis.useExisting },
}))
vi.mock(
  "@chatbotx.io/worker-config",
  () =>
    import(
      "../../../packages/worker-config/src/queues/webhook-delivery/redis-keys"
    ),
)
vi.mock("../src/env", () => ({
  env: {
    WEBHOOK_DELIVERY_BREAKER_THRESHOLD: 3,
    WEBHOOK_DELIVERY_BREAKER_PAUSE_SECONDS: 600,
    WEBHOOK_DELIVERY_TIMEOUT_MS: 5000,
  },
}))
const warn = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/logger", () => ({ logger: { warn } }))

const {
  beginProbe,
  clearBreakerTrip,
  recordDeliveryFailure,
  recordDeliverySuccess,
} = await import("../src/webhook-delivery/breaker")

const CURSOR = { nextAttemptAt: "2026-01-01 00:00:00+00", id: "7" }

beforeEach(() => {
  vi.clearAllMocks()
  redis.useExisting.mockImplementation(async () => redis.client)
  redis.client.eval.mockResolvedValue(0)
  redis.client.del.mockResolvedValue(1)
  redis.client.set.mockResolvedValue("OK")
  redis.exec.mockResolvedValue([[null, null]])
})

describe("recordDeliveryFailure", () => {
  test("hands the script the webhook's keys, the threshold, and the TTLs of the counter, the pause and the trip marker", async () => {
    await recordDeliveryFailure("w1")

    expect(redis.client.eval).toHaveBeenCalledWith(
      expect.stringContaining("INCR"),
      3,
      "webhook-breaker:failures:w1",
      "webhook-breaker:probe:w1",
      "webhook-breaker:tripped:w1",
      3,
      60 * 60,
      // Reseeded one short of the threshold, for the pause plus the usual TTL.
      2,
      600 + 60 * 60,
      // One delivery lease: 5s timeout + 10s margin.
      15,
    )
  })

  test.each([
    [1, true],
    [0, false],
  ])("script result %s asks for a pause: %s", async (result, verdict) => {
    redis.client.eval.mockResolvedValue(result)

    expect(await recordDeliveryFailure("w1")).toBe(verdict)
  })

  test("with Redis down it never throws and the breaker is off", async () => {
    redis.useExisting.mockRejectedValue(new Error("redis down"))

    expect(await recordDeliveryFailure("w1")).toBe(false)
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

describe("recordDeliverySuccess", () => {
  test("ends the streak in one transaction and returns the probe's cursor", async () => {
    redis.exec.mockResolvedValue([[null, JSON.stringify(CURSOR)]])

    expect(await recordDeliverySuccess("w1")).toEqual(CURSOR)
    expect(redis.chain.get).toHaveBeenCalledWith("webhook-breaker:probe:w1")
    expect(redis.chain.del.mock.calls.map(([key]) => key)).toEqual([
      "webhook-breaker:probe:w1",
      "webhook-breaker:failures:w1",
      "webhook-breaker:tripped:w1",
    ])
  })

  test("a success without a probe has nothing to drain", async () => {
    expect(await recordDeliverySuccess("w1")).toBeUndefined()
  })

  test("with Redis down it never throws", async () => {
    redis.useExisting.mockRejectedValue(new Error("redis down"))

    await expect(recordDeliverySuccess("w1")).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })
})

describe("beginProbe and clearBreakerTrip", () => {
  test("beginProbe stores where the drain continues, and nothing else", async () => {
    await beginProbe("w1", CURSOR)

    expect(redis.client.set).toHaveBeenCalledWith(
      "webhook-breaker:probe:w1",
      JSON.stringify(CURSOR),
      "EX",
      60 * 60,
    )
    expect(redis.client.eval).not.toHaveBeenCalled()
  })

  test("clearBreakerTrip drops only the trip marker", async () => {
    await clearBreakerTrip("w1")

    expect(redis.client.del).toHaveBeenCalledWith("webhook-breaker:tripped:w1")
  })

  test("with Redis down they never throw", async () => {
    redis.useExisting.mockRejectedValue(new Error("redis down"))

    await expect(beginProbe("w1", CURSOR)).resolves.toBeUndefined()
    await expect(clearBreakerTrip("w1")).resolves.toBeUndefined()
  })
})
