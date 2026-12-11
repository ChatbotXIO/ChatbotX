import {
  LIVE_COUNTER_APPLY_LUA,
  ROLL_DEPLOYMENT_PERIOD_LUA,
} from "@chatbotx.io/utils"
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
  pipeline: vi.fn(),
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
// `ROLL_DEPLOYMENT_PERIOD_LUA`: a marker for another month resets both
// period counters and moves the marker; no marker is left alone.
const roll = (key: string, periodIso: string): number => {
  const marker = hash(key).get("periodStart")
  if (marker !== undefined && marker !== periodIso) {
    hset(key, "mac", "0", "monthlyBotMessages", "0", "periodStart", periodIso)
    return 1
  }
  return 0
}
// `LIVE_COUNTER_APPLY_LUA`: roll (with a period), then apply the op.
const apply = (
  key: string,
  periodIso: string,
  field: string,
  op: string,
  amount: string,
): [number, number] => {
  if (periodIso !== "") {
    roll(key, periodIso)
  }
  const raw = hash(key).get(field)
  if (raw === undefined) {
    return [-1, 0]
  }
  const current = Math.max(0, Number(raw))
  const by = Number(amount)
  if (op === "admit") {
    if (by >= 0 && current + 1 > by) {
      return [0, current]
    }
    hash(key).set(field, String(current + 1))
    return [1, current + 1]
  }
  const next =
    op === "increment" ? Number(raw) + by : Math.max(0, Number(raw) - by)
  hash(key).set(field, String(next))
  return [1, next]
}
const evalScript = (script: string, _keys: number, ...args: string[]) => {
  if (script === ROLL_DEPLOYMENT_PERIOD_LUA) {
    return roll(args[0] as string, args[1] as string)
  }
  if (script === LIVE_COUNTER_APPLY_LUA) {
    return apply(...(args as [string, string, string, string, string]))
  }
  return raise(...(args as [string, string, string, string, string]))
}
redisClient.eval.mockImplementation(
  (script: string, keys: number, ...args: string[]) =>
    Promise.resolve(evalScript(script, keys, ...args)),
)
redisClient.pipeline.mockImplementation(() => {
  const ops: (() => unknown)[] = []
  const pipeline = {
    eval: (script: string, keys: number, ...args: string[]) => {
      ops.push(() => evalScript(script, keys, ...args))
      return pipeline
    },
    exec: () => Promise.resolve(ops.map((op) => [null, op()])),
  }
  return pipeline
})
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
const locks = vi.hoisted(() => ({ held: [] as string[] }))
const store = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  failPut: false,
}))
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: async () => redisClient },
  distributedLock: {
    runExclusive: async ({
      key,
      fn,
    }: {
      key: string
      fn: () => Promise<unknown>
    }) => {
      locks.held.push(key)
      try {
        return await fn()
      } finally {
        locks.held.splice(locks.held.indexOf(key), 1)
      }
    },
  },
  distributedStore: {
    // Values round-trip through JSON, like the real store.
    get: async (key: string) => store.values.get(key) ?? null,
    put: (key: string, value: unknown) => {
      if (store.failPut) {
        return Promise.reject(new Error("redis down"))
      }
      store.values.set(key, JSON.parse(JSON.stringify(value)))
      return Promise.resolve()
    },
    delete: (key: string) => {
      store.values.delete(key)
      return Promise.resolve()
    },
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

const counts = (over: Record<string, number> = {}) => ({
  workspacesUsed: 0,
  channelsUsed: 0,
  teamMembersUsed: 0,
  ...over,
})
const repo = vi.hoisted(() => ({
  countResources: vi.fn(),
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
  store.values.clear()
  store.failPut = false
  locks.held = []
  repo.countResources.mockResolvedValue(counts())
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

describe("the cached row (C1)", () => {
  test("a row served from the JSON cache keeps working dates", async () => {
    state.license.limits = { maxWorkspaces: 2, maxMonthlyActiveContacts: 100 }
    const now = new Date()
    const thisMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    )
    repo.find.mockResolvedValue(
      storedRow({ workspacesUsed: 2, macUsed: 7, periodStart: thisMonth }),
    )
    // The first read caches the row; the next ones are served from Redis.
    await deploymentQuotaService.getQuota()
    repo.find.mockClear()

    const quota = await deploymentQuotaService.getQuota()

    expect(repo.find).not.toHaveBeenCalled()
    expect(quota?.macUsed).toBe(7)
    await expect(
      deploymentQuotaService.hasCapacity("workspaces"),
    ).resolves.toBe(false)
    await expect(deploymentQuotaService.hasCapacity("mac")).resolves.toBe(true)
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

  test("a cold seed of a period counter seeds the month marker (B7)", async () => {
    const now = new Date()
    const thisMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    ).toISOString()

    await deploymentQuotaService.incrementBy("mac", 2)

    expect(hash(LIVE_KEY).get("mac")).toBe("2")
    expect(hash(LIVE_KEY).get("periodStart")).toBe(thisMonth)
  })

  test("a cold seed of a resource counter leaves the marker alone", async () => {
    await deploymentQuotaService.incrementBy("contacts", 1)
    expect(hash(LIVE_KEY).has("periodStart")).toBe(false)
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

  test("a failed closing-month record is kept pending and the rollover goes on", async () => {
    repo.find.mockResolvedValue(
      storedRow({ periodStart: OCTOBER, periodEnd: NOVEMBER, macUsed: 40 }),
    )
    hash(LIVE_KEY).set("mac", "45")
    ledgers.mac.set(OCTOBER.toISOString(), 40)
    repo.recordPeriod.mockRejectedValueOnce(new Error("db down"))

    await expect(
      deploymentQuotaService.reconcile({
        periodStart: NOVEMBER,
        periodEnd: DECEMBER,
      }),
    ).resolves.toEqual({ rolledOver: true })
    // The counters moved on to November ...
    expect(repo.upsertUsage).toHaveBeenCalledWith(
      expect.objectContaining({ periodStart: NOVEMBER, macUsed: 0 }),
    )
    expect(hash(LIVE_KEY).get("mac")).toBe("0")
    // ... and the next run records October from the pending copy.
    repo.find.mockResolvedValue(
      storedRow({ periodStart: NOVEMBER, periodEnd: DECEMBER }),
    )
    repo.recordPeriod.mockClear()
    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })
    expect(repo.recordPeriod).toHaveBeenCalledWith({
      licenseId: "lic-1",
      periodStart: OCTOBER,
      periodEnd: NOVEMBER,
      figures: expect.objectContaining({ macUsed: 40 }),
    })
    expect(store.values.size).toBe(0)
  })

  test("when the closing month can be neither recorded nor kept, the row stays on it", async () => {
    repo.find.mockResolvedValue(
      storedRow({ periodStart: OCTOBER, periodEnd: NOVEMBER }),
    )
    repo.recordPeriod.mockRejectedValueOnce(new Error("db down"))
    store.failPut = true

    await expect(
      deploymentQuotaService.reconcile({
        periodStart: NOVEMBER,
        periodEnd: DECEMBER,
      }),
    ).rejects.toThrow("redis down")
    expect(repo.upsertUsage).not.toHaveBeenCalled()
  })

  test("counts and writes resources under their enforcement locks", async () => {
    repo.countResources.mockImplementation(() => {
      expect(locks.held).toEqual([
        "quota:deployment:workspaces",
        "quota:deployment:channels",
        "quota:deployment:teamMembers",
      ])
      return Promise.resolve(counts({ workspacesUsed: 3 }))
    })

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(repo.countResources).toHaveBeenCalledTimes(1)
    expect(hash(LIVE_KEY).get("workspaces")).toBe("3")
    expect(locks.held).toEqual([])
  })

  test("reads the ledgers, the row and the closing month without the locks (B2)", async () => {
    const heldDuring: string[][] = []
    repo.find.mockImplementation(() => {
      heldDuring.push([...locks.held])
      return Promise.resolve(storedRow({ periodStart: OCTOBER }))
    })
    repo.recordPeriod.mockImplementation(() => {
      heldDuring.push([...locks.held])
      return Promise.resolve(undefined)
    })

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(heldDuring.length).toBeGreaterThan(1)
    expect(heldDuring.every((held) => held.length === 0)).toBe(true)
  })

  test("contacts are not counted: the row keeps the live counter", async () => {
    repo.find.mockResolvedValue(
      storedRow({
        periodStart: NOVEMBER,
        periodEnd: DECEMBER,
        contactsUsed: 4,
      }),
    )
    hash(LIVE_KEY).set("contacts", "9")

    await deploymentQuotaService.reconcile({
      periodStart: NOVEMBER,
      periodEnd: DECEMBER,
    })

    expect(repo.upsertUsage).toHaveBeenCalledWith(
      expect.objectContaining({ contactsUsed: 9 }),
    )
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
    repo.countResources
      .mockResolvedValueOnce(counts({ workspacesUsed: 5 }))
      .mockResolvedValueOnce(counts({ workspacesUsed: 4 }))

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

describe("a live period marker from last month (I2)", () => {
  const thisMonth = () =>
    new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1),
    ).toISOString()
  const lastMonth = () =>
    new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1),
    ).toISOString()

  beforeEach(() => {
    state.license.limits = { maxMonthlyActiveContacts: 10 }
    hash(LIVE_KEY).set("mac", "50")
    hash(LIVE_KEY).set("monthlyBotMessages", "70")
    hash(LIVE_KEY).set("periodStart", lastMonth())
  })

  test("limit reads count the period counters from 0 and roll the hash", async () => {
    await expect(deploymentQuotaService.isLimitReached("mac")).resolves.toBe(
      false,
    )
    await expect(deploymentQuotaService.getRemainingSlots("mac")).resolves.toBe(
      11,
    )
    expect(hash(LIVE_KEY).get("periodStart")).toBe(thisMonth())
    expect(hash(LIVE_KEY).get("monthlyBotMessages")).toBe("0")
  })

  test("admission starts the new month at 0", async () => {
    const quota = await deploymentQuotaService.getQuota()

    await expect(deploymentQuotaService.admit("mac", quota)).resolves.toBe(1)
  })

  test("an increment lands in the new month", async () => {
    await deploymentQuotaService.incrementBy("monthlyBotMessages", 2)

    expect(hash(LIVE_KEY).get("monthlyBotMessages")).toBe("2")
  })

  test("live usage reads them as 0 in the same HMGET, without writing", async () => {
    const usage = await deploymentQuotaService.getLiveUsage()

    expect(usage).toMatchObject({ mac: 0, monthlyBotMessages: 0 })
    expect(hash(LIVE_KEY).get("mac")).toBe("50")
  })

  test("a resource metric is not touched", async () => {
    state.license.limits = { maxWorkspaces: 2 }
    hash(LIVE_KEY).set("workspaces", "2")

    await expect(
      deploymentQuotaService.isLimitReached("workspaces"),
    ).resolves.toBe(true)
    expect(hash(LIVE_KEY).get("mac")).toBe("50")
  })

  test("a stored row still on last month reads its period usage as 0", async () => {
    repo.find.mockResolvedValue(
      storedRow({
        periodStart: new Date(lastMonth()),
        macUsed: 999,
        workspacesUsed: 2,
      }),
    )

    const quota = await deploymentQuotaService.getQuota()

    expect(quota?.macUsed).toBe(0)
    expect(quota?.workspacesUsed).toBe(2)
  })
})

describe("isTeamMemberLimitReached", () => {
  test("counts every member on the deployment against the hard ceiling", async () => {
    state.license.limits = { maxSeats: 5 }
    userQuotaService.countDistinctTeamMembersForDeployment.mockResolvedValue(4)

    await expect(
      deploymentQuotaService.isTeamMemberLimitReached({ deployment: true }),
    ).resolves.toBe(false)
    await expect(
      deploymentQuotaService.isTeamMemberLimitReached({ deployment: true }, 2),
    ).resolves.toBe(true)
  })

  test("unlimited or unentitled licenses never count", async () => {
    await expect(
      deploymentQuotaService.isTeamMemberLimitReached({ deployment: true }),
    ).resolves.toBe(false)
    state.license = {
      state: "expired",
      licenseId: "lic-1",
      limits: { maxSeats: 1 },
      limitPolicies: null,
    }
    await expect(
      deploymentQuotaService.isTeamMemberLimitReached({ deployment: true }, 9),
    ).resolves.toBe(false)
    expect(
      userQuotaService.countDistinctTeamMembersForDeployment,
    ).not.toHaveBeenCalled()
  })
})
