import { beforeEach, describe, expect, test, vi } from "vitest"
import { ShardedMessageRepository } from "../src/sharding/message/repository/sharded-message-repository"

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, factory: () => unknown) => factory()),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
  distributedLock: { runExclusive: vi.fn() },
}))

type EarliestRow = {
  conversationId: string
  createdAtText: string
  workspaceId: string
}
type Answer = EarliestRow[] | Error | Promise<EarliestRow[]>

/**
 * A shard client: its first statement is the batched floor-state read (no
 * trust marker, so every conversation is read, unbounded), the second the
 * earliest-message statement, whose rows (or failure) the test chooses.
 */
const shardClient = (visits: string[], id: string, answer: Answer) => ({
  execute: vi
    .fn()
    .mockResolvedValueOnce({ rows: [] })
    .mockImplementationOnce(() => {
      visits.push(id)
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer).then((rows) => ({ rows }))
    }),
})

/** A shard manager that discovers the given databases (one client object each, as the registry hands out). */
const managerOf = (readable: { client: unknown; shard: { id: string } }[]) => ({
  discoverReadableShardsForWorkspaces: vi.fn(() =>
    Promise.resolve({ readable, unavailable: [] }),
  ),
})

const setup = (shards: { id: string; answer: Answer }[]) => {
  const visits: string[] = []
  const readable = shards.map(({ id, answer }) => ({
    client: shardClient(visits, id, answer),
    shard: { id },
  }))
  const shardManager = managerOf(readable)
  return {
    readable,
    repository: new ShardedMessageRepository(shardManager as never),
    shardManager,
    visits,
  }
}

const row = (conversationId: string, time: string): EarliestRow => ({
  workspaceId: "ws-1",
  conversationId,
  createdAtText: `2026-12-04T${time}Z`,
})

const params = {
  workspaces: [{ conversationIds: ["1", "2"], workspaceId: "ws-1" }],
}

describe("ShardedMessageRepository.findEarliestContactMessages over several databases", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("visits the databases one at a time in the registry's oldest-first order", async () => {
    let finishOldest: (rows: EarliestRow[]) => void = () => undefined
    const oldest = new Promise<EarliestRow[]>((resolve) => {
      finishOldest = resolve
    })
    const { repository, visits } = setup([
      { id: "oldest", answer: oldest },
      { id: "middle", answer: [] },
      { id: "newest", answer: [] },
    ])

    const pending = repository.findEarliestContactMessages(params)
    await vi.waitFor(() => expect(visits).toEqual(["oldest"]))
    finishOldest([])
    await pending

    expect(visits).toEqual(["oldest", "middle", "newest"])
  })

  test("keeps the earliest time of each conversation over every database, even from a newer one", async () => {
    const { repository } = setup([
      {
        id: "oldest",
        answer: [row("1", "10:00:00.000"), row("2", "09:00:00.000")],
      },
      { id: "newest", answer: [row("1", "08:30:00.000")] },
    ])

    const result = await repository.findEarliestContactMessages(params)

    expect(
      result.map((entry) => [entry.conversationId, entry.createdAtText]).sort(),
    ).toEqual([
      ["1", "2026-12-04T08:30:00.000Z"],
      ["2", "2026-12-04T09:00:00.000Z"],
    ])
  })

  test("a database that cannot be read fails the call instead of answering without it", async () => {
    const { repository } = setup([
      { id: "oldest", answer: [row("1", "10:00:00.000")] },
      { id: "newest", answer: new Error("connection reset") },
    ])

    await expect(
      repository.findEarliestContactMessages(params),
    ).rejects.toThrow("findEarliestContactMessages")
  })

  test("a database whose floors cannot be read fails the call", async () => {
    const client = {
      execute: vi.fn().mockRejectedValue(new Error("57014 canceled")),
    }
    const repository = new ShardedMessageRepository(
      managerOf([{ client, shard: { id: "only" } }]) as never,
    )

    await expect(
      repository.findEarliestContactMessages(params),
    ).rejects.toThrow("findEarliestContactMessages")
  })

  test("an empty batch touches no database", async () => {
    const { readable, repository, shardManager } = setup([
      { id: "only", answer: [] },
    ])

    expect(
      await repository.findEarliestContactMessages({
        workspaces: [{ conversationIds: [], workspaceId: "ws-1" }],
      }),
    ).toEqual([])
    expect(readable[0]?.client.execute).not.toHaveBeenCalled()
    expect(
      shardManager.discoverReadableShardsForWorkspaces,
    ).not.toHaveBeenCalled()
  })

  test("many workspaces cost one discovery, one floor read per database and one message statement", async () => {
    const earliestRows = [
      {
        workspaceId: "ws-1",
        conversationId: "1",
        createdAtText: "2026-12-04T10:00:00.000001Z",
      },
      {
        workspaceId: "ws-2",
        conversationId: "1",
        createdAtText: "2026-12-04T09:00:00.000002Z",
      },
      {
        workspaceId: "ws-3",
        conversationId: "7",
        createdAtText: "2026-12-04T08:00:00.000003Z",
      },
    ]
    // ONE floor read for all three workspaces, then ONE earliest statement.
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: earliestRows })
    const shardManager = managerOf([
      { client: { execute }, shard: { id: "only" } },
    ])

    const result = await new ShardedMessageRepository(
      shardManager as never,
    ).findEarliestContactMessages({
      workspaces: [
        { conversationIds: ["1"], workspaceId: "ws-1" },
        { conversationIds: ["1"], workspaceId: "ws-2" },
        { conversationIds: ["7"], workspaceId: "ws-3" },
      ],
    })

    expect(
      shardManager.discoverReadableShardsForWorkspaces,
    ).toHaveBeenCalledOnce()
    expect(
      shardManager.discoverReadableShardsForWorkspaces,
    ).toHaveBeenCalledWith(["ws-1", "ws-2", "ws-3"], undefined)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(result).toEqual(earliestRows)
  })

  test("keeps the exact microsecond text when the same conversation is on two databases", async () => {
    const { repository } = setup([
      { id: "oldest", answer: [row("1", "10:00:00.000500")] },
      { id: "newest", answer: [row("1", "10:00:00.000499")] },
    ])

    const result = await repository.findEarliestContactMessages(params)

    expect(result.map((entry) => entry.createdAtText)).toEqual([
      "2026-12-04T10:00:00.000499Z",
    ])
  })

  test("discovery, floor reads and message statements all run under the caller's statement timeout", async () => {
    const execute = vi.fn((_query: unknown) => Promise.resolve({ rows: [] }))
    const client = {
      execute,
      transaction: vi.fn((work: (tx: { execute: typeof execute }) => unknown) =>
        work({ execute }),
      ),
    }
    const shardManager = managerOf([{ client, shard: { id: "only" } }])

    await new ShardedMessageRepository(
      shardManager as never,
    ).findEarliestContactMessages({ ...params, statementTimeout: "5000ms" })

    expect(
      shardManager.discoverReadableShardsForWorkspaces,
    ).toHaveBeenCalledWith(["ws-1"], "5000ms")
    // Floor read and earliest statement each ran in a transaction that set the
    // timeout first: four statements in all, the second of each pair being the
    // read itself.
    expect(client.transaction).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledTimes(4)
  })
})
