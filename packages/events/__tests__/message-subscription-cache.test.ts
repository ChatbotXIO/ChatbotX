import { beforeEach, describe, expect, test, vi } from "vitest"

const redis = vi.hoisted(() => {
  const pipeline = {
    incr: vi.fn(),
    pexpire: vi.fn(),
    del: vi.fn(),
    publish: vi.fn(),
    exec: vi.fn(),
  }
  const subscriber = {
    handlers: {} as Record<string, (...args: string[]) => void>,
    on: vi.fn((event: string, handler: (...args: string[]) => void) => {
      subscriber.handlers[event] = handler
    }),
    subscribe: vi.fn(),
  }
  return {
    subscriber,
    duplicate: vi.fn(() => subscriber),
    get: vi.fn(),
    defineCommand: vi.fn(),
    setMessageSubscriptionsIfGeneration: vi.fn(),
    multi: vi.fn(() => pipeline),
    pipeline,
  }
})

vi.mock("@chatbotx.io/worker-config", () => ({
  getRedisConnection: () => redis,
}))

const { MessageSubscriptionCache } = await import(
  "../src/webhook/message-subscription-cache"
)

const subscriptions = {
  received: [
    {
      webhookId: "w1",
      inboxScope: "all" as const,
      inboxIds: new Set<string>(),
    },
  ],
  sent: [
    {
      webhookId: "w2",
      inboxScope: "selected" as const,
      inboxIds: new Set(["i1", "i2"]),
    },
  ],
}

describe("MessageSubscriptionCache", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    redis.get.mockResolvedValue(null)
    redis.setMessageSubscriptionsIfGeneration.mockResolvedValue(1)
    redis.multi.mockReturnValue(redis.pipeline)
    redis.pipeline.incr.mockReturnValue(redis.pipeline)
    redis.pipeline.pexpire.mockReturnValue(redis.pipeline)
    redis.pipeline.del.mockReturnValue(redis.pipeline)
    redis.pipeline.publish.mockReturnValue(redis.pipeline)
    redis.subscriber.handlers = {}
    redis.subscriber.subscribe.mockResolvedValue(1)
    redis.pipeline.exec.mockResolvedValue([])
  })

  test("loads once, then serves from process memory", async () => {
    const load = vi.fn().mockResolvedValue(subscriptions)
    const cache = new MessageSubscriptionCache(load)

    await cache.get("ws-1")
    const second = await cache.get("ws-1")

    expect(second).toEqual(subscriptions)
    expect(load).toHaveBeenCalledTimes(1)
    // the data key and the generation, once
    expect(redis.get).toHaveBeenCalledTimes(2)
  })

  test("writes the loaded set to Redis with the TTL", async () => {
    const cache = new MessageSubscriptionCache(
      vi.fn().mockResolvedValue(subscriptions),
    )
    await cache.get("ws-1")

    const [key, generationKey, generation, payload, ttl] =
      redis.setMessageSubscriptionsIfGeneration.mock.calls[0]
    expect(key).toContain("ws-1")
    expect(generationKey).toContain("ws-1")
    expect(generation).toBe("0")
    expect(ttl).toBe("60000")
    expect(JSON.parse(payload).sent[0].inboxIds).toEqual(["i1", "i2"])
  })

  test("an empty set is cached too, so a workspace without webhooks costs no query", async () => {
    const load = vi.fn().mockResolvedValue({})
    const cache = new MessageSubscriptionCache(load)

    await cache.get("ws-1")
    await cache.get("ws-1")

    expect(load).toHaveBeenCalledTimes(1)
  })

  test("a Redis hit skips the database and rebuilds the inbox sets", async () => {
    redis.get.mockResolvedValue(
      JSON.stringify({
        sent: [{ webhookId: "w2", inboxScope: "selected", inboxIds: ["i1"] }],
      }),
    )
    const load = vi.fn()
    const result = await new MessageSubscriptionCache(load).get("ws-1")

    expect(load).not.toHaveBeenCalled()
    expect(result.sent?.[0].inboxIds.has("i1")).toBe(true)
  })

  test("Redis down on read falls back to the database, never to no subscribers", async () => {
    redis.get.mockRejectedValue(new Error("connection refused"))
    const load = vi.fn().mockResolvedValue(subscriptions)

    const result = await new MessageSubscriptionCache(load).get("ws-1")

    expect(result).toEqual(subscriptions)
    expect(load).toHaveBeenCalledTimes(1)
  })

  test("a corrupt Redis payload falls back to the database", async () => {
    redis.get.mockResolvedValue("{not json")
    const load = vi.fn().mockResolvedValue(subscriptions)

    expect(await new MessageSubscriptionCache(load).get("ws-1")).toEqual(
      subscriptions,
    )
  })

  test("Redis down on write still returns and caches the loaded set", async () => {
    redis.setMessageSubscriptionsIfGeneration.mockRejectedValue(
      new Error("down"),
    )
    const load = vi.fn().mockResolvedValue(subscriptions)
    const cache = new MessageSubscriptionCache(load)

    expect(await cache.get("ws-1")).toEqual(subscriptions)
    await cache.get("ws-1")
    expect(load).toHaveBeenCalledTimes(1)
  })

  test("a failing database load rejects instead of caching an empty set", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue(subscriptions)
    const cache = new MessageSubscriptionCache(load)

    await expect(cache.get("ws-1")).rejects.toThrow("db down")
    expect(await cache.get("ws-1")).toEqual(subscriptions)
  })

  test("concurrent misses share one load", async () => {
    let resolve: (value: typeof subscriptions) => void = () => undefined
    const load = vi.fn(
      () =>
        new Promise<typeof subscriptions>((done) => {
          resolve = done
        }),
    )
    const cache = new MessageSubscriptionCache(load)

    const first = cache.get("ws-1")
    const second = cache.get("ws-1")
    await vi.waitFor(() => expect(load).toHaveBeenCalled())
    resolve(subscriptions)

    expect(await first).toEqual(await second)
    expect(load).toHaveBeenCalledTimes(1)
  })

  test("invalidate clears memory and Redis, so the next read reloads", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(subscriptions)
    const cache = new MessageSubscriptionCache(load)

    await cache.get("ws-1")
    await cache.invalidate("ws-1")
    const result = await cache.get("ws-1")

    expect(redis.pipeline.incr).toHaveBeenCalledWith(
      expect.stringContaining("ws-1"),
    )
    expect(redis.pipeline.pexpire).toHaveBeenCalledTimes(1)
    expect(redis.pipeline.del).toHaveBeenCalledWith(
      expect.stringContaining("ws-1"),
    )
    expect(result).toEqual(subscriptions)
    expect(load).toHaveBeenCalledTimes(2)
  })

  test("a load that was invalidated while running is not stored", async () => {
    let resolveStale: (value: Record<string, never>) => void = () => undefined
    const load = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Record<string, never>>((done) => {
            resolveStale = done
          }),
      )
      .mockResolvedValueOnce(subscriptions)
    const cache = new MessageSubscriptionCache(load)

    const stale = cache.get("ws-1")
    await vi.waitFor(() => expect(load).toHaveBeenCalled())
    await cache.invalidate("ws-1")
    resolveStale({})
    await stale

    expect(redis.setMessageSubscriptionsIfGeneration).not.toHaveBeenCalled()
    expect(await cache.get("ws-1")).toEqual(subscriptions)
  })

  test("the write carries the generation read before the load, so another process's invalidation wins", async () => {
    redis.get.mockImplementation((key: string) =>
      Promise.resolve(key.includes(":gen:") ? "7" : null),
    )
    const cache = new MessageSubscriptionCache(
      vi.fn().mockResolvedValue(subscriptions),
    )

    await cache.get("ws-1")

    expect(redis.setMessageSubscriptionsIfGeneration.mock.calls[0][2]).toBe("7")
  })

  test("a failed generation read skips the Redis write but still returns and caches the set", async () => {
    redis.get.mockImplementation((key: string) =>
      key.includes(":gen:")
        ? Promise.reject(new Error("down"))
        : Promise.resolve(null),
    )
    const load = vi.fn().mockResolvedValue(subscriptions)
    const cache = new MessageSubscriptionCache(load)

    expect(await cache.get("ws-1")).toEqual(subscriptions)
    await cache.get("ws-1")

    expect(redis.setMessageSubscriptionsIfGeneration).not.toHaveBeenCalled()
    expect(load).toHaveBeenCalledTimes(1)
  })

  test("invalidate survives Redis being down", async () => {
    redis.pipeline.exec.mockRejectedValue(new Error("down"))
    const cache = new MessageSubscriptionCache(
      vi.fn().mockResolvedValue(subscriptions),
    )
    await cache.get("ws-1")

    await expect(cache.invalidate("ws-1")).resolves.toBeUndefined()
  })

  test("workspaces are isolated", async () => {
    const load = vi.fn(async (workspaceId: string) =>
      workspaceId === "ws-1" ? subscriptions : {},
    )
    const cache = new MessageSubscriptionCache(load)

    expect(await cache.get("ws-2")).toEqual({})
    expect(await cache.get("ws-1")).toEqual(subscriptions)
  })

  test("invalidate publishes the workspace on the invalidation channel", async () => {
    const cache = new MessageSubscriptionCache(vi.fn().mockResolvedValue({}))

    await cache.invalidate("ws-1")

    expect(redis.pipeline.publish).toHaveBeenCalledWith(
      expect.stringContaining("invalidate"),
      "ws-1",
    )
  })

  test("an invalidation published by another process evicts the local copy", async () => {
    const load = vi.fn().mockResolvedValue(subscriptions)
    const cache = new MessageSubscriptionCache(load)
    await cache.get("ws-1")
    await cache.get("ws-2")
    expect(redis.subscriber.subscribe).toHaveBeenCalledTimes(1)

    redis.subscriber.handlers.message("channel", "ws-1")
    await cache.get("ws-1")
    await cache.get("ws-2")

    expect(load.mock.calls.map(([id]) => id)).toEqual(["ws-1", "ws-2", "ws-1"])
  })

  test("an invalidation from another process drops a load still running", async () => {
    let finish: (value: typeof subscriptions) => void = () => undefined
    const load = vi
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValue({})
    const cache = new MessageSubscriptionCache(load)

    const first = cache.get("ws-1")
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    redis.subscriber.handlers.message("channel", "ws-1")
    finish(subscriptions)
    await first
    await cache.get("ws-1")

    expect(load).toHaveBeenCalledTimes(2)
    expect(redis.setMessageSubscriptionsIfGeneration).toHaveBeenCalledTimes(1)
  })

  test("a reconnected subscriber clears the local copies it may have missed", async () => {
    const load = vi.fn().mockResolvedValue(subscriptions)
    const cache = new MessageSubscriptionCache(load)
    await cache.get("ws-1")

    redis.subscriber.handlers.ready()
    await cache.get("ws-1")

    expect(load).toHaveBeenCalledTimes(2)
  })

  test("a subscriber failure never breaks get", async () => {
    redis.subscriber.subscribe.mockRejectedValue(new Error("no pubsub"))
    const cache = new MessageSubscriptionCache(
      vi.fn().mockResolvedValue(subscriptions),
    )

    expect(await cache.get("ws-1")).toEqual(subscriptions)
    expect(() =>
      redis.subscriber.handlers.error(new Error("connection lost")),
    ).not.toThrow()

    redis.duplicate.mockImplementationOnce(() => {
      throw new Error("no connection")
    })
    const other = new MessageSubscriptionCache(
      vi.fn().mockResolvedValue(subscriptions),
    )
    expect(await other.get("ws-1")).toEqual(subscriptions)
  })
})
