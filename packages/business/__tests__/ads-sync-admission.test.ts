import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  down: false,
  enabled: true,
  google: vi.fn(),
  googleSlice: vi.fn(),
  takeBack: vi.fn(),
  tiktok: vi.fn(),
  metaGate: vi.fn(),
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("../src/ads-sync/keys", () => ({
  isAdsSyncEnabled: () => state.enabled,
}))
vi.mock("../src/ads-analytics/google-read-quota", () => ({
  chargeGoogleReadQuota: state.google,
  chargeGoogleAcceleratorQuota: state.googleSlice,
}))
vi.mock("../src/ads-analytics/tiktok-read-quota", () => ({
  chargeTiktokRequest: state.tiktok,
}))
vi.mock("../src/ads-analytics/throttle-gate", () => ({
  findAdsThrottleGate: state.metaGate,
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    getAll: () => {
      if (state.down) {
        throw new Error("redis down")
      }
      return Promise.resolve({})
    },
    incrWithWindow: (key: string, _ttl: number, by = 1) => {
      const nextCount = (state.counts.get(key) ?? 0) + by
      state.counts.set(key, nextCount)
      return Promise.resolve(nextCount)
    },
    incrementCounter: (key: string, delta: number) => {
      state.counts.set(key, (state.counts.get(key) ?? 0) + delta)
      return Promise.resolve(0)
    },
  },
}))

const { admitBulkRead } = await import("../src/ads-sync/admission")

const admitMetaRead = (
  workspaceId = "w1",
  jobClass: "inventory" | "backfill" = "inventory",
  adAccountId = "act_1",
) =>
  admitBulkRead({
    workspaceId,
    jobClass,
    target: { network: "meta", credentialId: "c1", adAccountId },
    now: 1_800_000_000_000,
  })

beforeEach(() => {
  state.counts.clear()
  state.down = false
  state.enabled = true
  state.google.mockReset().mockResolvedValue({ allowed: true })
  state.takeBack.mockReset()
  state.googleSlice
    .mockReset()
    .mockResolvedValue({ allowed: true, takeBack: state.takeBack })
  state.tiktok.mockReset().mockResolvedValue({ allowed: true })
  state.metaGate.mockReset().mockResolvedValue(null)
})

describe("admitBulkRead", () => {
  test("Redis down pauses bulk sync for every network (fails closed)", async () => {
    state.down = true
    const results = await Promise.all([
      admitMetaRead(),
      admitBulkRead({
        workspaceId: "w1",
        jobClass: "inventory",
        target: {
          network: "tiktok",
          credentialId: "c",
          appId: "a",
          advertiserId: "1",
          endpoint: "ad/get",
        },
      }),
      admitBulkRead({
        workspaceId: "w1",
        jobClass: "inventory",
        target: { network: "google", credentialId: "c", accessLevel: "basic" },
      }),
    ])
    expect(results.map((r) => !r.admitted && r.reason)).toEqual([
      "storeUnavailable",
      "storeUnavailable",
      "storeUnavailable",
    ])
    expect(state.tiktok).not.toHaveBeenCalled()
    expect(state.google).not.toHaveBeenCalled()
  })

  test("the kill switch refuses before anything is charged", async () => {
    state.enabled = false
    expect(await admitMetaRead()).toMatchObject({
      admitted: false,
      reason: "killSwitch",
    })
    expect(state.counts.size).toBe(0)
  })

  test("a Google class passes its ceiling share so interactive capacity stays reserved", async () => {
    await admitBulkRead({
      workspaceId: "w1",
      jobClass: "backfill",
      target: { network: "google", credentialId: "c", accessLevel: "basic" },
      operations: 2,
    })
    expect(state.google).toHaveBeenCalledWith(
      expect.objectContaining({ ceilingShare: 0.25, operations: 2 }),
    )
  })

  describe("the accelerator class on Google", () => {
    const admitAccelerated = () =>
      admitBulkRead({
        workspaceId: "w1",
        jobClass: "accelerated",
        target: { network: "google", credentialId: "c", accessLevel: "basic" },
      })

    test("is charged to its own slice AND to the shared counter at its ceiling", async () => {
      expect(await admitAccelerated()).toEqual({ admitted: true })
      expect(state.googleSlice).toHaveBeenCalledTimes(1)
      expect(state.google).toHaveBeenCalledWith(
        expect.objectContaining({ ceilingShare: 0.35 }),
      )
    })

    test("a spent slice is 'later' and never touches the shared counter", async () => {
      state.googleSlice.mockResolvedValue({
        allowed: false,
        retryAfterSeconds: 900,
      })
      expect(await admitAccelerated()).toEqual({
        admitted: false,
        reason: "budget",
        retryAfterSeconds: 900,
      })
      expect(state.google).not.toHaveBeenCalled()
    })

    test("a refusal by the shared counter gives the slice's operation back", async () => {
      state.google.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 })
      expect(await admitAccelerated()).toMatchObject({
        admitted: false,
        reason: "budget",
      })
      expect(state.takeBack).toHaveBeenCalledTimes(1)
    })

    test("every other class never touches the slice", async () => {
      await admitBulkRead({
        workspaceId: "w1",
        jobClass: "inventory",
        target: { network: "google", credentialId: "c", accessLevel: "basic" },
      })
      expect(state.googleSlice).not.toHaveBeenCalled()
    })
  })

  test("a workspace stops at its share of the class ceiling and others still get in", async () => {
    // inventory ceiling 1500 per hour, workspace share 25% = 375
    const outcomes: boolean[] = []
    for (let i = 0; i < 376; i += 1) {
      // One ad account per call: only the workspace's share can stop it here.
      outcomes.push(
        (await admitMetaRead("w1", "inventory", `act_${i}`)).admitted,
      )
    }
    expect(outcomes.filter(Boolean)).toHaveLength(375)
    expect((await admitMetaRead("w2")).admitted).toBe(true)
  })

  test("one Meta ad account has its own hourly ceiling (inventory share of 300) next to the shared pool", async () => {
    const outcomes: boolean[] = []
    for (let i = 0; i < 151; i += 1) {
      outcomes.push((await admitMetaRead("w1")).admitted)
    }
    expect(outcomes.filter(Boolean)).toHaveLength(150)
    expect(await admitMetaRead("w1")).toMatchObject({
      admitted: false,
      reason: "budget",
    })
    // Another account of the same workspace still gets in, and the refused call took nothing from the pool.
    expect((await admitMetaRead("w1", "inventory", "act_other")).admitted).toBe(
      true,
    )
  })

  test("backfill has a lower ceiling than inventory", async () => {
    const first = await admitMetaRead("w1", "backfill")
    expect(first.admitted).toBe(true)
    // 3000 * 0.25 * 0.25 = 187
    for (let i = 0; i < 186; i += 1) {
      await admitMetaRead("w1", "backfill")
    }
    expect(await admitMetaRead("w1", "backfill")).toMatchObject({
      admitted: false,
      reason: "budget",
    })
  })

  test("a throttled provider gate means later, with the charge kept off", async () => {
    state.metaGate.mockResolvedValue("account")
    expect(await admitMetaRead()).toMatchObject({
      admitted: false,
      reason: "providerThrottled",
    })
  })

  test("TikTok charges its own per-endpoint gate after the budget", async () => {
    state.tiktok.mockResolvedValue({
      allowed: false,
      reason: "appThrottled",
      retryAfterSeconds: 42,
    })
    expect(
      await admitBulkRead({
        workspaceId: "w1",
        jobClass: "inventory",
        target: {
          network: "tiktok",
          credentialId: "c",
          appId: "a",
          advertiserId: "1",
          endpoint: "ad/get",
        },
      }),
    ).toEqual({
      admitted: false,
      reason: "providerThrottled",
      retryAfterSeconds: 42,
    })
  })
})
