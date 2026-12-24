import { beforeEach, describe, expect, test, vi } from "vitest"
import type { PreparedRow } from "../src/repositories/postgres/mac.repository"
import type {
  MacMessageInPayload,
  MacMessageOutPayload,
} from "../src/schemas/mac"

const macRepository = {
  ensureWorkspaceMac: vi.fn(),
  upsertMonthlyPresence: vi.fn(async () => [] as unknown[]),
  upsertHourlyPresence: vi.fn(async () => undefined),
  addWorkspaceMacCount: vi.fn(async () => [] as unknown[]),
  getInboxIdsByContactInboxIds: vi.fn(async () => new Map<string, string>()),
}
vi.mock("../src/repositories/postgres/mac.repository", () => ({
  macRepository,
  workspaceMacKey: (workspaceId: string, periodStart: Date, periodEnd: Date) =>
    `${workspaceId}|${periodStart.toISOString()}|${periodEnd.toISOString()}`,
}))

const distributedStore = {
  getAll: vi.fn(async () => ({}) as Record<string, unknown>),
  putMany: vi.fn(async () => undefined),
  incrementCounter: vi.fn(async () => undefined),
}
const bloomFilter = {
  addMany: vi.fn(async (_k: string, items: string[]) => items.map(() => true)),
}
const cacheClient = {
  hget: vi.fn(async () => null as string | null),
  hsetnx: vi.fn(async () => 1),
  hincrby: vi.fn(async () => 1),
  /** The one-round-trip increment script: `null` = field missing (cold). */
  eval: vi.fn(async (..._args: unknown[]) => 1 as number | null),
}
const cacheConnections = {
  useExisting: vi.fn(async () => cacheClient),
}
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore,
  bloomFilter,
  cacheConnections,
}))

const selectRows: { current: unknown[] } = { current: [] }
const selectBuilder: Record<string, unknown> = {}
selectBuilder.from = vi.fn(() => selectBuilder)
selectBuilder.innerJoin = vi.fn(() => selectBuilder)
selectBuilder.leftJoin = vi.fn(() => selectBuilder)
selectBuilder.where = vi.fn(() => selectBuilder)
selectBuilder.orderBy = vi.fn(() => selectBuilder)
selectBuilder.limit = vi.fn(async () => selectRows.current)
const db = {
  select: vi.fn(() => selectBuilder),
  query: {
    userQuotaModel: {
      findFirst: vi.fn(async () => ({ macUsed: 0 })),
    },
  },
  transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb({})),
}
vi.mock("@chatbotx.io/database/client", () => ({
  db,
  and: (...args: unknown[]) => args,
  eq: (...args: unknown[]) => args,
  desc: (...args: unknown[]) => args,
  gt: (...args: unknown[]) => args,
  isNull: (...args: unknown[]) => args,
  lte: (...args: unknown[]) => args,
  or: (...args: unknown[]) => args,
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings,
    values,
  }),
}))

vi.mock("@chatbotx.io/database/partials", () => ({
  MAC_EVENT_TYPE: { MESSAGE_IN: 1, MESSAGE_OUT: 2, REACTION: 3 },
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  workspaceModel: { id: "id" },
  workspaceMemberModel: {
    workspaceId: "workspaceId",
    userId: "userId",
    role: "role",
  },
  userModel: { id: "id", tenantId: "tenantId", createdAt: "createdAt" },
  tenantModel: { id: "id", ownerId: "ownerId", status: "status" },
  userQuotaModel: {
    userId: "userId",
    periodStart: "periodStart",
    macUsed: "macUsed",
  },
}))

const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
vi.mock("../src/lib/logger", () => ({ logger }))

const { MacTrackingService } = await import(
  "../src/services/mac-tracking.service"
)

const WORKSPACE_ID = "ws-1"
const PERIOD_START = "2026-01-10T09:00:00.000Z"
const CTX_KEY = `mac:ctx:v2:ws:${WORKSPACE_ID}`

const cachedAccount = (
  periodStart: string,
  periodEnd: string | null = null,
  usageStart: string | null = null,
) => ({
  periodStart,
  periodEnd,
  createdAt: "2025-03-07T09:00:00.000Z",
  usageStart,
})

function seedQuotaContext(
  account = cachedAccount(PERIOD_START),
  pool: ReturnType<typeof cachedAccount> | null = null,
): void {
  distributedStore.getAll.mockResolvedValue({
    [CTX_KEY]: { userId: "user-1", account, pool },
  })
}

function makeInPayload(
  overrides: Partial<MacMessageInPayload> = {},
): MacMessageInPayload {
  return {
    workspaceId: WORKSPACE_ID,
    contactId: "c-1",
    contactInboxId: "ci-1",
    inboxId: "ib-1",
    occurredAt: "2026-05-01T10:05:00.000Z",
    sourceId: "src-1",
    ...overrides,
  }
}

function makeOutPayload(
  overrides: Partial<MacMessageOutPayload> = {},
): MacMessageOutPayload {
  return {
    context: {
      workspaceId: WORKSPACE_ID,
      contactId: "c-1",
      contactInboxId: "ci-1",
      inboxId: "ib-1",
      channel: "messenger",
    },
    occurredAt: "2026-05-01T10:05:00.000Z",
    action: { messageId: "m-1" },
    ...overrides,
  }
}

function newService(): InstanceType<typeof MacTrackingService> {
  const service = new MacTrackingService()
  service.setBloomFilter(bloomFilter as never)
  return service
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  selectRows.current = []
  cacheConnections.useExisting.mockResolvedValue(cacheClient)
  cacheClient.hget.mockResolvedValue(null)
  cacheClient.hsetnx.mockResolvedValue(1)
  cacheClient.hincrby.mockResolvedValue(1)
  cacheClient.eval.mockReset()
  cacheClient.eval.mockResolvedValue(1)
  db.query.userQuotaModel.findFirst.mockResolvedValue({ macUsed: 0 })
  distributedStore.getAll.mockResolvedValue({})
  bloomFilter.addMany.mockImplementation(async (_k, items) =>
    items.map(() => true),
  )
  macRepository.upsertMonthlyPresence.mockResolvedValue([])
  macRepository.upsertHourlyPresence.mockResolvedValue(undefined)
  macRepository.addWorkspaceMacCount.mockResolvedValue([])
  macRepository.getInboxIdsByContactInboxIds.mockResolvedValue(
    new Map<string, string>(),
  )
  macRepository.ensureWorkspaceMac.mockImplementation(
    (
      entries: { workspaceId: string; periodStart: Date; periodEnd: Date }[],
    ) => {
      const map = new Map<string, string>()
      for (const e of entries) {
        map.set(
          `${e.workspaceId}|${e.periodStart.toISOString()}|${e.periodEnd.toISOString()}`,
          "wm-1",
        )
      }
      return map
    },
  )
})

describe("MacTrackingService — empty inputs", () => {
  test("track no-ops on empty event array", async () => {
    await newService().track([])
    expect(macRepository.upsertMonthlyPresence).not.toHaveBeenCalled()
  })

  test("trackMessageIn no-ops on empty payloads", async () => {
    await newService().trackMessageIn([])
    expect(bloomFilter.addMany).not.toHaveBeenCalled()
  })

  test("trackMessageOut no-ops on empty payloads", async () => {
    await newService().trackMessageOut([])
    expect(bloomFilter.addMany).not.toHaveBeenCalled()
  })

  test("trackMessageInHourly no-ops on empty payloads", async () => {
    await newService().trackMessageInHourly([])
    expect(bloomFilter.addMany).not.toHaveBeenCalled()
    expect(macRepository.upsertHourlyPresence).not.toHaveBeenCalled()
  })
})

describe("MacTrackingService — payload filtering", () => {
  test("trackMessageOut skips payloads missing contactInboxId", async () => {
    await newService().trackMessageOut([
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          inboxId: "ib-1",
          channel: "messenger",
        },
      }),
    ])
    expect(bloomFilter.addMany).not.toHaveBeenCalled()
    expect(macRepository.upsertMonthlyPresence).not.toHaveBeenCalled()
  })

  test("trackMessageOutHourly skips payloads missing contactInboxId", async () => {
    await newService().trackMessageOutHourly([
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          inboxId: "ib-1",
          channel: "messenger",
        },
      }),
    ])

    expect(bloomFilter.addMany).not.toHaveBeenCalled()
    expect(macRepository.upsertHourlyPresence).not.toHaveBeenCalled()
  })
})

describe("MacTrackingService — inboxId guard and fallback", () => {
  test("trackMessageOut resolves a missing inboxId via repository fallback", async () => {
    seedQuotaContext()
    macRepository.getInboxIdsByContactInboxIds.mockResolvedValue(
      new Map([["ci-1", "ib-resolved"]]),
    )

    await newService().trackMessageOut([
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          contactInboxId: "ci-1",
          channel: "messenger",
        },
      }),
    ])

    expect(macRepository.getInboxIdsByContactInboxIds).toHaveBeenCalledWith([
      "ci-1",
    ])
    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          contactInboxId: "ci-1",
          inboxId: "ib-resolved",
        }),
      ],
      expect.anything(),
    )
  })

  test("trackMessageOut drops (with warn) events whose inboxId cannot be resolved", async () => {
    seedQuotaContext()
    macRepository.getInboxIdsByContactInboxIds.mockResolvedValue(new Map())

    await newService().trackMessageOut([
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          contactInboxId: "ci-orphan",
          channel: "messenger",
        },
      }),
    ])

    expect(macRepository.upsertMonthlyPresence).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxIds: ["ci-orphan"] }),
      expect.stringContaining("unresolvable inboxId"),
    )
  })

  test("trackMessageOut skips the database lookup when every payload carries inboxId", async () => {
    seedQuotaContext()

    await newService().trackMessageOut([makeOutPayload()])

    expect(macRepository.getInboxIdsByContactInboxIds).not.toHaveBeenCalled()
    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledWith(
      [expect.objectContaining({ inboxId: "ib-1" })],
      expect.anything(),
    )
  })

  test("trackMessageOut keeps valid events when a sibling event is dropped", async () => {
    seedQuotaContext()
    macRepository.getInboxIdsByContactInboxIds.mockResolvedValue(new Map())

    await newService().trackMessageOut([
      makeOutPayload(),
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-2",
          contactInboxId: "ci-orphan",
          channel: "messenger",
        },
        action: { messageId: "m-2" },
      }),
    ])

    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledWith(
      [expect.objectContaining({ contactInboxId: "ci-1", inboxId: "ib-1" })],
      expect.anything(),
    )
  })

  test("trackMessageOut deduplicates fallback lookups per contactInboxId", async () => {
    seedQuotaContext()
    macRepository.getInboxIdsByContactInboxIds.mockResolvedValue(
      new Map([["ci-1", "ib-resolved"]]),
    )

    await newService().trackMessageOut([
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          contactInboxId: "ci-1",
          channel: "messenger",
        },
      }),
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          contactInboxId: "ci-1",
          channel: "messenger",
        },
        action: { messageId: "m-2" },
      }),
    ])

    expect(macRepository.getInboxIdsByContactInboxIds).toHaveBeenCalledTimes(1)
    expect(macRepository.getInboxIdsByContactInboxIds).toHaveBeenCalledWith([
      "ci-1",
    ])
  })

  test("trackMessageOutHourly resolves a missing inboxId via repository fallback", async () => {
    macRepository.getInboxIdsByContactInboxIds.mockResolvedValue(
      new Map([["ci-1", "ib-resolved"]]),
    )

    await newService().trackMessageOutHourly([
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          contactInboxId: "ci-1",
          channel: "messenger",
        },
      }),
    ])

    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledWith([
      expect.objectContaining({
        contactInboxId: "ci-1",
        inboxId: "ib-resolved",
      }),
    ])
  })

  test("trackMessageOutHourly drops events whose inboxId cannot be resolved", async () => {
    macRepository.getInboxIdsByContactInboxIds.mockResolvedValue(new Map())

    await newService().trackMessageOutHourly([
      makeOutPayload({
        context: {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          contactInboxId: "ci-orphan",
          channel: "messenger",
        },
      }),
    ])

    expect(macRepository.upsertHourlyPresence).not.toHaveBeenCalled()
  })
})

describe("MacTrackingService — hourly activity tracking", () => {
  test("normalizes inbound payloads, truncates the hour, and writes outside the monthly transaction", async () => {
    await newService().trackMessageInHourly([
      makeInPayload({
        occurredAt: "2026-05-01T10:05:30.000Z",
      }),
    ])

    expect(db.transaction).not.toHaveBeenCalled()
    expect(macRepository.upsertMonthlyPresence).not.toHaveBeenCalled()
    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledWith([
      {
        workspaceId: WORKSPACE_ID,
        contactId: "c-1",
        contactInboxId: "ci-1",
        inboxId: "ib-1",
        hourBucket: new Date("2026-05-01T10:00:00.000Z"),
      },
    ])
  })

  test("uses a workspace-hour bloom key and skips rows already seen that hour", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-05-01T10:05:30.000Z"))
    bloomFilter.addMany.mockResolvedValueOnce([true, false])

    await newService().trackMessageInHourly([
      makeInPayload({
        contactId: "c-1",
        contactInboxId: "ci-1",
        occurredAt: "2026-05-01T10:07:00.000Z",
      }),
      makeInPayload({
        contactId: "c-2",
        contactInboxId: "ci-2",
        occurredAt: "2026-05-01T10:12:00.000Z",
      }),
    ])

    expect(bloomFilter.addMany).toHaveBeenCalledWith(
      "mac:hourly-dedup:ws-1:2026-05-01T10:00:00.000Z",
      ["ci-1", "ci-2"],
      {
        errorRate: 0.001,
        capacity: 100_000,
        ttlSeconds: 3390,
      },
    )
    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledWith([
      expect.objectContaining({ contactInboxId: "ci-1" }),
    ])
  })

  test("does not call the repository when the hour bloom rejects every row", async () => {
    bloomFilter.addMany.mockResolvedValueOnce([false])

    await newService().trackMessageOutHourly([makeOutPayload()])

    expect(macRepository.upsertHourlyPresence).not.toHaveBeenCalled()
  })

  test("deduplicates same contact-inbox rows before touching the hour bloom", async () => {
    await newService().trackMessageInHourly([
      makeInPayload({
        contactInboxId: "ci-1",
        occurredAt: "2026-05-01T10:05:00.000Z",
      }),
      makeInPayload({
        contactInboxId: "ci-1",
        occurredAt: "2026-05-01T10:40:00.000Z",
      }),
    ])

    expect(bloomFilter.addMany).toHaveBeenCalledWith(
      "mac:hourly-dedup:ws-1:2026-05-01T10:00:00.000Z",
      ["ci-1"],
      expect.anything(),
    )
    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledWith([
      expect.objectContaining({
        contactInboxId: "ci-1",
        hourBucket: new Date("2026-05-01T10:00:00.000Z"),
      }),
    ])
  })

  test("collapses inbound and outbound activity in the same hour through the bloom gate", async () => {
    const seen = new Set<string>()
    bloomFilter.addMany.mockImplementation(async (key, items) =>
      items.map((item) => {
        const seenKey = `${key}:${item}`
        if (seen.has(seenKey)) {
          return false
        }
        seen.add(seenKey)
        return true
      }),
    )

    const service = newService()
    await service.trackMessageInHourly([makeInPayload()])
    await service.trackMessageOutHourly([makeOutPayload()])

    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledTimes(1)
    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledWith([
      expect.objectContaining({ contactInboxId: "ci-1" }),
    ])
  })

  test("resolves and logs when the hour bloom fails", async () => {
    bloomFilter.addMany.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      newService().trackMessageInHourly([makeInPayload()]),
    ).resolves.toBeUndefined()

    expect(macRepository.upsertHourlyPresence).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      "[MacTrackingService] hourly incoming activity tracking failed",
    )
  })

  test("resolves and logs when the hourly insert fails", async () => {
    macRepository.upsertHourlyPresence.mockRejectedValueOnce(
      new Error("partition unavailable"),
    )

    await expect(
      newService().trackMessageOutHourly([makeOutPayload()]),
    ).resolves.toBeUndefined()

    expect(logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      "[MacTrackingService] hourly outgoing activity tracking failed",
    )
  })
})

describe("MacTrackingService — bloom-filter dedup", () => {
  test("only keeps events the bloom filter reports as new", async () => {
    seedQuotaContext()
    bloomFilter.addMany.mockResolvedValueOnce([true, false])

    await newService().trackMessageIn([
      makeInPayload({ contactInboxId: "ci-1" }),
      makeInPayload({ contactInboxId: "ci-2" }),
    ])

    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledTimes(1)
    const [rows] = macRepository.upsertMonthlyPresence.mock.calls[0] as [
      PreparedRow[],
    ]
    expect(rows).toHaveLength(1)
    expect(rows[0]?.contactInboxId).toBe("ci-1")
  })

  test("falls back to all events when the bloom filter throws", async () => {
    seedQuotaContext()
    bloomFilter.addMany.mockRejectedValueOnce(new Error("redis down"))

    await newService().trackMessageIn([
      makeInPayload({ contactInboxId: "ci-1" }),
      makeInPayload({ contactInboxId: "ci-2" }),
    ])

    const [rows] = macRepository.upsertMonthlyPresence.mock.calls[0] as [
      PreparedRow[],
    ]
    expect(rows).toHaveLength(2)
    expect(logger.error).toHaveBeenCalled()
  })
})

describe("MacTrackingService — quota context", () => {
  test("skips events whose workspace has no quota context", async () => {
    distributedStore.getAll.mockResolvedValue({})
    selectRows.current = []

    await newService().trackMessageIn([makeInPayload()])

    expect(macRepository.ensureWorkspaceMac).not.toHaveBeenCalled()
    expect(macRepository.upsertMonthlyPresence).not.toHaveBeenCalled()
    expect(logger.debug).toHaveBeenCalled()
  })

  test("loads quota context from the database on cache miss", async () => {
    distributedStore.getAll.mockResolvedValue({})
    selectRows.current = [
      {
        workspaceId: WORKSPACE_ID,
        userId: "user-1",
        periodStart: new Date(PERIOD_START),
        createdAt: new Date("2025-03-07T09:00:00.000Z"),
      },
    ]

    await newService().trackMessageIn([makeInPayload()])

    expect(db.select).toHaveBeenCalled()
    expect(distributedStore.putMany).toHaveBeenCalled()
    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledTimes(1)
  })
})

describe("MacTrackingService — id chain resolution", () => {
  test("attaches resolved workspaceMacId to prepared rows", async () => {
    seedQuotaContext()

    await newService().trackMessageIn([makeInPayload()])

    expect(macRepository.ensureWorkspaceMac).toHaveBeenCalledTimes(1)
    const [rows] = macRepository.upsertMonthlyPresence.mock.calls[0] as [
      PreparedRow[],
    ]
    expect(rows[0]?.workspaceMacId).toBe("wm-1")
  })
})

describe("MacTrackingService — occurredAt coercion", () => {
  test("accepts a string occurredAt from a bus-deserialized event", async () => {
    seedQuotaContext()

    await newService().trackMessageIn([
      makeInPayload({ occurredAt: "2026-05-01T10:05:00.000Z" }),
    ])

    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledTimes(1)
    const [rows] = macRepository.upsertMonthlyPresence.mock.calls[0] as [
      PreparedRow[],
    ]
    expect(rows[0]?.occurredAt).toBeInstanceOf(Date)
    expect(rows[0]?.occurredAt.toISOString()).toBe("2026-05-01T10:05:00.000Z")
    expect(rows[0]?.hourBucket.toISOString()).toBe("2026-05-01T10:00:00.000Z")
    expect(logger.warn).not.toHaveBeenCalled()
  })

  test("falls back to now() for a malformed occurredAt", async () => {
    seedQuotaContext()

    await expect(
      newService().trackMessageIn([
        makeInPayload({ occurredAt: "not-a-date" }),
      ]),
    ).resolves.toBeInstanceOf(Map)

    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledTimes(1)
    const [rows] = macRepository.upsertMonthlyPresence.mock.calls[0] as [
      PreparedRow[],
    ]
    expect(rows).toHaveLength(1)
    expect(Number.isNaN(rows[0]?.occurredAt.getTime())).toBe(false)
    expect(logger.warn).toHaveBeenCalled()
  })
})

describe("MacTrackingService — happy path", () => {
  test("writes monthly rows and bumps the workspace cache", async () => {
    seedQuotaContext()
    macRepository.upsertMonthlyPresence.mockResolvedValueOnce([
      { workspaceMacId: "wm-1", count: 3 },
    ])

    await newService().trackMessageOut([makeOutPayload()])

    expect(db.transaction).toHaveBeenCalledTimes(1)
    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledTimes(1)
    expect(macRepository.addWorkspaceMacCount).toHaveBeenCalledTimes(1)
    expect(distributedStore.incrementCounter).toHaveBeenCalledTimes(1)
  })

  test("maps message_out payloads to the message_out event code", async () => {
    seedQuotaContext()

    await newService().trackMessageOut([makeOutPayload()])

    const [rows] = macRepository.upsertMonthlyPresence.mock.calls[0] as [
      PreparedRow[],
    ]
    expect(rows[0]?.eventType).toBe(2)
  })

  test("skips the cache bump when no monthly presence rows are inserted", async () => {
    seedQuotaContext()
    macRepository.upsertMonthlyPresence.mockResolvedValueOnce([])

    await newService().trackMessageIn([makeInPayload()])

    expect(distributedStore.incrementCounter).not.toHaveBeenCalled()
  })
})

describe("MacTrackingService.claimNewActiveContact", () => {
  const input = {
    workspaceId: WORKSPACE_ID,
    contactId: "c-1",
    contactInboxId: "ci-1",
    inboxId: "ib-1",
    months: {
      owner: {
        start: new Date("2026-04-10T09:00:00.000Z"),
        end: new Date("2026-05-10T09:00:00.000Z"),
      },
      pool: null,
    },
    occurredAt: new Date("2026-05-01T10:05:00.000Z"),
  }

  test("records presence and reports counted for a brand-new contact", async () => {
    macRepository.upsertMonthlyPresence.mockResolvedValueOnce([
      { workspaceMacId: "wm-1", count: 1 },
    ])

    const result = await newService().claimNewActiveContact(input, {} as never)

    expect(result).toEqual({ counted: true })
    expect(macRepository.upsertMonthlyPresence).toHaveBeenCalledTimes(1)
    expect(macRepository.addWorkspaceMacCount).toHaveBeenCalledWith(
      [{ id: "wm-1", count: 1 }],
      expect.anything(),
    )
  })

  test("also records the paired hourly presence row for a brand-new contact", async () => {
    macRepository.upsertMonthlyPresence.mockResolvedValueOnce([
      { workspaceMacId: "wm-1", count: 1 },
    ])
    const tx = {} as never

    await newService().claimNewActiveContact(input, tx)

    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledTimes(1)
    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledWith(
      [
        {
          workspaceId: WORKSPACE_ID,
          contactId: "c-1",
          contactInboxId: "ci-1",
          inboxId: "ib-1",
          hourBucket: new Date("2026-05-01T10:00:00.000Z"),
        },
      ],
      tx,
    )
  })

  test("still records the hourly presence row when the monthly row already exists (dedup)", async () => {
    macRepository.upsertMonthlyPresence.mockResolvedValueOnce([])

    const result = await newService().claimNewActiveContact(input, {} as never)

    expect(result).toEqual({ counted: false })
    expect(macRepository.addWorkspaceMacCount).not.toHaveBeenCalled()
    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledTimes(1)
  })

  test("reports not counted when the presence row already exists (dedup)", async () => {
    macRepository.upsertMonthlyPresence.mockResolvedValueOnce([])

    const result = await newService().claimNewActiveContact(input, {} as never)

    expect(result).toEqual({ counted: false })
    expect(macRepository.addWorkspaceMacCount).not.toHaveBeenCalled()
  })

  test("reports not counted when the workspace MAC row cannot be ensured", async () => {
    macRepository.ensureWorkspaceMac.mockResolvedValueOnce(new Map())

    const result = await newService().claimNewActiveContact(input, {} as never)

    expect(result).toEqual({ counted: false })
    expect(macRepository.upsertMonthlyPresence).not.toHaveBeenCalled()
    expect(macRepository.upsertHourlyPresence).not.toHaveBeenCalled()
  })
})

describe("MacTrackingService.incrementWorkspaceMacCache", () => {
  test("bumps the workspace cache counter", async () => {
    await newService().incrementWorkspaceMacCache(WORKSPACE_ID, 1)
    expect(distributedStore.incrementCounter).toHaveBeenCalledTimes(1)
  })

  test("is a no-op for non-positive deltas", async () => {
    await newService().incrementWorkspaceMacCache(WORKSPACE_ID, 0)
    expect(distributedStore.incrementCounter).not.toHaveBeenCalled()
  })
})

describe("MacTrackingService user quota MAC live counter", () => {
  const incrementUserQuotaMac = (count: number) =>
    (
      newService() as unknown as {
        incrementUserQuotaMac: (userId: string, count: number) => Promise<void>
      }
    ).incrementUserQuotaMac("user-1", count)

  const incrementCall = (count: number) => [
    expect.stringContaining("HINCRBY"),
    1,
    "user-quota-live:user-1",
    "",
    "mac",
    "increment",
    String(count),
  ]

  test("cold field seeds from DB via hsetnx, then increments", async () => {
    cacheClient.eval
      .mockResolvedValueOnce([-1, 0])
      .mockResolvedValueOnce([1, 7])
    db.query.userQuotaModel.findFirst.mockResolvedValue({ macUsed: 5 })

    await incrementUserQuotaMac(2)

    expect(db.query.userQuotaModel.findFirst).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      columns: { macUsed: true },
    })
    expect(cacheClient.hsetnx).toHaveBeenCalledWith(
      "user-quota-live:user-1",
      "mac",
      "5",
    )
    expect(cacheClient.eval).toHaveBeenCalledTimes(2)
    expect(cacheClient.eval).toHaveBeenLastCalledWith(...incrementCall(2))
  })

  test("warm field increments in one round trip without re-seeding", async () => {
    cacheClient.eval.mockResolvedValueOnce([1, 9])

    await incrementUserQuotaMac(2)

    expect(cacheClient.eval).toHaveBeenCalledTimes(1)
    expect(cacheClient.eval).toHaveBeenCalledWith(...incrementCall(2))
    expect(cacheClient.hget).not.toHaveBeenCalled()
    expect(cacheClient.hsetnx).not.toHaveBeenCalled()
    expect(db.query.userQuotaModel.findFirst).not.toHaveBeenCalled()
  })

  test("a concurrent seed racer never clobbers the increment (hsetnx no-op)", async () => {
    cacheClient.eval
      .mockResolvedValueOnce([-1, 0])
      .mockResolvedValueOnce([1, 8])
    db.query.userQuotaModel.findFirst.mockResolvedValue({ macUsed: 5 })
    // A racing call already seeded the field: hsetnx is a no-op and the
    // increment still lands on the racer's value.
    cacheClient.hsetnx.mockResolvedValueOnce(0)

    await incrementUserQuotaMac(2)

    expect(cacheClient.hsetnx).toHaveBeenCalledWith(
      "user-quota-live:user-1",
      "mac",
      "5",
    )
    expect(cacheClient.eval).toHaveBeenLastCalledWith(...incrementCall(2))
  })

  test("swallows Redis errors", async () => {
    cacheConnections.useExisting.mockRejectedValue(new Error("Redis down"))

    await expect(incrementUserQuotaMac(2)).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", count: 2 }),
      "[MacTrackingService] quota mac increment failed",
    )
  })
})

describe("MacTrackingService — usage-month ledger rows", () => {
  const POOL_START = "2026-01-01T00:00:00.000Z"
  const EVENT = "2026-05-01T10:05:00.000Z"

  /** One row id per month, so pool and owner rows can be told apart. */
  const useRowIdsPerMonth = () => {
    macRepository.ensureWorkspaceMac.mockImplementation(
      (
        entries: {
          workspaceId: string
          periodStart: Date
          periodEnd: Date
        }[],
      ) =>
        new Map(
          entries.map((e) => [
            `${e.workspaceId}|${e.periodStart.toISOString()}|${e.periodEnd.toISOString()}`,
            `wm-${e.periodStart.toISOString().slice(0, 10)}`,
          ]),
        ),
    )
    macRepository.upsertMonthlyPresence.mockImplementation((...args) => {
      const [rows] = args as unknown as [PreparedRow[]]
      return Promise.resolve(
        rows.map((row) => ({ workspaceMacId: row.workspaceMacId, count: 1 })),
      )
    })
  }

  const writtenWindows = () =>
    (
      macRepository.upsertMonthlyPresence.mock.calls[0] as unknown as [
        PreparedRow[],
      ]
    )[0].map((row) => [
      row.periodStart.toISOString(),
      row.periodEnd.toISOString(),
    ])

  test("a sub-account event is written under both months, counted once", async () => {
    useRowIdsPerMonth()
    seedQuotaContext(cachedAccount(PERIOD_START), cachedAccount(POOL_START))

    const totals = await newService().trackMessageIn([
      makeInPayload({ occurredAt: EVENT }),
    ])

    expect(writtenWindows()).toEqual([
      ["2026-04-10T09:00:00.000Z", "2026-05-10T09:00:00.000Z"],
      ["2026-05-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z"],
    ])
    expect(macRepository.addWorkspaceMacCount).toHaveBeenCalledWith(
      [
        { id: "wm-2026-04-10", count: 1 },
        { id: "wm-2026-05-01", count: 1 },
      ],
      expect.anything(),
    )
    expect(totals).toEqual(new Map([[WORKSPACE_ID, 1]]))
    // The owner's live counter rises by one; the pool's waits for the sync.
    expect(cacheClient.eval).toHaveBeenCalledTimes(1)
    expect(distributedStore.incrementCounter).toHaveBeenCalledWith(
      expect.any(String),
      1,
      expect.any(Number),
    )
  })

  test("months that start together share one row", async () => {
    useRowIdsPerMonth()
    seedQuotaContext(
      cachedAccount(PERIOD_START),
      cachedAccount("2026-02-10T09:00:00.000Z"),
    )

    await newService().trackMessageIn([makeInPayload({ occurredAt: EVENT })])

    expect(writtenWindows()).toEqual([
      ["2026-04-10T09:00:00.000Z", "2026-05-10T09:00:00.000Z"],
    ])
  })

  test("a switch without a new period keeps writing under the stamped month", async () => {
    useRowIdsPerMonth()
    // Free now: the anchor moved to the sign-up day, but the month is not over.
    seedQuotaContext(
      cachedAccount("2026-04-20T00:00:00.000Z", null, "2026-04-25T00:00:00Z"),
    )

    await newService().trackMessageIn([makeInPayload({ occurredAt: EVENT })])

    expect(writtenWindows()[0]?.[0]).toBe("2026-04-25T00:00:00.000Z")
  })

  test("a cached context from before the reset still writes the new month", async () => {
    useRowIdsPerMonth()
    seedQuotaContext(
      cachedAccount(
        "2026-04-01T00:00:00.000Z",
        "2026-05-01T00:00:00.000Z",
        "2026-04-01T00:00:00.000Z",
      ),
    )

    await newService().trackMessageIn([makeInPayload({ occurredAt: EVENT })])

    expect(writtenWindows()[0]?.[0]).toBe("2026-05-01T00:00:00.000Z")
  })

  test("a claim writes both rows and reports the owner's only", async () => {
    useRowIdsPerMonth()
    macRepository.upsertMonthlyPresence.mockResolvedValue([
      { workspaceMacId: "wm-2026-05-01", count: 1 },
    ])

    const result = await newService().claimNewActiveContact(
      {
        workspaceId: WORKSPACE_ID,
        contactId: "c-1",
        contactInboxId: "ci-1",
        inboxId: "ib-1",
        months: {
          owner: {
            start: new Date("2026-04-10T09:00:00.000Z"),
            end: new Date("2026-05-10T09:00:00.000Z"),
          },
          pool: new Date("2026-05-01T00:00:00.000Z"),
        },
        occurredAt: new Date(EVENT),
      },
      {} as never,
    )

    expect(writtenWindows()).toHaveLength(2)
    expect(result).toEqual({ counted: false })
    expect(macRepository.upsertHourlyPresence).toHaveBeenCalledWith(
      [expect.objectContaining({ contactInboxId: "ci-1" })],
      expect.anything(),
    )
  })

  test.each([
    ["active", "reseller-1", true],
    ["suspended", "reseller-1", false],
    ["active", "user-1", false],
  ])("loads the pool of a %s tenant owned by %s: %s", async (status, poolOwnerId, pooled) => {
    selectRows.current = [
      {
        workspaceId: WORKSPACE_ID,
        userId: "user-1",
        periodStart: new Date(PERIOD_START),
        periodEnd: null,
        usageStart: null,
        createdAt: new Date("2025-03-07T09:00:00.000Z"),
        poolOwnerId,
        tenantStatus: status,
      },
    ]

    await newService().trackMessageIn([makeInPayload({ occurredAt: EVENT })])

    const [[entry]] = distributedStore.putMany.mock.calls[0] as unknown as [
      [{ value: { pool: unknown } }],
    ]
    expect(entry.value.pool !== null).toBe(pooled)
  })
})
