import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test } from "vitest"
import { getSafeSinceTime } from "../src/repositories"
import {
  CONVERSATION_FLOOR_VERSION,
  conversationFloorMarkerValue,
  planConversationFloors,
  readConversationFloorState,
} from "../src/sharding/message/repository/timeline-reader/conversation-floor-plan"

interface FakeClient {
  calls: number
  execute: () => Promise<{
    rows: {
      conversationId: string | null
      oldestMessageAt: string | null
      verified: boolean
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
                },
              ]
            : floors.map(([conversationId, at]) => ({
                conversationId,
                oldestMessageAt: at,
                verified: state.verified,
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
            { conversationId: null, oldestMessageAt: null, verified: true },
          ],
        })
      },
    }
    const state = await readConversationFloorState(client as never, {
      conversationIds: ["c1"],
      workspaceId: "ws",
    })
    expect(state.verified).toBe(true)
    expect(statements).toHaveLength(1)
    const [statement] = statements
    expect(statement?.sql).toContain("t.xmin::text")
    expect(statement?.sql).toContain("tgenabled = 'O'")
    expect(statement?.params).toContain(`${CONVERSATION_FLOOR_VERSION}:`)
  })
})
