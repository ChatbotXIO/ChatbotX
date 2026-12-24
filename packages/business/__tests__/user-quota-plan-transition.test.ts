import { beforeEach, describe, expect, test, vi } from "vitest"

// The service's plan-transition surface: the frozen lifetime count, the next
// reset date, the forced restart, the own-MAC recount and the one-off cleanup.

const {
  quotaRow,
  findFirstUserQuota,
  findByOwner,
  defaultPlan,
  sumForTenant,
  sumForOwner,
  updateSet,
  updateWhere,
  updateReturning,
  redis,
  cacheDelete,
  selectQuery,
  runExclusive,
} = vi.hoisted(() => {
  const quotaRow = { current: null as Record<string, unknown> | null }
  return {
    quotaRow,
    defaultPlan: vi.fn(async () => null as Record<string, unknown> | null),
    findFirstUserQuota: vi.fn(async () => quotaRow.current),
    findByOwner: vi.fn(
      async () => undefined as { id: string; status: string } | undefined,
    ),
    sumForTenant: vi.fn(async () => 50),
    sumForOwner: vi.fn(async () => 7),
    updateSet: vi.fn(),
    updateWhere: vi.fn(),
    updateReturning: vi.fn(async () => [{ userId: "user-1" }]),
    redis: {
      eval: vi.fn(async () => 1),
      hsetnx: vi.fn(async () => 1),
      hdel: vi.fn(async () => 1),
    },
    cacheDelete: vi.fn(async () => undefined),
    selectQuery: vi.fn(),
    runExclusive: vi.fn(({ fn }: { fn: () => Promise<unknown> }) => fn()),
  }
})

vi.mock("@chatbotx.io/database/client", () => {
  const builder = {
    set: (values: unknown) => {
      updateSet(values)
      return builder
    },
    where: (condition: unknown) => {
      updateWhere(condition)
      return builder
    },
    returning: updateReturning,
  }
  const select = () => {
    const query: Record<string, unknown> = {}
    const chain = {
      from: () => chain,
      where: (where: unknown) => {
        query.where = where
        return chain
      },
      orderBy: (orderBy: unknown) => {
        query.orderBy = orderBy
        return chain
      },
      limit: (limit: number) => {
        selectQuery({ ...query, limit })
        return Promise.resolve([])
      },
    }
    return chain
  }
  return {
    db: {
      select,
      update: () => builder,
      query: {
        userQuotaModel: { findFirst: findFirstUserQuota },
        userModel: {
          findFirst: vi.fn(async () => ({
            createdAt: new Date("2025-06-20T00:00:00Z"),
          })),
        },
      },
    },
    and: (...args: unknown[]) => ({ and: args }),
    count: vi.fn(),
    countDistinct: vi.fn(),
    eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
    gt: (a: unknown, b: unknown) => ({ gt: [a, b] }),
    inArray: vi.fn(),
    isNotNull: (a: unknown) => ({ isNotNull: a }),
    isNull: (a: unknown) => ({ isNull: a }),
    or: vi.fn(),
    sql: () => "sql",
  }
})

vi.mock("@chatbotx.io/database/schema", () => ({
  ROOT_TENANT_ID: "1",
  userQuotaModel: {
    userId: "userId",
    planStatus: "planStatus",
    botMessagesLimit: "botMessagesLimit",
    botMessagesUsed: "botMessagesUsed",
    botMessagesTopUpGranted: "botMessagesTopUpGranted",
    monthlyBotMessagesPeriodStart: "stamp",
  },
  contactModel: {},
  connectionModel: {},
  workspaceMemberModel: {},
  workspaceModel: {},
}))

vi.mock("@chatbotx.io/database/repositories/tenant", () => ({
  tenantRepository: { findByOwner },
}))
vi.mock("@chatbotx.io/database/repositories/workspace-mac", () => ({
  workspaceMacRepository: { sumForTenant, sumForOwner },
}))
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: vi.fn(async () => redis) },
  distributedLock: { runExclusive },
  distributedStore: {
    get: defaultPlan,
    put: vi.fn(async () => undefined),
    delete: cacheDelete,
  },
}))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("../src/user/entitlements", () => ({
  isBillingEnabled: vi.fn(async () => true),
}))

const { userQuotaService } = await import("../src/user-quota/service")

// The live-counter store has its own tests; here only whether it is called.
const storeConsume = vi.fn(async () => true)
Object.assign(
  (userQuotaService as unknown as { store: Record<string, unknown> }).store,
  { consume: storeConsume },
)

const date = (value: string) => new Date(value)

const row = (overrides: Record<string, unknown> = {}) => ({
  userId: "user-1",
  planStatus: "active",
  botMessagesLimit: null,
  macUsed: 40,
  monthlyBotMessagesUsed: 9,
  periodStart: date("2026-03-10T00:00:00Z"),
  periodEnd: date("2026-04-10T00:00:00Z"),
  monthlyBotMessagesPeriodStart: date("2026-03-10T00:00:00Z"),
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: date("2026-03-20T00:00:00Z") })
  quotaRow.current = row()
  updateReturning.mockResolvedValue([{ userId: "user-1" }])
  findByOwner.mockResolvedValue(undefined)
  defaultPlan.mockResolvedValue(null)
})

describe("incrementBy botMessages", () => {
  test("keeps the unused lifetime messages across capped, uncapped and capped again", async () => {
    let used = 0
    storeConsume.mockImplementation(((
      _id: string,
      _metric: string,
      count: number,
    ) => {
      used += count
      return Promise.resolve(true)
    }) as never)
    const send = (botMessagesLimit: number | null) => {
      quotaRow.current = row({ botMessagesLimit })
      return userQuotaService.incrementBy("user-1", "botMessages", 30)
    }

    await send(100)
    const unused = 100 - used
    await send(null)
    await send(null)

    expect(100 - used).toBe(unused)
    await send(100)
    expect(100 - used).toBe(unused - 30)
  })

  test.each([
    ["no quota row", null],
    ["no plan", row({ planStatus: null })],
  ])("counts a user with %s", async (_label, quota) => {
    quotaRow.current = quota

    await userQuotaService.incrementBy("user-1", "botMessages", 1)

    expect(storeConsume).toHaveBeenCalledWith("user-1", "botMessages", 1)
  })

  test("follows the default plan for a row without a plan of its own", async () => {
    quotaRow.current = row({ planStatus: null })
    defaultPlan.mockResolvedValue({ botMessagesLimit: null })

    await userQuotaService.incrementBy("user-1", "botMessages", 1)

    expect(storeConsume).not.toHaveBeenCalled()
  })

  test("freezes each level on its own cap", async () => {
    const level = userQuotaService.forUser("user-1")
    await level.incrementBy("botMessages", 1)
    expect(storeConsume).not.toHaveBeenCalled()

    quotaRow.current = row({ botMessagesLimit: 100 })
    await level.incrementBy("botMessages", 1)
    expect(storeConsume).toHaveBeenCalledTimes(1)
  })

  test("still counts monthly messages without a lifetime cap", async () => {
    await userQuotaService.incrementBy("user-1", "monthlyBotMessages", 1)

    expect(storeConsume).toHaveBeenCalledWith("user-1", "monthlyBotMessages", 1)
  })
})

describe("getNextUsageReset", () => {
  test("is the end of the running billing month", async () => {
    await expect(userQuotaService.getNextUsageReset("user-1")).resolves.toEqual(
      date("2026-04-10T00:00:00Z"),
    )
  })

  test("is monthly from the account creation day without a quota row", async () => {
    quotaRow.current = null

    await expect(userQuotaService.getNextUsageReset("user-1")).resolves.toEqual(
      date("2026-04-20T00:00:00Z"),
    )
  })
})

describe("restartMonthlyUsage", () => {
  test("restarts on a month that starts before the stamp", async () => {
    // An offline payment dated in the past.
    quotaRow.current = row({
      periodStart: date("2026-03-01T00:00:00Z"),
      periodEnd: date("2026-04-01T00:00:00Z"),
    })

    await expect(userQuotaService.restartMonthlyUsage("user-1")).resolves.toBe(
      true,
    )

    expect(sumForOwner).toHaveBeenCalledWith({
      ownerId: "user-1",
      periodStart: date("2026-03-01T00:00:00Z"),
    })
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        macUsed: 7,
        monthlyBotMessagesUsed: 0,
        monthlyBotMessagesPeriodStart: date("2026-03-01T00:00:00Z"),
      }),
    )
  })

  test("changes nothing once the stamp is the month's start", async () => {
    quotaRow.current = row({
      monthlyBotMessagesPeriodStart: date("2026-03-10T00:00:42Z"),
    })

    await expect(userQuotaService.restartMonthlyUsage("user-1")).resolves.toBe(
      false,
    )

    expect(updateSet).not.toHaveBeenCalled()
  })

  test("restarts a row that was never stamped", async () => {
    quotaRow.current = row({ monthlyBotMessagesPeriodStart: null })

    await expect(userQuotaService.restartMonthlyUsage("user-1")).resolves.toBe(
      true,
    )

    expect(updateWhere).toHaveBeenCalledWith({
      and: [{ eq: ["userId", "user-1"] }, { isNull: "stamp" }],
    })
    expect(redis.hsetnx).toHaveBeenCalledWith(
      expect.any(String),
      "macPeriodStart",
      "",
    )
  })

  test("sums the pool of an active reseller", async () => {
    quotaRow.current = row({ monthlyBotMessagesPeriodStart: null })
    findByOwner.mockResolvedValue({ id: "tenant-1", status: "active" })

    await userQuotaService.restartMonthlyUsage("user-1")

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ macUsed: 50 }),
    )
  })
})

describe("restartMonthlyUsage for an ex-reseller", () => {
  test("counts their own workspaces, not the pool", async () => {
    quotaRow.current = row({ monthlyBotMessagesPeriodStart: null })
    findByOwner.mockResolvedValue({ id: "tenant-1", status: "suspended" })

    await userQuotaService.restartMonthlyUsage("user-1")

    expect(sumForOwner).toHaveBeenCalled()
    expect(sumForTenant).not.toHaveBeenCalled()
  })
})

describe("recountOwnMac", () => {
  test("assigns the owner's own ledger sum, lower than the pool count", async () => {
    findByOwner.mockResolvedValue({ id: "tenant-1", status: "suspended" })

    await userQuotaService.recountOwnMac("user-1")

    expect(sumForOwner).toHaveBeenCalledWith({
      ownerId: "user-1",
      periodStart: date("2026-03-10T00:00:00Z"),
    })
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ macUsed: 7 }),
    )
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      expect.any(String),
      "macPeriodStart",
      "2026-03-10T00:00:00.000Z",
      "7",
    )
    expect(updateWhere).toHaveBeenCalledWith({
      and: [
        { eq: ["userId", "user-1"] },
        { eq: ["stamp", date("2026-03-10T00:00:00Z")] },
      ],
    })
    // The cached row is what gates read.
    expect(cacheDelete).toHaveBeenCalled()
  })

  test("sums the month being counted, not the one running now", async () => {
    quotaRow.current = row({
      monthlyBotMessagesPeriodStart: date("2026-02-10T00:00:00Z"),
    })

    await userQuotaService.recountOwnMac("user-1")

    expect(sumForOwner).toHaveBeenCalledWith({
      ownerId: "user-1",
      periodStart: date("2026-02-10T00:00:00Z"),
    })
  })

  test("recounts an ex-reseller who has no billing period left", async () => {
    quotaRow.current = row({ periodStart: null, periodEnd: null })
    findByOwner.mockResolvedValue({ id: "tenant-1", status: "suspended" })

    await userQuotaService.recountOwnMac("user-1")

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ macUsed: 7 }),
    )
  })

  test("leaves a tenant owner's count alone without ledger rows", async () => {
    quotaRow.current = row({ periodStart: null, periodEnd: null })
    findByOwner.mockResolvedValue({ id: "tenant-1", status: "suspended" })
    sumForOwner.mockResolvedValueOnce(0)
    sumForTenant.mockResolvedValueOnce(0)

    await userQuotaService.recountOwnMac("user-1")

    expect(updateSet).not.toHaveBeenCalled()
    expect(redis.eval).not.toHaveBeenCalled()
  })

  test("drops to 0 when only sub-accounts were active", async () => {
    quotaRow.current = row({ periodStart: null, periodEnd: null })
    findByOwner.mockResolvedValue({ id: "tenant-1", status: "suspended" })
    sumForOwner.mockResolvedValueOnce(0)

    await userQuotaService.recountOwnMac("user-1")

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ macUsed: 0 }),
    )
  })

  test("leaves the count alone without a ledger", async () => {
    quotaRow.current = row({ periodStart: null, periodEnd: null })

    await userQuotaService.recountOwnMac("user-1")

    expect(updateSet).not.toHaveBeenCalled()
    expect(redis.eval).not.toHaveBeenCalled()
  })

  test("leaves the live counter alone when the month was reset meanwhile", async () => {
    updateReturning.mockResolvedValue([])

    await userQuotaService.recountOwnMac("user-1")

    expect(redis.eval).not.toHaveBeenCalled()
  })
})

describe("the usage lock", () => {
  test.each([
    ["recountOwnMac", () => userQuotaService.recountOwnMac("user-1")],
    [
      "restartMonthlyUsage",
      () => userQuotaService.restartMonthlyUsage("user-1"),
    ],
  ])("%s waits long for it, then rejects without a write", async (_name, call) => {
    const busy = new Error("lock busy")
    runExclusive.mockRejectedValueOnce(busy)

    await expect(call()).rejects.toBe(busy)

    const lock = runExclusive.mock.calls[0]?.[0]
    expect(lock).toMatchObject({
      key: "quota-usage:user-1",
      // Shorter than the wait: a dead holder's lock ends before the wait does.
      timeoutInSeconds: 20,
      retryTimeoutInSeconds: 30,
    })
    expect(findFirstUserQuota).not.toHaveBeenCalled()
    expect(updateSet).not.toHaveBeenCalled()
  })
})

test("the usage lock waits only briefly unless asked to wait", async () => {
  await userQuotaService.withUsageLock("user-1", async () => undefined)

  expect(runExclusive.mock.calls[0]?.[0]).toMatchObject({
    retryTimeoutInSeconds: 5,
  })
})

describe("clearUncappedBotMessages", () => {
  test("only clears a capless plan row without a pack, and drops the live count", async () => {
    await expect(
      userQuotaService.clearUncappedBotMessages("user-1"),
    ).resolves.toBe(true)

    expect(updateWhere).toHaveBeenCalledWith({
      and: [
        { eq: ["userId", "user-1"] },
        { eq: ["botMessagesTopUpGranted", 0] },
        { isNotNull: "planStatus" },
        { isNull: "botMessagesLimit" },
        { gt: ["botMessagesUsed", 0] },
      ],
    })
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ botMessagesUsed: 0 }),
    )
    expect(redis.hdel).toHaveBeenCalledWith(expect.any(String), "botMessages")
    // Again after the write: a read in between can re-seed the old count.
    expect(redis.hdel).toHaveBeenCalledTimes(2)
  })

  test("drops the live count before the write, so a run that dies cannot leave it", async () => {
    updateReturning.mockRejectedValue(new Error("connection lost"))

    await expect(
      userQuotaService.clearUncappedBotMessages("user-1"),
    ).rejects.toThrow("connection lost")

    expect(redis.hdel).toHaveBeenCalledWith(expect.any(String), "botMessages")
  })

  test("reports a row that no longer qualifies", async () => {
    updateReturning.mockResolvedValue([])

    await expect(
      userQuotaService.clearUncappedBotMessages("user-1"),
    ).resolves.toBe(false)
  })
})

describe("listUncappedBotMessageRows", () => {
  test("pages the capless plan rows that still hold a count, by user id", async () => {
    await userQuotaService.listUncappedBotMessageRows({
      afterUserId: "user-0",
      limit: 2,
    })

    expect(selectQuery).toHaveBeenCalledWith({
      where: {
        and: [
          { gt: ["userId", "user-0"] },
          { isNotNull: "planStatus" },
          { isNull: "botMessagesLimit" },
          { gt: ["botMessagesUsed", 0] },
        ],
      },
      orderBy: "userId",
      limit: 2,
    })
  })
})
