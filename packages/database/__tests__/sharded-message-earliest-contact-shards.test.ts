import { beforeEach, describe, expect, test, vi } from "vitest"
import { ShardedMessageRepository } from "../src/sharding/message/repository/sharded-message-repository"

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, factory: () => unknown) => factory()),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
  distributedLock: { runExclusive: vi.fn() },
}))

type EarliestRow = { conversationId: string; createdAtText: string }
type Answer = EarliestRow[] | Error | Promise<EarliestRow[]>

/**
 * A shard client: its first statement is the floor-state read (no trust marker,
 * so the whole batch is read, unbounded), the second the earliest-message
 * statement, whose rows (or failure) the test chooses.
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

const setup = (shards: { id: string; answer: Answer }[]) => {
  const visits: string[] = []
  const readable = shards.map(({ id, answer }) => ({
    client: shardClient(visits, id, answer),
    shard: { id },
  }))
  const shardManager = {
    discoverReadableShards: vi.fn(() =>
      Promise.resolve({ readable, unavailable: [] }),
    ),
    getWriteShardInfo: vi.fn(() => Promise.resolve(null)),
  }
  return {
    readable,
    repository: new ShardedMessageRepository(shardManager as never),
    visits,
  }
}

const row = (conversationId: string, time: string): EarliestRow => ({
  conversationId,
  createdAtText: `2026-12-04T${time}Z`,
})

const params = { conversationIds: ["1", "2"], workspaceId: "ws-1" }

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
      result
        .map((entry) => [entry.conversationId, entry.createdAt.toISOString()])
        .sort(),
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

  test("an empty batch touches no database", async () => {
    const { readable, repository } = setup([{ id: "only", answer: [] }])

    expect(
      await repository.findEarliestContactMessages({
        conversationIds: [],
        workspaceId: "ws-1",
      }),
    ).toEqual([])
    expect(readable[0]?.client.execute).not.toHaveBeenCalled()
  })
})
