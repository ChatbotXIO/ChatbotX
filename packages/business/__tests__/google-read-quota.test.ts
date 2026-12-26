import { beforeEach, describe, expect, test, vi } from "vitest"

const redis = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  down: false,
  incr: vi.fn(),
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    getAll: (keys: string[]) => {
      if (redis.down) {
        throw new Error("redis down")
      }
      return Promise.resolve(
        Object.fromEntries(
          keys.flatMap((key) =>
            redis.counts.has(key) ? [[key, redis.counts.get(key)]] : [],
          ),
        ),
      )
    },
    incrWithWindow: (key: string, ttl: number, by = 1) => {
      if (redis.down) {
        throw new Error("redis down")
      }
      redis.incr(key, ttl)
      const next = (redis.counts.get(key) ?? 0) + by
      redis.counts.set(key, next)
      return Promise.resolve(next)
    },
    incrementCounter: (key: string, delta: number) => {
      const next = (redis.counts.get(key) ?? 0) + delta
      redis.counts.set(key, next)
      return Promise.resolve(next)
    },
  },
}))

const {
  chargeGoogleAcceleratorQuota,
  chargeGoogleReadQuota,
  retryAfterSecondsOf,
} = await import("../src/ads-analytics/google-read-quota")

const HOUR = 60 * 60 * 1000
const NOW = 1_800_000_000_000
const hourOf = (now: number) => Math.floor(now / HOUR)
const key = (hour: number, credentialId = "cred-1") =>
  `ads:google:read-quota:${credentialId}:${hour}`
const workspaceKey = (hour: number, workspaceId: string) =>
  `ads:google:read-quota:cred-1:ws:${workspaceId}:${hour}`
const charge = (
  accessLevel: "explorer" | "basic" | "standard" = "explorer",
  patch: { credentialId?: string; workspaceId?: string; now?: number } = {},
) =>
  chargeGoogleReadQuota({
    credentialId: "cred-1",
    workspaceId: "ws-1",
    accessLevel,
    now: NOW,
    ...patch,
  })

beforeEach(() => {
  redis.counts.clear()
  redis.down = false
  redis.incr.mockClear()
})

describe("chargeGoogleReadQuota", () => {
  test("a status mutate counts one operation per object, and is refused whole when it does not fit", async () => {
    // Explorer: the workspace's share is 10% of 2,304 = 230 operations.
    redis.counts.set(workspaceKey(hourOf(NOW), "ws-1"), 200)

    await expect(
      chargeGoogleReadQuota({
        credentialId: "cred-1",
        workspaceId: "ws-1",
        accessLevel: "explorer",
        now: NOW,
        operations: 30,
      }),
    ).resolves.toEqual({ allowed: true })
    expect(redis.counts.get(workspaceKey(hourOf(NOW), "ws-1"))).toBe(230)
    expect(redis.counts.get(key(hourOf(NOW)))).toBe(30)

    const refused = await chargeGoogleReadQuota({
      credentialId: "cred-1",
      workspaceId: "ws-1",
      accessLevel: "explorer",
      now: NOW,
      operations: 2,
    })
    expect(refused.allowed).toBe(false)
    // Taken back whole: nothing of the refused request stays counted.
    expect(redis.counts.get(workspaceKey(hourOf(NOW), "ws-1"))).toBe(230)
    expect(redis.counts.get(key(hourOf(NOW)))).toBe(30)
  })

  test("an allowed read counts in the current hour, with a bucket TTL that outlives the window", async () => {
    await expect(charge()).resolves.toEqual({ allowed: true })

    expect(redis.incr).toHaveBeenCalledWith(key(hourOf(NOW)), 26 * 60 * 60)
  })

  test("Standard is unlimited: Redis is never touched", async () => {
    redis.down = true

    await expect(charge("standard")).resolves.toEqual({ allowed: true })
    expect(redis.incr).not.toHaveBeenCalled()
  })

  test("the window is the current hour plus the 24 before it; older buckets do not count", async () => {
    redis.counts.set(key(hourOf(NOW) - 24), 1000)
    redis.counts.set(key(hourOf(NOW) - 5), 1303)
    redis.counts.set(key(hourOf(NOW) - 25), 5000)

    // 1000 + 1303 + this read = 2304 = the cap: allowed.
    await expect(charge()).resolves.toEqual({ allowed: true })
    // The next one makes 2305: refused.
    expect((await charge()).allowed).toBe(false)
  })

  test("the cap is exact: a refused read takes its count back, so it never inflates the budget", async () => {
    redis.counts.set(key(hourOf(NOW) - 3), 2304)

    const refused = await charge()
    const again = await charge()

    expect(refused.allowed).toBe(false)
    expect(again.allowed).toBe(false)
    expect(redis.counts.get(key(hourOf(NOW)))).toBe(0)
  })

  test("the cap depends on the access level: Basic still has room where Explorer has none", async () => {
    redis.counts.set(key(hourOf(NOW) - 3), 2304)

    expect((await charge("explorer")).allowed).toBe(false)
    await expect(charge("basic")).resolves.toEqual({ allowed: true })
  })

  test("the window slides by the hour: a bucket leaves 24 hours after its hour", async () => {
    redis.counts.set(key(hourOf(NOW) - 24), 2304)
    expect((await charge()).allowed).toBe(false)

    await expect(charge("explorer", { now: NOW + HOUR })).resolves.toEqual({
      allowed: true,
    })
  })

  test("owners on one platform credential share one budget; another credential has its own", async () => {
    redis.counts.set(key(hourOf(NOW) - 3), 2304)

    // Two workspaces of different owners resolve the same credential id.
    expect((await charge("explorer", { credentialId: "cred-1" })).allowed).toBe(
      false,
    )
    expect((await charge("explorer", { credentialId: "cred-1" })).allowed).toBe(
      false,
    )
    await expect(
      charge("explorer", { credentialId: "cred-2" }),
    ).resolves.toEqual({ allowed: true })
  })

  test("Redis down fails closed for a capped level", async () => {
    redis.down = true

    await expect(charge()).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    })
  })
})

describe("per-workspace share", () => {
  test("a workspace over its 10% share is refused while another workspace is still allowed", async () => {
    // Explorer: 2,304 credential cap, so 230 per workspace.
    redis.counts.set(workspaceKey(hourOf(NOW) - 3, "ws-1"), 230)

    expect((await charge("explorer", { workspaceId: "ws-1" })).allowed).toBe(
      false,
    )
    await expect(charge("explorer", { workspaceId: "ws-2" })).resolves.toEqual({
      allowed: true,
    })
  })

  test("a refusal by the workspace share takes back its own count", async () => {
    redis.counts.set(workspaceKey(hourOf(NOW) - 3, "ws-1"), 230)

    await charge("explorer", { workspaceId: "ws-1" })

    expect(redis.counts.get(workspaceKey(hourOf(NOW), "ws-1"))).toBe(0)

    expect(redis.counts.has(key(hourOf(NOW)))).toBe(false)
  })

  test("a refusal by the credential cap takes back the workspace count", async () => {
    redis.counts.set(key(hourOf(NOW) - 3), 2304)

    await charge()

    expect(redis.counts.get(key(hourOf(NOW)))).toBe(0)
    expect(redis.counts.get(workspaceKey(hourOf(NOW), "ws-1"))).toBe(0)
  })
})

describe("a class ceiling", () => {
  beforeEach(() => {
    redis.counts.clear()
    redis.down = false
  })

  test("a background class stops at its share of the cap while an interactive read still fits (capacity stays reserved)", async () => {
    // Explorer cap 2,304 for the credential, 230 for the workspace (10%): spread over workspaces.
    let allowedBulk = 0
    for (let workspace = 0; workspace < 20; workspace += 1) {
      for (let i = 0; i < 100; i += 1) {
        const bulk = await chargeGoogleReadQuota({
          credentialId: "cred-1",
          workspaceId: `bulk-${workspace}`,
          accessLevel: "explorer",
          ceilingShare: 0.5,
          now: NOW,
        })
        allowedBulk += bulk.allowed ? 1 : 0
      }
    }
    expect(allowedBulk).toBe(1152)
    const interactive = await chargeGoogleReadQuota({
      credentialId: "cred-1",
      workspaceId: "someone",
      accessLevel: "explorer",
      now: NOW,
    })
    expect(interactive.allowed).toBe(true)
  })
})

describe("retryAfterSecondsOf", () => {
  /** 25 buckets, oldest first, the last one the current hour. */
  const buckets = (counts: Record<number, number>) =>
    Array.from({ length: 25 }, (_, index) => counts[index] ?? 0)

  test("is the time until the first bucket whose leaving brings the total under the cap", () => {
    // The oldest bucket (24 hours back) holds 2,000, the current hour 304.
    const now = NOW - (NOW % HOUR) + 10 * 60 * 1000

    expect(
      retryAfterSecondsOf({
        buckets: buckets({ 0: 2000, 24: 304 }),
        cap: 2304,
        now,
      }),
    ).toBe(50 * 60)
  })

  test("never asks for less than a minute", () => {
    const now = NOW - (NOW % HOUR) + 59 * 60 * 1000 + 30_000

    expect(
      retryAfterSecondsOf({ buckets: buckets({ 0: 2304 }), cap: 2304, now }),
    ).toBe(60)
  })
})

describe("chargeGoogleAcceleratorQuota", () => {
  const accelerator = (
    accessLevel: "explorer" | "basic" | "standard" = "basic",
    patch: { workspaceId?: string } = {},
  ) =>
    chargeGoogleAcceleratorQuota({
      credentialId: "cred-1",
      workspaceId: "ws-1",
      accessLevel,
      now: NOW,
      ...patch,
    })

  test("holds a workspace to a tenth of a tenth of the cap (Basic: 120 a day) in its own counter", async () => {
    for (let used = 0; used < 120; used += 1) {
      expect((await accelerator()).allowed).toBe(true)
    }
    expect((await accelerator()).allowed).toBe(false)
    // The shared read counter is not the accelerator's: it was never touched.
    expect(redis.counts.has(key(hourOf(NOW)))).toBe(false)
  })

  test("one workspace spending its slice leaves the others theirs, up to the credential's tenth (1,200)", async () => {
    for (let used = 0; used < 120; used += 1) {
      await accelerator("basic", { workspaceId: "ws-1" })
    }
    expect((await accelerator("basic", { workspaceId: "ws-2" })).allowed).toBe(
      true,
    )
  })

  test("takes the operation back when the shared counter refuses", async () => {
    const charged = await accelerator()
    if (!charged.allowed) {
      throw new Error("expected the slice to allow")
    }
    await charged.takeBack()
    for (const [name, count] of redis.counts) {
      if (name.startsWith("ads:google:accelerator-quota:")) {
        expect(count).toBe(0)
      }
    }
  })

  test("Standard has no cap and no counter", async () => {
    expect((await accelerator("standard")).allowed).toBe(true)
    expect(redis.incr).not.toHaveBeenCalled()
  })

  test("a store that is down refuses (bulk work pauses), never lets polls through unmetered", async () => {
    redis.down = true
    expect(await accelerator()).toMatchObject({ allowed: false })
  })
})
