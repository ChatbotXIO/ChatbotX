import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { logger } from "../src/logger"
import {
  decodeMessageRow,
  lastMessagesByConversationsSql,
  readLastMessagesFromShard,
} from "../src/sharding/message/repository/last-messages"
import { ShardedMessageRepository } from "../src/sharding/message/repository/sharded-message-repository"

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, factory: () => unknown) => factory()),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
  distributedLock: { runExclusive: vi.fn() },
}))

const HOUR_MS = 60 * 60 * 1000
const NOW = Date.now()
const hoursAgo = (hours: number): Date => new Date(NOW - hours * HOUR_MS)

const dialect = new PgDialect()

const rawRow = (conversationId: string, createdAt: Date, id: string) => ({
  id,
  createdAt,
  conversationId,
  workspaceId: "ws-1",
  contactInboxId: "ci-1",
  messageType: "incoming",
  senderType: "contact",
  contentType: "text",
  type: "message",
  text: "hi",
})

interface FakeShard {
  executed: { params: unknown[]; text: string }[]
  rows: Record<string, unknown>[]
  shard: {
    endTime: Date | null
    id: string
    shard: { id: string }
    shardId: string
    startTime: Date
  }
}

const makeShard = (
  id: string,
  endTime: Date | null,
  rows: Record<string, unknown>[] = [],
): FakeShard => ({
  executed: [],
  rows,
  shard: { id, shard: { id }, shardId: id, startTime: new Date(0), endTime },
})

const makeRepository = (
  shards: FakeShard[],
  options: {
    writeShard?: FakeShard | null
    failOn?: string
    /** Fails the statement whose SQL text matches, on any shard. */
    failQuery?: (text: string) => boolean
    /** Extra registered ranges: the same physical shard, another time range. */
    extraRanges?: FakeShard["shard"][]
  } = {},
) => {
  const all = [...shards, ...(options.writeShard ? [options.writeShard] : [])]
  const clientOf = (fake: FakeShard) => {
    const groupBy = vi.fn().mockResolvedValue([])
    return {
      execute: vi.fn((query: Parameters<typeof dialect.sqlToQuery>[0]) => {
        if (fake.shard.shard.id === options.failOn) {
          return Promise.reject(new Error("shard down"))
        }
        const { sql: text, params } = dialect.sqlToQuery(query)
        if (options.failQuery?.(text)) {
          return Promise.reject(new Error("group failed"))
        }
        fake.executed.push({ text, params })
        return Promise.resolve({ rows: fake.rows })
      }),
      select: vi.fn(() => ({
        from: () => ({ where: () => ({ groupBy }) }),
      })),
    }
  }
  const manager = {
    // The registry returns every range overlapping the window, one row per range.
    getShardsForTimeRange: vi.fn((start: Date, end: Date) =>
      Promise.resolve(
        [...shards.map((fake) => fake.shard), ...(options.extraRanges ?? [])]
          .filter(
            (range) =>
              range.startTime <= end &&
              (range.endTime === null || range.endTime >= start),
          )
          .sort((a, b) => a.startTime.getTime() - b.startTime.getTime()),
      ),
    ),
    getWriteShardInfo: vi
      .fn()
      .mockResolvedValue(options.writeShard?.shard ?? null),
    withShardClientForRead: vi.fn(
      (
        shard: { id: string },
        run: (client: ReturnType<typeof clientOf>) => Promise<unknown>,
      ) => {
        const fake = all.find(
          (candidate) => candidate.shard.shard.id === shard.id,
        )
        if (!fake) {
          throw new Error(`unknown shard ${shard.id}`)
        }
        return run(clientOf(fake))
      },
    ),
  }
  return {
    manager,
    repository: new ShardedMessageRepository(manager as never),
  }
}

describe("lastMessagesByConversationsSql", () => {
  test("binds ids and window starts as two array parameters, never interpolated", () => {
    const query = dialect.sqlToQuery(
      lastMessagesByConversationsSql({
        lookups: [
          { conversationId: "11", sinceTime: new Date("2026-12-01T00:00:00Z") },
          { conversationId: "12", sinceTime: new Date("2026-12-02T00:00:00Z") },
        ],
        lowerBound: new Date("2026-12-01T00:00:00Z"),
        workspaceId: "99",
      }),
    )

    expect(query.sql).toContain("CROSS JOIN LATERAL")
    expect(query.sql).toContain(
      'ORDER BY "Message"."createdAt" DESC, "Message"."id" DESC',
    )
    expect(query.sql).toContain("LIMIT 1")
    expect(query.sql).not.toContain("'11'")
    expect(query.params).toContainEqual(["11", "12"])
    expect(query.params).toContainEqual([
      "2026-12-01T00:00:00.000Z",
      "2026-12-02T00:00:00.000Z",
    ])
    expect(query.params).toContain("99")
  })

  test("leaves the global lower bound out when not given", () => {
    const query = dialect.sqlToQuery(
      lastMessagesByConversationsSql({
        lookups: [{ conversationId: "11", sinceTime: new Date(0) }],
        lowerBound: null,
        workspaceId: "99",
      }),
    )

    expect(query.sql.match(/"createdAt" >=/g)).toHaveLength(1)
  })
})

describe("decodeMessageRow", () => {
  test("decodes a raw row the way the query builder does", () => {
    const decoded = decodeMessageRow(
      rawRow("11", new Date("2026-12-01T00:00:00.123Z"), "5"),
    )

    expect(decoded.createdAt).toEqual(new Date("2026-12-01T00:00:00.123Z"))
    expect(decoded.id).toBe("5")
    expect(decoded.sourceId).toBeNull()
  })
})

describe("ShardedMessageRepository.findLastByConversations", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("reads each database once for every conversation and maps results by id", async () => {
    const shard = makeShard("a", null, [
      rawRow("11", hoursAgo(2), "5"),
      rawRow("12", hoursAgo(3), "6"),
    ])
    const { repository } = makeRepository([shard])

    const found = await repository.findLastByConversations(
      [
        { conversationId: "11", sinceTime: hoursAgo(5) },
        { conversationId: "12", sinceTime: hoursAgo(5) },
        { conversationId: "13", sinceTime: hoursAgo(5) },
      ],
      { workspaceId: "ws-1" },
    )

    expect(shard.executed).toHaveLength(1)
    expect(found.get("11")?.id).toBe("5")
    expect(found.get("11")?.attachmentCount).toBe(0)
    expect(found.get("12")?.id).toBe("6")
    expect(found.get("13")).toBeNull()
  })

  test("keeps the newest message when two databases answer for one conversation", async () => {
    const older = makeShard("a", null, [rawRow("11", hoursAgo(9), "1")])
    const newer = makeShard("b", null, [rawRow("11", hoursAgo(1), "2")])
    const { repository } = makeRepository([older, newer])

    const found = await repository.findLastByConversations(
      [{ conversationId: "11", sinceTime: hoursAgo(20) }],
      { workspaceId: "ws-1" },
    )

    expect(found.get("11")?.id).toBe("2")
  })

  test("sends a lookup only to the databases the single read would pick for its window", async () => {
    const closed = makeShard("closed", hoursAgo(10), [])
    const open = makeShard("open", null, [])
    const { repository } = makeRepository([closed, open])

    await repository.findLastByConversations(
      [
        { conversationId: "11", sinceTime: hoursAgo(48) },
        { conversationId: "12", sinceTime: hoursAgo(2) },
      ],
      { workspaceId: "ws-1" },
    )

    expect(closed.executed[0]?.params).toContainEqual(["11"])
    expect(open.executed[0]?.params).toContainEqual(["11", "12"])
    expect(closed.executed).toHaveLength(1)
  })

  test("always reads the workspace's write shard, even for a window after its range ended", async () => {
    const ended = makeShard("write", hoursAgo(10), [])
    const { repository } = makeRepository([ended], { writeShard: ended })

    await repository.findLastByConversations(
      [{ conversationId: "11", sinceTime: hoursAgo(2) }],
      { workspaceId: "ws-1" },
    )

    expect(ended.executed).toHaveLength(1)
  })

  test("reads full-history lookups apart so they do not lower the bound of the others", async () => {
    const shard = makeShard("a", null, [])
    const { repository } = makeRepository([shard])

    await repository.findLastByConversations(
      [
        { conversationId: "11", sinceTime: new Date(0) },
        { conversationId: "12", sinceTime: hoursAgo(3) },
      ],
      { workspaceId: "ws-1" },
    )

    expect(shard.executed).toHaveLength(2)
    const boundedStatement = shard.executed.find((query) =>
      query.params.some(
        (param) =>
          Array.isArray(param) && param.length === 1 && param[0] === "12",
      ),
    )
    expect(boundedStatement?.text.match(/"createdAt" >=/g)).toHaveLength(2)
  })

  test("routes lookups to the same databases as one single read each, for a shard with several ranges", async () => {
    // "multi" is registered twice: an old range that ended long ago and a
    // current one. A deduped view would keep only the old range and drop the
    // recent lookups the single read still sends there.
    const multi = makeShard("multi", hoursAgo(100))
    const multiCurrent = {
      ...multi.shard,
      id: "multi-current",
      startTime: hoursAgo(100),
      endTime: null,
    }
    const write = makeShard("write", hoursAgo(50))
    const closed = makeShard("closed", hoursAgo(10))
    const { manager, repository } = makeRepository([multi, closed], {
      writeShard: write,
      extraRanges: [multiCurrent],
    })
    const lookups = [
      { conversationId: "11", sinceTime: hoursAgo(200) },
      { conversationId: "12", sinceTime: hoursAgo(48) },
      { conversationId: "13", sinceTime: hoursAgo(2) },
    ]

    const expected = new Map<string, Set<string>>()
    for (const lookup of lookups) {
      manager.withShardClientForRead.mockClear()
      await repository.findLastByConversation(lookup.conversationId, {
        sinceTime: lookup.sinceTime,
        workspaceId: "ws-1",
      })
      expected.set(
        lookup.conversationId,
        new Set(
          manager.withShardClientForRead.mock.calls.map(([shard]) => shard.id),
        ),
      )
    }
    await repository.findLastByConversations(lookups, { workspaceId: "ws-1" })

    for (const lookup of lookups) {
      const actual = new Set(
        [multi, closed, write]
          .filter((fake) =>
            fake.executed.some((query) =>
              query.params.some(
                (param) =>
                  Array.isArray(param) && param.includes(lookup.conversationId),
              ),
            ),
          )
          .map((fake) => fake.shard.shard.id),
      )
      expect(actual).toEqual(expected.get(lookup.conversationId))
    }
    // The recent lookup reaches "multi" through its current range.
    expect(expected.get("13")?.has("multi")).toBe(true)
  })

  test("keeps the other group's rows when only the full-history group fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined)
    const shard = makeShard("a", null, [rawRow("12", hoursAgo(2), "6")])
    const { repository } = makeRepository([shard], {
      // The full-history statement has no global lower bound: one `createdAt >=`.
      failQuery: (text) => text.match(/"createdAt" >=/g)?.length === 1,
    })
    const lookups = [
      { conversationId: "11", sinceTime: new Date(0) },
      { conversationId: "12", sinceTime: hoursAgo(3) },
    ]

    const found = await repository.findLastByConversations(lookups, {
      workspaceId: "ws-1",
    })

    expect(found.get("12")?.id).toBe("6")
    expect(found.get("11")).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test("reads a stale anchor in its own statement so it does not lower the bound of the recent ones", async () => {
    const shard = makeShard("a", null, [])
    const { repository } = makeRepository([shard])

    await repository.findLastByConversations(
      [
        { conversationId: "11", sinceTime: hoursAgo(3) },
        { conversationId: "12", sinceTime: hoursAgo(24 * 400) },
      ],
      { workspaceId: "ws-1" },
    )

    expect(shard.executed).toHaveLength(2)
    const recentStatement = shard.executed.find((query) =>
      query.params.some((param) => Array.isArray(param) && param[0] === "11"),
    )
    expect(recentStatement?.params).toContain(hoursAgo(3).toISOString())
    expect(recentStatement?.params).not.toContainEqual("12")
  })

  test("logs a failing database and returns null for its conversations", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined)
    const { repository } = makeRepository([makeShard("bad", null)], {
      failOn: "bad",
    })

    const found = await repository.findLastByConversations(
      [{ conversationId: "11", sinceTime: hoursAgo(2) }],
      { workspaceId: "ws-1" },
    )

    expect(found.get("11")).toBeNull()
    expect(warn).toHaveBeenCalled()
  })

  test("returns an empty map without touching a database for no lookups", async () => {
    const { manager, repository } = makeRepository([makeShard("a", null)])

    const found = await repository.findLastByConversations([], {
      workspaceId: "ws-1",
    })

    expect(found.size).toBe(0)
    expect(manager.getShardsForTimeRange).not.toHaveBeenCalled()
  })

  test("rethrows a lost connection so the read can fall back to the primary", async () => {
    const lostConnection = new Error("Connection terminated unexpectedly")
    const client = { execute: vi.fn().mockRejectedValue(lostConnection) }

    await expect(
      readLastMessagesFromShard(client as never, {
        attachCounts: (messages) => Promise.resolve(messages as never),
        lookups: [{ conversationId: "11", sinceTime: hoursAgo(2) }],
        workspaceId: "ws-1",
      }),
    ).rejects.toBe(lostConnection)
  })
})
