// @vitest-environment node

import { randomUUID as createId } from "node:crypto"
import Redis from "ioredis"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { invalidateCacheByTags, withCache } from "../../src/cache-utils"
import { distributedStoreFactory } from "../../src/distributed-store"
import { realRedisUrl } from "./redis-url"

// `withCache` writes to the cache Redis, which may be its own server.
const redisUrl =
  realRedisUrl() && (process.env.REDIS_CACHE_URL ?? realRedisUrl())

const DAY = 24 * 60 * 60

/**
 * A tag set is shared by cache entries with different TTLs (a workspace row
 * for a day, an API token lookup for five minutes). Its expiry must never
 * shrink, or the long-lived entry drops out of the set and invalidating the
 * tag no longer deletes it.
 */
describe.skipIf(!redisUrl)("cache tag set expiry against Redis", () => {
  let client: Redis
  const prefix = `test:cache-tag-ttl:${createId()}`

  beforeAll(() => {
    if (!redisUrl) {
      throw new Error("REDIS_URL is required for Redis integration tests")
    }
    client = new Redis(redisUrl)
  })

  afterAll(async () => {
    const keys = (
      await Promise.all(
        [prefix, `sj:${prefix}`, `tags:${prefix}`].map((p) =>
          client.keys(`${p}:*`),
        ),
      )
    ).flat()
    if (keys.length > 0) {
      await client.del(...keys)
    }
    await client.quit()
  })

  const store = () => distributedStoreFactory(() => Promise.resolve(client))

  test("a new tag set gets the entry's TTL", async () => {
    const tag = `${prefix}:new`

    await store().addToTagSet(tag, "sj:a", 300)

    expect(await client.smembers(tag)).toEqual(["sj:a"])
    const ttl = await client.ttl(tag)
    expect(ttl).toBeGreaterThan(290)
    expect(ttl).toBeLessThanOrEqual(300)
  })

  test("a shorter-lived entry keeps the longer expiry of the set", async () => {
    const tag = `${prefix}:shrink`

    await store().addToTagSet(tag, "sj:workspace", DAY)
    await store().addToTagSet(tag, "sj:api-token", 300)

    expect(await client.ttl(tag)).toBeGreaterThan(DAY - 10)
    expect((await client.smembers(tag)).sort()).toEqual([
      "sj:api-token",
      "sj:workspace",
    ])
  })

  test("a longer-lived entry extends the set", async () => {
    const tag = `${prefix}:extend`

    await store().addToTagSet(tag, "sj:api-token", 300)
    await store().addToTagSet(tag, "sj:workspace", DAY)

    expect(await client.ttl(tag)).toBeGreaterThan(DAY - 10)
  })

  test("invalidating a workspace tag still drops the day-long row after a short API token entry expired", async () => {
    const tag = `${prefix}:workspaces:1`
    const rowKey = `${prefix}:workspace-row`
    await withCache(rowKey, () => Promise.resolve({ isActive: false }), {
      tags: [tag],
    })
    await withCache(
      `${prefix}:api-token`,
      () => Promise.resolve({ workspace: { isActive: false } }),
      { ttl: 1, tags: [tag] },
    )
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(await client.exists(`sj:${rowKey}`)).toBe(1)

    await invalidateCacheByTags([tag])

    expect(await client.exists(`sj:${rowKey}`)).toBe(0)
  })
})
