import type Redis from "ioredis"
import { liveCounterScriptsFactory } from "./live-counter-scripts"

// Server-side Redis (Lua) script: atomically increments a counter only when
// the key already exists. Registered once per client via `defineCommand`.
const INCR_IF_EXISTS_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then return false end
local next = redis.call('INCRBY', KEYS[1], ARGV[1])
if tonumber(ARGV[2]) > 0 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
return next
`

type IncrIfExistsClient = Redis & {
  incrIfExists: (
    key: string,
    delta: string,
    ttlSeconds: string,
  ) => Promise<number | false>
}

const clientsWithIncrIfExists = new WeakSet<Redis>()

function withIncrIfExists(client: Redis): IncrIfExistsClient {
  if (!clientsWithIncrIfExists.has(client)) {
    client.defineCommand("incrIfExists", {
      numberOfKeys: 1,
      lua: INCR_IF_EXISTS_LUA,
    })
    clientsWithIncrIfExists.add(client)
  }
  return client as IncrIfExistsClient
}

// Fixed-window rate-limit counter in one round-trip: increments unconditionally,
// then sets the TTL only on the request that created the key (the result equals
// the increment) —
// a plain `EXPIRE` on every call would let a steady stream of requests keep
// extending the window's TTL indefinitely, which is exactly the bug the
// separate SETNX-then-INCR two-call pattern was written to avoid.
const INCR_WITH_WINDOW_LUA = `
local next = redis.call('INCRBY', KEYS[1], ARGV[2])
if next == tonumber(ARGV[2]) then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return next
`

type IncrWithWindowClient = Redis & {
  incrWithWindow: (
    key: string,
    ttlSeconds: string,
    by: string,
  ) => Promise<number>
}

const clientsWithIncrWithWindow = new WeakSet<Redis>()

function withIncrWithWindow(client: Redis): IncrWithWindowClient {
  if (!clientsWithIncrWithWindow.has(client)) {
    client.defineCommand("incrWithWindow", {
      numberOfKeys: 1,
      lua: INCR_WITH_WINDOW_LUA,
    })
    clientsWithIncrWithWindow.add(client)
  }
  return client as IncrWithWindowClient
}

// Reserves the next `span` milliseconds of a shared timeline in one atomic
// step: the window starts at the later of `now` and where the last reservation
// ended, and the key then points at this window's end. Callers that each
// reserve a window this way never overlap, however many run at once. The key
// expires a minute after the last reserved window ends.
const RESERVE_TIME_WINDOW_LUA = `
local now = tonumber(ARGV[1])
local span = tonumber(ARGV[2])
local reservedUntil = tonumber(redis.call('GET', KEYS[1]) or '0')
local start = math.max(now, reservedUntil)
local finish = start + span
redis.call('SET', KEYS[1], tostring(finish), 'PX', finish - now + 60000)
return tostring(start)
`

type ReserveTimeWindowClient = Redis & {
  reserveTimeWindow: (key: string, now: string, span: string) => Promise<string>
}

const clientsWithReserveTimeWindow = new WeakSet<Redis>()

function withReserveTimeWindow(client: Redis): ReserveTimeWindowClient {
  if (!clientsWithReserveTimeWindow.has(client)) {
    client.defineCommand("reserveTimeWindow", {
      numberOfKeys: 1,
      lua: RESERVE_TIME_WINDOW_LUA,
    })
    clientsWithReserveTimeWindow.add(client)
  }
  return client as ReserveTimeWindowClient
}

// Compare-and-EXPIRE / compare-and-DEL on an owner-tagged marker (`claimKey`).
const RENEW_IF_OWNER_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return 0
`

// Compare-and-SET: a new owner and TTL only while the old owner still holds it.
const REPLACE_IF_OWNER_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0
`

const RELEASE_IF_OWNER_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

// GET then DEL as one step (GETDEL needs Redis 6.2; this runs anywhere).
const TAKE_LUA = `
local value = redis.call('GET', KEYS[1])
if value then redis.call('DEL', KEYS[1]) end
return value
`

export const distributedStoreFactory = (
  getRedisClient: () => Promise<Redis>,
) => ({
  ...liveCounterScriptsFactory(getRedisClient),

  async put(key: string, value: unknown, ttlInSeconds?: number): Promise<void> {
    const serializedValue = JSON.stringify(value)
    const redisClient = await getRedisClient()
    if (ttlInSeconds) {
      await redisClient.setex(key, ttlInSeconds, serializedValue)
    } else {
      await redisClient.set(key, serializedValue)
    }
  },

  async get<T>(key: string): Promise<T | null> {
    const redisClient = await getRedisClient()
    const value = await redisClient.get(key)
    if (!value) {
      return null
    }

    try {
      return JSON.parse(value) as T
    } catch {
      return null
    }
  },

  /**
   * Reads a value and deletes it in one atomic step, so of two callers at
   * once only one gets it — a single-use token (an OAuth `state`).
   */
  async take<T>(key: string): Promise<T | null> {
    const redisClient = await getRedisClient()
    const value = (await redisClient.eval(TAKE_LUA, 1, key)) as string | null
    if (!value) {
      return null
    }
    try {
      return JSON.parse(value) as T
    } catch {
      return null
    }
  },

  async exists(key: string): Promise<boolean> {
    const redisClient = await getRedisClient()
    return (await redisClient.exists(key)) > 0
  },

  async getAll<T>(keys: string[]): Promise<Record<string, T | null>> {
    const redisClient = await getRedisClient()
    const values = await redisClient.mget(keys)
    return values.reduce<Record<string, T | null>>((result, value, index) => {
      if (value) {
        result[keys[index]] = JSON.parse(value)
      }
      return result
    }, {})
  },

  async delete(keys: string | string[]): Promise<void> {
    const keysArray = Array.isArray(keys) ? keys : [keys]
    if (keysArray.length === 0) {
      return
    }
    const redisClient = await getRedisClient()
    await redisClient.del(...keysArray)
  },

  async putMany(
    entries: Array<{ key: string; value: unknown; ttlInSeconds?: number }>,
  ): Promise<void> {
    if (entries.length === 0) {
      return
    }

    const redisClient = await getRedisClient()
    const pipeline = redisClient.pipeline()

    for (const { key, value, ttlInSeconds } of entries) {
      const serializedValue = JSON.stringify(value)
      if (ttlInSeconds) {
        pipeline.setex(key, ttlInSeconds, serializedValue)
      } else {
        pipeline.set(key, serializedValue)
      }
    }

    await pipeline.exec()
  },

  async putBoolean(key: string, value: boolean): Promise<void> {
    const redisClient = await getRedisClient()
    await redisClient.set(key, value ? "1" : "0")
  },

  async getBoolean(key: string): Promise<boolean | null> {
    const redisClient = await getRedisClient()
    const value = await redisClient.get(key)

    return value === null ? null : Boolean(value)
  },

  async putBooleanBatch(
    keyValuePairs: Array<{ key: string; value: boolean }>,
  ): Promise<void> {
    if (keyValuePairs.length === 0) {
      return
    }

    const redisClient = await getRedisClient()
    const multi = redisClient.multi()

    for (const { key, value } of keyValuePairs) {
      multi.set(key, value ? "1" : "0")
    }

    await multi.exec()
  },

  async hgetJson<T extends Record<string, unknown>>(
    key: string,
  ): Promise<T | null> {
    const redisClient = await getRedisClient()
    const hashData = await redisClient.hgetall(key)
    if (!hashData || Object.keys(hashData).length === 0) {
      return null
    }
    const result: Record<string, unknown> = {}
    for (const [field, value] of Object.entries(hashData)) {
      const hasValue =
        value !== null && value !== undefined && value.trim().length > 0
      if (!hasValue) {
        continue
      }
      try {
        result[field] = JSON.parse(value)
      } catch {
        result[field] = value
      }
    }
    return result as T
  },

  /**
   * Partial hash update. A field with value `undefined` (or simply omitted
   * from `value`) is left untouched — that's the "don't touch this field"
   * signal a `Partial<T>` update relies on. A field explicitly set to `null`
   * IS written (serialized as the JSON string `"null"`, which `hgetJson`
   * parses back to `null`) — that's how a caller clears a nullable field
   * back to its schema default; skipping it here would make every `null`
   * write to an already-populated field a silent no-op.
   */
  async merge<T extends Record<string, unknown>>(
    key: string,
    value: T,
    ttlInSeconds?: number,
  ): Promise<void> {
    const redisClient = await getRedisClient()
    const serializedFields: Record<string, string> = {}

    for (const [field, fieldValue] of Object.entries(value)) {
      if (fieldValue === undefined) {
        continue
      }
      serializedFields[field] = JSON.stringify(fieldValue)
    }

    await redisClient.hset(key, serializedFields)

    if (ttlInSeconds) {
      await redisClient.expire(key, ttlInSeconds)
    }
  },

  async deleteKeyIfFieldValueMatches(
    key: string,
    field: string,
    expectedValue: unknown,
  ): Promise<void> {
    const redisClient = await getRedisClient()
    const lua = `
            local currentValue = redis.call('HGET', KEYS[1], ARGV[1])
            if currentValue and currentValue == ARGV[2] then
                redis.call('DEL', KEYS[1])
            end
        `
    const serializedValue = JSON.stringify(expectedValue)
    await redisClient.eval(lua, 1, key, field, serializedValue)
  },

  async zadd(key: string, score: number, member: string): Promise<void> {
    const redisClient = await getRedisClient()
    await redisClient.zadd(key, score, member)
  },

  async zrem(key: string, member: string): Promise<void> {
    const redisClient = await getRedisClient()
    await redisClient.zrem(key, member)
  },

  async zrangebyscore(
    key: string,
    min: number,
    max: number,
  ): Promise<string[]> {
    const redisClient = await getRedisClient()
    return await redisClient.zrangebyscore(key, min, max)
  },

  async rpush(key: string, value: unknown) {
    const redisClient = await getRedisClient()
    return await redisClient.rpush(key, JSON.stringify(value))
  },

  async expire(key: string, ttlSeconds: number) {
    const redisClient = await getRedisClient()
    return await redisClient.expire(key, ttlSeconds)
  },

  async lrange(key: string, start: number | string, stop: number | string) {
    const redisClient = await getRedisClient()
    const items = await redisClient.lrange(key, start, stop)

    return items.map((item) => JSON.parse(item))
  },

  /**
   * Removes one occurrence of each value (as `rpush` stored it), leaving every
   * other entry, including ones pushed meanwhile, in place.
   */
  async lremEach(key: string, values: readonly unknown[]): Promise<void> {
    if (values.length === 0) {
      return
    }
    const redisClient = await getRedisClient()
    const pipeline = redisClient.pipeline()
    for (const value of values) {
      pipeline.lrem(key, 1, JSON.stringify(value))
    }
    // A pipeline reports a failed command in its result, it does not throw.
    const failed = (await pipeline.exec())?.find(([error]) => error)
    if (failed?.[0]) {
      throw failed[0]
    }
  },

  /**
   * Adds `member` to a tag set and keeps the set alive at least `ttlSeconds`.
   * `NX` gives a new set its expiry and `GT` only ever extends it, so a
   * short-lived entry never shortens a set that still lists longer-lived
   * entries: invalidating the tag must find them all.
   */
  async addToTagSet(
    key: string,
    member: string,
    ttlSeconds: number,
  ): Promise<void> {
    const redisClient = await getRedisClient()
    const results = await redisClient
      .multi()
      .sadd(key, member)
      .expire(key, ttlSeconds, "NX")
      .expire(key, ttlSeconds, "GT")
      .exec()
    // A transaction reports a failed command in its result, it does not throw.
    const failed = results?.find(([error]) => error)
    if (failed?.[0]) {
      throw failed[0]
    }
  },

  async smembers(key: string): Promise<string[]> {
    const redisClient = await getRedisClient()
    return await redisClient.smembers(key)
  },

  /**
   * Atomically increments an existing counter. If the key does not exist this
   * is a no-op and returns null — the counter is intentionally NOT created
   * from zero, so a stale/expired cache is repopulated from the source of
   * truth (via `getNumber` + `setNumberIfNotExists`) instead of drifting to a
   * delta-only value.
   */
  async incrementCounter(
    key: string,
    delta: number,
    ttlInSeconds?: number,
  ): Promise<number | null> {
    if (delta === 0) {
      return null
    }
    const redisClient = withIncrIfExists(await getRedisClient())
    const ttl = ttlInSeconds && ttlInSeconds > 0 ? ttlInSeconds : 0
    const result = await redisClient.incrIfExists(
      key,
      String(delta),
      String(ttl),
    )
    return typeof result === "number" ? result : null
  },

  async getNumber(key: string): Promise<number | null> {
    const redisClient = await getRedisClient()
    const value = await redisClient.get(key)
    if (value === null) {
      return null
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  },

  async setNumberIfNotExists(
    key: string,
    value: number,
    ttlInSeconds: number,
  ): Promise<boolean> {
    const redisClient = await getRedisClient()
    const result = await redisClient.set(
      key,
      String(value),
      "EX",
      ttlInSeconds,
      "NX",
    )
    return result === "OK"
  },

  /**
   * Plain `SET key val EX ttl` — unlike {@link setNumberIfNotExists} this
   * always writes, overwriting any existing value. Used for fast-path markers
   * where existence (not the stored value) is the signal, so the exact value
   * doesn't matter as long as one is present.
   */
  async setNumber(
    key: string,
    value: number,
    ttlInSeconds: number,
  ): Promise<void> {
    const redisClient = await getRedisClient()
    await redisClient.set(key, String(value), "EX", ttlInSeconds)
  },

  /**
   * Fixed-window rate-limit increment in a single round-trip — replaces the
   * `setNumberIfNotExists` + `incrementCounter` two-call pattern
   * (`api-rate-limit.ts`'s original `incrementWindowCounter`), which cost 2
   * Redis round-trips on the very first request of a window (a failed SETNX
   * then an INCR) and 1 on every request after. See `INCR_WITH_WINDOW_LUA`
   * above for why this can't just be `INCR` + unconditional `EXPIRE`.
   * `by` is a positive integer: several units charged in the same round-trip.
   */
  async incrWithWindow(
    key: string,
    ttlSeconds: number,
    by = 1,
  ): Promise<number> {
    const redisClient = withIncrWithWindow(await getRedisClient())
    return await redisClient.incrWithWindow(key, String(ttlSeconds), String(by))
  },

  /**
   * Reserves `spanMs` milliseconds on the timeline named by `key` and returns
   * when the reserved window starts (epoch ms) — now, or when the previous
   * reservation on that key ends, whichever is later. See
   * `RESERVE_TIME_WINDOW_LUA`. Used to pace bulk work that shares an external
   * rate limit across callers that do not know about each other.
   */
  async reserveTimeWindow(key: string, spanMs: number): Promise<number> {
    const redisClient = withReserveTimeWindow(await getRedisClient())
    const start = await redisClient.reserveTimeWindow(
      key,
      String(Date.now()),
      String(Math.max(0, Math.ceil(spanMs))),
    )
    return Number(start)
  },
  /**
   * `SET key owner NX EX ttl`: takes an owner-tagged marker only when nobody
   * holds it. Pair with {@link renewKeyIfOwner}/{@link releaseKeyIfOwner}, which
   * act only while the stored owner is still the caller's.
   */
  async claimKey(
    key: string,
    owner: string,
    ttlInSeconds: number,
  ): Promise<boolean> {
    const redisClient = await getRedisClient()
    const result = await redisClient.set(key, owner, "EX", ttlInSeconds, "NX")
    return result === "OK"
  },

  /** The raw owner stored by {@link claimKey}, or `null` when the key is free. */
  async getKeyOwner(key: string): Promise<string | null> {
    const redisClient = await getRedisClient()
    return await redisClient.get(key)
  },

  /** Extends the marker's TTL only while `owner` still holds it. */
  async renewKeyIfOwner(
    key: string,
    owner: string,
    ttlInSeconds: number,
  ): Promise<boolean> {
    const redisClient = await getRedisClient()
    const renewed = await redisClient.eval(
      RENEW_IF_OWNER_LUA,
      1,
      key,
      owner,
      ttlInSeconds,
    )
    return renewed === 1
  },

  /** Stores `nextOwner` with a fresh TTL only while `owner` still holds the marker (compare-and-set). */
  async replaceKeyIfOwner(
    key: string,
    owner: string,
    nextOwner: string,
    ttlInSeconds: number,
  ): Promise<boolean> {
    const redisClient = await getRedisClient()
    const replaced = await redisClient.eval(
      REPLACE_IF_OWNER_LUA,
      1,
      key,
      owner,
      nextOwner,
      ttlInSeconds,
    )
    return replaced === 1
  },

  /** Deletes the marker only while `owner` still holds it (compare-and-delete). */
  async releaseKeyIfOwner(key: string, owner: string): Promise<boolean> {
    const redisClient = await getRedisClient()
    const released = await redisClient.eval(RELEASE_IF_OWNER_LUA, 1, key, owner)
    return released === 1
  },
})
