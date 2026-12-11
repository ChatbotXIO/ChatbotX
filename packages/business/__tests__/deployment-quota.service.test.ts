import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  enterprise: true,
  license: {
    state: "valid",
    licenseId: "lic-1" as string | null,
    limits: {} as Record<string, number | null>,
    limitPolicies: null as unknown,
  },
  /** Redis hashes by key. */
  hashes: new Map<string, Map<string, string>>(),
}))

vi.mock("../src/keys", () => ({ isEnterprise: () => state.enterprise }))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock("../src/enterprise/license/service", () => ({
  getLicense: async () => state.license,
  isLicenseEntitled: (s: string) => s === "valid" || s === "grace",
}))

const hash = (key: string): Map<string, string> => {
  let h = state.hashes.get(key)
  if (!h) {
    h = new Map()
    state.hashes.set(key, h)
  }
  return h
}
const redisClient = vi.hoisted(() => ({
  hget: vi.fn(),
  hsetnx: vi.fn(),
  hincrby: vi.fn(),
  hmget: vi.fn(),
  hset: vi.fn(),
  del: vi.fn(),
  eval: vi.fn(),
  multi: vi.fn(),
}))
const hsetnx = (key: string, field: string, value: string): number => {
  if (hash(key).has(field)) {
    return 0
  }
  hash(key).set(field, value)
  return 1
}
const hincrby = (key: string, field: string, by: number): number => {
  const next = Number(hash(key).get(field) ?? 0) + by
  hash(key).set(field, String(next))
  return next
}
const hset = (key: string, ...pairs: string[]): number => {
  for (let i = 0; i < pairs.length; i += 2) {
    hash(key).set(pairs[i] as string, pairs[i + 1] as string)
  }
  return pairs.length / 2
}
const admitWithinLimit = (key: string, field: string, limit: number | null) => {
  const raw = hash(key).get(field)
  if (raw === undefined) {
    return { status: "missing" }
  }
  const value = Number(raw)
  if (limit !== null && value >= limit) {
    return { status: "refused" }
  }
  hash(key).set(field, String(value + 1))
  return { status: "admitted", value: value + 1 }
}
const decrementFloor = (key: string, field: string, by: number): number => {
  const next = Math.max(0, Number(hash(key).get(field) ?? 0) - by)
  hash(key).set(field, String(next))
  return next
}

redisClient.hget.mockImplementation((key: string, field: string) =>
  Promise.resolve(hash(key).get(field) ?? null),
)
redisClient.hsetnx.mockImplementation((...args: [string, string, string]) =>
  Promise.resolve(hsetnx(...args)),
)
redisClient.hincrby.mockImplementation((...args: [string, string, number]) =>
  Promise.resolve(hincrby(...args)),
)
redisClient.hmget.mockImplementation((key: string, ...fields: string[]) =>
  Promise.resolve(fields.map((field) => hash(key).get(field) ?? null)),
)
redisClient.hset.mockImplementation((key: string, ...pairs: string[]) =>
  Promise.resolve(hset(key, ...pairs)),
)
// `RAISE_LIVE_COUNTER_LUA`: raise `field` to `value` only when behind, and only
// while the optional period marker still matches.
const raise = (
  key: string,
  periodField: string,
  periodIso: string,
  field: string,
  value: string,
): number => {
  if (periodField !== "" && hash(key).get(periodField) !== periodIso) {
    return 0
  }
  const current = hash(key).get(field)
  if (current === undefined || Number(value) > Number(current)) {
    hash(key).set(field, value)
    return 1
  }
  return 0
}
redisClient.eval.mockImplementation(
  (
    _script: string,
    _keys: number,
    ...args: [string, string, string, string, string]
  ) => Promise.resolve(raise(...args)),
)
redisClient.multi.mockImplementation(() => {
  const ops: (() => unknown)[] = []
  const tx = {
    hset: (key: string, ...pairs: string[]) => {
      ops.push(() => hset(key, ...pairs))
      return tx
    },
    hsetnx: (key: string, field: string, value: string) => {
      ops.push(() => hsetnx(key, field, value))
      return tx
    },
    exec: () => Promise.resolve(ops.map((op) => [null, op()])),
  }
  return tx
})
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: async () => redisClient },
  distributedStore: {
    get: async () => null,
    put: async () => undefined,
    delete: async () => undefined,
    admitWithinLimit: (...args: [string, string, number | null]) =>
      Promise.resolve(admitWithinLimit(...args)),
    decrementFloor: (...args: [string, string, number]) =>
      Promise.resolve(decrementFloor(...args)),
  },
}))

const dbWrites = vi.hoisted(() => ({ insert: vi.fn(), update: vi.fn() }))
vi.mock("@chatbotx.io/database/client", () => {
  const chain = {
    values: () => chain,
    onConflictDoUpdate: async () => undefined,
    set: () => chain,
    where: async () => undefined,
  }
  dbWrites.insert.mockImplementation(() => chain)
  dbWrites.update.mockImplementation(() => chain)
  return {
    db: { insert: dbWrites.insert, update: dbWrites.update },
    eq: vi.fn(),
    sql: vi.fn(),
  }
})
vi.mock("@chatbotx.io/database/schema", () => ({
  deploymentQuotaModel: {
    id: "id",
    workspacesUsed: "workspacesUsed",
    channelsUsed: "channelsUsed",
    teamMembersUsed: "teamMembersUsed",
    contactsUsed: "contactsUsed",
    macUsed: "macUsed",
    botMessagesUsed: "botMessagesUsed",
    monthlyBotMessagesUsed: "monthlyBotMessagesUsed",
  },
}))

const repo = vi.hoisted(() => ({
  find: vi.fn(async () => null as unknown),
  upsertUsage: vi.fn(async () => undefined),
  recordPeriod: vi.fn(async () => undefined),
}))
vi.mock("@chatbotx.io/database/repositories/deployment-quota", () => ({
  deploymentQuotaRepository: repo,
}))

/** Ledger sums by ISO period start. */
const ledgers = vi.hoisted(() => ({
  mac: new Map<string, number>(),
  monthlyBotMessages: new Map<string, number>(),
  lifetimeBotMessages: 0,
}))
vi.mock("@chatbotx.io/database/repositories/workspace-mac", () => ({
  workspaceMacRepository: {
    sumForPeriod: async (periodStart: Date) =>
      ledgers.mac.get(periodStart.toISOString()) ?? 0,
  },
}))
vi.mock(
  "@chatbotx.io/database/repositories/workspace-bot-message-usage",
  () => ({
    workspaceBotMessageUsageRepository: {
      sumForPeriod: async (periodStart: Date) =>
        ledgers.monthlyBotMessages.get(periodStart.toISOString()) ?? 0,
      sumLifetime: async () => ledgers.lifetimeBotMessages,
    },
  }),
)

const userQuotaService = vi.hoisted(() => ({
  countDeploymentUsage: vi.fn(async () => ({
    contactsUsed: 0,
    workspacesUsed: 0,
    channelsUsed: 0,
    teamMembersUsed: 0,
  })),
  countDistinctTeamMembersForDeployment: vi.fn(async () => 0),
}))
vi.mock("../src/user-quota/service", () => ({ userQuotaService }))

const { deploymentQuotaService } = await import(
  "../src/enterprise/license/deployment-quota.service"
)

const LIVE_KEY = "deployment-quota-live:deployment"
const OCTOBER = new Date("2026-10-01T00:00:00.000Z")
const NOVEMBER = new Date("2026-11-01T00:00:00.000Z")
const DECEMBER = new Date("2026-12-01T00:00:00.000Z")

const storedRow = (overrides: Record<string, unknown> = {}) => ({
  id: "deployment",
  workspacesUsed: 0,
  channelsUsed: 0,
  teamMembersUsed: 0,
  contactsUsed: 0,
  macUsed: 0,
  botMessagesUsed: 0,
  monthlyBotMessagesUsed: 0,
  periodStart: null,
  periodEnd: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  state.enterprise = true
  state.license = {
    state: "valid",
    licenseId: "lic-1",
    limits: {},
    limitPolicies: null,
  }
  state.hashes.clear()
  ledgers.mac.clear()
  ledgers.monthlyBotMessages.clear()
  ledgers.lifetimeBotMessages = 0
  repo.find.mockResolvedValue(null)
})

describe("getQuota: license limit overlay", () => {
  test("gate = hard ceiling; a tampered row or Redis value cannot raise a limit", async () => {
    state.license.limits = { maxWorkspaces: 2, maxMonthlyActiveContacts: 100 }
    repo.find.mockResolvedValue({
      ...storedRow({ workspacesUsed: 1 }),
      // Not columns of the table, but a hand-edited row must still be ignored.
      workspacesLimit: 9999,
      macLimit: 9999,
    })
    hash("deployment-quota:deployment").set("workspacesLimit", "9999")

    const quota = await deploymentQuotaService.getQuota()

    expect(quota?.workspacesLimit).toBe(2)
    expect(quota?.macLimit).toBe(110)
    expect(quota?.workspacesUsed).toBe(1)
    expect(quota?.channelsLimit).toBeNull()
    expect(quota?.contactsLimit).toBeNull()
  })

  test("custom policies move the ceiling", async () => {
    state.license.limits = { maxMonthlyActiveContacts: 100 }
    state.license.limitPolicies = {
      maxMonthlyActiveContacts: { warnAtPercent: 50, hardAtPercent: 150 },
    }
    expect((await deploymentQuotaService.getQuota())?.macLimit).toBe(150)
  })

  test("derives the current UTC calendar month", async () => {
    const quota = await deploymentQuotaService.getQuota()
    expect(quota?.periodStart?.getUTCDate()).toBe(1)
    expect(quota?.periodStart?.getUTCHours()).toBe(0)
    expect(quota?.periodEnd?.getTime()).toBeGreaterThan(
      quota?.periodStart?.getTime() ?? 0,
    )
  })

  test.each([
    "expired",
    "missing",
    "invalid",
  ])("a %s license yields no limits", async (licenseState) => {
    state.license = {
      state: licenseState,
      licenseId: "lic-1",
      limits: { maxWorkspaces: 1, maxChannels: 1 },
      limitPolicies: null,
    }
    const quota = await deploymentQuotaService.getQuota()
    expect(quota?.workspacesLimit).toBeNull()
    expect(quota?.channelsLimit).toBeNull()
    await expect(
      deploymentQuotaService.hasCapacity("workspaces"),
    ).resolves.toBe(true)
  })

  test("a resource at its hard ceiling has no capacity", async () => {
    state.license.limits = { maxWorkspaces: 2 }
    repo.find.mockResolvedValue(storedRow({ workspacesUsed: 2 }))
    await expect(
      deploymentQuotaService.hasCapacity("workspaces"),
    ).resolves.toBe(false)
  })
})

describe("Redis-only counters", () => {
  test.each([
    "contacts",
    "mac",
    "botMessages",
    "monthlyBotMessages",
  ] as const)("%s increments, releases and commits never touch the DB row", async (metric) => {
    await deploymentQuotaService.incrementBy(metric, 3)
    await deploymentQuotaService.releaseBy(metric, 1)
    await deploymentQuotaService.commitAdmission(metric)

    expect(hash(LIVE_KEY).get(metric)).toBe("2")
    expect(dbWrites.insert).not.toHaveBeenCalled()
    expect(dbWrites.update).not.toHaveBeenCalled()
  })

  test("resources write through to the DB row", async () => {
    await deploymentQuotaService.consume("workspaces")
    expect(hash(LIVE_KEY).get("workspaces")).toBe("1")
    expect(dbWrites.insert).toHaveBeenCalledTimes(1)
  })

  test("MAC admission is refused at the live hard ceiling", async () => {
    state.license.limits = { maxMonthlyActiveContacts: 10 }
    hash(LIVE_KEY).set("mac", "11")
    const quota = await deploymentQuotaService.getQuota()
    await expect(deploymentQuotaService.admit("mac", quota)).resolves.toBeNull()
    await expect(deploymentQuotaService.isLimitReached("mac")).resolves.toBe(
      true,
    )
  })
})

describe("outside the enterprise edition", () => {
  beforeEach(() => {
    state.enterprise = false
  })

  test("reads are null and writes are no-ops", async () => {
    await expect(deploymentQuotaService.getQuota()).resolves.toBeNull()
    await expect(deploymentQuotaService.getLiveUsage()).resolves.toBeNull()
    await expect(
      deploymentQuotaService.reconcile({
        periodStart: NOVEMBER,
        periodEnd: DECEMBER,
      }),
    ).resolves.toBeNull()
    await deploymentQuotaService.incrementBy("workspaces", 1)
    await deploymentQuotaService.releaseBy("channels", 1)

    expect(repo.find).not.toHaveBeenCalled()
    expect(repo.upsertUsage).not.toHaveBeenCalled()
    expect(dbWrites.insert).not.toHaveBeenCalled()
    expect(state.hashes.size).toBe(0)
  })
})

describe("reconcile", () => {
  test("a UTC-month rollover resets the period counters", async () => {
    repo.find.mockResolvedValue(
      storedRow({
        periodStart: OCTOBER,
        periodEnd: NOVEMBER,
        macUsed: 50,
        monthlyBotMessagesUsed: 70,
      }),
    )
    hash(LIVE_KEY).set("mac", "55")
    hash(LIVE_KEY).set("monthlyBotMessages", "80")
    ledgers.mac.set(NOVEMBER.toISOString(), 2)
    ledgers.monthlyBotMessages.set(NOVEMBER.toISOString(), 3)

    const result = await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(result).toEqual({ rolledOver: true })
    expect(repo.upsertUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        macUsed: 2,
        monthlyBotMessagesUsed: 3,
        periodStart: NOVEMBER,
        periodEnd: DECEMBER,
      }),
    )
    expect(hash(LIVE_KEY).get("mac")).toBe("2")
    expect(hash(LIVE_KEY).get("monthlyBotMessages")).toBe("3")
  })

  test("a late rollover records the closing month from its ledger, not Redis", async () => {
    repo.find.mockResolvedValue(
      storedRow({
        periodStart: OCTOBER,
        periodEnd: NOVEMBER,
        workspacesUsed: 4,
        macUsed: 40,
        botMessagesUsed: 900,
      }),
    )
    // The worker was down across the boundary: Redis already holds November
    // usage on top of October's.
    hash(LIVE_KEY).set("mac", "95")
    ledgers.mac.set(OCTOBER.toISOString(), 60)
    ledgers.monthlyBotMessages.set(OCTOBER.toISOString(), 25)
    ledgers.mac.set(NOVEMBER.toISOString(), 35)

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(repo.recordPeriod).toHaveBeenCalledWith({
      licenseId: "lic-1",
      periodStart: OCTOBER,
      periodEnd: NOVEMBER,
      figures: {
        workspacesPeak: 4,
        channelsPeak: 0,
        teamMembersPeak: 0,
        macUsed: 60,
        monthlyBotMessagesUsed: 25,
        botMessagesUsed: 900,
      },
    })
    expect(repo.recordPeriod).toHaveBeenCalledWith(
      expect.objectContaining({
        periodStart: NOVEMBER,
        figures: expect.objectContaining({ macUsed: 35 }),
      }),
    )
  })

  test("a failed closing-month record aborts before the row moves on, so the next run retries it", async () => {
    repo.find.mockResolvedValue(
      storedRow({ periodStart: OCTOBER, periodEnd: NOVEMBER }),
    )
    repo.recordPeriod.mockRejectedValueOnce(new Error("db down"))

    await expect(
      deploymentQuotaService.reconcile({
        periodStart: NOVEMBER,
        periodEnd: DECEMBER,
      }),
    ).rejects.toThrow("db down")
    expect(repo.upsertUsage).not.toHaveBeenCalled()

    // The row still names October, so the retry records the closing month.
    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })
    expect(repo.recordPeriod).toHaveBeenCalledWith(
      expect.objectContaining({ periodStart: OCTOBER }),
    )
    expect(repo.upsertUsage).toHaveBeenCalledTimes(1)
  })

  test("a repeated run in the same month records no closing month", async () => {
    repo.find.mockResolvedValue(
      storedRow({ periodStart: NOVEMBER, periodEnd: DECEMBER }),
    )

    const first = await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })
    const second = await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(first).toEqual({ rolledOver: false })
    expect(second).toEqual({ rolledOver: false })
    for (const [input] of repo.recordPeriod.mock.calls as unknown as [
      { periodStart: Date },
    ][]) {
      expect(input.periodStart).toBe(NOVEMBER)
    }
  })

  test("within a month the Redis-only counters never fall below the live value", async () => {
    repo.find.mockResolvedValue(
      storedRow({ periodStart: NOVEMBER, periodEnd: DECEMBER }),
    )
    hash(LIVE_KEY).set("mac", "12")
    ledgers.mac.set(NOVEMBER.toISOString(), 10)

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(repo.upsertUsage).toHaveBeenCalledWith(
      expect.objectContaining({ macUsed: 12 }),
    )
  })

  test("the workspace count is recorded as a peak (a deleted workspace is kept by GREATEST)", async () => {
    repo.find.mockResolvedValue(
      storedRow({ periodStart: NOVEMBER, periodEnd: DECEMBER }),
    )
    userQuotaService.countDeploymentUsage
      .mockResolvedValueOnce({
        contactsUsed: 0,
        workspacesUsed: 5,
        channelsUsed: 0,
        teamMembersUsed: 0,
      })
      .mockResolvedValueOnce({
        contactsUsed: 0,
        workspacesUsed: 4,
        channelsUsed: 0,
        teamMembersUsed: 0,
      })

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })
    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    // The row itself follows the source (deletions free capacity) ...
    expect(repo.upsertUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspacesUsed: 4 }),
    )
    // ... while each run reports its count; the repository keeps the
    // greater one (covered by deployment-quota-repository.test.ts).
    expect(
      (
        repo.recordPeriod.mock.calls as unknown as [
          { figures: { workspacesPeak: number } },
        ][]
      ).map(([input]) => input.figures.workspacesPeak),
    ).toEqual([5, 4])
  })

  test("a live counter from last month reads as 0, without a DB rollover", async () => {
    // The DB row already moved to November (another run rolled it over), but
    // Redis still carries October's period counters.
    repo.find.mockResolvedValue(
      storedRow({ periodStart: NOVEMBER, periodEnd: DECEMBER }),
    )
    hash(LIVE_KEY).set("mac", "500")
    hash(LIVE_KEY).set("monthlyBotMessages", "700")
    hash(LIVE_KEY).set("periodStart", OCTOBER.toISOString())
    ledgers.mac.set(NOVEMBER.toISOString(), 4)
    ledgers.monthlyBotMessages.set(NOVEMBER.toISOString(), 6)

    const result = await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(result).toEqual({ rolledOver: false })
    expect(repo.upsertUsage).toHaveBeenCalledWith(
      expect.objectContaining({ macUsed: 4, monthlyBotMessagesUsed: 6 }),
    )
    expect(hash(LIVE_KEY).get("mac")).toBe("4")
    expect(hash(LIVE_KEY).get("monthlyBotMessages")).toBe("6")
    expect(hash(LIVE_KEY).get("periodStart")).toBe(NOVEMBER.toISOString())
  })

  test("an unmarked live hash is adopted into the current month", async () => {
    repo.find.mockResolvedValue(
      storedRow({ periodStart: NOVEMBER, periodEnd: DECEMBER }),
    )
    hash(LIVE_KEY).set("mac", "3")
    ledgers.mac.set(NOVEMBER.toISOString(), 9)

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(hash(LIVE_KEY).get("periodStart")).toBe(NOVEMBER.toISOString())
    expect(hash(LIVE_KEY).get("mac")).toBe("9")
  })

  test("skips recording without a readable license id", async () => {
    state.license.licenseId = null
    repo.find.mockResolvedValue(
      storedRow({ periodStart: OCTOBER, periodEnd: NOVEMBER }),
    )

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(repo.upsertUsage).toHaveBeenCalledTimes(1)
    expect(repo.recordPeriod).not.toHaveBeenCalled()
  })
})
