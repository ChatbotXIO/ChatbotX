import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

// getRedisConnection reads keys() at module scope, so env must be stubbed
// before the module is imported and the module registry reset between cases.
const DEAD_REDIS_URL = "redis://127.0.0.1:6399"
const DEAD_QUEUE_URL = "redis://127.0.0.1:6398"
const DEAD_BULK_URL = "redis://127.0.0.1:6397"

describe("getRedisConnection queue-group routing", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv("SKIP_ENV_CHECK", "true")
    vi.stubEnv("NEXT_PHASE", "phase-production-build")
    vi.stubEnv("VITEST", "true")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test("hot uses REDIS_QUEUE_URL and ignores REDIS_QUEUE_BULK_URL", async () => {
    vi.stubEnv("REDIS_URL", DEAD_REDIS_URL)
    vi.stubEnv("REDIS_QUEUE_URL", DEAD_QUEUE_URL)
    vi.stubEnv("REDIS_QUEUE_BULK_URL", DEAD_BULK_URL)

    const { getRedisConnection } = await import("../src/lib/connection")
    const hot = getRedisConnection("hot")

    expect(hot.options.host).toBe("127.0.0.1")
    expect(hot.options.port).toBe(6398)

    hot.disconnect()
  })

  test("bulk uses REDIS_QUEUE_BULK_URL when set", async () => {
    vi.stubEnv("REDIS_URL", DEAD_REDIS_URL)
    vi.stubEnv("REDIS_QUEUE_URL", DEAD_QUEUE_URL)
    vi.stubEnv("REDIS_QUEUE_BULK_URL", DEAD_BULK_URL)

    const { getRedisConnection } = await import("../src/lib/connection")
    const bulk = getRedisConnection("bulk")

    expect(bulk.options.host).toBe("127.0.0.1")
    expect(bulk.options.port).toBe(6397)

    bulk.disconnect()
  })

  test("bulk falls back to the hot chain when REDIS_QUEUE_BULK_URL is unset", async () => {
    vi.stubEnv("REDIS_URL", DEAD_REDIS_URL)
    vi.stubEnv("REDIS_QUEUE_URL", DEAD_QUEUE_URL)
    // An empty string is a valid connection string to ioredis (it falls back
    // to its own default host/port), not the unset case this test needs.
    vi.stubEnv("REDIS_QUEUE_BULK_URL", undefined)

    const { getRedisConnection } = await import("../src/lib/connection")
    const bulk = getRedisConnection("bulk")

    expect(bulk.options.port).toBe(6398)

    bulk.disconnect()
  })

  test("hot and bulk both fall back to REDIS_URL when queue URLs are unset", async () => {
    vi.stubEnv("REDIS_URL", DEAD_REDIS_URL)
    vi.stubEnv("REDIS_QUEUE_URL", undefined)
    vi.stubEnv("REDIS_QUEUE_BULK_URL", undefined)

    const { getRedisConnection } = await import("../src/lib/connection")
    const hot = getRedisConnection("hot")
    const bulk = getRedisConnection("bulk")

    expect(hot.options.port).toBe(6399)
    expect(bulk.options.port).toBe(6399)

    hot.disconnect()
    bulk.disconnect()
  })

  test("hot and bulk are cached as distinct connection instances", async () => {
    vi.stubEnv("REDIS_URL", DEAD_REDIS_URL)
    vi.stubEnv("REDIS_QUEUE_URL", DEAD_QUEUE_URL)
    vi.stubEnv("REDIS_QUEUE_BULK_URL", DEAD_BULK_URL)

    const { getRedisConnection } = await import("../src/lib/connection")
    const hotFirst = getRedisConnection("hot")
    const hotSecond = getRedisConnection("hot")
    const bulk = getRedisConnection("bulk")

    expect(hotSecond).toBe(hotFirst)
    expect(bulk).not.toBe(hotFirst)

    hotFirst.disconnect()
    bulk.disconnect()
  })

  test("requires an explicit queue group", async () => {
    vi.stubEnv("REDIS_URL", DEAD_REDIS_URL)
    vi.stubEnv("REDIS_QUEUE_URL", DEAD_QUEUE_URL)
    vi.stubEnv("REDIS_QUEUE_BULK_URL", DEAD_BULK_URL)

    const { getRedisConnection } = await import("../src/lib/connection")

    expect(getRedisConnection).toHaveLength(1)
  })

  test("returns the singleton assigned to each queue's group", async () => {
    vi.stubEnv("REDIS_URL", DEAD_REDIS_URL)
    vi.stubEnv("REDIS_QUEUE_URL", DEAD_QUEUE_URL)
    vi.stubEnv("REDIS_QUEUE_BULK_URL", DEAD_BULK_URL)

    const { getQueueConnection, getRedisConnection } = await import(
      "../src/lib/connection"
    )
    const { queueNames } = await import("../src/lib/types")
    const hot = getRedisConnection("hot")
    const bulk = getRedisConnection("bulk")

    expect(getQueueConnection(queueNames.enum.chat)).toBe(hot)
    expect(getQueueConnection(queueNames.enum.quota)).toBe(bulk)

    hot.disconnect()
    bulk.disconnect()
  })

  test("assigns every queue to its documented Redis group", async () => {
    const { queueGroupByName } = await import("../src/lib/connection")

    expect(queueGroupByName).toEqual({
      integration: "hot",
      chat: "hot",
      aiAgent: "bulk",
      heavy: "bulk",
      schedule: "bulk",
      trigger: "bulk",
      webhook: "bulk",
      default: "bulk",
      sequenceScheduler: "hot",
      broadcast: "hot",
      quota: "bulk",
      notification: "hot",
      callTranscription: "hot",
      whatsappVoipSignaling: "hot",
      low: "hot",
      profileSnapshot: "bulk",
      leaderboard: "bulk",
      marketingMessage: "bulk",
      template: "bulk",
      contactInfoCapture: "bulk",
      adsAttribution: "bulk",
      adsSync: "bulk",
      adsLeadIntake: "hot",
      adsCreate: "bulk",
      postPublish: "bulk",
      channelPostExport: "bulk",
      temporaryFileDelivery: "bulk",
      postStudio: "bulk",
      mediaNormalize: "bulk",
      webhookDelivery: "bulk",
    })
  })
})
