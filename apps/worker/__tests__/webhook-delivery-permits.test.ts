import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  evalScript: vi.fn(),
  zrem: vi.fn(),
  useExisting: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: mocks.useExisting },
}))
vi.mock("../src/env", () => ({
  env: { WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK: 4 },
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: mocks.warn } }))

const { acquireDeliveryPermit } = await import(
  "../src/webhook-delivery/permits"
)

const LEASE_MS = 15_000

beforeEach(() => {
  vi.clearAllMocks()
  mocks.useExisting.mockResolvedValue({
    eval: mocks.evalScript,
    zrem: mocks.zrem,
  })
  mocks.evalScript.mockResolvedValue(1)
  mocks.zrem.mockResolvedValue(1)
})

describe("acquireDeliveryPermit", () => {
  test("asks for one slot of the webhook with the cap and a lease that outlives the delivery", async () => {
    await acquireDeliveryPermit("w1", LEASE_MS)

    const [script, keyCount, key, now, cap, lease, permit] =
      mocks.evalScript.mock.calls[0]
    expect(script).toContain("ZREMRANGEBYSCORE")
    expect(keyCount).toBe(1)
    expect(key).toBe("webhook-delivery:in-flight:w1")
    expect(Math.abs(now - Date.now())).toBeLessThan(1000)
    expect(cap).toBe(4)
    expect(lease).toBe(LEASE_MS)
    expect(typeof permit).toBe("string")
  })

  test("a webhook at its cap gets no permit", async () => {
    mocks.evalScript.mockResolvedValue(0)

    expect(await acquireDeliveryPermit("w1", LEASE_MS)).toBeUndefined()
  })

  test("releasing returns exactly the permit it took", async () => {
    const release = await acquireDeliveryPermit("w1", LEASE_MS)
    const permit = mocks.evalScript.mock.calls[0][6]

    await release?.()

    expect(mocks.zrem).toHaveBeenCalledWith(
      "webhook-delivery:in-flight:w1",
      permit,
    )
  })

  test("a release that fails is only logged: the permit expires with its lease", async () => {
    const release = await acquireDeliveryPermit("w1", LEASE_MS)
    mocks.zrem.mockRejectedValue(new Error("redis down"))

    await expect(release?.()).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("with Redis down it fails open: delivers without a permit, and warns", async () => {
    mocks.useExisting.mockRejectedValue(new Error("redis down"))

    const release = await acquireDeliveryPermit("w1", LEASE_MS)

    expect(release).toBeTypeOf("function")
    await release?.()
    expect(mocks.zrem).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("a Redis that hangs fails open instead of holding the delivery", async () => {
    vi.useFakeTimers()
    mocks.evalScript.mockImplementation(() => new Promise(() => undefined))

    const pending = acquireDeliveryPermit("w1", LEASE_MS)
    await vi.advanceTimersByTimeAsync(1500)

    expect(await pending).toBeTypeOf("function")
    vi.useRealTimers()
  })
})
