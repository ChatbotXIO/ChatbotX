import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// userQuotaService — the non-reseller self-reconcile surface moved from
// sync-user-quota.ts: reconcileUserSelfUsage, raiseMacUsed,
// getUsageMarkers, resetUsageMonth, stampUsageMonth, the ledger sum and the
// due-user walk. AGENTS.md invariants 11/12: counts are
// assigned directly (never GREATEST); onConflictDoUpdate upserts must never
// become plain inserts. Mirrors the mock scaffolding in
// user-quota-bootstrap-plan.test.ts.
// ---------------------------------------------------------------------------

const {
  dbInsert,
  dbSelect,
  dbUpdate,
  updateBuilder,
  findFirstUser,
  hsetnx,
  hmget,
  countDistinctTeamMembersForOwner,
  findFirstUserQuota,
  hset,
  eval: redisEval,
  tenantFindById,
  tenantFindByOwner,
  countSubAccounts,
  userQuotaModel,
  countResults,
  sumForTenant,
  sumForOwner,
  selectBuilder,
  runExclusive,
} = vi.hoisted(() => {
  const userQuotaModel = {
    userId: "userId-column",
    contactsUsed: "contactsUsed-column",
    workspacesUsed: "workspacesUsed-column",
    channelsUsed: "channelsUsed-column",
    teamMembersUsed: "teamMembersUsed-column",
    macUsed: "macUsed-column",
    subAccountsUsed: "subAccountsUsed-column",
    monthlyBotMessagesUsed: "monthlyBotMessagesUsed-column",
    monthlyBotMessagesPeriodStart: "monthlyBotMessagesPeriodStart-column",
    periodStart: "periodStart-column",
    periodEnd: "periodEnd-column",
  }
  const insertBuilder = {
    values: vi.fn(),
    onConflictDoUpdate: vi.fn(),
  }
  insertBuilder.values.mockReturnValue(insertBuilder)
  insertBuilder.onConflictDoUpdate.mockReturnValue(Promise.resolve(undefined))

  const updateBuilder = {
    set: vi.fn(),
    where: vi.fn(),
    returning: vi.fn(async () => [{ userId: "user-1" }]),
  }
  updateBuilder.set.mockReturnValue(updateBuilder)
  updateBuilder.where.mockReturnValue(updateBuilder)

  // Dequeued in the order reconcileUserSelfUsage issues them:
  // [contacts, workspaces, channels]. teamMembers comes from
  // countDistinctTeamMembersForOwner, not a select.
  const countResults: number[] = []
  const selectBuilder = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    where: vi.fn((): unknown =>
      Promise.resolve([{ count: countResults.shift() ?? 3 }]),
    ),
  }
  selectBuilder.from.mockReturnValue(selectBuilder)
  selectBuilder.innerJoin.mockReturnValue(selectBuilder)

  return {
    selectBuilder,
    runExclusive: vi.fn(({ fn }: { fn: () => Promise<unknown> }) => fn()),
    dbInsert: vi.fn(() => insertBuilder),
    dbSelect: vi.fn(() => selectBuilder),
    dbUpdate: vi.fn(() => updateBuilder),
    updateBuilder,
    findFirstUser: vi.fn(async () => ({
      createdAt: new Date("2025-06-15T00:00:00Z"),
    })),
    hsetnx: vi.fn(async () => 1),
    hmget: vi.fn(async () => [null, null] as (string | null)[]),
    countDistinctTeamMembersForOwner: vi.fn(async () => 2),
    findFirstUserQuota: vi.fn(async () => ({
      macUsed: 10,
      periodStart: new Date("2026-01-01T00:00:00Z"),
      periodEnd: new Date("2026-02-01T00:00:00Z"),
      monthlyBotMessagesUsed: 4,
      monthlyBotMessagesPeriodStart: new Date("2026-01-01T00:00:00Z"),
    })),
    hset: vi.fn(async () => undefined),
    eval: vi.fn(async () => 1),
    tenantFindById: vi.fn(async () => undefined),
    tenantFindByOwner: vi.fn(async () => undefined),
    countSubAccounts: vi.fn(async () => 0),
    userQuotaModel,
    countResults,
    sumForTenant: vi.fn(async () => 0),
    sumForOwner: vi.fn(async () => 0),
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    insert: dbInsert,
    select: dbSelect,
    update: dbUpdate,
    query: {
      userQuotaModel: { findFirst: findFirstUserQuota },
      userModel: { findFirst: findFirstUser },
    },
  },
  and: (...args: unknown[]) => ({ and: args }),
  count: vi.fn(() => "count()"),
  countDistinct: vi.fn(() => "countDistinct()"),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  gt: (a: unknown, b: unknown) => ({ gt: [a, b] }),
  inArray: (a: unknown, b: unknown) => ({ inArray: [a, b] }),
  isNull: (a: unknown) => ({ isNull: a }),
  or: (...args: unknown[]) => ({ or: args }),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({
      sql: strings.join("?"),
      values,
    }),
    { raw: vi.fn() },
  ),
  sum: vi.fn(),
}))

vi.mock("@chatbotx.io/database/partials", () => ({
  planStatuses: {},
  ACTIVE_CONNECTION_STATUSES: ["connected", "degraded"],
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  ROOT_TENANT_ID: "1",
  connectionModel: {
    id: "connection.id",
    workspaceId: "connection.workspaceId",
    kind: "connection.kind",
    status: "connection.status",
  },
  contactModel: { workspaceId: "contact.workspaceId" },
  tenantModel: { ownerId: "tenant.ownerId" },
  userQuotaModel,
  workspaceMacModel: {},
  workspaceMemberModel: {},
  workspaceModel: {
    id: "workspace.id",
    ownerId: "workspace.ownerId",
    tenantId: "workspace.tenantId",
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: {
    useExisting: vi.fn(async () => ({
      eval: redisEval,
      hset,
      hsetnx,
      hmget,
      // `raiseMany` pipelines its evals; run them through the same mock.
      pipeline: () => {
        const calls: unknown[][] = []
        const pipeline = {
          eval: (...args: unknown[]) => {
            calls.push(args)
            return pipeline
          },
          exec: async () =>
            await Promise.all(
              calls.map(async (args) => [null, await redisEval(...args)]),
            ),
        }
        return pipeline
      },
    })),
  },
  distributedStore: {
    get: vi.fn(async () => null),
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  },
  invalidateCacheByTags: vi.fn(async () => undefined),
  distributedLock: { runExclusive },
  isLockAcquisitionError: (err: unknown, key?: string) =>
    err instanceof Error && err.message === `busy:${key}`,
}))

vi.mock("../src/keys", () => ({ isCloud: vi.fn(() => true) }))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@chatbotx.io/database/repositories/tenant", () => ({
  tenantRepository: {
    findById: tenantFindById,
    findByOwner: tenantFindByOwner,
    countSubAccounts,
  },
}))

vi.mock("@chatbotx.io/database/repositories/workspace-mac", () => ({
  workspaceMacRepository: { sumForTenant, sumForOwner },
}))

const { distributedStore } = await import("@chatbotx.io/redis")
const { userQuotaService } = await import("../src/user-quota/service")

beforeEach(() => {
  vi.clearAllMocks()
  findFirstUserQuota.mockResolvedValue({
    macUsed: 10,
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-02-01T00:00:00Z"),
    monthlyBotMessagesUsed: 4,
    monthlyBotMessagesPeriodStart: new Date("2026-01-01T00:00:00Z"),
  })
  tenantFindById.mockResolvedValue(undefined)
  tenantFindByOwner.mockResolvedValue(undefined)
  sumForTenant.mockResolvedValue(0)
  vi.spyOn(
    userQuotaService,
    "countDistinctTeamMembersForOwner",
  ).mockImplementation(countDistinctTeamMembersForOwner)
})

describe("reconcileOwnerAfterTeardown", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("reconciles a root owner against only the owner's self usage", async () => {
    const selfUsage = vi
      .spyOn(userQuotaService, "reconcileUserSelfUsage")
      .mockResolvedValue(undefined)
    tenantFindByOwner.mockResolvedValueOnce(undefined)
    const ownerPool = vi.spyOn(userQuotaService, "reconcileOwnerPoolUsage")

    await userQuotaService.reconcileOwnerAfterTeardown("owner-1")

    expect(selfUsage).toHaveBeenCalledWith("owner-1")
    expect(ownerPool).not.toHaveBeenCalled()
  })

  test("reconciles an active reseller owner against the tenant pool", async () => {
    const selfUsage = vi.spyOn(userQuotaService, "reconcileUserSelfUsage")
    const ownerPool = vi
      .spyOn(userQuotaService, "reconcileOwnerPoolUsage")
      .mockResolvedValue(undefined)
    tenantFindByOwner.mockResolvedValueOnce({
      id: "tenant-1",
      ownerId: "owner-1",
      status: "active",
    })

    await userQuotaService.reconcileOwnerAfterTeardown("owner-1")

    expect(ownerPool).toHaveBeenCalledWith("owner-1", "tenant-1")
    // Self counts written first would sit in the pool row while the lock is busy.
    expect(selfUsage).not.toHaveBeenCalled()
  })

  test("reconciles a sub-account owner's own row as well as the pool", async () => {
    const selfUsage = vi
      .spyOn(userQuotaService, "reconcileUserSelfUsage")
      .mockResolvedValue(undefined)
    const ownerPool = vi
      .spyOn(userQuotaService, "reconcileOwnerPoolUsage")
      .mockResolvedValue(undefined)
    tenantFindById.mockResolvedValueOnce({
      id: "tenant-1",
      ownerId: "reseller-owner",
      status: "active",
    })

    await userQuotaService.reconcileOwnerAfterTeardown("sub-1", "tenant-1")

    expect(selfUsage).toHaveBeenCalledWith("sub-1")
    expect(ownerPool).toHaveBeenCalledWith("reseller-owner", "tenant-1")
  })

  test("uses the reseller tenant rather than the root tenant for root-owned workspaces", async () => {
    const ownerPool = vi
      .spyOn(userQuotaService, "reconcileOwnerPoolUsage")
      .mockResolvedValue(undefined)
    tenantFindByOwner.mockResolvedValueOnce({
      id: "reseller-tenant",
      ownerId: "reseller-owner",
      status: "active",
    })

    await userQuotaService.reconcileOwnerAfterTeardown("reseller-owner", "1")

    expect(ownerPool).toHaveBeenCalledWith("reseller-owner", "reseller-tenant")
  })
})

describe("reconcileOwnerAfterTeardown when the usage lock is busy", () => {
  const activeTenant = {
    id: "tenant-1",
    ownerId: "owner-1",
    status: "active",
  }

  beforeEach(() => {
    tenantFindByOwner.mockResolvedValue(activeTenant)
  })

  test("leaves the pool recount to the sync instead of failing the teardown", async () => {
    runExclusive.mockRejectedValueOnce(new Error("busy:quota-usage:owner-1"))

    await expect(
      userQuotaService.reconcileOwnerAfterTeardown("owner-1"),
    ).resolves.toBeUndefined()

    expect(sumForTenant).not.toHaveBeenCalled()
    // Not even the owner's own counts: the row keeps the pool's.
    expect(dbInsert).not.toHaveBeenCalled()
  })

  test("still surfaces any other failure", async () => {
    runExclusive.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      userQuotaService.reconcileOwnerAfterTeardown("owner-1"),
    ).rejects.toThrow("redis down")
  })
})

describe("reconcileOwnerPoolUsage", () => {
  beforeEach(() => {
    tenantFindByOwner.mockResolvedValue({
      id: "tenant-1",
      ownerId: "owner-1",
      status: "active",
    })
  })

  test("writes the owner's own counts once the tenant is suspended", async () => {
    tenantFindByOwner.mockResolvedValue({
      id: "tenant-1",
      ownerId: "owner-1",
      status: "suspended",
    })
    const selfUsage = vi
      .spyOn(userQuotaService, "reconcileUserSelfUsage")
      .mockResolvedValue(undefined)

    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-1")

    expect(selfUsage).toHaveBeenCalledWith("owner-1")
    // The publish path has no later invalidate of its own.
    expect(distributedStore.delete).toHaveBeenCalled()
    expect(sumForTenant).not.toHaveBeenCalled()
    expect(dbInsert).not.toHaveBeenCalled()
  })

  test("writes nothing for a tenant that is not the owner's pool", async () => {
    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-2")

    expect(sumForTenant).not.toHaveBeenCalled()
    expect(dbInsert).not.toHaveBeenCalled()
  })

  test("counts the tenant's workspaces plus the owner's root workspaces as one pool", async () => {
    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-1")

    expect(sumForTenant).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      poolOwnerId: "owner-1",
      periodStart: new Date("2026-01-01T00:00:00Z"),
    })
    const wheres = dbSelect.mock.results
      .map((r) => r.value)
      .flatMap((b) => b.where.mock.calls.map((c: unknown[]) => c[0]))
    expect(wheres[0]).toEqual({
      or: [
        { eq: ["workspace.tenantId", "tenant-1"] },
        {
          and: [
            { eq: ["workspace.tenantId", "1"] },
            { eq: ["workspace.ownerId", "owner-1"] },
          ],
        },
      ],
    })
  })

  test("recounts sub-accounts into the row and the live counter", async () => {
    countSubAccounts.mockResolvedValueOnce(7)

    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-1")

    expect(countSubAccounts).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      ownerId: "owner-1",
    })
    const call = dbInsert.mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>
      onConflictDoUpdate: ReturnType<typeof vi.fn>
    }
    expect(call.values.mock.calls[0]?.[0]).toMatchObject({
      userId: "owner-1",
      subAccountsUsed: 7,
    })
    expect(call.onConflictDoUpdate.mock.calls[0]?.[0].set).toMatchObject({
      subAccountsUsed: 7,
    })
    expect(hset).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      "subAccounts",
      "7",
    )
  })

  test("sums only the stamped month while a reset is due, so it cannot add two months", async () => {
    findFirstUserQuota.mockResolvedValue({
      macUsed: 10,
      periodStart: new Date("2026-02-01T00:00:00Z"),
      periodEnd: new Date("2026-03-01T00:00:00Z"),
      monthlyBotMessagesUsed: 4,
      monthlyBotMessagesPeriodStart: new Date("2026-01-01T00:00:30Z"),
    })

    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-1")

    expect(sumForTenant).toHaveBeenCalledTimes(1)
    expect(sumForTenant).toHaveBeenCalledWith(
      expect.objectContaining({
        periodStart: new Date("2026-01-01T00:00:00Z"),
      }),
    )
  })

  test("sums the current usage month of a pool that was never stamped", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-20T00:00:00Z") })
    findFirstUserQuota.mockResolvedValue({
      macUsed: 0,
      periodStart: null,
      periodEnd: null,
      monthlyBotMessagesUsed: 0,
      monthlyBotMessagesPeriodStart: null,
    })

    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-1")
    vi.useRealTimers()

    // Anchored on the sign-up day.
    expect(sumForTenant).toHaveBeenCalledWith(
      expect.objectContaining({
        periodStart: new Date("2026-03-15T00:00:00Z"),
      }),
    )
  })

  test("does not restore MAC after a usage reset races the reconcile", async () => {
    await userQuotaService.reconcileOwnerPoolUsage("owner-1", "tenant-1")

    const builder = dbInsert.mock.results.at(-1)?.value
    const conflict = builder?.onConflictDoUpdate.mock.calls[0]?.[0] as {
      set: { macUsed: { sql: string } }
    }
    expect(conflict.set.macUsed.sql).toContain("WHEN ?")
    expect(conflict.set.macUsed.sql).toContain("ELSE ?")
  })

  test("delegates a period-mismatched live MAC raise to the atomic Redis guard", async () => {
    redisEval.mockResolvedValueOnce(0)

    await userQuotaService.raiseLiveMac({
      userId: "owner-1",
      value: 17,
      periodIso: "2026-02-01T00:00:00.000Z",
    })

    expect(redisEval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      expect.any(String),
      "macPeriodStart",
      "2026-02-01T00:00:00.000Z",
      "mac",
      "17",
    )
  })
})

describe("reconcileUserSelfUsage", () => {
  test("assigns counts directly (not GREATEST) via onConflictDoUpdate", async () => {
    await userQuotaService.reconcileUserSelfUsage("user-1")

    const call = dbInsert.mock.results.find((r) => r.value)?.value as {
      onConflictDoUpdate: ReturnType<typeof vi.fn>
    }
    expect(call.onConflictDoUpdate).toHaveBeenCalled()
    const arg = call.onConflictDoUpdate.mock.calls[0]?.[0] as {
      set: Record<string, unknown>
    }
    // Assigned directly as plain numbers, never a GREATEST(...) sql fragment.
    expect(typeof arg.set.contactsUsed).toBe("number")
    expect(typeof arg.set.teamMembersUsed).toBe("number")
    expect(typeof arg.set.workspacesUsed).toBe("number")
    expect(typeof arg.set.channelsUsed).toBe("number")
  })

  // Relocated from apps/worker/__tests__/sync-user-quota-reconcile.test.ts,
  // which can no longer see the upsert now that it mocks the service.
  test("writes the recomputed count even when LOWER than the stored value (deletions free slots)", async () => {
    // Source-of-truth counts after deletions: [contacts, workspaces, channels].
    countResults.push(3, 2, 4)
    countDistinctTeamMembersForOwner.mockResolvedValue(1)
    // The stored row previously held higher (high-water) values.
    findFirstUserQuota.mockResolvedValue({
      macUsed: 0,
      periodStart: null,
      periodEnd: null,
      monthlyBotMessagesPeriodStart: null,
    })

    await userQuotaService.reconcileUserSelfUsage("user-1")

    const call = dbInsert.mock.results.find((r) => r.value)?.value as {
      onConflictDoUpdate: ReturnType<typeof vi.fn>
    }
    const arg = call.onConflictDoUpdate.mock.calls[0]?.[0] as {
      set: Record<string, unknown>
    }
    expect(arg.set.contactsUsed).toBe(3)
    expect(arg.set.teamMembersUsed).toBe(1)
    expect(arg.set.workspacesUsed).toBe(2)
    expect(arg.set.channelsUsed).toBe(4)

    // The live Redis counter mirrors the current count, not the stale values.
    expect(hset.mock.calls[0]).toEqual([
      expect.any(String),
      "contacts",
      "3",
      "teamMembers",
      "1",
      "workspaces",
      "2",
      "channels",
      "4",
    ])
  })

  test("counts a human shared across workspaces once", async () => {
    // Two workspaces with the owner and one shared teammate produce four
    // membership rows but only two distinct people.
    countResults.push(0, 2, 0)
    countDistinctTeamMembersForOwner.mockResolvedValue(2)

    await userQuotaService.reconcileUserSelfUsage("user-1")

    expect(countDistinctTeamMembersForOwner).toHaveBeenCalledWith("user-1")
    const call = dbInsert.mock.results.find((r) => r.value)?.value as {
      onConflictDoUpdate: ReturnType<typeof vi.fn>
    }
    const arg = call.onConflictDoUpdate.mock.calls[0]?.[0] as {
      set: Record<string, unknown>
    }
    expect(arg.set.teamMembersUsed).toBe(2)
  })

  test("writes increases too (count grew since last sync)", async () => {
    countResults.push(42, 3, 5)
    countDistinctTeamMembersForOwner.mockResolvedValue(7)

    await userQuotaService.reconcileUserSelfUsage("user-2")

    const call = dbInsert.mock.results.find((r) => r.value)?.value as {
      onConflictDoUpdate: ReturnType<typeof vi.fn>
    }
    const arg = call.onConflictDoUpdate.mock.calls[0]?.[0] as {
      set: Record<string, unknown>
    }
    expect(arg.set.contactsUsed).toBe(42)
    expect(arg.set.teamMembersUsed).toBe(7)
    expect(arg.set.workspacesUsed).toBe(3)
    expect(arg.set.channelsUsed).toBe(5)
  })

  test("hset field list has no `mac` field on the self-reconcile path", async () => {
    await userQuotaService.reconcileUserSelfUsage("user-1")

    const hsetArgs = hset.mock.calls[0] as unknown[]
    const fields = hsetArgs.slice(1).filter((_, i) => i % 2 === 0)
    expect(fields).toEqual([
      "contacts",
      "teamMembers",
      "workspaces",
      "channels",
    ])
    expect(fields).not.toContain("mac")
  })
})

describe("getUsageMarkers", () => {
  test("returns null for a user that no longer exists", async () => {
    findFirstUser.mockResolvedValueOnce(undefined as never)

    await expect(userQuotaService.getUsageMarkers("gone")).resolves.toBeNull()
  })

  test("returns the usage month markers with the sign-up date", async () => {
    await expect(userQuotaService.getUsageMarkers("user-1")).resolves.toEqual({
      createdAt: new Date("2025-06-15T00:00:00Z"),
      macUsed: 10,
      monthlyBotMessagesUsed: 4,
      periodStart: new Date("2026-01-01T00:00:00Z"),
      periodEnd: new Date("2026-02-01T00:00:00Z"),
      usageStart: new Date("2026-01-01T00:00:00Z"),
    })
  })

  test("returns zeroed/null markers when no quota row exists yet", async () => {
    findFirstUserQuota.mockResolvedValue(undefined)

    await expect(
      userQuotaService.getUsageMarkers("user-1"),
    ).resolves.toMatchObject({
      macUsed: 0,
      monthlyBotMessagesUsed: 0,
      periodStart: null,
      periodEnd: null,
      usageStart: null,
    })
  })
})

describe("raiseMacUsed", () => {
  test("upserts a monotonic MAC value pinned to the usage month", async () => {
    const usageStart = new Date("2026-01-01T00:00:00Z")
    await userQuotaService.raiseMacUsed({
      userId: "user-1",
      value: 42,
      usageStart,
    })

    const call = dbInsert.mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>
      onConflictDoUpdate: ReturnType<typeof vi.fn>
    }
    expect(call.values).toHaveBeenCalledWith(
      expect.objectContaining({
        macUsed: 42,
        monthlyBotMessagesPeriodStart: usageStart,
        userId: "user-1",
      }),
    )
    expect(call.onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        setWhere: {
          eq: ["monthlyBotMessagesPeriodStart-column", usageStart],
        },
      }),
    )
  })
})

describe("resetUsageMonth", () => {
  const input = {
    userId: "user-1",
    previousStart: new Date("2026-01-01T00:00:00Z"),
    usageStart: new Date("2026-02-01T00:00:00Z"),
    macUsed: 2,
  }

  test("restarts both counters in one UPDATE guarded by the old stamp, then Redis", async () => {
    await expect(userQuotaService.resetUsageMonth(input)).resolves.toBe(true)

    expect(dbUpdate).toHaveBeenCalledTimes(1)
    expect(updateBuilder.set).toHaveBeenCalledWith(
      expect.objectContaining({
        macUsed: 2,
        monthlyBotMessagesUsed: 0,
        monthlyAiCreditsUsed: 0,
        monthlyBotMessagesPeriodStart: input.usageStart,
      }),
    )
    // Exactly these columns: the lifetime `botMessagesUsed` and `aiCreditUsed`
    // never restart.
    const [values] = updateBuilder.set.mock.calls[0] as [object]
    expect(Object.keys(values).sort()).toEqual([
      "macUsed",
      "monthlyAiCreditPlanOverUsed",
      "monthlyAiCreditsUsed",
      "monthlyBotMessagesPeriodStart",
      "monthlyBotMessagesUsed",
      "updatedAt",
    ])
    expect(updateBuilder.where).toHaveBeenCalledWith({
      and: [
        { eq: ["userId-column", "user-1"] },
        {
          eq: ["monthlyBotMessagesPeriodStart-column", input.previousStart],
        },
      ],
    })
    // Compare-and-set on the old stamp.
    expect(redisEval).toHaveBeenCalledWith(
      expect.stringContaining("~= ARGV[2]"),
      1,
      expect.any(String),
      "macPeriodStart",
      "2026-01-01T00:00:00.000Z",
      "2026-02-01T00:00:00.000Z",
      "2",
      "0",
    )
    expect(updateBuilder.returning.mock.invocationCallOrder[0]).toBeLessThan(
      redisEval.mock.invocationCallOrder[0] as number,
    )
  })

  test("marks the live hash with the old stamp before the UPDATE", async () => {
    updateBuilder.returning.mockRejectedValueOnce(new Error("crash"))

    await expect(userQuotaService.resetUsageMonth(input)).rejects.toThrow(
      "crash",
    )

    expect(hsetnx).toHaveBeenCalledWith(
      expect.any(String),
      "macPeriodStart",
      "2026-01-01T00:00:00.000Z",
    )
    expect(hsetnx.mock.invocationCallOrder[0]).toBeLessThan(
      dbUpdate.mock.invocationCallOrder[0] as number,
    )
    expect(redisEval).not.toHaveBeenCalled()
  })

  test("leaves Redis counters alone when another worker already reset", async () => {
    updateBuilder.returning.mockResolvedValueOnce([])

    await expect(userQuotaService.resetUsageMonth(input)).resolves.toBe(false)

    expect(redisEval).not.toHaveBeenCalled()
    expect(hset).not.toHaveBeenCalled()
  })
})

describe("sumUsageLedger", () => {
  const periodStart = new Date("2026-02-01T10:00:45Z")
  const truncated = new Date("2026-02-01T10:00:00Z")

  test("sums a user's own rows of exactly that month", async () => {
    sumForOwner.mockResolvedValueOnce(3)

    await expect(
      userQuotaService.sumUsageLedger({
        userId: "user-1",
        tenantId: null,
        periodStart,
      }),
    ).resolves.toBe(3)

    expect(sumForOwner).toHaveBeenCalledWith({
      ownerId: "user-1",
      periodStart: truncated,
    })
    expect(sumForTenant).not.toHaveBeenCalled()
  })

  test("sums the tenant pool's rows for a reseller", async () => {
    await userQuotaService.sumUsageLedger({
      userId: "owner-1",
      tenantId: "tenant-1",
      periodStart,
    })

    expect(sumForTenant).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      poolOwnerId: "owner-1",
      periodStart: truncated,
    })
  })
})

describe("listUsageResetDueUserIds", () => {
  const conditions = () => {
    const where = selectBuilder.where.mock.calls.at(-1) as unknown as [
      {
        and: [unknown, { or: { isNull?: string; sql?: string }[] }]
      },
    ]
    return where[0].and
  }

  const page = async (afterUserId: string | null) => {
    const limit = vi.fn(async () => [{ userId: "7" }])
    const orderBy = vi.fn(() => ({ limit }))
    selectBuilder.where.mockReturnValueOnce({ orderBy })
    const ids = await userQuotaService.listUsageResetDueUserIds({
      afterUserId,
      limit: 500,
    })
    return { ids, limit, orderBy }
  }

  test("reads one page ordered by user id", async () => {
    const { ids, limit, orderBy } = await page(null)

    expect(ids).toEqual(["7"])
    expect(orderBy).toHaveBeenCalledWith("userId-column")
    expect(limit).toHaveBeenCalledWith(500)
    expect(conditions()[0]).toBeUndefined()
  })

  test("continues after the previous page", async () => {
    await page("5")

    expect(conditions()[0]).toEqual({ gt: ["userId-column", "5"] })
  })

  test("covers unstamped rows, a month gone by, and a new period", async () => {
    await page(null)

    const [unstamped, ...rules] = conditions()[1].or
    expect(unstamped).toEqual({
      isNull: "monthlyBotMessagesPeriodStart-column",
    })
    expect(rules).toEqual([
      {
        sql: "? + interval '1 month' <= now()",
        values: ["monthlyBotMessagesPeriodStart-column"],
      },
      {
        sql: "date_trunc('minute', ?) > ?",
        values: ["periodStart-column", "monthlyBotMessagesPeriodStart-column"],
      },
    ])
  })
})

describe("live usage", () => {
  test("reads the live MAC count with its stamp", async () => {
    hmget.mockResolvedValueOnce(["4", "2026-01-01T00:00:00.000Z"])

    await expect(userQuotaService.getLiveMacState("user-1")).resolves.toEqual({
      mac: "4",
      stamp: "2026-01-01T00:00:00.000Z",
    })
  })

  test.each([
    [null, ""],
    ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
  ])("adopts the live count only while the stamp is still %s", async (expectedStamp, argument) => {
    redisEval.mockResolvedValueOnce("4" as never)

    await expect(
      userQuotaService.adoptLiveUsage({
        userId: "user-1",
        expectedStamp,
        usageStart: new Date("2026-02-01T00:00:00Z"),
      }),
    ).resolves.toBe("4")

    expect(redisEval).toHaveBeenCalledWith(
      expect.stringContaining("~= ARGV[2]"),
      1,
      expect.stringContaining("user-1"),
      "macPeriodStart",
      argument,
      "2026-02-01T00:00:00.000Z",
    )
    expect(hset).not.toHaveBeenCalled()
  })

  test("resolves null when the script returns no count", async () => {
    redisEval.mockResolvedValueOnce(null as never)

    await expect(
      userQuotaService.adoptLiveUsage({
        userId: "user-1",
        expectedStamp: null,
        usageStart: new Date("2026-02-01T00:00:00Z"),
      }),
    ).resolves.toBeNull()
  })
})

describe("stampUsageMonth", () => {
  test("stamps an unstamped row without touching the counters", async () => {
    const usageStart = new Date("2026-02-01T00:00:00Z")

    await userQuotaService.stampUsageMonth("user-1", usageStart)

    const values = updateBuilder.set.mock.calls[0]?.[0] as object
    expect(values).not.toHaveProperty("macUsed")
    expect(values).not.toHaveProperty("monthlyBotMessagesUsed")
    expect(values).not.toHaveProperty("monthlyAiCreditsUsed")
    expect(updateBuilder.where).toHaveBeenCalledWith({
      and: [
        { eq: ["userId-column", "user-1"] },
        { isNull: "monthlyBotMessagesPeriodStart-column" },
      ],
    })
  })
})
