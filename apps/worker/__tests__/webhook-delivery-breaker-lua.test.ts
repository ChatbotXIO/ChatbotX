import { Redis } from "ioredis"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { webhookBreakerKeys } from "../../../packages/worker-config/src/queues/webhook-delivery/redis-keys"

/**
 * Runs the real TRIP_SCRIPT against a local Redis with throwaway keys; skipped
 * when none answers. Run with a Redis on `BREAKER_TEST_REDIS_URL` (default localhost:6379).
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

const {
  beginProbe,
  clearBreakerTrip,
  recordDeliveryFailure,
  recordDeliverySuccess,
} = await import("../src/webhook-delivery/breaker")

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

const CURSOR = { nextAttemptAt: "2026-01-01 00:00:00+00", id: "7" }

const failTimes = async (count: number, id = webhookId) => {
  const verdicts: boolean[] = []
  for (let i = 0; i < count; i++) {
    verdicts.push(await recordDeliveryFailure(id))
  }
  return verdicts
}

/** The pause is over: its marker expired. */
const endPause = () => client.del(tripped)

/** Every test starts from no keys and sets up its own state. */
const redisTest = (name: string, run: () => Promise<void>) =>
  test(name, async (ctx) => {
    if (!isUp) {
      ctx.skip()
    }
    await run()
  })

beforeEach(async () => {
  if (isUp) {
    await client.del(...keys)
  }
})

describe("breaker TRIP_SCRIPT on a real Redis", () => {
  redisTest(
    "pauses once, on the failure that reaches the threshold; stragglers do not pause again",
    async () => {
      expect(await failTimes(4)).toEqual([false, false, true, false])
    },
  )

  redisTest(
    "a pause leaves the counter one short of the threshold for the pause plus the usual TTL, and a trip marker of one delivery lease",
    async () => {
      await failTimes(3)

      expect(await client.get(failures)).toBe("2")
      const counterTtl = await client.ttl(failures)
      expect(counterTtl).toBeGreaterThan(600 + 3600 - 30)
      expect(counterTtl).toBeLessThanOrEqual(600 + 3600)
      // 5s timeout + 10s margin, not the 600s pause.
      const markerTtl = await client.ttl(tripped)
      expect(markerTtl).toBeGreaterThan(0)
      expect(markerTtl).toBeLessThanOrEqual(15)
    },
  )

  redisTest(
    "concurrent failures at the threshold trip exactly once",
    async () => {
      await client.set(failures, "2")

      const verdicts = await Promise.all(
        Array.from({ length: 3 }, () => recordDeliveryFailure(webhookId)),
      )

      expect(verdicts.filter(Boolean)).toHaveLength(1)
    },
  )

  redisTest(
    "the first failure after the marker expired trips again, once per pause",
    async () => {
      const verdicts = [...(await failTimes(4))]
      await endPause()
      verdicts.push(...(await failTimes(2)))
      await endPause()
      verdicts.push(...(await failTimes(2)))

      expect(verdicts).toEqual([
        false,
        false,
        true,
        false,
        true,
        false,
        true,
        false,
      ])
    },
  )

  redisTest(
    "a counter already past the threshold (a failed reseed) still trips, and is reseeded",
    async () => {
      await client.set(failures, "9")

      expect(await failTimes(1)).toEqual([true])
      expect(await client.get(failures)).toBe("2")
    },
  )

  redisTest(
    "a failure that pauses again clears the probe, so a late success drains nothing",
    async () => {
      await failTimes(3)
      await endPause()
      await beginProbe(webhookId, CURSOR)

      await failTimes(1)

      expect(await recordDeliverySuccess(webhookId)).toBeUndefined()
    },
  )

  redisTest("each webhook counts on its own", async () => {
    const other = `${webhookId}-other`
    await failTimes(2)

    expect(await failTimes(1, other)).toEqual([false])
    await client.del(...Object.values(webhookBreakerKeys(other)))
  })

  redisTest(
    "a success clears the counter and the marker, so the threshold starts over",
    async () => {
      await failTimes(3)

      expect(await recordDeliverySuccess(webhookId)).toBeUndefined()

      expect(await client.exists(failures, tripped)).toBe(0)
      expect(await failTimes(3)).toEqual([false, false, true])
    },
  )

  redisTest(
    "the first success after a probe returns where the drain continues, and only once; beginProbe leaves the counter alone",
    async () => {
      await failTimes(3)
      await beginProbe(webhookId, CURSOR)
      expect(await client.get(failures)).toBe("2")

      expect(await recordDeliverySuccess(webhookId)).toEqual(CURSOR)
      expect(await recordDeliverySuccess(webhookId)).toBeUndefined()
    },
  )

  redisTest(
    "deleting the shared breaker keys (a manual resume) lets failures pause again at the threshold",
    async () => {
      await failTimes(3)
      expect(await client.exists(tripped)).toBe(1)

      await client.del(failures, probe, tripped)

      expect(await failTimes(3)).toEqual([false, false, true])
    },
  )

  redisTest(
    "clearBreakerTrip drops the marker, so a failure with no pause recorded trips",
    async () => {
      await failTimes(3)
      expect(await failTimes(1)).toEqual([false])

      await clearBreakerTrip(webhookId)

      expect(await failTimes(1)).toEqual([true])
    },
  )
})
