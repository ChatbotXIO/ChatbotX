import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { MacEventType } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type {
  CountDelta,
  PreparedRow,
} from "../src/repositories/postgres/mac.repository"

const sql = (strings: TemplateStringsArray, ...values: unknown[]) => ({
  strings,
  values,
  as: (alias: string) => ({ alias, strings, values }),
})

const resultQueue: unknown[][] = []
function queueResult(rows: unknown[]): void {
  resultQueue.push(rows)
}
function nextResult(): unknown[] {
  return resultQueue.length > 0 ? (resultQueue.shift() as unknown[]) : []
}

const CHAIN_METHODS = [
  "values",
  "select",
  "onConflictDoUpdate",
  "onConflictDoNothing",
  "returning",
  "set",
  "where",
  "from",
  "innerJoin",
  "limit",
  "orderBy",
] as const

type QueryChain = Record<string, ReturnType<typeof vi.fn>> & {
  then: (onFulfilled: (rows: unknown[]) => unknown) => Promise<unknown>
}

function makeChain(): QueryChain {
  const chain = {} as QueryChain
  for (const method of CHAIN_METHODS) {
    chain[method] = vi.fn(() => chain)
  }
  // biome-ignore lint/suspicious/noThenProperty: intentional thenable
  chain.then = (onFulfilled) => Promise.resolve(nextResult()).then(onFulfilled)
  return chain
}

const dbInsert = vi.fn(makeChain)
const dbUpdate = vi.fn(makeChain)
const dbSelect = vi.fn(makeChain)
const dbExecute = vi.fn(async () => ({ rows: [] }))
const countDistinct = vi.fn((column: unknown) => ({
  __countDistinct: true,
  column,
}))
const and = vi.fn((...args: unknown[]) => args)
const eq = vi.fn((...args: unknown[]) => ({ op: "eq", args }))
const gte = vi.fn((...args: unknown[]) => ({ op: "gte", args }))
const gt = vi.fn((...args: unknown[]) => ({ op: "gt", args }))
const inArray = vi.fn((...args: unknown[]) => ({ op: "inArray", args }))
const lte = vi.fn((...args: unknown[]) => ({ op: "lte", args }))
const isNull = vi.fn((column: unknown) => ({ op: "isNull", args: [column] }))
const or = vi.fn((...args: unknown[]) => args)
const sum = vi.fn((column: unknown) => ({ __sum: true, column }))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    execute: dbExecute,
    insert: dbInsert,
    update: dbUpdate,
    select: dbSelect,
  },
  and,
  count: () => ({ __count: true }),
  countDistinct,
  desc: (...args: unknown[]) => args,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt: (...args: unknown[]) => args,
  lte,
  or,
  sql,
  sum,
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  workspaceMacModel: {
    id: "wm.id",
    macCount: "wm.macCount",
    ownerId: "wm.ownerId",
    periodEnd: "wm.periodEnd",
    periodStart: "wm.periodStart",
    tenantId: "wm.tenantId",
    workspaceId: "wm.workspaceId",
  },
  contactActiveMonthlyModel: {
    contactId: "cam.contactId",
    periodStart: "cam.periodStart",
    workspaceMacId: "cam.workspaceMacId",
    workspaceId: "cam.workspaceId",
  },
  contactActiveHourlyModel: {
    contactId: "cah.contactId",
    contactInboxId: "cah.contactInboxId",
    hourBucket: "cah.hourBucket",
    inboxId: "cah.inboxId",
    workspaceId: "cah.workspaceId",
  },
  contactInboxModel: {
    id: "ci.id",
    inboxId: "ci.inboxId",
  },
  inboxModel: {
    id: "inbox.id",
    channel: "inbox.channel",
    workspaceId: "inbox.workspaceId",
  },
  workspaceModel: {
    id: "ws.id",
    ownerId: "ws.ownerId",
    tenantId: "ws.tenantId",
  },
}))
const { MacRepository } = await import(
  "../src/repositories/postgres/mac.repository"
)

function makeClient(): DatabaseClient {
  return {
    insert: vi.fn(makeChain),
    select: vi.fn(makeChain),
    update: vi.fn(makeChain),
  } as unknown as DatabaseClient
}
function incrementCounts(builder: ReturnType<typeof vi.fn>): unknown[] {
  return builder.mock.results.flatMap((result) => {
    const chain = result.value as QueryChain
    return chain.set.mock.calls.map((call) => {
      const setArg = call[0] as { macCount: { values: unknown[] } }
      return setArg.macCount.values[1]
    })
  })
}

function makeRow(overrides: Partial<PreparedRow> = {}): PreparedRow {
  return {
    workspaceId: "ws-1",
    contactId: "c-1",
    contactInboxId: "ci-1",
    inboxId: "ib-1",
    eventType: 1 as MacEventType,
    occurredAt: new Date("2026-05-01T10:00:00.000Z"),
    hourBucket: new Date("2026-05-01T10:00:00.000Z"),
    periodStart: new Date("2026-04-10T09:00:00.000Z"),
    periodEnd: new Date("2026-05-10T09:00:00.000Z"),
    workspaceMacId: "wm-1",
    ...overrides,
  }
}

function makeDelta(overrides: Partial<CountDelta> = {}): CountDelta {
  return { id: "wm-1", count: 1, ...overrides }
}

let repo: InstanceType<typeof MacRepository>

beforeEach(() => {
  repo = new MacRepository()
  resultQueue.length = 0
  dbInsert.mockClear()
  dbUpdate.mockClear()
  dbSelect.mockClear()
  dbExecute.mockClear()
  countDistinct.mockClear()
  and.mockClear()
  eq.mockClear()
  gte.mockClear()
  gt.mockClear()
  inArray.mockClear()
  isNull.mockClear()
  lte.mockClear()
  or.mockClear()
  sum.mockClear()
})

describe("MacRepository — empty-input guards", () => {
  test("upsertMonthlyPresence returns [] for an empty batch", async () => {
    const client = makeClient()
    expect(await repo.upsertMonthlyPresence([], client)).toEqual([])
    expect(client.insert).not.toHaveBeenCalled()
  })

  test("ensureWorkspaceMac returns an empty map for no entries", async () => {
    const client = makeClient()
    expect((await repo.ensureWorkspaceMac([], client)).size).toBe(0)
    expect(client.insert).not.toHaveBeenCalled()
  })

  test("addWorkspaceMacCount returns [] for no deltas", async () => {
    const client = makeClient()
    expect(await repo.addWorkspaceMacCount([], client)).toEqual([])
    expect(client.update).not.toHaveBeenCalled()
  })
})

describe("MacRepository — ensureWorkspaceMac", () => {
  const periodStart = new Date("2026-04-10T09:00:00.000Z")
  const periodEnd = new Date("2026-05-10T09:00:00.000Z")

  test("a single entry maps the returned id", async () => {
    const client = makeClient()
    queueResult([])
    queueResult([{ id: "wm-99", workspaceId: "ws-1", periodStart, periodEnd }])

    const map = await repo.ensureWorkspaceMac(
      [{ workspaceId: "ws-1", periodStart, periodEnd }],
      client,
    )

    expect(client.insert).toHaveBeenCalledTimes(1)
    const key = `ws-1|${periodStart.toISOString()}|${periodEnd.toISOString()}`
    expect(map.get(key)).toBe("wm-99")
    expect(map.size).toBe(1)
  })

  test("stamps ownership from the workspace row", async () => {
    const client = makeClient()
    queueResult([])
    queueResult([{ id: "wm-99", workspaceId: "ws-1", periodStart, periodEnd }])

    await repo.ensureWorkspaceMac(
      [{ workspaceId: "ws-1", periodStart, periodEnd }],
      client,
    )

    const chain = (client.insert as ReturnType<typeof vi.fn>).mock.results[0]
      ?.value as QueryChain
    expect(chain.select).toHaveBeenCalledTimes(1)
  })

  test("distinct entries issue one insert each and map every key", async () => {
    const client = makeClient()
    queueResult([])
    queueResult([{ id: "wm-1", workspaceId: "ws-1", periodStart, periodEnd }])
    queueResult([])
    queueResult([{ id: "wm-2", workspaceId: "ws-2", periodStart, periodEnd }])

    const map = await repo.ensureWorkspaceMac(
      [
        { workspaceId: "ws-1", periodStart, periodEnd },
        { workspaceId: "ws-2", periodStart, periodEnd },
      ],
      client,
    )

    expect(client.insert).toHaveBeenCalledTimes(2)
    expect(
      map.get(`ws-1|${periodStart.toISOString()}|${periodEnd.toISOString()}`),
    ).toBe("wm-1")
    expect(
      map.get(`ws-2|${periodStart.toISOString()}|${periodEnd.toISOString()}`),
    ).toBe("wm-2")
  })

  test("duplicate pairs both resolve to the same id", async () => {
    const client = makeClient()
    queueResult([])
    queueResult([{ id: "wm-5", workspaceId: "ws-1", periodStart, periodEnd }])
    queueResult([])
    queueResult([{ id: "wm-5", workspaceId: "ws-1", periodStart, periodEnd }])

    const map = await repo.ensureWorkspaceMac(
      [
        { workspaceId: "ws-1", periodStart, periodEnd },
        { workspaceId: "ws-1", periodStart, periodEnd },
      ],
      client,
    )

    expect(client.insert).toHaveBeenCalledTimes(2)
    expect(map.size).toBe(1)
  })

  test("a returned row without an id is skipped", async () => {
    const client = makeClient()
    queueResult([])
    queueResult([{ workspaceId: "ws-1", periodStart, periodEnd }])

    const map = await repo.ensureWorkspaceMac(
      [{ workspaceId: "ws-1", periodStart, periodEnd }],
      client,
    )

    expect(map.size).toBe(0)
  })

  test("takes entries in (workspaceId, periodStart) order", async () => {
    const client = makeClient()
    const earlier = new Date("2026-03-10T09:00:00.000Z")

    await repo.ensureWorkspaceMac(
      [
        { workspaceId: "ws-2", periodStart: earlier, periodEnd },
        { workspaceId: "ws-1", periodStart, periodEnd },
        { workspaceId: "ws-1", periodStart: earlier, periodEnd },
      ],
      client,
    )

    const lookups = (column: string) =>
      eq.mock.calls.filter(([name]) => name === column).map(([, v]) => v)
    expect(lookups("wm.workspaceId")).toEqual(["ws-1", "ws-1", "ws-2"])
    expect(lookups("wm.periodStart")).toEqual([earlier, periodStart, earlier])
  })

  test("inserts with the existing row's end, so the conflict target matches it", async () => {
    const client = makeClient()
    // A period ending on day 29-31: the two months disagree on the end.
    const start = new Date("2026-02-28T00:00:00.000Z")
    const existingEnd = new Date("2026-03-31T00:00:00.000Z")
    queueResult([{ periodEnd: existingEnd }])
    queueResult([{ id: "wm-7", workspaceId: "ws-1" }])

    await repo.ensureWorkspaceMac(
      [
        {
          workspaceId: "ws-1",
          periodStart: start,
          periodEnd: new Date("2026-03-28T00:00:00.000Z"),
        },
      ],
      client,
    )

    // The second select is the row being inserted.
    const inserted = (client.select as ReturnType<typeof vi.fn>).mock
      .calls[1]?.[0] as { periodEnd: { values: unknown[] } }
    expect(inserted.periodEnd.values).toEqual([existingEnd.toISOString()])
  })

  test("reuses the row of a month with the same start and another end", async () => {
    const client = makeClient()
    const poolEnd = periodStart
    queueResult([{ periodEnd }])
    queueResult([{ id: "wm-7", workspaceId: "ws-1" }])

    const map = await repo.ensureWorkspaceMac(
      [{ workspaceId: "ws-1", periodStart, periodEnd: poolEnd }],
      client,
    )

    // The conflict target is the existing window, so no second row appears.
    const chain = (client.insert as ReturnType<typeof vi.fn>).mock.results[0]
      ?.value as QueryChain
    const { set } = chain.onConflictDoUpdate.mock.calls[0]?.[0] as {
      set: { periodEnd: { values: unknown[] } }
    }
    expect(set.periodEnd.values).toContain(poolEnd.toISOString())
    expect(
      map.get(`ws-1|${periodStart.toISOString()}|${poolEnd.toISOString()}`),
    ).toBe("wm-7")
  })
})

describe("MacRepository — upsertMonthlyPresence", () => {
  test("inserts rows and returns deltas in lock order", async () => {
    const client = makeClient()
    const earlier = new Date("2026-03-10T09:00:00.000Z")
    // RETURNING comes back in yet another order.
    queueResult([
      { workspaceMacId: "wm-3" },
      { workspaceMacId: "wm-2" },
      { workspaceMacId: "wm-1" },
    ])

    const deltas = await repo.upsertMonthlyPresence(
      [
        makeRow({ workspaceId: "ws-2", workspaceMacId: "wm-3" }),
        makeRow({ workspaceId: "ws-1", workspaceMacId: "wm-2" }),
        makeRow({
          workspaceId: "ws-1",
          workspaceMacId: "wm-1",
          periodStart: earlier,
        }),
      ],
      client,
    )

    const chain = (client.insert as ReturnType<typeof vi.fn>).mock.results[0]
      ?.value as QueryChain
    const inserted = chain.values.mock.calls[0]?.[0] as PreparedRow[]
    expect(inserted.map((row) => row.workspaceMacId)).toEqual([
      "wm-1",
      "wm-2",
      "wm-3",
    ])
    expect(deltas.map((delta) => delta.workspaceMacId)).toEqual([
      "wm-1",
      "wm-2",
      "wm-3",
    ])
  })

  test("groups new-contact counts for one workspaceMacId", async () => {
    const client = makeClient()
    queueResult([{ workspaceMacId: "wm-1" }, { workspaceMacId: "wm-1" }])

    const deltas = await repo.upsertMonthlyPresence([makeRow()], client)

    expect(deltas).toEqual([{ workspaceMacId: "wm-1", count: 2 }])
  })

  test("tallies counts independently across workspaceMacIds", async () => {
    const client = makeClient()
    queueResult([
      { workspaceMacId: "wm-1" },
      { workspaceMacId: "wm-2" },
      { workspaceMacId: "wm-1" },
    ])

    const deltas = await repo.upsertMonthlyPresence([makeRow()], client)

    expect(deltas).toContainEqual({ workspaceMacId: "wm-1", count: 2 })
    expect(deltas).toContainEqual({ workspaceMacId: "wm-2", count: 1 })
  })

  test("returns [] when every row conflicted (empty RETURNING)", async () => {
    const client = makeClient()
    queueResult([])

    const deltas = await repo.upsertMonthlyPresence([makeRow()], client)

    expect(deltas).toEqual([])
  })
})

describe("MacRepository — upsertHourlyPresence", () => {
  test("returns without inserting for an empty batch", async () => {
    const client = makeClient()

    await repo.upsertHourlyPresence([], client)

    expect(client.insert).not.toHaveBeenCalled()
  })

  test("inserts hourly presence rows and ignores conflicts", async () => {
    const client = makeClient()
    const rows = [
      {
        workspaceId: "ws-1",
        contactId: "c-1",
        contactInboxId: "ci-1",
        inboxId: "ib-1",
        hourBucket: new Date("2026-05-01T10:00:00.000Z"),
      },
    ]

    await repo.upsertHourlyPresence(rows, client)

    expect(client.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "cah.contactId",
        hourBucket: "cah.hourBucket",
      }),
    )
    const chain = (client.insert as ReturnType<typeof vi.fn>).mock.results[0]
      ?.value as QueryChain
    expect(chain.values).toHaveBeenCalledWith(rows)
    expect(chain.onConflictDoNothing).toHaveBeenCalledTimes(1)
  })
})

describe("MacRepository — getInboxIdsByContactInboxIds", () => {
  test("returns empty map without querying when input is empty", async () => {
    const repo = new MacRepository()

    const result = await repo.getInboxIdsByContactInboxIds([])

    expect(result.size).toBe(0)
    expect(dbSelect).not.toHaveBeenCalled()
  })

  test("maps each contactInboxId to its inboxId from fetched rows", async () => {
    const repo = new MacRepository()
    queueResult([
      { contactInboxId: "ci-1", inboxId: "ib-1" },
      { contactInboxId: "ci-2", inboxId: "ib-2" },
    ])

    const result = await repo.getInboxIdsByContactInboxIds(["ci-1", "ci-2"])

    expect(result.get("ci-1")).toBe("ib-1")
    expect(result.get("ci-2")).toBe("ib-2")
    expect(result.size).toBe(2)
  })

  test("omits contactInboxIds the database did not return", async () => {
    const repo = new MacRepository()
    queueResult([{ contactInboxId: "ci-1", inboxId: "ib-1" }])

    const result = await repo.getInboxIdsByContactInboxIds(["ci-1", "ci-gone"])

    expect(result.get("ci-1")).toBe("ib-1")
    expect(result.has("ci-gone")).toBe(false)
  })
})

describe("MacRepository — addWorkspaceMacCount", () => {
  test("a single delta issues one update and coerces macCount", async () => {
    const client = makeClient()
    queueResult([{ id: "wm-1", macCount: "5" }])

    const rows = await repo.addWorkspaceMacCount(
      [makeDelta({ count: 5 })],
      client,
    )

    expect(client.update).toHaveBeenCalledTimes(1)
    expect(incrementCounts(client.update as ReturnType<typeof vi.fn>)).toEqual([
      5,
    ])
    expect(rows).toEqual([{ workspaceMacId: "wm-1", macCount: 5 }])
  })

  test("two same-id deltas issue two additive updates", async () => {
    const client = makeClient()
    queueResult([{ id: "wm-1", macCount: "2" }])
    queueResult([{ id: "wm-1", macCount: "5" }])

    const rows = await repo.addWorkspaceMacCount(
      [makeDelta({ count: 2 }), makeDelta({ count: 3 })],
      client,
    )

    expect(client.update).toHaveBeenCalledTimes(2)
    expect(incrementCounts(client.update as ReturnType<typeof vi.fn>)).toEqual([
      2, 3,
    ])
    expect(rows.map((row) => row.macCount)).toEqual([2, 5])
  })

  test("a delta whose update returns no row is skipped", async () => {
    const client = makeClient()
    queueResult([])
    queueResult([{ id: "wm-2", macCount: 4 }])

    const rows = await repo.addWorkspaceMacCount(
      [makeDelta({ id: "wm-missing" }), makeDelta({ id: "wm-2", count: 4 })],
      client,
    )

    expect(client.update).toHaveBeenCalledTimes(2)
    expect(rows).toEqual([{ workspaceMacId: "wm-2", macCount: 4 }])
  })
})

describe("MacRepository — getActiveContactCountByWorkspaceId", () => {
  test("returns macCount and ISO period bounds from the row", async () => {
    queueResult([
      {
        periodStart: "2026-05-01T00:00:00.000Z",
        periodEnd: "2026-06-01T00:00:00.000Z",
        macCount: "12",
      },
    ])

    const result = await repo.getActiveContactCountByWorkspaceId({
      workspaceId: "ws-1",
    })

    expect(result.macCount).toBe(12)
    expect(result.periodStart).toBe("2026-05-01T00:00:00.000Z")
    expect(result.periodEnd).toBe("2026-06-01T00:00:00.000Z")
  })

  test("returns a zero count when no active row exists", async () => {
    queueResult([])

    const result = await repo.getActiveContactCountByWorkspaceId({
      workspaceId: "ws-1",
    })

    expect(result.macCount).toBe(0)
    expect(result.periodStart).toBeUndefined()
    expect(result.periodEnd).toBeNull()
  })
})

describe("MacRepository — countActiveContactsByWorkspace", () => {
  test("counts distinct hourly contacts in the requested range", async () => {
    const from = new Date("2026-05-10T00:00:00.000Z")
    const to = new Date("2026-05-20T00:00:00.000Z")
    queueResult([{ value: "2" }])

    const result = await repo.countActiveContactsByWorkspace({
      workspaceId: "ws-1",
      from,
      to,
    })

    expect(result).toBe(2)
    expect(countDistinct).toHaveBeenCalledWith("cah.contactId")
    expect(dbSelect).toHaveBeenCalledWith({
      value: { __countDistinct: true, column: "cah.contactId" },
    })

    const chain = dbSelect.mock.results.at(-1)?.value as QueryChain
    expect(chain.from).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "cah.contactId",
        hourBucket: "cah.hourBucket",
      }),
    )
    expect(chain.innerJoin).not.toHaveBeenCalled()
    expect(eq).toHaveBeenCalledWith("cah.workspaceId", "ws-1")
    expect(gte).toHaveBeenCalledWith("cah.hourBucket", from)
    expect(lte).toHaveBeenCalledWith("cah.hourBucket", to)
    expect(dbExecute).not.toHaveBeenCalled()
  })

  test("filters by inbox ids and by channel through a workspace-scoped inbox subquery", async () => {
    queueResult([{ value: "1" }])
    queueResult([])
    inArray.mockClear()

    await repo.countActiveContactsByWorkspace({
      workspaceId: "ws-1",
      from: new Date("2026-05-10T00:00:00.000Z"),
      to: new Date("2026-05-20T00:00:00.000Z"),
      inboxIds: ["9", "3"],
    })
    expect(inArray).toHaveBeenCalledWith("cah.inboxId", ["3", "9"])

    inArray.mockClear()
    await repo.countActiveContactsByWorkspace({
      workspaceId: "ws-1",
      from: new Date("2026-05-10T00:00:00.000Z"),
      to: new Date("2026-05-20T00:00:00.000Z"),
      channels: ["whatsapp"],
    })
    expect(inArray).toHaveBeenCalledWith("inbox.channel", ["whatsapp"])
    expect(eq).toHaveBeenCalledWith("inbox.workspaceId", "ws-1")
    expect(inArray).toHaveBeenCalledWith("cah.inboxId", expect.anything())
  })

  test("adds no inbox predicate when unfiltered", async () => {
    queueResult([])
    inArray.mockClear()
    await repo.countActiveContactsByWorkspace({
      workspaceId: "ws-1",
      from: new Date("2026-05-10T00:00:00.000Z"),
      to: new Date("2026-05-20T00:00:00.000Z"),
    })
    expect(inArray).not.toHaveBeenCalled()
  })

  test("returns 0 when no hourly rows match the range", async () => {
    queueResult([])

    const result = await repo.countActiveContactsByWorkspace({
      workspaceId: "ws-1",
      from: new Date("2026-05-10T00:00:00.000Z"),
      to: new Date("2026-05-20T00:00:00.000Z"),
    })

    expect(result).toBe(0)
  })
})
