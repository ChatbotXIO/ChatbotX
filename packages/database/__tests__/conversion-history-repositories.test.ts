import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { conversionDestinationRepository } from "../src/repositories/conversion-destination/repository"
import {
  conversionEventRepository,
  ruleLastSentQuery,
} from "../src/repositories/conversion-event/repository"
import { conversionStatRepository } from "../src/repositories/conversion-stat/repository"
import { metaCapiEventRepository } from "../src/repositories/meta-capi-event/repository"
import { conversionEventModel } from "../src/schema"

const dialect = new PgDialect()
const MATCHES_NOTHING = /1 = 0|false/i

const renderSql = (query: unknown) =>
  dialect.sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0])

const row = {
  id: "mc_1",
  occurredAt: new Date("2026-12-02T23:30:00.000Z"),
  workspaceId: "5",
  originStore: "metaCapi",
  originId: "1",
  platform: "meta",
  destinationKey: "meta:messenger:21",
  channel: "messenger",
  event: "purchase",
  providerEventName: "Purchase",
  source: "flow",
  rawSource: "flowStep",
  status: "failed",
  recordedAt: new Date("2026-12-03T00:00:00.000Z"),
  errorCode: "boom",
} as const

describe("conversionEventRepository.recordTerminal", () => {
  const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined)
  const values = vi.fn(() => ({ onConflictDoUpdate }))
  const tx = { insert: vi.fn(() => ({ values })) }

  beforeEach(() => vi.clearAllMocks())

  test("upserts on (occurredAt, id) and never rewrites the keys or recordedAt", async () => {
    await conversionEventRepository.recordTerminal(row, tx as never)

    expect(tx.insert).toHaveBeenCalledWith(conversionEventModel)
    expect(values).toHaveBeenCalledWith(row)
    const conflict = onConflictDoUpdate.mock.calls[0]?.[0]
    expect(conflict.target).toEqual([
      conversionEventModel.occurredAt,
      conversionEventModel.id,
    ])
    expect(Object.keys(conflict.set)).not.toEqual(
      expect.arrayContaining(["recordedAt"]),
    )
    expect(conflict.set).toEqual(
      expect.objectContaining({ status: "failed", errorCode: "boom" }),
    )
    for (const key of ["id", "occurredAt", "workspaceId", "recordedAt"]) {
      expect(conflict.set).not.toHaveProperty(key)
    }
  })
})

describe("conversionEventRepository.listKeyset", () => {
  const limit = vi.fn().mockResolvedValue([])
  const chain = {
    select: vi.fn(() => chain),
    from: vi.fn(() => chain),
    where: vi.fn(() => chain),
    orderBy: vi.fn(() => chain),
    limit,
  }

  beforeEach(() => vi.clearAllMocks())

  test("scopes to the workspace and range and pages by (occurredAt, id) descending", async () => {
    await conversionEventRepository.listKeyset(
      {
        workspaceId: "5",
        since: new Date("2026-11-01T00:00:00.000Z"),
        until: new Date("2026-12-03T00:00:00.000Z"),
        after: { occurredAt: new Date("2026-12-01T00:00:00.000Z"), id: "mc_9" },
        limit: 51,
      },
      chain as never,
    )

    const where = renderSql(chain.where.mock.calls[0]?.[0])
    expect(where.sql).toContain('"workspaceId" = $1')
    expect(where.sql).toContain('"occurredAt" <')
    // The redundant bound that puts the cursor time in the index condition.
    expect(where.sql).toContain('"occurredAt" <= $4')
    // The id tiebreaker is the column itself: `ConversionEvent.id` is a
    // `COLLATE "C"` column (the migration), so no per-query collation is needed.
    expect(where.sql).toContain('"ConversionEvent"."id" <')
    expect(where.sql).not.toContain("COLLATE")
    expect(where.params).toContain("5")
    expect(limit).toHaveBeenCalledWith(51)
  })

  test("several destinations, one import, one rule and the free-named events are filters of the same read", async () => {
    await conversionEventRepository.listKeyset(
      {
        workspaceId: "5",
        since: new Date("2026-11-01T00:00:00.000Z"),
        until: new Date("2026-12-03T00:00:00.000Z"),
        limit: 10,
        destinationKeys: ["meta:messenger:1", "meta:whatsapp:2"],
        importId: "77",
        ruleId: "88",
        eventNotIn: ["purchase", "lead"],
      },
      chain as never,
    )

    const where = renderSql(chain.where.mock.calls[0]?.[0])
    expect(where.sql).toContain('"destinationKey" in')
    expect(where.sql).toContain('"importId" =')
    expect(where.sql).toContain('"ruleId" =')
    expect(where.sql).toContain('"event" not in')
    expect(where.params).toEqual(
      expect.arrayContaining([
        "meta:messenger:1",
        "meta:whatsapp:2",
        "77",
        "88",
        "purchase",
        "lead",
      ]),
    )
  })

  test("without optional filters the where holds only the scope", async () => {
    await conversionEventRepository.listKeyset(
      {
        workspaceId: "5",
        since: new Date("2026-11-01T00:00:00.000Z"),
        until: new Date("2026-12-03T00:00:00.000Z"),
        limit: 10,
      },
      chain as never,
    )

    const where = renderSql(chain.where.mock.calls[0]?.[0])
    expect(where.sql).not.toContain("destinationKey")
    expect(where.sql).not.toContain("undefined")
  })
})

describe("conversionStatRepository", () => {
  const execute = vi.fn()
  const tx = { execute }

  beforeEach(() => {
    vi.resetAllMocks()
    execute.mockResolvedValue({ rows: [], rowCount: 0 })
  })

  test("markDirty inserts the days without ever conflicting loudly", async () => {
    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined)
    const values = vi.fn(() => ({ onConflictDoNothing }))
    const insert = vi.fn(() => ({ values }))
    const days = [{ workspaceId: "5", localDate: "2026-12-03" }]

    await conversionStatRepository.markDirty(days, { insert } as never)

    expect(values).toHaveBeenCalledWith(days)
    expect(onConflictDoNothing).toHaveBeenCalledTimes(1)
  })

  test("markDirty with no days runs nothing", async () => {
    await conversionStatRepository.markDirty([], tx as never)

    expect(execute).not.toHaveBeenCalled()
  })

  test("markRangeDirty refreshes an existing marker, so its row lock holds off a claim until the change commits", async () => {
    await conversionStatRepository.markRangeDirty(
      { workspaceId: "5", from: "2026-12-01", to: "2026-12-03" },
      tx as never,
    )

    const query = renderSql(execute.mock.calls[0]?.[0])
    expect(query.sql).toContain('DO UPDATE SET "markedAt" = now()')
    expect(query.sql).not.toContain("DO NOTHING")
  })

  test("lockDayShared takes the shared transaction lock on the day's key", async () => {
    await conversionStatRepository.lockDayShared(
      { workspaceId: "5", localDate: "2026-12-03" },
      tx as never,
    )

    const query = renderSql(execute.mock.calls[0]?.[0])
    expect(query.sql).toContain("pg_advisory_xact_lock_shared")
    expect(query.params).toEqual(["conversionStat:5:2026-12-03"])
  })

  test("claimDirty deletes the claimed markers in one statement with SKIP LOCKED", async () => {
    execute.mockResolvedValue({
      rows: [{ workspaceId: "5", localDate: "2026-12-03" }],
    })

    const claimed = await conversionStatRepository.claimDirty(100, tx as never)

    const query = renderSql(execute.mock.calls[0]?.[0])
    expect(query.sql).toContain("DELETE FROM")
    expect(query.sql).toContain("FOR UPDATE SKIP LOCKED")
    expect(query.sql).toContain("LIMIT $1")
    expect(query.params).toEqual([100])
    expect(claimed).toEqual([{ workspaceId: "5", localDate: "2026-12-03" }])
  })

  test("deleteOlderThan is bounded and skips locked rows", async () => {
    execute.mockResolvedValue({ rowCount: 7 })

    const deleted = await conversionStatRepository.deleteOlderThan(
      { beforeLocalDate: "2016-12-01", limit: 500 },
      tx as never,
    )

    const query = renderSql(execute.mock.calls[0]?.[0])
    expect(query.sql).toContain("LIMIT $2")
    expect(query.sql).toContain("SKIP LOCKED")
    expect(query.params).toEqual(["2016-12-01", 500])
    expect(deleted).toBe(7)
  })

  test("sumByDestination with no destinations reads nothing", async () => {
    const select = vi.fn()

    await expect(
      conversionStatRepository.sumByDestination(
        { workspaceId: "5", destinationKeys: [] },
        { select } as never,
      ),
    ).resolves.toEqual([])
    expect(select).not.toHaveBeenCalled()
  })
})

describe("conversionEventRepository.insertBackfillBatch", () => {
  const returning = vi.fn()
  const onConflictDoNothing = vi.fn(() => ({ returning }))
  const values = vi.fn(() => ({ onConflictDoNothing }))
  const tx = { insert: vi.fn(() => ({ values })) }

  beforeEach(() => {
    vi.clearAllMocks()
    returning.mockResolvedValue([])
  })

  test("inserts in chunks under the bind-parameter cap and never overwrites", async () => {
    const rows = Array.from({ length: 2500 }, (_, index) => ({
      ...row,
      id: `mc_${index}`,
    }))

    await conversionEventRepository.insertBackfillBatch(
      rows as never,
      tx as never,
    )

    expect(values).toHaveBeenCalledTimes(3)
    expect(
      values.mock.calls.map((call) => (call as unknown[][])[0]?.length),
    ).toEqual([1000, 1000, 500])
    expect(onConflictDoNothing).toHaveBeenCalledTimes(3)
  })

  test("an empty batch writes nothing", async () => {
    await expect(
      conversionEventRepository.insertBackfillBatch([], tx as never),
    ).resolves.toEqual([])
    expect(tx.insert).not.toHaveBeenCalled()
  })
})

describe("delivery time, not occurrence time", () => {
  test("a rule's last send is the newest delivery time of its latest events, with the first terminal write for a row that has no sentAt", () => {
    const query = renderSql(
      ruleLastSentQuery({
        workspaceId: "5",
        since: new Date("2026-11-01T00:00:00.000Z"),
        skippedRuleIds: [],
        sentRuleIds: ["11"],
      }),
    )

    expect(query.sql).toContain('COALESCE(e."sentAt", e."recordedAt")')
    expect(query.sql).toContain('max(s."sentAt")')
    expect(query.sql).not.toContain('e."occurredAt") AS "sentAt"')
  })

  test("a destination's last sent and failure window are read by the time the event was delivered", async () => {
    const statements: string[] = []
    const inner = {
      execute: (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
        const { sql: text } = dialect.sqlToQuery(query)
        if (text.includes("current_setting('statement_timeout')")) {
          return Promise.resolve({ rows: [{ value: "0" }] })
        }
        statements.push(text)
        return Promise.resolve({ rows: [] })
      },
    }
    const tx = {
      transaction: async (fn: (client: unknown) => unknown) => await fn(inner),
    }

    await conversionDestinationRepository.listInventory(
      {
        workspaceId: "5",
        reportingSince: new Date("2026-11-01T00:00:00.000Z"),
        failureWindowSince: new Date("2026-12-02T00:00:00.000Z"),
        maxDeliveryLagMs: 62 * 24 * 3_600_000,
        adCustomersSince7d: new Date("2026-11-26T00:00:00.000Z"),
        reportingSinceLocalDate: "2026-11-01",
        metaSendingSources: ["flow"],
        eventSampleLimit: 500,
        highFailureMinAttempts: 20,
        highFailureRatio: 0.2,
        scopeRequiredByChannel: {
          messenger: true,
          instagram: true,
          whatsapp: false,
        },
        whatsappConfigured: true,
        sort: "operational",
        limit: 5,
      } as never,
      tx as never,
    )

    const inventory = statements.find((sql) => sql.includes("lastSentAt")) ?? ""
    expect(inventory).toContain('ORDER BY e."recordedAt" DESC')
    expect(inventory).toContain('e."recordedAt" >= $')
    expect(inventory).not.toContain('ORDER BY e."occurredAt" DESC')
  })
})

describe("an empty destination list", () => {
  const wheres: unknown[] = []
  const chain: Record<string, unknown> = {}
  for (const method of ["select", "from", "groupBy"]) {
    chain[method] = vi.fn(() => chain)
  }
  chain.where = vi.fn((condition: unknown) => {
    wheres.push(condition)
    return chain
  })
  chain.orderBy = vi.fn()

  test("matches no destination in the daily stats, as it does in the event list", async () => {
    vi.mocked(chain.orderBy as () => unknown).mockResolvedValue([])
    await conversionStatRepository.aggregateRange(
      {
        workspaceId: "5",
        since: "2026-12-01",
        until: "2026-12-03",
        destinationKeys: [],
      },
      chain as never,
    )

    const { sql } = renderSql(wheres[0])
    expect(sql).toMatch(MATCHES_NOTHING)
  })
})

describe("an empty source list", () => {
  test("prunes nothing and builds no `IN ()`", async () => {
    const execute = vi.fn()

    const pruned = await metaCapiEventRepository.pruneTerminal(
      {
        updatedBefore: new Date(),
        retentionBefore: new Date(),
        actionSources: [],
        limit: 10,
      },
      { execute } as never,
    )

    expect(pruned).toBe(0)
    expect(execute).not.toHaveBeenCalled()
  })
})
