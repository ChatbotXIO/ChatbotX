import { describe, expect, test, vi } from "vitest"
import type { UnavailableShard } from "../src/sharding/message/connection-manager"
import type {
  ReadableShardScan,
  TimelinePlan,
} from "../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import {
  type QueryShardWindow,
  readTimeline,
  type ShardFailurePolicy,
  type TimelineRow,
} from "../src/sharding/message/repository/timeline-reader/read-timeline"
import type { WindowRequest } from "../src/sharding/message/repository/timeline-reader/window-queries"

type Row = TimelineRow & { shardOfOrigin: string }

const NOW = new Date("2026-12-09T12:00:00.000Z")
const DAY_MS = 24 * 60 * 60 * 1000

/** `at` is the exact microsecond text; `createdAt` is the same instant as a Date. */
const row = (
  shardId: string,
  id: string,
  at: string,
  conversationId = "c1",
): Row => ({
  conversationId,
  createdAt: new Date(at),
  createdAtText: at,
  id,
  shardOfOrigin: shardId,
})

/** Newest first: later exact text, then larger numeric id. */
const newestFirst = (a: TimelineRow, b: TimelineRow): number => {
  if (a.createdAtText !== b.createdAtText) {
    return a.createdAtText < b.createdAtText ? 1 : -1
  }
  return Number(BigInt(b.id) - BigInt(a.id))
}

/** An in-memory database that answers a window request exactly as the SQL does. */
const fakeShard = (
  id: string,
  rows: Row[],
  options: { lowerLimit?: Date } = {},
) => {
  const requests: WindowRequest[] = []
  const query: QueryShardWindow<Row> = (request) => {
    requests.push(request)
    const { cursor, limit, window } = request
    const after = (candidate: Row): boolean => {
      if (!cursor) {
        return true
      }
      const cursorAt = cursor.createdAtText ?? cursor.createdAt.toISOString()
      return (
        candidate.createdAtText < cursorAt ||
        (candidate.createdAtText === cursorAt &&
          BigInt(candidate.id) < BigInt(cursor.id))
      )
    }
    const inWindow = (candidate: Row): boolean =>
      (!window.lower || candidate.createdAt >= window.lower) &&
      (!window.upper || candidate.createdAt < window.upper)
    return Promise.resolve(
      rows
        .filter((candidate) => after(candidate) && inWindow(candidate))
        .sort(newestFirst)
        .slice(0, limit),
    )
  }
  const scan: ReadableShardScan = {
    client: {} as never,
    conversationIds: ["c1"],
    lowerLimit: options.lowerLimit ?? null,
    shard: { id } as never,
  }
  return { id, query, requests, scan }
}

type FakeShard = ReturnType<typeof fakeShard>

/** Routes a request to the fake database it is for. */
const routeTo =
  (shards: FakeShard[]): QueryShardWindow<Row> =>
  (request) => {
    const target = shards.find((shard) => shard.id === request.scan.shard.id)
    if (!target) {
      throw new Error("unknown shard")
    }
    return target.query(request)
  }

const read = (
  shards: FakeShard[],
  options: {
    cursor?: Parameters<typeof readTimeline<Row>>[0]["cursor"]
    failurePolicy?: ShardFailurePolicy
    limit: number
    queryShardWindow?: QueryShardWindow<Row>
    unavailable?: UnavailableShard[]
  },
) =>
  readTimeline<Row>({
    cursor: options.cursor,
    failurePolicy: options.failurePolicy ?? "failClosed",
    limit: options.limit,
    now: NOW,
    plan: {
      readable: shards.map((shard) => shard.scan),
      unavailable: options.unavailable ?? [],
    } satisfies TimelinePlan,
    queryShardWindow: options.queryShardWindow ?? routeTo(shards),
  })

const idsOf = (page: { entries: { row: Row }[] }) =>
  page.entries.map((entry) => entry.row.id)

/** Every page of a listing, following the cursor. */
const readAll = async (
  shards: FakeShard[],
  limit: number,
): Promise<string[]> => {
  const ids: string[] = []
  let cursor: Parameters<typeof readTimeline<Row>>[0]["cursor"]
  for (let pageNumber = 0; pageNumber < 200; pageNumber++) {
    const page = await read(shards, { cursor, limit })
    ids.push(...idsOf(page))
    if (!page.nextCursor) {
      return ids
    }
    cursor = page.nextCursor
  }
  throw new Error("pagination did not end")
}

describe("readTimeline merge", () => {
  test("a row on two databases counts once, twins in two conversations stay two", async () => {
    const at = "2026-12-05T10:00:00.000000Z"
    const a = fakeShard("a", [row("a", "7", at, "c1"), row("a", "7", at, "c2")])
    const b = fakeShard("b", [row("b", "7", at, "c1")])

    const page = await read([a, b], { limit: 10 })

    expect(
      page.entries.map(({ row: entry }) => [entry.id, entry.conversationId]),
    ).toEqual([
      ["7", "c2"],
      ["7", "c1"],
    ])
  })

  test("merges databases with overlapping time ranges into one newest-first order", async () => {
    const a = fakeShard("a", [
      row("a", "5", "2026-12-05T10:00:00.000000Z"),
      row("a", "1", "2026-12-01T10:00:00.000000Z"),
      row("a", "3", "2026-12-03T10:00:00.000000Z"),
    ])
    const b = fakeShard("b", [
      row("b", "2", "2026-12-02T10:00:00.000000Z"),
      row("b", "4", "2026-12-04T10:00:00.000000Z"),
      row("b", "6", "2026-12-06T10:00:00.000000Z"),
    ])

    const page = await read([a, b], { limit: 4 })

    expect(idsOf(page)).toEqual(["6", "5", "4", "3"])
    expect(page.nextCursor).toMatchObject({
      createdAtText: "2026-12-03T10:00:00.000000Z",
      id: "3",
    })
  })

  test("every database is asked after the same public cursor", async () => {
    const cursor = {
      createdAt: new Date("2026-12-05T10:00:00.000Z"),
      createdAtText: "2026-12-05T10:00:00.000123Z",
      id: "50",
    }
    const a = fakeShard("a", [])
    const b = fakeShard("b", [])

    await read([a, b], { cursor, limit: 3 })

    expect(a.requests[0]?.cursor).toEqual(cursor)
    expect(b.requests[0]?.cursor).toEqual(cursor)
  })

  test("orders rows of the same millisecond by exact microseconds, then by numeric id", async () => {
    // Seeded out of order, so only the merge can put them right.
    const a = fakeShard("a", [
      row("a", "1", "2026-12-09T10:10:25.949100Z"),
      row("a", "9", "2026-12-09T10:10:25.949500Z"),
      row("a", "100", "2026-12-09T10:10:25.949500Z"),
    ])
    const b = fakeShard("b", [
      row("b", "10", "2026-12-09T10:10:25.949500Z"),
      row("b", "5", "2026-12-09T10:10:25.949900Z"),
    ])

    const page = await read([a, b], { limit: 10 })

    // 9 < 10 < 100 numerically; as text "100" < "9" would be wrong.
    expect(idsOf(page)).toEqual(["5", "100", "10", "9", "1"])
  })

  test("duplicates do not shorten a page: each database reads limit + 1 rows, so the page still has limit unique ones", async () => {
    const shared = [
      row("a", "6", "2026-12-06T10:00:00.000000Z"),
      row("a", "5", "2026-12-05T10:00:00.000000Z"),
      row("a", "4", "2026-12-04T10:00:00.000000Z"),
      row("a", "3", "2026-12-03T10:00:00.000000Z"),
      row("a", "2", "2026-12-02T10:00:00.000000Z"),
      row("a", "1", "2026-12-01T10:00:00.000000Z"),
    ]
    const a = fakeShard("a", shared)
    const b = fakeShard(
      "b",
      shared.map((entry) => ({ ...entry, shardOfOrigin: "b" })),
    )

    const page = await read([a, b], { limit: 3 })

    expect(idsOf(page)).toEqual(["6", "5", "4"])
    expect(page.nextCursor?.id).toBe("4")
  })

  test("a database whose rows are all older does not hide newer rows of another that is read further", async () => {
    // A holds only old rows, B a long newer run: the first read of B alone
    // cannot place A's rows until B has been read past them.
    const a = fakeShard("a", [
      row("a", "1", "2026-11-01T10:00:00.000000Z"),
      row("a", "2", "2026-11-02T10:00:00.000000Z"),
    ])
    const b = fakeShard(
      "b",
      Array.from({ length: 6 }, (_, index) =>
        row("b", String(10 + index), `2026-12-0${index + 1}T10:00:00.000000Z`),
      ),
    )

    expect(await readAll([a, b], 2)).toEqual([
      "15",
      "14",
      "13",
      "12",
      "11",
      "10",
      "2",
      "1",
    ])
  })

  test("back-dated rows on the newer database are paged exactly once, in order, for limits 1 to 3", async () => {
    const older = fakeShard("older", [
      row("older", "1", "2026-01-10T10:00:00.000000Z"),
      row("older", "3", "2026-01-20T10:00:00.000000Z"),
      row("older", "5", "2026-06-20T10:00:00.000000Z"),
    ])
    // The newer write shard also took a back-dated import and a tie.
    const newer = fakeShard("newer", [
      row("newer", "2", "2026-01-15T10:00:00.000000Z"),
      row("newer", "4", "2026-06-20T10:00:00.000000Z"),
      row("newer", "6", "2026-12-01T10:00:00.000000Z"),
      row("newer", "0", "2025-12-31T10:00:00.000000Z"),
    ])
    const expected = ["6", "5", "4", "3", "2", "1", "0"]

    for (const limit of [1, 2, 3]) {
      expect(await readAll([older, newer], limit)).toEqual(expected)
    }
  })

  test("a page with exactly `limit` rows has no next cursor and no extra read is needed", async () => {
    const a = fakeShard("a", [
      row("a", "2", "2026-12-02T10:00:00.000000Z"),
      row("a", "1", "2026-12-01T10:00:00.000000Z"),
    ])

    const page = await read([a], { limit: 2 })

    expect(idsOf(page)).toEqual(["2", "1"])
    expect(page.nextCursor).toBeNull()
  })

  test("no databases give an empty page", async () => {
    const page = await read([], { limit: 5 })

    expect(page).toEqual({
      entries: [],
      hasPartialResults: false,
      nextCursor: null,
    })
  })

  test("each entry says which database it came from", async () => {
    const a = fakeShard("a", [row("a", "2", "2026-12-02T10:00:00.000000Z")])
    const b = fakeShard("b", [row("b", "1", "2026-12-01T10:00:00.000000Z")])

    const page = await read([a, b], { limit: 5 })

    expect(page.entries.map((entry) => entry.shard.id)).toEqual(["a", "b"])
  })
})

describe("readTimeline windows", () => {
  const floorAt = new Date("2024-01-01T00:00:00.000Z")

  test("a bounded database is read newest window first and stops once it has limit + 1 rows", async () => {
    const recent = row("a", "9", "2026-12-08T10:00:00.000000Z")
    const old = row("a", "1", "2025-01-01T10:00:00.000000Z")
    const a = fakeShard("a", [recent, old], { lowerLimit: floorAt })

    const page = await read([a], { limit: 1 })

    expect(idsOf(page)).toEqual(["9"])
    // 9 and 1 are `limit + 1`: both windows are needed here, but a third is not.
    expect(a.requests.length).toBeLessThanOrEqual(5)
  })

  test("with enough recent rows the older windows are never queried", async () => {
    const a = fakeShard(
      "a",
      [
        row("a", "3", "2026-12-08T10:00:00.000000Z"),
        row("a", "2", "2026-12-07T10:00:00.000000Z"),
        row("a", "1", "2026-12-06T10:00:00.000000Z"),
        row("a", "0", "2025-02-01T10:00:00.000000Z"),
      ],
      { lowerLimit: floorAt },
    )

    await read([a], { limit: 2 })

    expect(a.requests).toHaveLength(1)
    expect(a.requests[0]?.window.lower).toEqual(
      new Date(NOW.getTime() - 7 * DAY_MS),
    )
    expect(a.requests[0]?.window.upper).toBeNull()
  })

  test("a database with no floor is read recent window first, so a recent page plans no old chunk", async () => {
    const a = fakeShard("a", [
      row("a", "3", "2026-12-08T10:00:00.000000Z"),
      row("a", "2", "2026-12-07T10:00:00.000000Z"),
      row("a", "1", "2020-01-01T10:00:00.000000Z"),
    ])

    await read([a], { limit: 1 })

    expect(a.requests).toHaveLength(1)
    expect(a.requests[0]?.window).toEqual({
      lower: new Date(NOW.getTime() - 7 * DAY_MS),
      upper: null,
    })
  })

  test("a database with no floor still finds rows older than 365 days and from 1970", async () => {
    const a = fakeShard("a", [
      row("a", "3", "2026-12-08T10:00:00.000000Z"),
      row("a", "2", "2020-01-01T10:00:00.000000Z"),
      row("a", "1", "1970-01-01T00:00:05.000000Z"),
    ])

    expect(await readAll([a], 1)).toEqual(["3", "2", "1"])
  })

  test("a window query asks only for the rows still missing", async () => {
    const a = fakeShard(
      "a",
      [
        row("a", "5", "2026-12-08T10:00:00.000000Z"),
        row("a", "4", "2026-11-20T10:00:00.000000Z"),
        row("a", "3", "2026-10-01T10:00:00.000000Z"),
      ],
      { lowerLimit: floorAt },
    )

    await read([a], { limit: 2 })

    expect(a.requests.map((request) => request.limit)).toEqual([3, 2, 1])
  })

  test("sparse history (days, weeks, months, years apart) equals the unbounded merge", async () => {
    const days = (count: number) =>
      new Date(NOW.getTime() - count * DAY_MS)
        .toISOString()
        .replace("Z", "000Z")
    const rows = [1, 40, 400, 3000].map((count, index) =>
      row("a", String(100 - index), days(count)),
    )
    const bounded = fakeShard("a", rows, {
      lowerLimit: new Date(NOW.getTime() - 3100 * DAY_MS),
    })
    const unbounded = fakeShard("a", rows)

    for (const limit of [1, 2, 3]) {
      expect(await readAll([bounded], limit)).toEqual(
        await readAll([unbounded], limit),
      )
    }
  })

  test("a row exactly on a window edge is read once, in the window that owns it", async () => {
    const edge = new Date(NOW.getTime() - 7 * DAY_MS)
    const a = fakeShard(
      "a",
      [
        row("a", "2", edge.toISOString().replace("Z", "000Z")),
        row(
          "a",
          "1",
          new Date(edge.getTime() - 1).toISOString().replace("Z", "000Z"),
        ),
      ],
      { lowerLimit: floorAt },
    )

    expect(await readAll([a], 1)).toEqual(["2", "1"])
  })

  test("the window lower edge is never the cursor handed out", async () => {
    const a = fakeShard(
      "a",
      [
        row("a", "3", "2026-12-08T10:00:00.000000Z"),
        row("a", "2", "2026-11-01T10:00:00.000000Z"),
        row("a", "1", "2026-10-01T10:00:00.000000Z"),
      ],
      { lowerLimit: floorAt },
    )

    const page = await read([a], { limit: 2 })

    expect(page.nextCursor).toMatchObject({ id: "2" })
    expect(page.nextCursor?.createdAtText).toBe("2026-11-01T10:00:00.000000Z")
  })

  test("a row at the floor is still read, in a window that ends at the lower limit", async () => {
    // The floor row is at 10:30; the safe lower limit (start of the previous hour) is 09:00.
    const a = fakeShard("a", [row("a", "1", "2026-03-10T10:30:00.000000Z")], {
      lowerLimit: new Date("2026-03-10T09:00:00.000Z"),
    })

    expect(await readAll([a], 1)).toEqual(["1"])
    expect(a.requests.at(-1)?.window.lower?.toISOString()).toBe(
      "2026-03-10T09:00:00.000Z",
    )
  })
})

describe("readTimeline failures", () => {
  const failing = (shard: FakeShard): FakeShard => ({
    ...shard,
    query: () => Promise.reject(new Error("shard down")),
  })

  test("the inbox fails closed: any failing database fails the page", async () => {
    const healthy = fakeShard("a", [
      row("a", "1", "2026-12-01T10:00:00.000000Z"),
    ])
    const broken = failing(fakeShard("b", []))

    await expect(
      read([healthy, broken], {
        limit: 5,
        queryShardWindow: routeTo([healthy, broken]),
      }),
    ).rejects.toThrow("shard down")
  })

  test("the inbox fails closed on an unavailable database too", async () => {
    const healthy = fakeShard("a", [])
    const error = new Error("floors unreadable")

    await expect(
      read([healthy], {
        limit: 5,
        unavailable: [{ error, shard: { id: "b" } as never }],
      }),
    ).rejects.toBe(error)
  })

  test("comments keep the rows of the healthy databases, flag the page, and give no next cursor", async () => {
    const healthy = fakeShard("a", [
      row("a", "3", "2026-12-03T10:00:00.000000Z"),
      row("a", "2", "2026-12-02T10:00:00.000000Z"),
      row("a", "1", "2026-12-01T10:00:00.000000Z"),
    ])
    const broken = failing(fakeShard("b", []))

    const page = await read([healthy, broken], {
      failurePolicy: "partial",
      limit: 2,
    })

    expect(idsOf(page)).toEqual(["3", "2"])
    expect(page.hasPartialResults).toBe(true)
    // A cursor would skip what the failed database holds.
    expect(page.nextCursor).toBeNull()
  })

  test("comments flag an unavailable database as partial", async () => {
    const healthy = fakeShard("a", [
      row("a", "1", "2026-12-01T10:00:00.000000Z"),
    ])

    const page = await read([healthy], {
      failurePolicy: "partial",
      limit: 5,
      unavailable: [{ error: new Error("x"), shard: { id: "b" } as never }],
    })

    expect(idsOf(page)).toEqual(["1"])
    expect(page.hasPartialResults).toBe(true)
  })

  test("a retryable database error is retried before it fails the page", async () => {
    const a = fakeShard("a", [row("a", "1", "2026-12-01T10:00:00.000000Z")])
    const flaky = vi
      .fn<QueryShardWindow<Row>>()
      .mockRejectedValueOnce(
        Object.assign(new Error("reset"), { code: "ECONNRESET" }),
      )
      .mockImplementation(a.query)

    const page = await read([a], { limit: 5, queryShardWindow: flaky })

    expect(idsOf(page)).toEqual(["1"])
    // The failed call is repeated with the very same request.
    expect(flaky.mock.calls[1]?.[0]).toEqual(flaky.mock.calls[0]?.[0])
  })
})
