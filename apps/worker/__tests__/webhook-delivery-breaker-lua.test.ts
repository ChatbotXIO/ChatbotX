import { Redis } from "ioredis"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { webhookBreakerKeys } from "../../../packages/worker-config/src/queues/webhook-delivery/redis-keys"

/**
 * Runs the real TRIP_SCRIPT against a local Redis with throwaway keys; skipped
 * when none answers. Run with a Redis on `REDIS_URL` (default localhost:6379).
 */
const url = process.env.BREAKER_TEST_REDIS_URL ?? "redis://localhost:6379"
const webhookId = `lua-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
const { failures, probe, tripped } = webhookBreakerKeys(webhookId)
const keys = [failures, probe, tripped]

const client = new Redis(url, {
  lazyConnect: true,
  maxRetriesPerRequest: 0,
  retryStrategy: () => null,
})
let isUp = false

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: () => Promise.resolve(client) },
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
vi.mock("../src/lib/logger", () => ({ logger: { warn: vi.fn() } }))

const { clearBreakerTrip, recordDeliveryFailure, recordDeliverySuccess } =
  await import("../src/webhook-delivery/breaker")

beforeAll(async () => {
  try {
    await client.connect()
    isUp = true
  } catch {
    isUp = false
  }
})

afterAll(async () => {
  if (isUp) {
    await client.del(...keys)
  }
  client.disconnect()
})

describe("breaker TRIP_SCRIPT on a real Redis", () => {
  test("3 concurrent failures at the threshold trip exactly once", async (ctx) => {
    if (!isUp) {
      ctx.skip()
    }
    await client.del(...keys)
    await recordDeliveryFailure(webhookId)
    await recordDeliveryFailure(webhookId)
    // Two earlier failures; three more arrive together.
    await client.set(keys[0], "2")

    const verdicts = await Promise.all(
      Array.from({ length: 3 }, () => recordDeliveryFailure(webhookId)),
    )

    expect(verdicts.filter(Boolean)).toHaveLength(1)
    const ttl = await client.ttl(keys[2])
    expect(ttl).toBeGreaterThan(0)
    // One delivery lease: 5s timeout + 10s margin, not the 600s pause.
    expect(ttl).toBeLessThanOrEqual(15)
  })

  test("after the marker expires the first failure trips again", async (ctx) => {
    if (!isUp) {
      ctx.skip()
    }
    expect(await recordDeliveryFailure(webhookId)).toBe(false)
    await client.del(keys[2])

    expect(await recordDeliveryFailure(webhookId)).toBe(true)
  })

  test("a success clears the counter and the marker", async (ctx) => {
    if (!isUp) {
      ctx.skip()
    }
    await recordDeliverySuccess(webhookId)

    expect(await client.exists(keys[0], keys[2])).toBe(0)
    expect(await recordDeliveryFailure(webhookId)).toBe(false)
  })

  test("deleting the shared breaker keys (a manual resume) lets failures pause again at the threshold", async (ctx) => {
    if (!isUp) {
      ctx.skip()
    }
    await client.del(...keys)
    await recordDeliveryFailure(webhookId)
    await recordDeliveryFailure(webhookId)
    await recordDeliveryFailure(webhookId)
    expect(await client.exists(tripped)).toBe(1)

    await client.del(failures, probe, tripped)

    expect(await recordDeliveryFailure(webhookId)).toBe(false)
    expect(await recordDeliveryFailure(webhookId)).toBe(false)
    expect(await recordDeliveryFailure(webhookId)).toBe(true)
  })

  test("clearBreakerTrip drops the marker, so a failure with no pause recorded trips", async (ctx) => {
    if (!isUp) {
      ctx.skip()
    }
    await client.del(...keys)
    await recordDeliveryFailure(webhookId)
    await recordDeliveryFailure(webhookId)
    expect(await recordDeliveryFailure(webhookId)).toBe(true)
    expect(await recordDeliveryFailure(webhookId)).toBe(false)

    await clearBreakerTrip(webhookId)

    expect(await recordDeliveryFailure(webhookId)).toBe(true)
  })
})
