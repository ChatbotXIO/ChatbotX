import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// The pieces every ad write shares (Stage 3 PR 6): the write admission class,
// the one-use preview token, the history list and the retention job.
// ---------------------------------------------------------------------------

const store = vi.hoisted(() => ({
  kv: new Map<string, { value: string; expiresAt: number | null }>(),
  down: false,
  history: vi.fn(),
  deleteExpired: vi.fn(),
  names: vi.fn(),
  accounts: vi.fn(),
  userNames: vi.fn(),
  deleteExpiredCreates: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", () => {
  const guard = () => {
    if (store.down) {
      throw new Error("redis down")
    }
  }
  const live = (key: string) => {
    const entry = store.kv.get(key)
    return entry && (entry.expiresAt === null || entry.expiresAt > Date.now())
      ? entry
      : null
  }
  return {
    distributedStore: {
      put: (key: string, value: unknown, ttl?: number) => {
        guard()
        store.kv.set(key, {
          value: JSON.stringify(value),
          expiresAt: ttl ? Date.now() + ttl * 1000 : null,
        })
        return Promise.resolve()
      },
      take: (key: string) => {
        guard()
        const entry = live(key)
        store.kv.delete(key)
        return Promise.resolve(entry ? JSON.parse(entry.value) : null)
      },
      incrWithWindow: (key: string, _ttl: number, by = 1) => {
        guard()
        const next = Number(store.kv.get(key)?.value ?? 0) + by
        store.kv.set(key, { value: String(next), expiresAt: null })
        return Promise.resolve(next)
      },
      incrementCounter: (key: string, by = 1) => {
        const next = Number(store.kv.get(key)?.value ?? 0) + by
        store.kv.set(key, { value: String(next), expiresAt: null })
        return Promise.resolve(next)
      },
    },
  }
})
vi.mock("@chatbotx.io/database/repositories/ads-create", () => ({
  adsCreateRepository: { deleteExpired: store.deleteExpiredCreates },
}))
vi.mock("@chatbotx.io/database/repositories/ads-change", () => ({
  adsChangeRepository: {
    listChanges: store.history,
    deleteExpired: store.deleteExpired,
  },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingInventoryRepository: {
    findObjectLabels: store.names,
    listAccounts: store.accounts,
  },
  userRepository: { listNames: store.userNames },
}))

import { purgeExpiredAdsChanges } from "../src/ads-entity-management/change-retention"
import { listAdsChanges } from "../src/ads-entity-management/list-changes"
import {
  issuePreviewToken,
  spendPreviewToken,
} from "../src/ads-entity-management/preview-token"
import {
  admitWriteCall,
  chargeMetaPoints,
  WRITE_CALLS_PER_MINUTE,
} from "../src/ads-entity-management/write-admission"

const actor = { via: "builder", userId: "7" } as const
/** Who reads the history: a member without administrator rights, or an administrator. */
const reader = { caller: actor, canSeeActors: false } as const
const administrator = { caller: actor, canSeeActors: true } as const

beforeEach(() => {
  store.kv.clear()
  store.down = false
  store.history.mockReset()
  store.deleteExpired.mockReset()
  store.deleteExpiredCreates.mockReset()
  store.deleteExpiredCreates.mockResolvedValue(0)
  delete process.env.ADS_WRITES_DISABLED
})

describe("write admission", () => {
  test("writes are on by default and a workspace gets its calls a minute", async () => {
    for (let call = 0; call < WRITE_CALLS_PER_MINUTE; call += 1) {
      expect(await admitWriteCall({ workspaceId: "1", now: 30_000 })).toEqual({
        admitted: true,
      })
    }
    expect(await admitWriteCall({ workspaceId: "1", now: 30_000 })).toEqual({
      admitted: false,
      reason: "workspaceLimit",
      retryAfterSeconds: 30,
    })
    expect(await admitWriteCall({ workspaceId: "2", now: 30_000 })).toEqual({
      admitted: true,
    })
    expect(await admitWriteCall({ workspaceId: "1", now: 60_000 })).toEqual({
      admitted: true,
    })
  })

  test.each([
    ["true", true],
    ["1", true],
    ["false", false],
    ["no", false],
  ])("ADS_WRITES_DISABLED=%j switches writes off: %s", async (value, off) => {
    process.env.ADS_WRITES_DISABLED = value
    const result = await admitWriteCall({ workspaceId: "1" })
    expect(result.admitted).toBe(!off)
  })

  test("the emergency switch is read as text when validation is skipped", async () => {
    process.env.SKIP_ENV_CHECK = "true"
    try {
      process.env.ADS_WRITES_DISABLED = "TRUE"
      expect((await admitWriteCall({ workspaceId: "1" })).admitted).toBe(false)
      process.env.ADS_WRITES_DISABLED = "false"
      expect((await admitWriteCall({ workspaceId: "1" })).admitted).toBe(true)
    } finally {
      delete process.env.SKIP_ENV_CHECK
    }
  })

  test("Redis down refuses the call (fail closed)", async () => {
    store.down = true
    expect(await admitWriteCall({ workspaceId: "1" })).toMatchObject({
      admitted: false,
      reason: "storeUnavailable",
    })
  })

  test("Meta points: a write past the window is refused and takes nothing, a read is only counted, Redis down refuses a write", async () => {
    const now = 100_000
    const write = (points: number, enforce = true) =>
      chargeMetaPoints({ adAccountId: "act_1", points, enforce, now })
    expect(await write(8997)).toEqual({ allowed: true })
    expect(await write(3)).toEqual({ allowed: true })
    const refused = await write(3)
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 200 })
    expect(await write(1, false)).toEqual({ allowed: true })
    store.down = true
    expect(await write(3)).toMatchObject({ allowed: false })
    expect(await write(1, false)).toEqual({ allowed: true })
  })
})

describe("preview token", () => {
  const parts = ["meta", "campaign", ["1", "2"], "paused"]
  const issue = () =>
    issuePreviewToken({
      workspaceId: "1",
      actor,
      procedure: "ads.deleteEntity",
      inputParts: parts,
    })
  const spend = (token: string, overrides: Record<string, unknown> = {}) =>
    spendPreviewToken({
      token,
      workspaceId: "1",
      actor,
      procedure: "ads.deleteEntity",
      inputParts: parts,
      ...overrides,
    })

  test("a token works once, for the same workspace, actor and input", async () => {
    const token = await issue()
    expect(await spend(token)).toEqual({ valid: true })
    expect(await spend(token)).toEqual({ valid: false, reason: "unknown" })
  })

  test.each([
    ["another workspace", { workspaceId: "2" }],
    ["another actor", { actor: { via: "token", credentialId: "api-token:1" } }],
    ["another input", { inputParts: [...parts, "extra"] }],
    ["another procedure", { procedure: "ads.updateEntity" }],
  ])("%s does not match, and spends the token", async (_name, overrides) => {
    const token = await issue()
    expect(await spend(token, overrides)).toEqual({
      valid: false,
      reason: "mismatch",
    })
    expect(await spend(token)).toEqual({ valid: false, reason: "unknown" })
  })

  test("of two calls at once only one gets the token", async () => {
    const token = await issue()
    const results = await Promise.all([spend(token), spend(token)])
    expect(results.filter((result) => result.valid)).toHaveLength(1)
  })

  test("an expired token is unknown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const token = await issue()
      vi.setSystemTime(Date.now() + 10 * 60_000 + 1000)
      expect(await spend(token)).toEqual({ valid: false, reason: "unknown" })
    } finally {
      vi.useRealTimers()
    }
  })

  test("Redis down throws: no token is issued and none is spent", async () => {
    store.down = true
    await expect(issue()).rejects.toThrow("redis down")
    await expect(spend("anything")).rejects.toThrow("redis down")
  })
})

describe("ads.listChanges", () => {
  beforeEach(() => {
    store.names
      .mockReset()
      .mockResolvedValue(
        new Map([["meta:ad:11", { name: "Spring sale", currency: "USD" }]]),
      )
    store.accounts
      .mockReset()
      .mockResolvedValue([
        { network: "meta", accountKey: "act_1", currency: "USD" },
      ])
    store.userNames.mockReset().mockResolvedValue([{ id: "9", name: "Linh" }])
  })

  const change = (id: string, createdAt: string) => ({
    id,
    requestId: "9",
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
    workspaceId: "1",
    rowIndex: 0,
    network: "meta",
    adAccountKey: "act_1",
    level: "ad",
    objectKey: "11",
    field: "status",
    expected: "ACTIVE",
    target: "paused",
    observed: "PAUSED",
    observedEffective: null,
    state: "applied",
    code: null,
    effectiveAt: null,
    vendorTaskId: null,
    vendorRequestId: null,
    actorKind: "token",
    actorId: "api-token:1",
    procedure: "ads.updateEntityStatus",
  })

  test("a full page gives a cursor that the next call turns into the keyset, the last page gives none", async () => {
    store.history.mockResolvedValueOnce([
      change("30", "2026-12-26T10:00:03.123Z"),
      change("20", "2026-12-26T10:00:02.000Z"),
      change("10", "2026-12-26T10:00:01.000Z"),
    ])
    const page = await listAdsChanges(
      { workspaceId: "1", limit: 2, network: "meta" },
      administrator,
    )
    expect(page.changes.map((entry) => entry.id)).toEqual(["30", "20"])
    expect(page.nextCursor).not.toBeNull()
    expect(page.changes[0]).toMatchObject({
      actor: { kind: "token", id: "api-token:1", name: null },
      objectId: "11",
      objectName: "Spring sale",
      currency: "USD",
      adAccountId: "act_1",
      state: "applied",
    })
    expect(store.history).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "1", limit: 3, network: "meta" }),
    )

    store.history.mockResolvedValueOnce([
      change("10", "2026-12-26T10:00:01.000Z"),
    ])
    const last = await listAdsChanges(
      { workspaceId: "1", limit: 2, cursor: page.nextCursor ?? "" },
      administrator,
    )
    expect(last.nextCursor).toBeNull()
    expect(store.history).toHaveBeenLastCalledWith(
      expect.objectContaining({
        after: { id: "20" },
      }),
    )
  })

  test("a cursor that is not ours is refused before any read", async () => {
    await expect(
      listAdsChanges(
        { workspaceId: "1", limit: 5, cursor: "bm90LWEtY3Vyc29y" },
        reader,
      ),
    ).rejects.toMatchObject({ code: "invalidCursor", httpStatusCode: 422 })
    expect(store.history).not.toHaveBeenCalled()
  })

  test("a cursor id past the largest bigint is ours to refuse", async () => {
    const cursor = btoa(JSON.stringify({ id: "9223372036854775808" }))
    await expect(
      listAdsChanges({ workspaceId: "1", limit: 5, cursor }, reader),
    ).rejects.toMatchObject({ code: "invalidCursor" })
    expect(store.history).not.toHaveBeenCalled()
  })

  test("a budget filter reads both budget kinds, and the actor filters reach the repository", async () => {
    store.history.mockResolvedValueOnce([])
    await listAdsChanges(
      {
        workspaceId: "1",
        limit: 5,
        field: "budget",
        actorKind: "member",
        actorId: "9",
      },
      administrator,
    )
    expect(store.history).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: ["budget", "dailyBudget", "lifetimeBudget"],
        actorKind: "member",
        actorId: "9",
      }),
    )
  })

  test("without administrator rights other people's ids and names stay hidden and their filters are refused", async () => {
    store.history.mockResolvedValueOnce([
      {
        ...change("30", "2026-12-26T10:00:03.000Z"),
        actorKind: "member",
        actorId: "9",
      },
      {
        ...change("20", "2026-12-26T10:00:02.000Z"),
        actorKind: "member",
        actorId: "7",
      },
    ])
    const page = await listAdsChanges({ workspaceId: "1", limit: 5 }, reader)

    expect(page.changes.map((entry) => entry.actor)).toEqual([
      { kind: "member", id: null, name: null },
      { kind: "member", id: "7", name: null },
    ])
    expect(store.userNames).not.toHaveBeenCalled()
    await expect(
      listAdsChanges(
        { workspaceId: "1", limit: 5, actorKind: "member", actorId: "9" },
        reader,
      ),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    await expect(
      listAdsChanges(
        { workspaceId: "1", limit: 5, actorKind: "token" },
        reader,
      ),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    store.history.mockResolvedValueOnce([])
    await listAdsChanges(
      { workspaceId: "1", limit: 5, actorKind: "member", actorId: "7" },
      reader,
    )
    expect(store.history).toHaveBeenLastCalledWith(
      expect.objectContaining({ actorKind: "member", actorId: "7" }),
    )
  })

  test("an administrator sees member names; a token never has one", async () => {
    store.history.mockResolvedValueOnce([
      {
        ...change("30", "2026-12-26T10:00:03.000Z"),
        actorKind: "member",
        actorId: "9",
      },
      change("20", "2026-12-26T10:00:02.000Z"),
    ])
    const page = await listAdsChanges(
      { workspaceId: "1", limit: 5 },
      administrator,
    )

    expect(page.changes.map((entry) => entry.actor)).toEqual([
      { kind: "member", id: "9", name: "Linh" },
      { kind: "token", id: "api-token:1", name: null },
    ])
    expect(store.userNames).toHaveBeenCalledWith(["9"])
  })

  test("the page size is bounded by the input schema", async () => {
    await expect(
      listAdsChanges({ workspaceId: "1", limit: 1000 }, reader),
    ).rejects.toThrow()
  })
})

describe("retention", () => {
  test("deletes in bounded batches older than 25 months and stops at a short batch", async () => {
    store.deleteExpired
      .mockResolvedValueOnce(100)
      .mockResolvedValueOnce(100)
      .mockResolvedValueOnce(40)
    const now = new Date("2026-12-27T00:00:00.000Z")
    const result = await purgeExpiredAdsChanges(now)
    expect(result).toEqual({ deleted: 240 })
    expect(store.deleteExpired).toHaveBeenCalledTimes(3)
    expect(store.deleteExpired).toHaveBeenCalledWith({
      now,
      months: 25,
      limit: 100,
    })
  })

  test("a run is bounded by time: a backlog is left for the next run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      // Every batch takes two minutes; the run budget is ten.
      store.deleteExpired.mockImplementation(() => {
        vi.setSystemTime(Date.now() + 2 * 60_000)
        return Promise.resolve(100)
      })
      const result = await purgeExpiredAdsChanges(new Date())
      expect(store.deleteExpired).toHaveBeenCalledTimes(5)
      expect(result.deleted).toBe(500)
    } finally {
      vi.useRealTimers()
    }
  })
})
