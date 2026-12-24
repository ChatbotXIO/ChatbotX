import type { UserQuotaModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// Write-through regression for the DB/cache split-brain: every quota mutation
// must update BOTH the Redis live counter (HINCRBY) AND the durable DB column
// (upsert), then bust the row cache. Before the fix, `consume` wrote only the DB
// column and `incrementBy` wrote only Redis, so the display and the gate read
// different numbers until the scheduled reconcile. Exercised through
// `userQuotaService.consume` / `.incrementBy`, which delegate to the real store.
// ---------------------------------------------------------------------------

const onConflictDoUpdate = vi.fn(async () => undefined)
const values = vi.fn(() => ({ onConflictDoUpdate }))
const insert = vi.fn(() => ({ values }))
const whereUpdate = vi.fn(async () => undefined)
const setUpdate = vi.fn(() => ({ where: whereUpdate }))
const update = vi.fn(() => ({ set: setUpdate }))
const findFirstQuota = vi.fn(async () => null as unknown)
const eq = vi.fn()
const reconcileCounts: number[] = []
const select = vi.fn(() => {
  const chain: Record<string, unknown> = {}
  chain.from = vi.fn(() => chain)
  chain.innerJoin = vi.fn(() => chain)
  chain.where = vi.fn(() =>
    Promise.resolve([{ count: reconcileCounts.shift() ?? 0 }]),
  )
  return chain
})
const countDistinct = vi.fn((column: unknown) => ({ countDistinct: column }))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      userQuotaModel: { findFirst: findFirstQuota },
      userModel: {
        findFirst: vi.fn(async () => ({ createdAt: new Date("2025-01-01") })),
      },
    },
    insert,
    select,
    update,
  },
  and: vi.fn(),
  count: vi.fn(),
  countDistinct,
  eq,
  gt: vi.fn(),
  inArray: vi.fn((column: unknown, values: unknown) => ({
    inArray: [column, values],
  })),
  isNull: vi.fn(),
  lte: vi.fn(),
  ne: vi.fn(),
  or: vi.fn(),
  sql: Object.assign(
    vi.fn(() => ({ sql: true })),
    { raw: vi.fn() },
  ),
  sum: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories/tenant", () => ({
  tenantRepository: {
    countSubAccounts: vi.fn().mockResolvedValue(0),
    findById: vi.fn(),
    findByOwner: vi.fn(async () => ({
      id: "tenant-1",
      ownerId: "owner-1",
      status: "active",
    })),
  },
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  ROOT_TENANT_ID: "1",
  connectionModel: {
    id: "connection.id",
    workspaceId: "connection.workspaceId",
    kind: "connection.kind",
    status: "connection.status",
  },
  userQuotaModel: {
    userId: "userId",
    workspacesUsed: "workspacesUsed",
    channelsUsed: "channelsUsed",
    teamMembersUsed: "teamMembersUsed",
    contactsUsed: "contactsUsed",
    macUsed: "macUsed",
  },
  contactModel: { workspaceId: "contact.workspaceId" },
  workspaceMacModel: {
    macCount: "workspaceMac.macCount",
    periodStart: "workspaceMac.periodStart",
    periodEnd: "workspaceMac.periodEnd",
    workspaceId: "workspaceMac.workspaceId",
  },
  workspaceMemberModel: {
    userId: "workspaceMember.userId",
    workspaceId: "workspaceMember.workspaceId",
  },
  workspaceModel: {
    id: "workspace.id",
    ownerId: "workspace.ownerId",
    tenantId: "workspace.tenantId",
  },
}))

const redisClient = {
  hmget: vi.fn(async () => [] as (string | null)[]),
  hsetnx: vi.fn(async () => 1),
  // A present value so the live counter resolves without cold-seeding from the DB.
  hget: vi.fn(async () => "5"),
  hincrby: vi.fn(async () => 6),
  hset: vi.fn(async () => 1),
}
const cacheConnections = { useExisting: vi.fn(async () => redisClient) }
const distributedStore = {
  admitWithinLimit: vi.fn(async () => ({
    status: "admitted" as const,
    value: 6,
  })),
  decrementFloor: vi.fn(async () => 2 as number | null),
  get: vi.fn(async () => null),
  put: vi.fn(async () => undefined),
  delete: vi.fn(async () => undefined),
}
const logger = { warn: vi.fn() }
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore,
  cacheConnections,
  distributedLock: {
    runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  },
  invalidateCacheByTags: vi.fn(async () => undefined),
}))
vi.mock("../src/logger", () => ({ logger }))

const { userQuotaService } = await import("../src/user-quota/service")

const USER = "user-1"

beforeEach(() => {
  vi.clearAllMocks()
  reconcileCounts.length = 0
  findFirstQuota.mockResolvedValue(null)
  cacheConnections.useExisting.mockResolvedValue(redisClient)
  redisClient.hget.mockResolvedValue("5")
  distributedStore.admitWithinLimit.mockResolvedValue({
    status: "admitted",
    value: 6,
  })
  distributedStore.decrementFloor.mockResolvedValue(2)
})

describe("userQuotaService admission", () => {
  test("returns the admitted live value", async () => {
    await expect(userQuotaService.admit(USER, "mac", null)).resolves.toBe(6)

    expect(distributedStore.admitWithinLimit).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "mac",
      null,
    )
  })

  test("returns null when the live counter refuses admission", async () => {
    distributedStore.admitWithinLimit.mockResolvedValue({
      status: "refused",
      value: 10,
    })

    await expect(userQuotaService.admit(USER, "mac", null)).resolves.toBeNull()
  })

  test("cold-seeds a missing counter and retries once", async () => {
    distributedStore.admitWithinLimit
      .mockResolvedValueOnce({ status: "missing", value: 0 })
      .mockResolvedValueOnce({ status: "admitted", value: 6 })
    redisClient.hget.mockResolvedValueOnce(null).mockResolvedValueOnce("5")
    findFirstQuota.mockResolvedValue({ macUsed: 5 })

    await expect(userQuotaService.admit(USER, "mac", null)).resolves.toBe(6)

    expect(findFirstQuota).toHaveBeenCalledTimes(1)
    expect(redisClient.hsetnx).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "mac",
      "5",
    )
    expect(distributedStore.admitWithinLimit).toHaveBeenCalledTimes(2)
  })

  test("throws with the store label when the counter is still missing after seeding", async () => {
    distributedStore.admitWithinLimit.mockResolvedValue({
      status: "missing",
      value: 0,
    })

    await expect(userQuotaService.admit(USER, "mac", null)).rejects.toThrow(
      "user-quota",
    )
    expect(distributedStore.admitWithinLimit).toHaveBeenCalledTimes(2)
  })

  test("propagates Redis admission errors", async () => {
    const error = new Error("redis down")
    distributedStore.admitWithinLimit.mockRejectedValueOnce(error)

    await expect(userQuotaService.admit(USER, "mac", null)).rejects.toBe(error)
  })

  test("uses the preloaded quota limit without re-reading the row", async () => {
    const quota = { macLimit: 12 } as unknown as UserQuotaModel

    await userQuotaService.admit(USER, "mac", quota)

    expect(distributedStore.admitWithinLimit).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "mac",
      12,
    )
    expect(findFirstQuota).not.toHaveBeenCalled()
  })

  test("treats a missing preloaded quota row as unlimited", async () => {
    await userQuotaService.admit(USER, "mac", null)

    expect(distributedStore.admitWithinLimit).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "mac",
      null,
    )
    expect(findFirstQuota).not.toHaveBeenCalled()
  })
})

describe("userQuotaService write-through", () => {
  test("consume bumps BOTH the live counter and the DB column, then busts the cache", async () => {
    await userQuotaService.consume(USER, "workspaces")

    // Redis live counter incremented.
    expect(redisClient.hincrby).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "workspaces",
      1,
    )
    // Durable DB column upserted (+1) — the half that the old `consume` did and
    // the old `incrementBy` skipped.
    expect(insert).toHaveBeenCalledTimes(1)
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER, workspacesUsed: 1 }),
    )
    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1)
    // Row cache busted so the next read reflects the new value.
    expect(distributedStore.delete).toHaveBeenCalledWith(`user-quota:${USER}`)
  })

  test("incrementBy(count) write-throughs the same count to both stores", async () => {
    await userQuotaService.incrementBy(USER, "mac", 3)

    expect(redisClient.hincrby).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "mac",
      3,
    )
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER, macUsed: 3 }),
    )
    expect(distributedStore.delete).toHaveBeenCalledWith(`user-quota:${USER}`)
  })

  test("rolls the Redis increment back and rethrows when the durable upsert fails", async () => {
    const dbError = new Error("db down")
    onConflictDoUpdate.mockRejectedValueOnce(dbError)

    await expect(userQuotaService.consume(USER, "workspaces")).rejects.toBe(
      dbError,
    )

    // Redis went +1 first, so it must go back -1: otherwise the admission
    // gate over-counts by one until the scheduled reconcile.
    expect(redisClient.hincrby).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "workspaces",
      1,
    )
    expect(distributedStore.decrementFloor).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "workspaces",
      1,
    )
  })

  test("does not roll Redis back when the live increment itself had already failed", async () => {
    // Redis was down for the +1 (swallowed, counter unchanged); the durable
    // upsert then fails too. A blind -1 here would drop an existing count by
    // one for a consume that never landed anywhere.
    redisClient.hincrby.mockRejectedValueOnce(new Error("redis down"))
    const dbError = new Error("db down")
    onConflictDoUpdate.mockRejectedValueOnce(dbError)

    await expect(userQuotaService.consume(USER, "workspaces")).rejects.toBe(
      dbError,
    )

    expect(distributedStore.decrementFloor).not.toHaveBeenCalled()
  })

  test("a non-positive count is a no-op on both stores", async () => {
    await userQuotaService.incrementBy(USER, "contacts", 0)

    expect(redisClient.hincrby).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })

  test("release atomically floors Redis and durably decrements before invalidating", async () => {
    distributedStore.decrementFloor.mockResolvedValueOnce(0)

    await userQuotaService.release(USER, "teamMembers")

    expect(redisClient.hget).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "teamMembers",
    )
    expect(distributedStore.decrementFloor).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "teamMembers",
      1,
    )
    expect(redisClient.hget.mock.invocationCallOrder[0]).toBeLessThan(
      distributedStore.decrementFloor.mock.invocationCallOrder[0] as number,
    )
    expect(redisClient.hincrby).not.toHaveBeenCalled()
    expect(redisClient.hset).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledTimes(1)
    expect(setUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ updatedAt: expect.anything() }),
    )
    expect(insert).not.toHaveBeenCalled()
    expect(distributedStore.delete).toHaveBeenCalledWith(`user-quota:${USER}`)
  })

  test("decrement ignores a vanished counter with a warning", async () => {
    distributedStore.decrementFloor.mockResolvedValueOnce(null)

    await userQuotaService.revokeAdmission(USER, "mac")

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ id: USER, metric: "mac" }),
      expect.stringContaining("missing after cold seed"),
    )
    expect(update).not.toHaveBeenCalled()
    expect(distributedStore.delete).not.toHaveBeenCalled()
  })

  test("decrement swallows Redis errors and warns as before", async () => {
    const error = new Error("redis down")
    distributedStore.decrementFloor.mockRejectedValueOnce(error)

    await expect(
      userQuotaService.revokeAdmission(USER, "mac"),
    ).resolves.toBeUndefined()

    expect(logger.warn).toHaveBeenCalledWith(
      { err: error },
      expect.stringContaining("counter will reconcile on next sync"),
    )
  })

  test("release with a non-positive count is a no-op", async () => {
    await userQuotaService.releaseBy(USER, "teamMembers", 0)

    expect(distributedStore.decrementFloor).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })
})

describe("userQuotaService admission settlement", () => {
  test("commitAdmission persists +1 and invalidates without touching Redis counters", async () => {
    await userQuotaService.commitAdmission(USER, "mac")

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER, macUsed: 1 }),
    )
    expect(distributedStore.delete).toHaveBeenCalledWith(`user-quota:${USER}`)
    expect(distributedStore.admitWithinLimit).not.toHaveBeenCalled()
    expect(distributedStore.decrementFloor).not.toHaveBeenCalled()
    expect(redisClient.hincrby).not.toHaveBeenCalled()
  })

  test("revokeAdmission decrements the live counter by one only", async () => {
    await userQuotaService.revokeAdmission(USER, "mac")

    expect(distributedStore.decrementFloor).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "mac",
      1,
    )
    expect(update).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
    expect(distributedStore.delete).not.toHaveBeenCalled()
  })
})

describe("userQuotaService.reconcileOwnerPoolUsage", () => {
  test("counts a human shared across tenant workspaces once", async () => {
    // Two workspaces with an owner and one shared teammate have four member
    // rows, but only two distinct humans in the owner pool. Queue order
    // mirrors the DB calls' construction order: contacts, workspaces,
    // channels (all three from `countWorkspaceScopedUsage`), then
    // teamMembers (`countDistinctTeamMembers`), then mac.
    reconcileCounts.push(0, 2, 0, 2, 0)

    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-1")

    expect(countDistinct).toHaveBeenCalledWith("workspaceMember.userId")
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "owner-1",
        teamMembersUsed: 2,
      }),
    )
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        set: expect.objectContaining({ teamMembersUsed: 2 }),
      }),
    )
    expect(redisClient.hset).toHaveBeenCalledWith(
      "user-quota-live:owner-1",
      "contacts",
      "0",
      "teamMembers",
      "2",
      "workspaces",
      "2",
      "channels",
      "0",
      "subAccounts",
      "0",
    )
  })
})

describe("userQuotaService.isTeamMemberLimitReached", () => {
  test("uses the owner-scoped distinct DB count instead of the stale live counter", async () => {
    findFirstQuota.mockResolvedValue({
      planStatus: "active",
      teamMembersLimit: 2,
      teamMembersUsed: 0,
    })
    reconcileCounts.push(2)

    await expect(
      userQuotaService.isTeamMemberLimitReached(
        { ownerId: "owner-1" },
        "owner-1",
      ),
    ).resolves.toBe(true)

    expect(countDistinct).toHaveBeenCalledWith("workspaceMember.userId")
    expect(eq).toHaveBeenCalledWith("workspace.ownerId", "owner-1")
  })

  test("uses tenant scope for a reseller pool while retaining the owner quota limit", async () => {
    findFirstQuota.mockResolvedValue({
      planStatus: "active",
      teamMembersLimit: 3,
      teamMembersUsed: 99,
    })
    reconcileCounts.push(2)

    await expect(
      userQuotaService.isTeamMemberLimitReached(
        { tenantId: "tenant-1" },
        "owner-1",
      ),
    ).resolves.toBe(false)

    expect(countDistinct).toHaveBeenCalledWith("workspaceMember.userId")
    expect(eq).toHaveBeenCalledWith("workspace.tenantId", "tenant-1")
  })
})

describe("userQuotaService.isTeamMemberLimitReached — additionalCount", () => {
  test("a batch that exactly fills the limit is not reached", async () => {
    findFirstQuota.mockResolvedValue({
      planStatus: "active",
      teamMembersLimit: 5,
      teamMembersUsed: 0,
    })
    reconcileCounts.push(3)

    await expect(
      userQuotaService.isTeamMemberLimitReached(
        { ownerId: "owner-1" },
        "owner-1",
        2,
      ),
    ).resolves.toBe(false)
  })

  test("a batch that overshoots the limit by one is reached", async () => {
    findFirstQuota.mockResolvedValue({
      planStatus: "active",
      teamMembersLimit: 5,
      teamMembersUsed: 0,
    })
    reconcileCounts.push(3)

    await expect(
      userQuotaService.isTeamMemberLimitReached(
        { ownerId: "owner-1" },
        "owner-1",
        3,
      ),
    ).resolves.toBe(true)
  })
})
