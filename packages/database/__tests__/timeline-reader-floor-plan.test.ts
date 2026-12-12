import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import { getSafeSinceTime } from "../src/repositories"
import {
  CONVERSATION_FLOOR_VERSION,
  conversationFloorMarkerValue,
  planBatchConversationFloors,
  planConversationFloors,
} from "../src/sharding/message/repository/timeline-reader/conversation-floor-plan"

interface FakeClient {
  calls: number
  execute: () => Promise<{
    rows: {
      conversationId: string | null
      oldestMessageAt: string | null
      verified: boolean
      workspaceId: string | null
    }[]
  }>
}

const shardOf = (
  id: string,
  state: { floors?: Record<string, string>; verified: boolean },
  fail?: Error,
) => {
  const floors = Object.entries(state.floors ?? {})
  const client: FakeClient = {
    calls: 0,
    execute: () => {
      client.calls += 1
      if (fail) {
        return Promise.reject(fail)
      }
      return Promise.resolve({
        rows:
          floors.length === 0
            ? [
                {
                  conversationId: null,
                  oldestMessageAt: null,
                  verified: state.verified,
                  workspaceId: null,
                },
              ]
            : floors.map(([conversationId, at]) => ({
                conversationId,
                oldestMessageAt: at,
                verified: state.verified,
                workspaceId: "ws",
              })),
      })
    },
  }
  return { client: client as never, fake: client, shard: { id } as never }
}

const plan = (
  readable: ReturnType<typeof shardOf>[],
  overrides: { conversationIds?: string[] } = {},
) =>
  planConversationFloors({
    conversationIds: overrides.conversationIds ?? ["c1"],
    readable,
    workspaceId: "ws",
  })

const safeStart = (iso: string): Date => getSafeSinceTime(new Date(iso)) as Date

describe("planConversationFloors", () => {
  test("a verified database with a floor row is read from the safe start of that floor", async () => {
    const shard = shardOf("a", {
      floors: { c1: "2026-03-01T10:30:00Z" },
      verified: true,
    })

    const { readable, unavailable } = await plan([shard])

    expect(unavailable).toEqual([])
    expect(readable).toHaveLength(1)
    expect(readable[0]).toMatchObject({
      conversationIds: ["c1"],
      lowerLimit: safeStart("2026-03-01T10:30:00Z"),
    })
    expect(readable[0]?.lowerLimit?.toISOString()).toBe(
      "2026-03-01T09:00:00.000Z",
    )
  })

  test("a verified database with no floor row is skipped: it holds no row of the conversation", async () => {
    const shard = shardOf("a", { verified: true })

    expect(await plan([shard])).toEqual({ readable: [], unavailable: [] })
  })

  test("a database that is not verified (marker or trigger missing) has no lower limit", async () => {
    const shard = shardOf("a", {
      floors: { c1: "2026-03-01T00:00:00Z" },
      verified: false,
    })

    const { readable } = await plan([shard])

    expect(readable).toHaveLength(1)
    expect(readable[0]).toMatchObject({
      conversationIds: ["c1"],
      lowerLimit: null,
    })
  })

  test("each database is asked once, for all conversation ids, whatever the answer", async () => {
    const shards = [
      shardOf("a", { floors: { c1: "2026-03-01T00:00:00Z" }, verified: true }),
      shardOf("b", { verified: false }),
      shardOf("c", { verified: true }),
    ]

    await plan(shards, { conversationIds: ["c1", "c2", "c3"] })

    for (const shard of shards) {
      expect(shard.fake.calls).toBe(1)
    }
  })

  test("the lower limit of several conversations is the oldest floor, narrowed to those that have one", async () => {
    const shard = shardOf("a", {
      floors: { c1: "2026-03-01T00:00:00Z", c3: "2026-01-15T00:00:00Z" },
      verified: true,
    })

    const { readable } = await plan([shard], {
      conversationIds: ["c1", "c2", "c3"],
    })

    expect(readable[0]).toMatchObject({
      conversationIds: ["c1", "c3"],
      lowerLimit: safeStart("2026-01-15T00:00:00Z"),
    })
  })

  test("databases are decided independently of each other", async () => {
    const { readable } = await plan([
      shardOf("a", { floors: { c1: "2026-03-01T00:00:00Z" }, verified: true }),
      shardOf("b", { verified: true }),
      shardOf("c", { verified: false }),
    ])

    expect(
      readable.map((scan) => [scan.shard.id, scan.lowerLimit === null]),
    ).toEqual([
      ["a", false],
      ["c", true],
    ])
  })

  test("a database whose floors cannot be read is reported as unavailable, not dropped", async () => {
    const error = new Error("down")

    const { readable, unavailable } = await plan([
      shardOf("a", { verified: true }, error),
      shardOf("b", { floors: { c1: "2026-03-01T00:00:00Z" }, verified: true }),
    ])

    expect(readable.map((scan) => scan.shard.id)).toEqual(["b"])
    expect(unavailable).toEqual([{ error, shard: { id: "a" } }])
  })

  test("no conversation ids reads every database without a floor and asks nobody", async () => {
    const shards = [
      shardOf("a", { verified: true }),
      shardOf("b", { verified: true }),
    ]

    const { readable, unavailable } = await plan(shards, {
      conversationIds: [],
    })

    expect(unavailable).toEqual([])
    expect(
      readable.map((scan) => [
        scan.shard.id,
        scan.lowerLimit,
        scan.conversationIds,
      ]),
    ).toEqual([
      ["a", null, []],
      ["b", null, []],
    ])
    expect(shards.map(({ fake }) => fake.calls)).toEqual([0, 0])
  })
})

describe("floor trust marker", () => {
  test("the marker value is the version bound to the trigger row xmin", () => {
    expect(conversationFloorMarkerValue("742")).toBe(
      `${CONVERSATION_FLOOR_VERSION}:742`,
    )
  })

  test("the trust check compares the marker with the version plus the current parent trigger xmin, in one statement", async () => {
    const statements: { params: unknown[]; sql: string }[] = []
    const client = {
      execute: (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
        statements.push(new PgDialect().sqlToQuery(query))
        return Promise.resolve({
          rows: [
            {
              conversationId: null,
              oldestMessageAt: null,
              verified: true,
              workspaceId: null,
            },
          ],
        })
      },
    }
    const planned = await planBatchConversationFloors({
      readable: [{ client: client as never, shard: { id: "a" } as never }],
      workspaces: [{ conversationIds: ["c1"], workspaceId: "ws" }],
    })
    // Trusted floors and no floor row: nothing to scan on this database.
    expect(planned.scans).toEqual([])
    expect(statements).toHaveLength(1)
    const [statement] = statements
    expect(statement?.sql).toContain("t.xmin::text")
    expect(statement?.sql).toContain("tgenabled = 'O'")
    expect(statement?.params).toContain(`${CONVERSATION_FLOOR_VERSION}:`)
  })
})

describe("planBatchConversationFloors", () => {
  type BatchRow = {
    conversationId: string | null
    oldestMessageAt: string | null
    verified: boolean
    workspaceId: string | null
  }
  const batchShard = (id: string, rows: BatchRow[], fail?: Error) => {
    const execute = vi.fn(() =>
      fail ? Promise.reject(fail) : Promise.resolve({ rows }),
    )
    return { client: { execute } as never, execute, shard: { id } as never }
  }
  const none = (verified: boolean): BatchRow => ({
    conversationId: null,
    oldestMessageAt: null,
    verified,
    workspaceId: null,
  })
  const workspaces = [
    { conversationIds: ["c1", "c2"], workspaceId: "w1" },
    { conversationIds: ["c1"], workspaceId: "w2" },
  ]

  test("reads each database once for every workspace and splits the floors per workspace", async () => {
    const verified = batchShard("v", [
      {
        conversationId: "c1",
        oldestMessageAt: "2026-01-01T00:00:00.000000Z",
        verified: true,
        workspaceId: "w1",
      },
    ])
    const unverified = batchShard("u", [none(false)])

    const result = await planBatchConversationFloors({
      readable: [verified, unverified],
      workspaces,
    })

    expect(verified.execute).toHaveBeenCalledOnce()
    expect(unverified.execute).toHaveBeenCalledOnce()
    expect(result.unavailable).toEqual([])
    // Verified: only w1's c1 has a floor (w1/c2 and w2/c1 hold nothing there).
    // Unverified: every conversation of every workspace may be anywhere.
    expect(
      result.scans.map(({ floors, scan, workspaceId }) => [
        scan.shard,
        workspaceId,
        scan.conversationIds,
        floors === null,
        scan.lowerLimit === null,
      ]),
    ).toEqual([
      [verified.shard, "w1", ["c1"], false, false],
      [unverified.shard, "w1", ["c1", "c2"], true, true],
      [unverified.shard, "w2", ["c1"], true, true],
    ])
  })

  test("a database whose floors cannot be read is unavailable, the others are still planned", async () => {
    const broken = batchShard("b", [], new Error("57014 canceled"))
    const fine = batchShard("f", [none(false)])

    const result = await planBatchConversationFloors({
      readable: [broken, fine],
      workspaces,
    })

    expect(result.unavailable.map(({ shard }) => shard)).toEqual([broken.shard])
    expect(result.scans.length).toBe(2)
  })
})
