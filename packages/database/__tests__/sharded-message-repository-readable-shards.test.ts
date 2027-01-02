import { beforeEach, describe, expect, test, vi } from "vitest"
import { ShardedMessageRepository } from "../src/sharding/message/repository/sharded-message-repository"

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, factory: () => unknown) => factory()),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
  distributedLock: { runExclusive: vi.fn() },
}))

/** A shard client whose select chain answers with no rows. */
const emptyClient = () => {
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue([]),
  }
  return {
    // The floor-state read: no trust marker, so reads are unbounded.
    execute: vi.fn().mockResolvedValue({ rows: [] }),
    select: vi.fn().mockReturnValue(chain),
  }
}

const entry = (id: string) => ({ client: emptyClient(), shard: { id } })

const query = {
  contactInboxId: "ci1",
  pagination: { limit: 5 },
  workspaceId: "ws-1",
}

const setup = (options: {
  cached: ReturnType<typeof entry>[]
  write: ReturnType<typeof entry> | null
}) => {
  const readFrom: string[] = []
  const shardManager = {
    discoverReadableShards: vi.fn(() =>
      Promise.resolve({ readable: options.cached, unavailable: [] }),
    ),
    getShardClient: vi.fn(() => Promise.resolve(options.write?.client)),
    getWriteShardInfo: vi.fn(() =>
      Promise.resolve(options.write ? { shard: options.write.shard } : null),
    ),
    withShardClientForRead: vi.fn(
      (shard: { id: string }, run: (client: unknown) => Promise<unknown>) => {
        readFrom.push(shard.id)
        const found = [
          ...options.cached,
          ...(options.write ? [options.write] : []),
        ].find((candidate) => candidate.shard.id === shard.id)
        return run(found?.client)
      },
    ),
  }
  return {
    readFrom,
    repository: new ShardedMessageRepository(shardManager as never),
    shardManager,
  }
}

describe("ShardedMessageRepository readable shards of a listing", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a write shard the cached list does not know yet is added and read", async () => {
    const a = entry("a")
    const write = entry("w")
    const { readFrom, repository } = setup({ cached: [a], write })

    await repository.listByContactInbox(query)

    expect([...new Set(readFrom)].sort()).toEqual(["a", "w"])
  })

  test("a write shard already in the list is read once", async () => {
    const a = entry("a")
    const write = entry("w")
    const { readFrom, repository, shardManager } = setup({
      cached: [a, write],
      write,
    })

    await repository.listByContactInbox(query)

    expect(shardManager.discoverReadableShards).toHaveBeenCalledTimes(1)
    expect([...new Set(readFrom)].sort()).toEqual(["a", "w"])
  })

  test("a workspace with no separate write shard reads the listed databases only", async () => {
    const a = entry("a")
    const { readFrom, repository, shardManager } = setup({
      cached: [a],
      write: null,
    })

    await repository.listByContactInbox(query)

    expect(shardManager.getShardClient).not.toHaveBeenCalled()
    expect([...new Set(readFrom)]).toEqual(["a"])
  })

  test("conversation listings include the write shard too", async () => {
    const a = entry("a")
    const write = entry("w")
    const { readFrom, repository } = setup({
      cached: [a],
      write,
    })

    await repository.listByConversation({
      conversationId: "c1",
      pagination: { limit: 5 },
      workspaceId: "ws-1",
    })

    expect([...new Set(readFrom)].sort()).toEqual(["a", "w"])
  })
})

test("Insights rejects a partial shard result even when another shard matches", async () => {
  const a = entry("a"),
    other = entry("b")
  const { repository } = setup({ cached: [a, other], write: null })
  const refs = ["1", "2"].map((id) => ({ id, createdAt: new Date(0) }))
  a.client.select.mockReturnValue({ from: () => ({ where: async () => refs }) })
  other.client.select.mockImplementation(() => {
    throw new Error("offline")
  })
  await expect(repository.findManyForIntelligence("1", refs)).rejects.toThrow()
  other.client.select.mockReturnValue({
    from: () => ({ where: async () => [] }),
  })
  expect(await repository.findManyForIntelligence("1", refs)).toEqual(refs)
  a.client.select.mockReturnValue({ from: () => ({ where: async () => [] }) })
  expect(await repository.findManyForIntelligence("1", refs)).toEqual([])
})
