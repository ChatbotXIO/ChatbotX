import { AsyncLocalStorage } from "node:async_hooks"
import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// The sync and `recountOwnMac` interleaved, with the real quota service over an
// in-memory row, live hash and ledger. The fake lock really excludes, and fails
// on a nested acquisition the way the Redis one does.
// ---------------------------------------------------------------------------

const OWNER = "owner-1"
const TENANT = "tenant-1"
const POOL_MAC = 50
const OWN_MAC = 7
const POOL_CONTACTS = 100
const OWN_CONTACTS = 3
const MONTH = new Date("2026-06-01T00:00:00.000Z")

type SqlExpression = { sql: string; values: unknown[] }
type RowValues = Record<string, unknown>

const { state, gate, logger, lock } = vi.hoisted(() => ({
  state: {
    /** What the database holds. */
    status: "active",
    /** What `tenantService`'s cache still answers. */
    cachedStatus: "active",
    row: {} as Record<string, unknown>,
    live: {} as Record<string, string>,
  },
  gate: {
    /** Pauses the n-th read of the pool's ledger until `open` is called. */
    pauseAt: 0,
    calls: 0,
    reached: (): void => undefined,
    wait: Promise.resolve(),
  },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  lock: { busy: false, tails: new Map<string, Promise<unknown>>() },
}))

const heldKeys = new AsyncLocalStorage<string>()

const lockError = (key: string) =>
  Object.assign(new Error(`lock ${key} not acquired`), {
    name: "LockAcquisitionError",
    code: "LOCK_ACQUISITION_FAILED",
    key,
  })

const runExclusive = async <T>(input: {
  key: string
  fn: () => Promise<T>
}): Promise<T> => {
  const { key, fn } = input
  if (lock.busy || heldKeys.getStore() === key) {
    throw lockError(key)
  }
  const previous = lock.tails.get(key) ?? Promise.resolve()
  const run = previous.then(() => heldKeys.run(key, fn))
  lock.tails.set(
    key,
    run.catch(() => undefined),
  )
  return await run
}

const redisClient = {
  hmget: async (_key: string, ...fields: string[]) =>
    fields.map((field) => state.live[field] ?? null),
  hset: (_key: string, ...pairs: string[]) => {
    for (let i = 0; i < pairs.length; i += 2) {
      state.live[pairs[i]] = pairs[i + 1]
    }
    return Promise.resolve()
  },
  /** ASSIGN_LIVE_MAC_LUA, the only script called outside a pipeline here. */
  eval: (
    _script: string,
    _keys: number,
    _key: string,
    stampField: string,
    stamp: string,
    mac: string,
  ) => {
    if (state.live[stampField] === stamp) {
      state.live.mac = mac
    }
    return Promise.resolve()
  },
  /** RAISE_LIVE_COUNTER_LUA, the only script pipelined. */
  pipeline: () => {
    const pipeline = {
      eval: (...args: string[]) => {
        const [periodField, periodIso, field, value] = args.slice(3)
        if (state.live[periodField] === periodIso) {
          state.live[field] = String(
            Math.max(Number(state.live[field]), Number(value)),
          )
        }
        return pipeline
      },
      exec: async () => [],
    }
    return pipeline
  },
}

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: async () => redisClient },
  distributedLock: {
    runExclusive: (input: { key: string; fn: () => Promise<unknown> }) =>
      runExclusive(input),
  },
  distributedStore: { delete: async () => undefined },
  isLockAcquisitionError: (err: unknown, key?: string) =>
    err instanceof Error &&
    err.name === "LockAcquisitionError" &&
    (key === undefined || ("key" in err && err.key === key)),
}))

/** Applies an upsert's `set`, evaluating only the `GREATEST` on `macUsed`. */
const applySet = (set: RowValues) => {
  for (const [column, value] of Object.entries(set)) {
    if (typeof value !== "object" || value === null || !("sql" in value)) {
      state.row[column] = value
    } else if (column === "macUsed") {
      const raised = (value as SqlExpression).values.find(
        (part) => typeof part === "number",
      )
      state.row.macUsed = Math.max(Number(state.row.macUsed), Number(raised))
    }
  }
}

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      userQuotaModel: { findFirst: async () => ({ ...state.row }) },
      userModel: {
        findFirst: async () => ({ createdAt: new Date("2025-01-01") }),
      },
    },
    select: () => {
      const query = {
        from: () => query,
        innerJoin: () => query,
        where: (where: unknown) =>
          Promise.resolve([
            {
              count: [where].flat(2).includes("pool-scope")
                ? POOL_CONTACTS
                : OWN_CONTACTS,
            },
          ]),
      }
      return query
    },
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: async (input: { set: RowValues }) =>
          applySet(input.set),
      }),
    }),
    update: () => ({
      set: (set: RowValues) => ({
        where: () => ({
          returning: () => {
            applySet(set)
            return Promise.resolve([{ userId: OWNER }])
          },
        }),
      }),
    }),
  },
  and: (...args: unknown[]) => args,
  or: (...args: unknown[]) => args,
  count: vi.fn(),
  countDistinct: vi.fn(),
  eq: (...args: unknown[]) => args,
  gt: vi.fn(),
  inArray: vi.fn(),
  isNotNull: vi.fn(),
  isNull: vi.fn(),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    sql: strings.join("?"),
    values,
  }),
  isForeignKeyViolationError: () => false,
}))
// Loaded by the license service, which nothing here reaches.
vi.mock("@chatbotx.io/database/repositories", () => ({}))
vi.mock("@chatbotx.io/database/repositories/tenant", () => ({
  tenantRepository: {
    findByOwner: async () => ({
      id: TENANT,
      ownerId: OWNER,
      status: state.status,
    }),
    countSubAccounts: async () => 2,
  },
}))
vi.mock("@chatbotx.io/database/repositories/workspace", () => ({
  poolWorkspaceScope: () => "pool-scope",
}))
vi.mock("@chatbotx.io/database/repositories/workspace-mac", () => ({
  workspaceMacRepository: {
    sumForOwner: async () => OWN_MAC,
    sumForTenant: async () => {
      gate.calls += 1
      if (gate.calls === gate.pauseAt) {
        gate.reached()
        await gate.wait
      }
      return POOL_MAC
    },
  },
}))
vi.mock("@chatbotx.io/analytics", () => ({ macRepository: {} }))
vi.mock("../src/lib/logger", () => ({ logger }))
// Only the quota service is real; the rest of the package is not needed.
vi.mock("@chatbotx.io/business", async () => ({
  ...(await import("@chatbotx.io/business/user-quota")),
  tenantService: {
    findByOwner: async () => ({
      id: TENANT,
      ownerId: OWNER,
      status: state.cachedStatus,
    }),
  },
}))

const { userQuotaService } = await import("@chatbotx.io/business/user-quota")
const { reconcileUser } = await import(
  "../src/schedule/handlers/sync-user-quota"
)

/** Pauses the sync on its n-th pool ledger read. */
const pauseSyncAt = (call: number) => {
  const { promise: wait, resolve: open } = Promise.withResolvers<void>()
  const { promise: reached, resolve } = Promise.withResolvers<void>()
  Object.assign(gate, { pauseAt: call, wait, reached: resolve })
  return { open, reached }
}

/** Lets everything that is not blocked finish. */
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const suspend = () => {
  state.status = "suspended"
  state.cachedStatus = "suspended"
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: new Date("2026-06-15"), toFake: ["Date"] })
  lock.busy = false
  lock.tails.clear()
  Object.assign(gate, { pauseAt: 0, calls: 0 })
  Object.assign(state, {
    status: "active",
    cachedStatus: "active",
    row: {
      macUsed: POOL_MAC,
      contactsUsed: POOL_CONTACTS,
      monthlyBotMessagesUsed: 0,
      monthlyBotMessagesPeriodStart: MONTH,
      periodStart: MONTH,
      periodEnd: new Date("2026-07-01"),
    },
    live: { mac: String(POOL_MAC), macPeriodStart: MONTH.toISOString() },
  })
})

describe("a reseller suspended and recounted while a sync runs", () => {
  test.each([
    ["pool reconcile", 1],
    ["usage-month step", 2],
  ])("the recount waits for the %s and its count stays", async (_step, call) => {
    const { open, reached } = pauseSyncAt(call)
    const sync = reconcileUser(OWNER)
    await reached

    suspend()
    const recounted = vi.fn()
    const recount = userQuotaService.recountOwnMac(OWNER).then(recounted)
    await settle()
    const finishedBeforeSync = recounted.mock.calls.length > 0
    open()
    await Promise.all([sync, recount])

    expect(state.row.macUsed).toBe(OWN_MAC)
    expect(state.live.mac).toBe(String(OWN_MAC))
    expect(finishedBeforeSync).toBe(false)
    expect(logger.error).not.toHaveBeenCalled()
  })

  test("a sync that still sees a cached active tenant writes no pool sums", async () => {
    suspend()
    state.cachedStatus = "active"
    await userQuotaService.recountOwnMac(OWNER)

    await reconcileUser(OWNER)

    expect(state.row.macUsed).toBe(OWN_MAC)
    expect(state.live.mac).toBe(String(OWN_MAC))
    // The other counters go back to the owner's own in the same run.
    expect(state.row.contactsUsed).toBe(OWN_CONTACTS)
    expect(state.live.contacts).toBe(String(OWN_CONTACTS))
    expect(logger.error).not.toHaveBeenCalled()
  })
})

test("an active pool still reconciles, without a nested lock", async () => {
  state.row.macUsed = 10
  state.live.mac = "10"

  await reconcileUser(OWNER)

  expect(state.row.macUsed).toBe(POOL_MAC)
  expect(state.live.mac).toBe(String(POOL_MAC))
  expect(logger.warn).not.toHaveBeenCalled()
  expect(logger.error).not.toHaveBeenCalled()
})

test("a queued pool reconcile reads the tenant once it holds the lock", async () => {
  const { promise: held, resolve: release } = Promise.withResolvers<void>()
  const holder = userQuotaService.withUsageLock(OWNER, () => held)
  const queued = userQuotaService.reconcileOwnerPoolUsage(OWNER, TENANT)
  await settle()

  // Suspended and recounted while the reconcile waits.
  suspend()
  state.row.macUsed = OWN_MAC
  release()
  await Promise.all([holder, queued])

  expect(state.row.macUsed).toBe(OWN_MAC)
})

describe("a busy usage lock", () => {
  test.each([
    "active",
    "suspended",
  ])("skips a user with a tenant that is %s until the next sync", async (status) => {
    state.status = status
    state.cachedStatus = status
    state.row.macUsed = 10
    lock.busy = true

    await reconcileUser(OWNER)

    expect(state.row.macUsed).toBe(10)
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OWNER }),
      "user-quota: usage lock busy, skipped until the next sync",
    )
  })

  test("rejects the recount", async () => {
    lock.busy = true

    await expect(userQuotaService.recountOwnMac(OWNER)).rejects.toThrow(
      "not acquired",
    )
    expect(state.row.macUsed).toBe(POOL_MAC)
  })
})
