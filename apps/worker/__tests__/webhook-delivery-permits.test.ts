import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  useExisting: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: mocks.useExisting },
  concurrencySlots: { acquire: mocks.acquire, release: mocks.release },
}))
vi.mock(
  "@chatbotx.io/worker-config",
  () =>
    import(
      "../../../packages/worker-config/src/queues/webhook-delivery/redis-keys"
    ),
)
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
  mocks.useExisting.mockResolvedValue({})
  mocks.acquire.mockResolvedValue(true)
  mocks.release.mockResolvedValue(undefined)
})

describe("acquireDeliveryPermit", () => {
  test("asks for one slot of the webhook with the cap and a lease that outlives the delivery", async () => {
    await acquireDeliveryPermit("w1", LEASE_MS)

    expect(mocks.acquire).toHaveBeenCalledWith({
      holder: expect.any(String),
      key: "webhook-delivery:in-flight:w1",
      limit: 4,
      ttlMs: LEASE_MS,
    })
  })

  test("a webhook at its cap gets no permit", async () => {
    mocks.acquire.mockResolvedValue(false)

    expect(await acquireDeliveryPermit("w1", LEASE_MS)).toBeUndefined()
  })

  test("releasing returns exactly the permit it took", async () => {
    const release = await acquireDeliveryPermit("w1", LEASE_MS)
    const { holder } = mocks.acquire.mock.calls[0][0]

    await release?.()

    expect(mocks.release).toHaveBeenCalledWith({
      holder,
      key: "webhook-delivery:in-flight:w1",
    })
  })

  test("a release that fails is only logged: the permit expires with its lease", async () => {
    const release = await acquireDeliveryPermit("w1", LEASE_MS)
    mocks.release.mockRejectedValue(new Error("redis down"))

    await expect(release?.()).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("with Redis down it fails open: delivers without a permit, and warns", async () => {
    mocks.useExisting.mockRejectedValue(new Error("redis down"))

    const release = await acquireDeliveryPermit("w1", LEASE_MS)

    expect(release).toBeTypeOf("function")
    await release?.()
    expect(mocks.release).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("a Redis that hangs fails open instead of holding the delivery", async () => {
    vi.useFakeTimers()
    mocks.acquire.mockImplementation(() => new Promise(() => undefined))

    const pending = acquireDeliveryPermit("w1", LEASE_MS)
    await vi.advanceTimersByTimeAsync(1500)

    expect(await pending).toBeTypeOf("function")
    vi.useRealTimers()
  })
})
