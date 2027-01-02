import { endOfHour, startOfHour } from "date-fns"
import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { MessageShardUnavailableError } from "../src/errors"
import { logger } from "../src/logger"
import type {
  AttachmentParent,
  BulkCreateAttachmentInput,
  CreateMessageInput,
} from "../src/repositories/message"
import { attachmentModel, messageModel } from "../src/sharding/message"
import { attachmentsOfMessagesWhere } from "../src/sharding/message/repository/attachment-scope"
import { ShardedMessageRepository } from "../src/sharding/message/repository/sharded-message-repository"
import { planConversationFloors } from "../src/sharding/message/repository/timeline-reader/conversation-floor-plan"

// getShardsForRange wraps shard lookups in withCache(); the read path also needs
// distributedLock from the constructor default. Stub the redis module so cache
// reads call straight through to the factory and no real Redis is touched.
vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, factory: () => unknown) => factory()),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
  distributedLock: { runExclusive: vi.fn() },
}))

vi.mock(
  "../src/sharding/message/repository/timeline-reader/conversation-floor-plan",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../src/sharding/message/repository/timeline-reader/conversation-floor-plan")
      >()
    return {
      ...actual,
      planConversationFloors: vi.fn(actual.planConversationFloors),
    }
  },
)

// ---------------------------------------------------------------------------
// Inline mock — ShardedMessageRepository.bulkCreate calls shardManager.getShardForWrite
// then uses the returned db client for inserts.
// ---------------------------------------------------------------------------

function makeShardDbMock() {
  const chain = {
    values: vi.fn(),
    onConflictDoNothing: vi.fn(),
    returning: vi.fn().mockResolvedValue([]),
  }
  chain.values.mockReturnValue(chain)
  chain.onConflictDoNothing.mockReturnValue(chain)
  const insert = vi.fn().mockReturnValue(chain)

  const updateChain = {
    set: vi.fn(),
    where: vi.fn().mockResolvedValue(undefined),
  }
  updateChain.set.mockReturnValue(updateChain)
  const update = vi.fn().mockReturnValue(updateChain)

  return { insert, chain, update, updateChain }
}

function makeShardManagerMock(shardDb: { insert: ReturnType<typeof vi.fn> }) {
  return {
    getShardForWrite: vi.fn().mockResolvedValue(shardDb),
  }
}

function makeMessage(
  overrides: Partial<CreateMessageInput> = {},
): CreateMessageInput {
  return {
    id: "msg-1",
    contactInboxId: "ci-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    messageType: "incoming",
    contentType: "text",
    senderType: "contact",
    sourceId: "src-1",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ShardedMessageRepository.bulkCreate", () => {
  let repo: ShardedMessageRepository
  let insert: ReturnType<typeof vi.fn>
  let chain: ReturnType<typeof makeShardDbMock>["chain"]
  let update: ReturnType<typeof vi.fn>
  let shardManager: ReturnType<typeof makeShardManagerMock>

  beforeEach(() => {
    vi.clearAllMocks()
    const mock = makeShardDbMock()
    insert = mock.insert
    chain = mock.chain
    update = mock.update
    shardManager = makeShardManagerMock({ insert, update } as never)
    repo = new ShardedMessageRepository(shardManager as never)
  })

  test("conflict target is (contactInboxId, sourceId, createdAt) — TimescaleDB 3-column constraint", async () => {
    await repo.bulkCreate([makeMessage()])

    const [callArg] = chain.onConflictDoNothing.mock.calls[0]
    expect(callArg.target).toHaveLength(3)
    expect(callArg.target).toContain(messageModel.contactInboxId)
    expect(callArg.target).toContain(messageModel.sourceId)
    expect(callArg.target).toContain(messageModel.createdAt)
  })

  test("bulkCreate stamps a missing createdAt itself instead of leaving it to the database", async () => {
    // A database-stamped createdAt carries microseconds a JS Date cannot hold,
    // so every later lookup or update by (id, createdAt) would miss the row.
    chain.returning.mockResolvedValue([])

    await repo.bulkCreate([makeMessage({ createdAt: undefined })])

    const [values] = chain.values.mock.calls[0] as [Record<string, unknown>[]]
    expect(values[0].createdAt).toBeInstanceOf(Date)
  })

  test("create stamps a missing createdAt itself, and keeps it on a primary-key retry", async () => {
    const collision = Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "Message_pkey",
    })
    chain.returning
      .mockRejectedValueOnce(collision)
      .mockResolvedValueOnce([{ id: "msg-2" }])

    await repo.create(makeMessage({ createdAt: undefined })).catch(() => null)

    const stamped = chain.values.mock.calls.map(
      ([value]) => (value as { createdAt?: Date }).createdAt,
    )
    expect(stamped[0]).toBeInstanceOf(Date)
    for (const createdAt of stamped) {
      expect(createdAt).toEqual(stamped[0])
    }
  })

  test("returns empty array when no messages provided", async () => {
    const result = await repo.bulkCreate([])

    expect(result).toEqual([])
    expect(insert).not.toHaveBeenCalled()
  })

  test("inserts messages and returns { id, sourceId }[]", async () => {
    chain.returning.mockResolvedValue([{ id: "msg-1", sourceId: "src-1" }])

    const result = await repo.bulkCreate([makeMessage()])

    expect(result).toEqual([{ id: "msg-1", sourceId: "src-1" }])
    expect(insert).toHaveBeenCalledTimes(1)
  })

  test("chunks correctly — 2001 messages triggers 3 db.insert calls with correct slice sizes", async () => {
    chain.returning.mockResolvedValue([])
    const messages = Array.from({ length: 2001 }, (_, i) =>
      makeMessage({ id: `msg-${i}`, sourceId: `src-${i}` }),
    )

    await repo.bulkCreate(messages)

    expect(insert).toHaveBeenCalledTimes(3)
    expect(chain.values.mock.calls[0][0]).toHaveLength(1000)
    expect(chain.values.mock.calls[1][0]).toHaveLength(1000)
    expect(chain.values.mock.calls[2][0]).toHaveLength(1)
    expect(chain.values.mock.calls[0][0][0].sourceId).toBe("src-0")
    expect(chain.values.mock.calls[1][0][0].sourceId).toBe("src-1000")
    expect(chain.values.mock.calls[2][0][0].sourceId).toBe("src-2000")
  })

  test("aggregates results from multiple chunks", async () => {
    chain.returning
      .mockResolvedValueOnce([{ id: "msg-0", sourceId: "src-0" }])
      .mockResolvedValueOnce([{ id: "msg-1000", sourceId: "src-1000" }])
      .mockResolvedValueOnce([{ id: "msg-2000", sourceId: "src-2000" }])

    const messages = Array.from({ length: 2001 }, (_, i) =>
      makeMessage({ id: `msg-${i}`, sourceId: `src-${i}` }),
    )

    const result = await repo.bulkCreate(messages)

    expect(result).toHaveLength(3)
    expect(result[0]).toEqual({ id: "msg-0", sourceId: "src-0" })
    expect(result[1]).toEqual({ id: "msg-1000", sourceId: "src-1000" })
    expect(result[2]).toEqual({ id: "msg-2000", sourceId: "src-2000" })
  })

  test("getShardForWrite called with workspaceId from messages", async () => {
    chain.returning.mockResolvedValue([])
    const mock = makeShardDbMock()
    const shardManager = makeShardManagerMock({ insert: mock.insert } as never)
    const localRepo = new ShardedMessageRepository(shardManager as never)

    await localRepo.bulkCreate([makeMessage({ workspaceId: "ws-shard-42" })])

    expect(shardManager.getShardForWrite).toHaveBeenCalledWith("ws-shard-42")
  })

  test("retries when getShardForWrite throws ECONNRESET on first call", async () => {
    vi.useFakeTimers()

    const retryError = Object.assign(new Error("ECONNRESET"), {
      code: "ECONNRESET",
    })
    const retryMock = makeShardDbMock()
    retryMock.chain.returning.mockResolvedValue([
      { id: "msg-1", sourceId: "src-1" },
    ])

    const shardManager = {
      getShardForWrite: vi
        .fn()
        .mockRejectedValueOnce(retryError)
        .mockResolvedValueOnce({ insert: retryMock.insert }),
    }
    const localRepo = new ShardedMessageRepository(shardManager as never)

    const resultPromise = localRepo.bulkCreate([makeMessage()])
    await vi.runAllTimersAsync()
    const result = await resultPromise

    vi.useRealTimers()

    expect(shardManager.getShardForWrite).toHaveBeenCalledTimes(2)
    expect(result).toEqual([{ id: "msg-1", sourceId: "src-1" }])
  })

  test("throws when messages span multiple workspaceIds", async () => {
    await expect(
      repo.bulkCreate([
        makeMessage({ workspaceId: "ws-A" }),
        makeMessage({ workspaceId: "ws-B" }),
      ]),
    ).rejects.toThrow(
      "bulkCreate: all messages must belong to the same workspace",
    )
  })

  const PARENT_AT = new Date("2026-01-01T00:00:00.000Z")
  const attachmentInput = (
    overrides: Partial<BulkCreateAttachmentInput> = {},
  ): BulkCreateAttachmentInput => ({
    id: "att-1",
    workspaceId: "ws-1",
    conversationId: "c",
    messageId: "msg-1",
    messageCreatedAt: PARENT_AT,
    fileType: "image",
    mimeType: "image/png",
    originPath: "/uploads/img.png",
    ...overrides,
  })

  /** A shard client whose Message lookup returns `parents`, plus the attachment insert chain. */
  const makeParentShard = (
    parents: { id: string; createdAt: Date; conversationId: string }[],
  ) => {
    const insertChain = {
      values: vi.fn(),
      returning: vi.fn(),
    }
    insertChain.values.mockImplementation((rows: { id: string }[]) => {
      insertChain.returning.mockResolvedValue(rows.map((r) => ({ id: r.id })))
      return insertChain
    })
    const selectChain = {
      from: vi.fn().mockReturnThis(),
      where: vi
        .fn()
        .mockResolvedValue(parents.map((p) => ({ ...p, workspaceId: "ws-1" }))),
    }
    return {
      select: vi.fn().mockReturnValue(selectChain),
      insert: vi.fn().mockReturnValue(insertChain),
      insertChain,
      selectChain,
    }
  }

  const repoWithParentShards = (
    shards: Record<string, ReturnType<typeof makeParentShard>>,
  ) => {
    const manager = {
      discoverReadableShards: vi.fn().mockResolvedValue({
        readable: Object.entries(shards).map(([id, client]) => ({
          shard: { id },
          client,
        })),
        unavailable: [],
      }),
      getShardForWrite: vi.fn(),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
    }
    return {
      manager,
      repo: new ShardedMessageRepository(manager as never),
    }
  }

  const insertedIds = (shard: ReturnType<typeof makeParentShard>) =>
    shard.insertChain.values.mock.calls.flatMap(([rows]) =>
      (rows as { id: string }[]).map((r) => r.id),
    )

  test("bulkCreateAttachments looks the parents up once per shard for the whole batch", async () => {
    const holder = makeParentShard([
      { id: "msg-1", createdAt: PARENT_AT, conversationId: "c" },
      { id: "msg-2", createdAt: PARENT_AT, conversationId: "c" },
    ])
    const { repo: shardedRepo } = repoWithParentShards({ holder })

    await shardedRepo.bulkCreateAttachments([
      attachmentInput({ id: "a1", messageId: "msg-1" }),
      attachmentInput({ id: "a2", messageId: "msg-2" }),
      attachmentInput({ id: "a3", messageId: "msg-2" }),
    ])

    expect(holder.select).toHaveBeenCalledTimes(1)
    expect(holder.insert).toHaveBeenCalledTimes(1)
  })

  test("bulkCreateAttachments sends each shard only the rows of the parents it holds", async () => {
    const one = makeParentShard([
      { id: "msg-1", createdAt: PARENT_AT, conversationId: "c" },
    ])
    const two = makeParentShard([
      { id: "msg-2", createdAt: PARENT_AT, conversationId: "c" },
    ])
    const { repo: shardedRepo } = repoWithParentShards({ one, two })

    const result = await shardedRepo.bulkCreateAttachments([
      attachmentInput({ id: "a1", messageId: "msg-1" }),
      attachmentInput({ id: "a2", messageId: "msg-2" }),
      attachmentInput({ id: "a3", messageId: "msg-1" }),
    ])

    expect(insertedIds(one)).toEqual(["a1", "a3"])
    expect(insertedIds(two)).toEqual(["a2"])
    expect(result.map((r) => r.id).sort()).toEqual(["a1", "a2", "a3"])
  })

  test("bulkCreateAttachments inserts a message found on two shards once, on the first", async () => {
    const parent = { id: "msg-1", createdAt: PARENT_AT, conversationId: "c" }
    const first = makeParentShard([parent])
    const second = makeParentShard([parent])
    const { repo: shardedRepo } = repoWithParentShards({ first, second })

    await shardedRepo.bulkCreateAttachments([attachmentInput()])

    expect(insertedIds(first)).toEqual(["att-1"])
    expect(second.insert).not.toHaveBeenCalled()
  })

  test("bulkCreateAttachments stamps one insertedAt per statement and never older than the message", async () => {
    const given = new Date("2026-01-02T03:04:05.678Z")
    const tooOld = new Date("2025-12-31T23:59:59.994Z")
    const holder = makeParentShard([
      { id: "msg-1", createdAt: PARENT_AT, conversationId: "c" },
    ])
    const { repo: shardedRepo } = repoWithParentShards({ holder })

    await shardedRepo.bulkCreateAttachments([
      attachmentInput({ id: "a1" }),
      attachmentInput({ id: "a1b" }),
      attachmentInput({ id: "a2", createdAt: given }),
      attachmentInput({ id: "a3", createdAt: tooOld }),
    ])

    const [values] = holder.insertChain.values.mock.calls[0] as [
      { createdAt: Date }[],
    ]
    expect(values[0].createdAt.getTime()).toBeGreaterThanOrEqual(
      PARENT_AT.getTime(),
    )
    expect(values[1].createdAt).toEqual(values[0].createdAt)
    expect(values[2].createdAt).toEqual(given)
    expect(values[3].createdAt).toEqual(PARENT_AT)
  })

  test("bulkCreateAttachments skips attachments whose parent is on no shard and inserts the rest", async () => {
    const holder = makeParentShard([
      { id: "msg-1", createdAt: PARENT_AT, conversationId: "c" },
    ])
    const { repo: shardedRepo } = repoWithParentShards({ holder })
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined)

    const result = await shardedRepo.bulkCreateAttachments([
      attachmentInput({ id: "a1", messageId: "msg-1" }),
      attachmentInput({ id: "a2", messageId: "msg-gone" }),
    ])

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        skippedAttachmentCount: 1,
        skippedMessageIds: ["msg-gone"],
      }),
      expect.stringContaining("skipped attachments"),
    )
    warn.mockRestore()
    expect(result).toEqual([{ id: "a1" }])
    expect(insertedIds(holder)).toEqual(["a1"])
  })

  test("bulkCreateAttachments retries one shard's insert without re-stamping or touching the other shard", async () => {
    const one = makeParentShard([
      { id: "msg-1", createdAt: PARENT_AT, conversationId: "c" },
    ])
    const two = makeParentShard([
      { id: "msg-2", createdAt: PARENT_AT, conversationId: "c" },
    ])
    const connectionError = Object.assign(new Error("ECONNRESET"), {
      code: "ECONNRESET",
    })
    two.insertChain.values.mockImplementationOnce(() => {
      two.insertChain.returning.mockRejectedValueOnce(connectionError)
      return two.insertChain
    })
    two.insertChain.returning.mockResolvedValue([{ id: "a2" }])
    const { repo: shardedRepo } = repoWithParentShards({ one, two })

    await shardedRepo.bulkCreateAttachments([
      attachmentInput({ id: "a1", messageId: "msg-1" }),
      attachmentInput({ id: "a2", messageId: "msg-2" }),
    ])

    expect(one.insert).toHaveBeenCalledTimes(1)
    expect(two.insert).toHaveBeenCalledTimes(2)
  })

  test("bulkCreateAttachments returns empty array for empty input without calling insert", async () => {
    const result = await repo.bulkCreateAttachments([])

    expect(result).toEqual([])
    expect(insert).toHaveBeenCalledTimes(0)
  })
})

describe("ShardedMessageRepository direct message/attachment lookup helpers", () => {
  const sinceTime = new Date("2026-01-01T00:00:00Z")
  const rangeShard = makeShardInfo("tr:range", "range")
  const writeShard = makeShardInfo("tr:write", "write")

  function makeSelectClient(rows: unknown[]) {
    const chain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue(rows),
    }
    return {
      // The floor-state read: no trust marker, so reads are unbounded.
      execute: vi.fn().mockResolvedValue({ rows: [] }),
      select: vi.fn().mockReturnValue(chain),
      chain,
    }
  }

  function makeSelectWhereClient(rows: unknown[]) {
    const chain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue(rows),
    }
    return {
      select: vi.fn().mockReturnValue(chain),
      chain,
    }
  }

  function makeUpdateClient() {
    const updateChain = {
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([]),
    }
    const tx = {
      update: vi.fn().mockReturnValue(updateChain),
    }
    return {
      update: vi.fn().mockReturnValue(updateChain),
      updateChain,
      transaction: vi.fn(async (fn: (value: unknown) => Promise<void>) =>
        fn(tx),
      ),
      tx,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("findManyBySourceIds requires sinceTime", async () => {
    const repo = new ShardedMessageRepository({} as never)

    await expect(
      repo.findManyBySourceIds({
        contactInboxIds: ["ci-1"],
        sourceIds: ["src-1"],
        workspaceId: "ws-1",
      }),
    ).rejects.toThrow("sinceTime is required")
  })

  test("findManyBySourceIds unions the write shard with time-range shards", async () => {
    const rangeClient = makeSelectWhereClient([
      {
        id: "msg-range",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        sourceId: "src-1",
        createdAt: new Date("2026-01-02T00:00:00Z"),
      },
    ])
    const writeClient = makeSelectWhereClient([
      {
        id: "msg-write",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        sourceId: "src-1",
        createdAt: new Date("2025-12-01T00:00:00Z"),
      },
    ])
    const clients = new Map([
      ["range", rangeClient],
      ["write", writeClient],
    ])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(writeShard),
      getShardClient: vi.fn((shard: { id: string }) =>
        Promise.resolve(clients.get(shard.id)),
      ),
      withShardClientForRead: vi.fn(
        (shard: { id: string }, fn: (value: unknown) => Promise<unknown>) =>
          fn(clients.get(shard.id)),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.findManyBySourceIds({
      contactInboxIds: ["ci-1"],
      sourceIds: ["src-1"],
      workspaceId: "ws-1",
      sinceTime,
    })

    expect(shardManager.getWriteShardInfo).toHaveBeenCalledWith("ws-1")
    expect(shardManager.withShardClientForRead).toHaveBeenCalledTimes(2)
    expect(result.map((row) => row.id)).toEqual(["msg-range", "msg-write"])
  })

  test("findManyBySourceIds skips an unreadable replica, but a consistent read uses the primaries and fails", async () => {
    const outage = new Error("shard down")
    const primary = makeSelectWhereClient([])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(writeShard),
      withShardClientForRead: vi.fn(() => Promise.reject(outage)),
      getShardClient: vi.fn((shard: { id: string }) =>
        shard.id === "write"
          ? Promise.resolve(primary)
          : Promise.reject(outage),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)
    const params = {
      contactInboxIds: ["ci-1"],
      sourceIds: ["src-1"],
      workspaceId: "ws-1",
      sinceTime,
    }

    await expect(repo.findManyBySourceIds(params)).resolves.toEqual([])
    await expect(
      repo.findManyBySourceIds({ ...params, consistentRead: true }),
    ).rejects.toBe(outage)
    expect(shardManager.getShardClient).toHaveBeenCalledTimes(2)
  })

  test("bulkPatchContentAttributes requires sinceTime and fans updates across read shards", async () => {
    const rangeClient = makeUpdateClient()
    const writeClient = makeUpdateClient()
    const clients = new Map([
      ["range", rangeClient],
      ["write", writeClient],
    ])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(writeShard),
      getShardClient: vi.fn((shard: { id: string }) =>
        Promise.resolve(clients.get(shard.id)),
      ),
      withShardClientForRead: vi.fn(
        (shard: { id: string }, fn: (value: unknown) => Promise<unknown>) =>
          fn(clients.get(shard.id)),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await repo.bulkPatchContentAttributes({
      workspaceId: "ws-1",
      sinceTime,
      patches: [
        {
          contactInboxId: "ci-1",
          sourceId: "src-1",
          overlay: { edited: true },
          text: "edited",
        },
      ],
    })

    expect(shardManager.getShardClient).toHaveBeenCalledTimes(2)
    expect(shardManager.withShardClientForRead).not.toHaveBeenCalled()
    expect(rangeClient.transaction).toHaveBeenCalledTimes(1)
    expect(writeClient.transaction).toHaveBeenCalledTimes(1)
    expect(rangeClient.tx.update).toHaveBeenCalledWith(messageModel)
    expect(rangeClient.updateChain.set.mock.calls[0][0]).toMatchObject({
      text: "edited",
    })

    await expect(
      repo.bulkPatchContentAttributes({
        workspaceId: "ws-1",
        patches: [{ contactInboxId: "ci-1", sourceId: "src-1", overlay: {} }],
      } as never),
    ).rejects.toThrow("sinceTime is required")
  })

  const lookupAttachment = {
    id: "att-1",
    messageId: "msg-1",
    messageCreatedAt: new Date("2026-01-03T00:00:00Z"),
    sourceId: "source-attachment-1",
    originPath: "wa-media:123",
    mimeType: "image/png",
    size: 0,
    createdAt: new Date("2026-01-03T00:00:00Z"),
    keepOriginal: null,
  }

  /** A manager whose readable shards are `clients` (in order); `writeClient` serves getShardForWrite. */
  function makeReadableManager(
    writeClient: unknown,
    clients: Record<string, unknown>,
  ) {
    return {
      getShardForWrite: vi.fn().mockResolvedValue(writeClient),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      discoverReadableShards: vi.fn().mockResolvedValue({
        readable: Object.entries(clients).map(([id, client]) => ({
          shard: { id },
          client,
        })),
        unavailable: [],
      }),
    }
  }

  test("findAttachmentById finds an attachment on a non-write shard, bounded by the parent time", async () => {
    const messageCreatedAt = new Date("2026-01-03T12:00:00Z")
    const writeClient = makeSelectClient([])
    const holder = makeSelectClient([lookupAttachment])
    const shardManager = makeReadableManager(writeClient, {
      write: writeClient,
      holder,
    })
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.findAttachmentById({
      id: "att-1",
      workspaceId: "ws-1",
      messageCreatedAt,
    })

    expect(result).toEqual(lookupAttachment)
    expect(writeClient.select).toHaveBeenCalledTimes(1)
    const { sql, params } = new PgDialect().sqlToQuery(
      holder.chain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"Attachment"."workspaceId" =')
    expect(sql).toContain('"Attachment"."createdAt" >=')
    expect(params).toContain("ws-1")
    expect(params).toContain(
      new Date(messageCreatedAt.getTime() - 60_000).toISOString(),
    )
  })

  test("findAttachmentById returns null on a true miss and fails when a shard is unreachable", async () => {
    const writeClient = makeSelectClient([])
    const empty = makeSelectClient([])
    const repo = new ShardedMessageRepository(
      makeReadableManager(writeClient, {
        write: writeClient,
        empty,
      }) as never,
    )
    await expect(
      repo.findAttachmentById({ id: "att-1", workspaceId: "ws-1" }),
    ).resolves.toBeNull()

    const broken = {
      select: vi.fn(() => {
        throw new Error("boom")
      }),
    }
    const failing = new ShardedMessageRepository(
      makeReadableManager(writeClient, {
        write: writeClient,
        broken,
      }) as never,
    )
    await expect(
      failing.findAttachmentById({ id: "att-1", workspaceId: "ws-1" }),
    ).rejects.toBeInstanceOf(MessageShardUnavailableError)
  })

  test("hasAttachmentOfType finds an attachment on a non-write shard, scoped by workspace, conversation, message pair and type", async () => {
    const empty = makeSelectClient([])
    const holder = makeSelectClient([{ id: "att-1" }])
    const shardManager = makeReadableManager(empty, { empty, holder })
    const repo = new ShardedMessageRepository(shardManager as never)
    const messageCreatedAt = new Date("2026-01-03T00:00:00Z")

    const result = await repo.hasAttachmentOfType({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      id: "msg-1",
      createdAt: messageCreatedAt,
      fileType: "audio",
    })

    expect(result).toBe(true)
    expect(empty.select).toHaveBeenCalledTimes(1)
    const { sql, params } = new PgDialect().sqlToQuery(
      holder.chain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"Attachment"."workspaceId" in')
    expect(sql).toContain('"Attachment"."conversationId" in')
    expect(sql).toContain('"Attachment"."messageId" =')
    expect(sql).toContain('"Attachment"."fileType" =')
    expect(params).toEqual(
      expect.arrayContaining(["ws-1", "conv-1", "msg-1", "audio"]),
    )
  })

  test("findTriggerMessage without sinceTime looks in every readable shard with no createdAt bound", async () => {
    const message = {
      id: "msg-1",
      conversationId: "conv-1",
      workspaceId: "ws-1",
      createdAt: new Date("2020-01-01T00:00:00Z"),
    }
    const empty = makeSelectClient([])
    const holder = makeSelectClient([message])
    // The second select of the holder is the attachments of the found message.
    holder.select.mockReturnValueOnce(holder.chain).mockReturnValueOnce({
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([]),
    })
    const shardManager = {
      ...makeReadableManager(empty, { empty, holder }),
      withShardClientForRead: vi.fn(
        (shard: { id: string }, run: (client: unknown) => Promise<unknown>) =>
          run(shard.id === "holder" ? holder : empty),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const found = await repo.findTriggerMessage({
      id: "msg-1",
      conversationId: "conv-1",
      workspaceId: "ws-1",
    })

    expect(found).toMatchObject({ id: "msg-1" })
    expect(empty.chain.limit).toHaveBeenCalled()
    const { sql } = new PgDialect().sqlToQuery(
      holder.chain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"Message"."conversationId" =')
    expect(sql).not.toContain('"Message"."createdAt" >=')
  })

  test("findTriggerMessage with sinceTime reads every database from it without reading the floors", async () => {
    const sinceTime = new Date("2026-01-01T00:00:00Z")
    const empty = makeSelectClient([])
    const holder = makeSelectClient([
      {
        id: "msg-1",
        conversationId: "conv-1",
        workspaceId: "ws-1",
        createdAt: new Date("2026-02-01T00:00:00Z"),
      },
    ])
    holder.select.mockReturnValueOnce(holder.chain).mockReturnValueOnce({
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([]),
    })
    const shardManager = {
      ...makeReadableManager(empty, { empty, holder }),
      withShardClientForRead: vi.fn(
        (shard: { id: string }, run: (client: unknown) => Promise<unknown>) =>
          run(shard.id === "holder" ? holder : empty),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)
    vi.mocked(planConversationFloors).mockClear()

    const found = await repo.findTriggerMessage({
      id: "msg-1",
      conversationId: "conv-1",
      workspaceId: "ws-1",
      sinceTime,
    })

    expect(found).toMatchObject({ id: "msg-1" })
    expect(planConversationFloors).not.toHaveBeenCalled()
    expect(empty.chain.limit).toHaveBeenCalled()
    const { sql, params } = new PgDialect().sqlToQuery(
      holder.chain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"Message"."createdAt" >=')
    expect(params).toContainEqual(sinceTime.toISOString())
  })

  test("hasAttachmentOfType also reads the workspace's current write shard when the cached list lacks it", async () => {
    const cached = makeSelectClient([])
    const newWrite = makeSelectClient([{ id: "att-1" }])
    const shardManager = {
      ...makeReadableManager(cached, { cached }),
      getShardClient: vi.fn().mockResolvedValue(newWrite),
      getWriteShardInfo: vi.fn().mockResolvedValue({ shard: { id: "new" } }),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await expect(
      repo.hasAttachmentOfType({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        id: "msg-1",
        createdAt: new Date("2026-01-03T00:00:00Z"),
        fileType: "audio",
      }),
    ).resolves.toBe(true)
    expect(shardManager.getWriteShardInfo).toHaveBeenCalledWith("ws-1")
  })

  test("hasAttachmentOfType is false when no shard has it", async () => {
    const a = makeSelectClient([])
    const b = makeSelectClient([])
    const repo = new ShardedMessageRepository(
      makeReadableManager(a, { a, b }) as never,
    )

    await expect(
      repo.hasAttachmentOfType({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        id: "msg-1",
        createdAt: new Date("2026-01-03T00:00:00Z"),
        fileType: "audio",
      }),
    ).resolves.toBe(false)
  })

  test("deleteAttachmentsByMessageId deletes on every readable shard, scoped to the parent", async () => {
    const makeDeleteClient = () => {
      const where = vi.fn().mockResolvedValue(undefined)
      return { delete: vi.fn().mockReturnValue({ where }), where }
    }
    const write = makeDeleteClient()
    const holder = makeDeleteClient()
    const repo = new ShardedMessageRepository(
      makeReadableManager(write, { write, holder }) as never,
    )

    await repo.deleteAttachmentsByMessageId({
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      createdAt: new Date("2026-01-03T00:00:00Z"),
    })

    expect(holder.delete).toHaveBeenCalledWith(attachmentModel)
    const { sql, params } = new PgDialect().sqlToQuery(
      holder.where.mock.calls[0][0],
    )
    expect(sql).toContain('"Attachment"."workspaceId" in')
    expect(sql).toContain('"Attachment"."conversationId" in')
    expect(params).toEqual(expect.arrayContaining(["ws-1", "conv-1", "msg-1"]))
  })

  test("deleteAttachmentsByMessageId fails when a shard cannot be reached, so an edit never leaves old and new attachments", async () => {
    const ok = {
      delete: vi
        .fn()
        .mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
    }
    const broken = {
      delete: vi.fn(() => {
        throw new Error("down")
      }),
    }
    const repo = new ShardedMessageRepository(
      makeReadableManager(ok, { ok, broken }) as never,
    )

    await expect(
      repo.deleteAttachmentsByMessageId({
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        createdAt: new Date("2026-01-03T00:00:00Z"),
      }),
    ).rejects.toBeInstanceOf(MessageShardUnavailableError)
  })

  test("a registry failure while listing readable shards is a storage error", async () => {
    const repo = new ShardedMessageRepository({
      getShardForWrite: vi.fn(),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      discoverReadableShards: vi
        .fn()
        .mockRejectedValue(new Error("Shard s9 health check failed")),
    } as never)

    await expect(
      repo.updateAttachment({
        id: "att-1",
        workspaceId: "ws-1",
        createdAt: new Date("2026-01-03T00:00:00Z"),
        fields: { originPath: "a", mimeType: "image/png", size: 1 },
      }),
    ).rejects.toMatchObject({
      name: "MessageShardUnavailableError",
      cause: expect.objectContaining({
        message: "Shard s9 health check failed",
      }),
    })
  })

  test("updateAttachment updates on every readable shard and reports how many rows it updated", async () => {
    // Callers must be able to tell a write that landed from one that matched
    // nothing: a silent no-op leaves a stored object nothing points at.
    const createdAt = new Date("2026-01-03T00:00:00Z")
    const holder = makeUpdateClient()
    const other = makeUpdateClient()
    holder.updateChain.returning.mockResolvedValue([{ id: "att-1" }])
    const repo = new ShardedMessageRepository(
      makeReadableManager(other, { other, holder }) as never,
    )
    const params = {
      id: "att-1",
      workspaceId: "ws-1",
      createdAt,
      fields: { originPath: "public/a.jpg", mimeType: "image/jpeg", size: 1 },
    }

    await expect(repo.updateAttachment(params)).resolves.toBe(1)
    expect(other.update).toHaveBeenCalledWith(attachmentModel)
    expect(holder.updateChain.set.mock.calls[0][0]).toMatchObject({
      originPath: "public/a.jpg",
    })

    holder.updateChain.returning.mockResolvedValue([])
    await expect(repo.updateAttachment(params)).resolves.toBe(0)
  })

  test("updateAttachment matches a row whose createdAt has sub-millisecond precision", async () => {
    // Postgres keeps microseconds (`defaultNow()`), a JS Date only
    // milliseconds: an exact `createdAt =` would update nothing for a row the
    // database stamped itself, so the match covers the whole millisecond.
    const createdAt = new Date("2026-10-21T07:47:05.177Z")
    const client = makeUpdateClient()
    const repo = new ShardedMessageRepository(
      makeReadableManager(client, { client }) as never,
    )

    await repo.updateAttachment({
      id: "att-1",
      workspaceId: "ws-1",
      createdAt,
      fields: { originPath: "public/a.jpg", mimeType: "image/jpeg", size: 1 },
    })

    const { sql, params } = new PgDialect().sqlToQuery(
      client.updateChain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"createdAt" >= $')
    expect(sql).toContain('"createdAt" < $')
    expect(sql).not.toContain('"createdAt" = $')
    expect(params).toContain(createdAt.toISOString())
    expect(params).toContain(new Date(createdAt.getTime() + 1).toISOString())
  })

  test("findRichResponseByButton falls back to button lookup when inbound message id has no rich response", async () => {
    const richResponse = {
      executionId: "exec-1",
      buttonPayloads: {
        "button-1": {
          executionId: "exec-1",
          buttonId: "button-1",
          payload: { type: "text", text: "size_s" },
        },
      },
    }
    let selectCall = 0
    const chain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn(() => {
        selectCall += 1
        if (selectCall === 1) {
          return Promise.resolve([{ contentAttributes: {} }])
        }
        return Promise.resolve([
          {
            id: "outbound-msg-1",
            createdAt: new Date("2026-06-28T14:59:00Z"),
            contentAttributes: { richResponse },
          },
        ])
      }),
    }
    const client = {
      select: vi.fn().mockReturnValue(chain),
    }
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForRead: vi.fn(
        (_shard: unknown, fn: (value: unknown) => Promise<unknown>) =>
          fn(client),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.findRichResponseByButton({
      buttonId: "button-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      messageId: "inbound-msg-1",
      workspaceId: "ws-1",
      sinceTime,
    })

    expect(result).toEqual(richResponse)
    expect(client.select).toHaveBeenCalledTimes(2)
    expect(shardManager.withShardClientForRead).toHaveBeenCalledTimes(2)
  })

  test("findRichResponseByButton returns null when message rich response lacks the requested button", async () => {
    const richResponse = {
      executionId: "exec-1",
      buttonPayloads: {
        "other-button": {
          executionId: "exec-1",
          buttonId: "other-button",
          payload: { type: "text", text: "other" },
        },
      },
    }
    const chain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([
        {
          contentAttributes: { richResponse },
        },
      ]),
    }
    const client = {
      select: vi.fn().mockReturnValue(chain),
    }
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForRead: vi.fn(
        (_shard: unknown, fn: (value: unknown) => Promise<unknown>) =>
          fn(client),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.findRichResponseByButton({
      buttonId: "button-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      messageId: "inbound-msg-1",
      workspaceId: "ws-1",
      sinceTime,
    })

    expect(result).toBeNull()
    expect(client.select).toHaveBeenCalledTimes(1)
    expect(shardManager.withShardClientForRead).toHaveBeenCalledTimes(1)
  })
})

type ReadMessage = {
  id: string
  conversationId: string
  workspaceId: string
  createdAt: Date
  text: string
}

/**
 * Mock shard client for single-row reads. The first select() is the message
 * query (.from().where().limit().orderBy() resolves), the next ones the
 * attachment query (.from().where() resolves).
 */
function makeReadShardClient(messages: ReadMessage[]) {
  let selectCall = 0
  const select = vi.fn(() => {
    selectCall++
    if (selectCall === 1) {
      const chain = {
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockResolvedValue(messages),
      }
      return chain
    }
    const chain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([]),
    }
    return chain
  })
  return { select }
}

function makeShardInfo(timeRangeId: string, shardId: string) {
  return {
    id: timeRangeId,
    shardId,
    startTime: new Date(0),
    endTime: null,
    shard: {
      id: shardId,
      name: shardId,
      host: "localhost",
      port: 5432,
      database: "shard_db",
      user: "shard_user",
    },
  }
}

function objectContainsValue(value: unknown, expected: string): boolean {
  const seen = new WeakSet<object>()
  const visit = (current: unknown): boolean => {
    if (current === expected) {
      return true
    }
    if (typeof current !== "object" || current === null) {
      return false
    }
    if (seen.has(current)) {
      return false
    }
    seen.add(current)
    if (Array.isArray(current)) {
      return current.some(visit)
    }
    return Object.values(current as Record<string, unknown>).some(visit)
  }
  return visit(value)
}

describe("ShardedMessageRepository.updateSourceId", () => {
  const createdAt = new Date("2026-01-01T00:00:00Z")
  const rangeShard = makeShardInfo("tr:range", "range")
  const writeShard = makeShardInfo("tr:write", "write")

  function makeUpdateClient(rows: unknown[]) {
    const chain = {
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue(rows),
    }
    return { update: vi.fn().mockReturnValue(chain), chain }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("routes by the message's createdAt shard, not the current write shard", async () => {
    // Regression: updateSourceId used to hit getShardForWrite (the currently
    // active write shard) regardless of where the message actually lives,
    // so the update silently missed rows created before the shard rotated.
    const rangeClient = makeUpdateClient([{ id: "msg-1" }])
    const writeClient = makeUpdateClient([])
    const clients = new Map([
      ["range", rangeClient],
      ["write", writeClient],
    ])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(writeShard),
      getShardClient: vi.fn((shard: { id: string }) =>
        Promise.resolve(clients.get(shard.id)),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.updateSourceId(
      "msg-1",
      "prov-abc",
      "ws-1",
      createdAt,
    )

    expect(shardManager.getShardsForTimeRange).toHaveBeenCalledWith(
      createdAt,
      new Date("2026-01-01T00:59:59.999Z"),
    )
    expect(shardManager.getWriteShardInfo).toHaveBeenCalledWith("ws-1")
    expect(rangeClient.update).toHaveBeenCalledWith(messageModel)
    expect(rangeClient.chain.set).toHaveBeenCalledWith({
      sourceId: "prov-abc",
    })
    expect(result).toEqual({ id: "msg-1" })
  })

  test("still finds a message whose stored createdAt has microseconds", async () => {
    // Rows stamped by Postgres keep microseconds; the key read back into JS
    // keeps only milliseconds, so the update must match the whole millisecond.
    const client = makeUpdateClient([{ id: "msg-1" }])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(rangeShard),
      getShardClient: vi.fn(() => Promise.resolve(client)),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await repo.updateSourceId("msg-1", "prov-abc", "ws-1", createdAt)

    const { sql, params } = new PgDialect().sqlToQuery(
      client.chain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"createdAt" >= $')
    expect(sql).toContain('"createdAt" < $')
    expect(params).toContain(new Date(createdAt.getTime() + 1).toISOString())
  })

  test("swallows a shard-level failure instead of throwing", async () => {
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      getShardClient: vi
        .fn()
        .mockRejectedValue(new Error("connection refused")),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await expect(
      repo.updateSourceId("msg-1", "prov-abc", "ws-1", createdAt),
    ).resolves.toBeNull()
  })
})

describe("ShardedMessageRepository.claimForResend", () => {
  const createdAt = new Date("2026-01-01T00:00:00Z")
  const rangeShard = makeShardInfo("tr:range", "range")

  function makeClient(rows: unknown[]) {
    const chain = {
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue(rows),
    }
    return { update: vi.fn().mockReturnValue(chain), chain }
  }

  const repoWith = (client: ReturnType<typeof makeClient>) =>
    new ShardedMessageRepository({
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      getShardClient: vi.fn(() => Promise.resolve(client)),
    } as never)

  test("clears sendError only while the row is a failed send the channel never accepted", async () => {
    const client = makeClient([{ id: "msg-1" }])

    const result = await repoWith(client).claimForResend({
      id: "msg-1",
      workspaceId: "ws-1",
      createdAt,
    })

    expect(client.chain.set).toHaveBeenCalledWith({ sendError: null })
    const { sql } = new PgDialect().sqlToQuery(
      client.chain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"sendError" IS NOT NULL')
    expect(sql).toContain('"sourceId" IS NULL')
    expect(result).toEqual({ id: "msg-1" })
  })

  test("is scoped to the workspace and the message's createdAt shard key", async () => {
    const client = makeClient([{ id: "msg-1" }])

    await repoWith(client).claimForResend({
      id: "msg-1",
      workspaceId: "ws-1",
      createdAt,
    })

    const { sql, params } = new PgDialect().sqlToQuery(
      client.chain.where.mock.calls[0][0],
    )
    expect(sql).toContain('"workspaceId" = $')
    expect(sql).toContain('"createdAt" >= $')
    expect(params).toContain("ws-1")
    expect(params).toContain("msg-1")
  })

  test("returns null when no row matched (already claimed, sent, or not failed)", async () => {
    await expect(
      repoWith(makeClient([])).claimForResend({
        id: "msg-1",
        workspaceId: "ws-1",
        createdAt,
      }),
    ).resolves.toBeNull()
  })

  test("a shard-level failure is swallowed as not claimed", async () => {
    const repo = new ShardedMessageRepository({
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      getShardClient: vi
        .fn()
        .mockRejectedValue(new Error("connection refused")),
    } as never)

    await expect(
      repo.claimForResend({ id: "msg-1", workspaceId: "ws-1", createdAt }),
    ).resolves.toBeNull()
  })
})

describe("ShardedMessageRepository.mergeContentAttributesBySourceId", () => {
  const rangeShard = makeShardInfo("tr:range", "range")
  const writeShard = makeShardInfo("tr:write", "write")

  function makeUpdateClient(rows: unknown[]) {
    const chain = {
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue(rows),
    }
    return { update: vi.fn().mockReturnValue(chain), chain }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("merges the overlay via a single jsonb UPDATE — never overwrites the whole column", async () => {
    const mergedRow = {
      id: "msg-1",
      contentAttributes: { hasRecording: true, hasTranscript: true },
    }
    const client = makeUpdateClient([mergedRow])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(writeShard),
      getShardClient: vi.fn().mockResolvedValue(client),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.mergeContentAttributesBySourceId(
      "wacall-call-1",
      "ws-1",
      { hasRecording: true },
    )

    expect(client.update).toHaveBeenCalledWith(messageModel)
    // `set` is called with the sql merge expression, never a plain object
    // literal for `contentAttributes` — this is what makes concurrent
    // writers of disjoint keys (hasRecording vs hasTranscript) safe.
    expect(client.chain.set).toHaveBeenCalledWith(
      expect.objectContaining({ contentAttributes: expect.anything() }),
    )
    expect(result).toEqual(mergedRow)
  })

  test("swallows a shard-level failure and returns null when no shard has the row", async () => {
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([rangeShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      getShardClient: vi.fn().mockRejectedValue(new Error("down")),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await expect(
      repo.mergeContentAttributesBySourceId("wacall-call-1", "ws-1", {
        hasRecording: true,
      }),
    ).resolves.toBeNull()
  })
})

describe("ShardedMessageRepository.findById", () => {
  test("a consistent read distinguishes an absent message from an unavailable primary", async () => {
    const key = {
      id: "msg-1",
      createdAt: new Date("2026-06-01"),
      workspaceId: "ws-1",
      consistentRead: true,
    }
    const shard = makeShardInfo("tr:s1", "s1")
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForPrimary: vi.fn(
        (_shard: unknown, query: (client: unknown) => Promise<unknown>) =>
          query(makeConversationReadClient([])),
      ),
      withShardClientForRead: vi.fn(),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await expect(repo.findById(key)).resolves.toBeNull()
    expect(shardManager.withShardClientForPrimary).toHaveBeenCalledOnce()
    expect(shardManager.withShardClientForRead).not.toHaveBeenCalled()

    shardManager.withShardClientForPrimary.mockRejectedValueOnce(
      new Error("offline"),
    )
    await expect(repo.findById(key)).rejects.toBeInstanceOf(
      MessageShardUnavailableError,
    )
    shardManager.getShardsForTimeRange.mockResolvedValueOnce([])
    await expect(repo.findById(key)).rejects.toBeInstanceOf(
      MessageShardUnavailableError,
    )
  })

  test("a consistent read only reads the shards a write to the message reaches", async () => {
    const createdAt = new Date("2026-06-01T00:10:00Z")
    const shard = makeShardInfo("tr:s1", "s1")
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForPrimary: vi.fn(
        (_shard: unknown, query: (client: unknown) => Promise<unknown>) =>
          query(makeConversationReadClient([])),
      ),
      withShardClientForRead: vi.fn(
        (_shard: unknown, query: (client: unknown) => Promise<unknown>) =>
          query(makeConversationReadClient([])),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)
    const key = { id: "msg-1", createdAt, workspaceId: "ws-1" }

    await repo.findById({ ...key, consistentRead: true })
    expect(shardManager.getShardsForTimeRange).toHaveBeenLastCalledWith(
      new Date("2026-06-01T00:00:00Z"),
      new Date("2026-06-01T00:59:59.999Z"),
    )

    // A plain read still spans createdAt up to now.
    await repo.findById(key)
    const [, end] = shardManager.getShardsForTimeRange.mock.lastCall as [
      Date,
      Date,
    ]
    expect(end.getTime()).toBeGreaterThan(Date.now() - 60 * 60 * 1000)
  })

  test("scopes message lookup by workspaceId", async () => {
    const createdAt = new Date("2026-06-01T00:00:00Z")
    const message = {
      id: "msg-1",
      conversationId: "conv-1",
      workspaceId: "ws-1",
      createdAt,
      text: "scoped message",
    }
    const shardClient = makeReadShardClient([message])
    const shard = makeShardInfo("tr:s1", "s1")
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForRead: vi.fn(
        (_shard: unknown, fn: (client: unknown) => Promise<unknown>) =>
          fn(shardClient),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await repo.findById({
      id: "msg-1",
      createdAt,
      workspaceId: "ws-1",
    } as never)

    const messageSelect = shardClient.select.mock.results[0].value
    expect(messageSelect.where).toHaveBeenCalled()
    const whereArg = messageSelect.where.mock.calls[0][0]
    expect(objectContainsValue(whereArg, "workspaceId")).toBe(true)
  })
})

function makeConversationReadClient(messages: ReadMessage[]) {
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(messages),
  }
  return { select: vi.fn().mockReturnValue(chain), chain }
}

describe("ShardedMessageRepository complete conversation reads", () => {
  const sinceTime = new Date("2026-01-01T00:00:00Z")
  const shardA = makeShardInfo("tr:a", "a")
  const shardB = makeShardInfo("tr:b", "b")

  test("merges equal timestamps by numeric bigint id", async () => {
    const createdAt = new Date("2026-06-01T00:00:00Z")
    const clients = new Map([
      [
        "a",
        makeConversationReadClient([{ id: "9", createdAt } as ReadMessage]),
      ],
      [
        "b",
        makeConversationReadClient([{ id: "10", createdAt } as ReadMessage]),
      ],
    ])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shardA, shardB]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForRead: vi.fn(
        (shard: { id: string }, fn: (client: unknown) => Promise<unknown>) =>
          fn(clients.get(shard.id)),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.findManyByConversation("conv-1", {
      limit: 10,
      sinceTime,
      workspaceId: "ws-1",
    })

    expect(result.map((message) => message.id)).toEqual(["10", "9"])
  })

  test.each([
    "findLastByConversation",
    "findManyByConversation",
  ] as const)("%s returns partial results by default and rejects when completeness is required", async (method) => {
    const client = makeConversationReadClient([
      {
        id: "10",
        createdAt: new Date("2026-06-01T00:00:00Z"),
      } as ReadMessage,
    ])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shardA, shardB]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForRead: vi.fn(
        (shard: { id: string }, fn: (value: unknown) => Promise<unknown>) => {
          if (shard.id === "b") {
            throw new Error("shard unavailable")
          }
          return fn(client)
        },
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)
    const call = (requireCompleteResults?: boolean) =>
      method === "findLastByConversation"
        ? repo.findLastByConversation("conv-1", {
            limit: 10,
            requireCompleteResults,
            sinceTime,
            workspaceId: "ws-1",
          })
        : repo.findManyByConversation("conv-1", {
            limit: 10,
            requireCompleteResults,
            sinceTime,
            workspaceId: "ws-1",
          })

    await expect(call()).resolves.toHaveLength(1)
    await expect(call(true)).rejects.toBeInstanceOf(
      MessageShardUnavailableError,
    )
  })
})

function makeAIContextReadClient(results: ReadMessage[][]) {
  const select = vi.fn(() => {
    const rows = results.shift() ?? []
    return {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue(rows),
    }
  })
  return { select }
}

describe("ShardedMessageRepository.findAIContextMessages", () => {
  const sinceTime = new Date("2026-01-01T00:00:00Z")
  const shard = makeShardInfo("tr:s1", "s1")
  const marker = {
    id: "8",
    conversationId: "conv-1",
    workspaceId: "ws-1",
    createdAt: new Date("2026-05-30T00:00:00Z"),
    text: "marker",
  }
  const newer = [
    {
      ...marker,
      id: "10",
      createdAt: new Date("2026-06-01T00:00:00Z"),
      text: "newest",
    },
    {
      ...marker,
      id: "9",
      createdAt: new Date("2026-05-31T00:00:00Z"),
      text: "new",
    },
  ]
  const options = {
    conversationId: "conv-1",
    workspaceId: "ws-1",
    markerMessageId: marker.id,
    limit: 100,
    sinceTime,
  }

  function makeRepo(client: { select: ReturnType<typeof vi.fn> }) {
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(shard),
      withShardClientForRead: vi.fn(
        (_shard: unknown, fn: (value: unknown) => Promise<unknown>) =>
          fn(client),
      ),
    }
    return new ShardedMessageRepository(shardManager as never)
  }

  test("finds the marker before limiting messages and returns chronological history", async () => {
    const client = makeAIContextReadClient([[marker], newer])
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(shard),
      withShardClientForRead: vi.fn(
        (_shard: unknown, fn: (value: unknown) => Promise<unknown>) =>
          fn(client),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    const result = await repo.findAIContextMessages(options)

    expect(result.map((message) => message.id)).toEqual(["9", "10"])
    expect(shardManager.getShardsForTimeRange).toHaveBeenCalledWith(
      sinceTime,
      expect.any(Date),
    )
  })

  test("returns empty history when the marker is latest", async () => {
    const repo = makeRepo(makeAIContextReadClient([[marker], []]))

    await expect(repo.findAIContextMessages(options)).resolves.toEqual([])
  })

  test("falls back to latest history when the marker is outside the shard window", async () => {
    const repo = makeRepo(makeAIContextReadClient([[], newer]))

    const result = await repo.findAIContextMessages(options)

    expect(result.map((message) => message.id)).toEqual(["9", "10"])
  })

  test("wraps shard failures and never returns partial AI history", async () => {
    const shardManager = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(shard),
      withShardClientForRead: vi.fn().mockRejectedValue(new Error("down")),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await expect(repo.findAIContextMessages(options)).rejects.toBeInstanceOf(
      MessageShardUnavailableError,
    )
  })
})

// ---------------------------------------------------------------------------
// createOrUpdate / createOrUpdateWithAttachments — idempotent echo save
//
// Regression: the Messenger echo webhook (and its retries) delivers the same
// outgoing message twice. The dedup unique index Message_source_dedup_idx
// (contactInboxId, sourceId, createdAt) made the second bare INSERT throw
// ("Failed query: insert into Message ..."). The create-or-update paths now use
// ON CONFLICT DO NOTHING and re-fetch the existing row instead of throwing.
// ---------------------------------------------------------------------------

const passthroughLock = {
  runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
}

const existingRow = {
  id: "existing-1",
  conversationId: "conv-1",
  contactInboxId: "ci-1",
  workspaceId: "ws-1",
  sourceId: "src-1",
  createdAt: new Date("2026-01-01T00:00:00Z"),
}

function makeInsertShardDb(
  returningRows: unknown[],
  writeShardRows: unknown[] = [],
) {
  const chain = {
    values: vi.fn().mockReturnThis(),
    onConflictDoNothing: vi.fn().mockReturnThis(),
    returning: vi.fn().mockResolvedValue(returningRows),
  }
  const insert = vi.fn().mockReturnValue(chain)
  // findOnWriteShardBySource: db.select().from().where().limit()
  const selectChain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(writeShardRows),
  }
  const select = vi.fn().mockReturnValue(selectChain)
  return { insert, chain, select, selectChain }
}

describe("ShardedMessageRepository.createOrUpdate — idempotent echo save", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("inserts a new message and returns isNew=true", async () => {
    const insertedRow = { ...existingRow, id: "new-1" }
    const shardDb = makeInsertShardDb([insertedRow])
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockResolvedValue(null)

    const result = await repo.createOrUpdate(makeMessage())

    expect(result.isNew).toBe(true)
    expect(result.message).toEqual(insertedRow)
    expect(shardDb.chain.onConflictDoNothing).toHaveBeenCalledTimes(1)
  })

  test("duplicate echo (insert conflict) returns the existing row, isNew=false, without throwing", async () => {
    const shardDb = makeInsertShardDb([]) // ON CONFLICT DO NOTHING → no row back
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    const findSpy = vi
      .spyOn(repo, "findBySourceId")
      .mockResolvedValueOnce(null) // guard read misses (replica lag)
      .mockResolvedValueOnce(existingRow as never) // re-fetch after conflict finds it

    const result = await repo.createOrUpdate(makeMessage())

    expect(result.isNew).toBe(false)
    expect(result.message).toEqual(existingRow)
    expect(shardDb.insert).toHaveBeenCalledTimes(1)
    expect(findSpy).toHaveBeenCalledTimes(2)
  })

  test("conflict where the replica lags is resolved from the write shard (primary)", async () => {
    // insert conflict → replica read (findBySourceId) misses → primary read wins.
    const shardDb = makeInsertShardDb([], [existingRow])
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockResolvedValue(null) // replica lags

    const result = await repo.createOrUpdate(makeMessage())

    expect(result.isNew).toBe(false)
    expect(result.message).toEqual(existingRow) // real row, not fabricated
    expect(shardDb.select).toHaveBeenCalledTimes(1)
  })

  test("conflict unreadable even on the write shard logs info and returns isNew=false without throwing", async () => {
    const shardDb = makeInsertShardDb([], []) // both replica and primary miss
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockResolvedValue(null)

    const result = await repo.createOrUpdate(makeMessage())

    expect(result.isNew).toBe(false)
    // Last-resort best-effort input content (id from makeMessage) — never throws.
    expect(result.message.id).toBe("msg-1")
  })

  // Regression: an Instagram outbound message is saved first (Send API returns
  // the mid → stored as sourceId), then Instagram echoes that same message back
  // ~1.4s later with is_echo:true and NO metadata. The echo must be deduped
  // against the already-saved row. It was not, because the guard read passed
  // sinceTime === echo.createdAt, and findBySourceId's gte(createdAt, sinceTime)
  // filter then excluded the earlier row → a duplicate row was inserted.
  test("dedup guard read looks back past the message's own createdAt so an echo of a just-sent message is caught", async () => {
    const sentAt = new Date("2026-08-04T08:19:29.777Z") // Row A: bot's outbound
    const echoAt = new Date("2026-08-04T08:19:31.191Z") // Row B: echo, ~1.4s later
    const priorRow = { ...existingRow, sourceId: "mid-2", createdAt: sentAt }

    const shardDb = makeInsertShardDb([{ ...priorRow, id: "must-not-insert" }])
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    // Faithfully model findBySourceId's gte(createdAt, sinceTime): the earlier
    // row is visible only when the guard read looks back to at or before sentAt.
    vi.spyOn(repo, "findBySourceId").mockImplementation((async (
      _sourceId: string,
      _conversationId: string,
      _workspaceId: string,
      sinceTime?: Date,
    ) =>
      sinceTime && sinceTime.getTime() <= sentAt.getTime()
        ? priorRow
        : null) as never)

    const echo = makeMessage({
      id: "echo-1",
      sourceId: "mid-2",
      messageType: "outgoing",
      createdAt: echoAt,
    })
    const result = await repo.createOrUpdate(echo)

    expect(result.isNew).toBe(false)
    expect(result.message).toEqual(priorRow)
    expect(shardDb.insert).not.toHaveBeenCalled()
  })
})

describe("ShardedMessageRepository.createWithAttachments — attachment timestamps", () => {
  test("stamps each attachment's createdAt itself instead of leaving it to the database", async () => {
    const created = { ...existingRow, id: "msg-new" }
    const messageChain = {
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([created]),
    }
    const attachmentChain = {
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([]),
    }
    const tx = {
      insert: vi
        .fn()
        .mockReturnValueOnce(messageChain)
        .mockReturnValueOnce(attachmentChain),
    }
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue({
        transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) =>
          fn(tx),
        ),
      }),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )

    await repo.createWithAttachments(makeMessage(), [
      {
        workspaceId: "ws-1",
        conversationId: "conv-1",
        fileType: "image",
        mimeType: "image/jpeg",
        originPath: "https://scontent.xx.fbcdn.net/a.jpg",
      },
    ])

    const [values] = attachmentChain.values.mock.calls[0] as [
      Record<string, unknown>[],
    ]
    expect(values[0].createdAt).toBeInstanceOf(Date)
    expect(values[0].messageCreatedAt).toEqual(created.createdAt)
  })

  test("copies the message's scope and never stamps an attachment older than the message", async () => {
    const created = { ...existingRow, id: "msg-new" }
    const messageChain = {
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([created]),
    }
    const attachmentChain = {
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([]),
    }
    const tx = {
      insert: vi
        .fn()
        .mockReturnValueOnce(messageChain)
        .mockReturnValueOnce(attachmentChain),
    }
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue({
        transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) =>
          fn(tx),
        ),
      }),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    const base = {
      workspaceId: "other-ws",
      conversationId: "other-conv",
      fileType: "image" as const,
      mimeType: "image/jpeg",
      originPath: "https://scontent.xx.fbcdn.net/a.jpg",
    }

    await repo.createWithAttachments(makeMessage(), [
      { ...base, createdAt: new Date(created.createdAt.getTime() - 6) },
      { ...base, createdAt: new Date(created.createdAt.getTime() + 5000) },
    ])

    const [values] = attachmentChain.values.mock.calls[0] as [
      {
        createdAt: Date
        workspaceId: string
        conversationId: string
      }[],
    ]
    expect(values[0].createdAt).toEqual(created.createdAt)
    expect(values[1].createdAt.getTime()).toBe(
      created.createdAt.getTime() + 5000,
    )
    expect(values.map((v) => v.workspaceId)).toEqual([
      created.workspaceId,
      created.workspaceId,
    ])
    expect(values.map((v) => v.conversationId)).toEqual([
      created.conversationId,
      created.conversationId,
    ])
  })
})

describe("attachmentsOfMessagesWhere", () => {
  const render = (messages: AttachmentParent[]) =>
    new PgDialect().sqlToQuery(attachmentsOfMessagesWhere(messages))

  const at = new Date("2026-05-01T10:00:00.000Z")
  const parent = (
    overrides: Partial<AttachmentParent> = {},
  ): AttachmentParent => ({
    id: "m1",
    createdAt: at,
    workspaceId: "ws-1",
    conversationId: "conv-1",
    ...overrides,
  })

  test("scopes by workspace and conversation, matches exact pairs, and bounds createdAt 1 minute before the oldest parent", () => {
    const { sql, params } = render([
      parent(),
      parent({
        id: "m2",
        createdAt: new Date(at.getTime() - 5000),
        conversationId: "conv-2",
      }),
    ])

    expect(sql).toContain('"Attachment"."workspaceId" in')
    expect(sql).toContain('"Attachment"."conversationId" in')
    expect(sql).toContain('"Attachment"."createdAt" >=')
    expect(sql).toContain('"Attachment"."messageId" =')
    expect(sql).toContain('"Attachment"."messageCreatedAt" >=')
    expect(sql).toContain('"Attachment"."messageCreatedAt" <')
    expect(params).toContain("ws-1")
    expect(params).toContain("conv-1")
    expect(params).toContain("conv-2")
    expect(params).toContain(
      new Date(at.getTime() - 5000 - 60_000).toISOString(),
    )
  })
})

describe("ShardedMessageRepository.createOrUpdateWithAttachments — idempotent echo save", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("duplicate echo with attachments returns existing row, isNew=false, without throwing", async () => {
    const txChain = {
      values: vi.fn().mockReturnThis(),
      onConflictDoNothing: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([]), // conflict → no row
    }
    const tx = { insert: vi.fn().mockReturnValue(txChain) }
    const shardDb = {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    }
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    const existingWithAttachments = { ...existingRow, attachments: [] }
    vi.spyOn(repo, "findBySourceId")
      .mockResolvedValueOnce(null) // guard read misses
      .mockResolvedValueOnce(existingRow as never) // re-fetch finds it
    vi.spyOn(repo, "findById").mockResolvedValue(
      existingWithAttachments as never,
    )

    const result = await repo.createOrUpdateWithAttachments(makeMessage(), [])

    expect(result.isNew).toBe(false)
    expect(result.result).toEqual(existingWithAttachments)
    expect(txChain.onConflictDoNothing).toHaveBeenCalledTimes(1)
    expect(shardDb.transaction).toHaveBeenCalledTimes(1)
  })

  // Same send→echo regression as createOrUpdate, on the attachments path: the
  // guard read must look back far enough to see the message saved seconds ago,
  // otherwise the echo is inserted a second time.
  test("dedup guard read looks back past the message's own createdAt so an echo of a just-sent message is caught", async () => {
    const sentAt = new Date("2026-08-04T08:19:29.777Z")
    const echoAt = new Date("2026-08-04T08:19:31.191Z")
    const priorRow = { ...existingRow, sourceId: "mid-2", createdAt: sentAt }

    const txChain = {
      values: vi.fn().mockReturnThis(),
      onConflictDoNothing: vi.fn().mockReturnThis(),
      returning: vi
        .fn()
        .mockResolvedValue([{ ...priorRow, id: "must-not-insert" }]),
    }
    const tx = { insert: vi.fn().mockReturnValue(txChain) }
    const shardDb = {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    }
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockImplementation((async (
      _sourceId: string,
      _conversationId: string,
      _workspaceId: string,
      sinceTime?: Date,
    ) =>
      sinceTime && sinceTime.getTime() <= sentAt.getTime()
        ? priorRow
        : null) as never)
    vi.spyOn(repo, "findById").mockResolvedValue({
      ...priorRow,
      attachments: [],
    } as never)

    const echo = makeMessage({
      id: "echo-1",
      sourceId: "mid-2",
      messageType: "outgoing",
      createdAt: echoAt,
    })
    const result = await repo.createOrUpdateWithAttachments(echo, [])

    expect(result.isNew).toBe(false)
    expect(shardDb.transaction).not.toHaveBeenCalled()
  })
})

describe("ShardedMessageRepository.deleteBySourceId", () => {
  test("falls back to a full-history shard scan when the createdAt hint misses, and re-searches children using the row's real createdAt", async () => {
    // Caller only knows "now" (e.g. a webhook-driven unsend with no known
    // original timestamp) — the message was actually created months earlier,
    // in a shard the narrow hint-based search never looks at.
    const staleHint = new Date("2026-06-15T00:00:00Z")
    const realCreatedAt = new Date("2026-01-01T00:00:00Z")

    const narrowShard = makeShardInfo("tr:narrow", "narrow")
    const oldShard = makeShardInfo("tr:old", "old")

    const emptySelectChain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([]),
    }
    const foundSelectChain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi
        .fn()
        .mockResolvedValue([{ id: "msg-old", createdAt: realCreatedAt }]),
    }
    const updateChain = {
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([{ id: "msg-old" }]),
    }

    const narrowShardClient = {
      select: vi.fn().mockReturnValue(emptySelectChain),
    }
    const oldShardClient = {
      select: vi.fn().mockReturnValue(foundSelectChain),
      update: vi.fn().mockReturnValue(updateChain),
    }

    const getShardsForTimeRange = vi.fn((start: Date) => {
      // The narrow, hint-scoped search (createdAt..endOfHour(createdAt))
      // only ever sees the shard that doesn't hold the row.
      if (start.getTime() === startOfHour(staleHint).getTime()) {
        return Promise.resolve([narrowShard])
      }
      // Both the full-history fallback (epoch..now) and the real-createdAt
      // children search land on the shard that actually holds the row.
      return Promise.resolve([oldShard])
    })

    const shardManager = {
      getShardsForTimeRange,
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      getShardClient: vi.fn((shard: { id: string }) =>
        shard.id === "narrow" ? narrowShardClient : oldShardClient,
      ),
    }

    const repo = new ShardedMessageRepository(shardManager as never)
    const result = await repo.deleteBySourceId("src-old", "ws-1", staleHint)

    expect(result).toEqual([{ id: "msg-old" }])

    // Step 2 (children search) must have used the row's REAL createdAt, not
    // the caller's stale hint.
    const childRangeCall = getShardsForTimeRange.mock.calls.find(
      ([start]: [Date]) =>
        start.getTime() === startOfHour(realCreatedAt).getTime(),
    )
    expect(childRangeCall).toBeDefined()
  })

  test("does not fall back when the narrow createdAt-hinted search already finds the row", async () => {
    const createdAt = new Date("2026-06-01T00:00:00Z")
    const shard = makeShardInfo("tr:s1", "s1")

    const foundSelectChain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([{ id: "msg-1", createdAt }]),
    }
    const updateChain = {
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([{ id: "msg-1" }]),
    }
    const shardClient = {
      select: vi.fn().mockReturnValue(foundSelectChain),
      update: vi.fn().mockReturnValue(updateChain),
    }

    const getShardsForTimeRange = vi.fn().mockResolvedValue([shard])
    const shardManager = {
      getShardsForTimeRange,
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      getShardClient: vi.fn().mockResolvedValue(shardClient),
    }

    const repo = new ShardedMessageRepository(shardManager as never)
    const result = await repo.deleteBySourceId("src-1", "ws-1", createdAt)

    expect(result).toEqual([{ id: "msg-1" }])
    // Only the narrow parent search + the children search — no full-history
    // fallback scan when the hint already found the row.
    expect(getShardsForTimeRange).toHaveBeenCalledTimes(2)
  })

  test("returns conversation IDs and deduplicates a row reached through multiple shards", async () => {
    const createdAt = new Date("2026-06-01T00:00:00Z")
    const firstShard = makeShardInfo("tr:first", "first")
    const secondShard = makeShardInfo("tr:second", "second")
    const parentSelectChain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([{ id: "msg-1", createdAt }]),
    }
    const makeShardClient = () => ({
      select: vi.fn().mockReturnValue(parentSelectChain),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        returning: vi
          .fn()
          .mockResolvedValue([{ conversationId: "conv-1", id: "msg-1" }]),
      }),
    })
    const firstClient = makeShardClient()
    const secondClient = makeShardClient()
    const shardManager = {
      getShardsForTimeRange: vi
        .fn()
        .mockResolvedValue([firstShard, secondShard]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      getShardClient: vi.fn((shard: { id: string }) =>
        Promise.resolve(shard.id === "first" ? firstClient : secondClient),
      ),
    }
    const repo = new ShardedMessageRepository(shardManager as never)

    await expect(
      repo.deleteBySourceId("src-1", "ws-1", createdAt),
    ).resolves.toEqual([{ conversationId: "conv-1", id: "msg-1" }])
  })
})

// ---------------------------------------------------------------------------
// Primary-key collision safety net
//
// Regression (production, 2026-09-24): two processes minted the same snowflake
// id in the same millisecond, so INSERT ... ON CONFLICT (contactInboxId,
// sourceId, createdAt) DO NOTHING still failed with 23505 on the primary key
// (id, createdAt) — the arbiter index is the dedup key, not the PK — and the
// whole job died. The write paths now regenerate the id and retry once when
// the violated constraint is the Message primary key; any other error, and any
// other unique violation, is still surfaced unchanged.
// ---------------------------------------------------------------------------

const NUMERIC_ID = /^\d+$/
const FAILED_QUERY = /Failed query/

function makePkConflictError(constraint = "1451_Message_pkey") {
  const cause = Object.assign(
    new Error("duplicate key value violates unique constraint"),
    { code: "23505", constraint },
  )
  return Object.assign(new Error("Failed query: insert into Message"), {
    cause,
  })
}

describe("ShardedMessageRepository primary-key collision safety net", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("createOrUpdate regenerates the id and retries once when the insert hits the primary key", async () => {
    const message = makeMessage({ id: "11708385501429760" })
    const insertedRow = { ...existingRow, id: "fresh-id" }
    const shardDb = makeInsertShardDb([insertedRow])
    shardDb.chain.returning
      .mockRejectedValueOnce(makePkConflictError())
      .mockResolvedValueOnce([insertedRow])
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockResolvedValue(null)

    const result = await repo.createOrUpdate(message)

    expect(result.isNew).toBe(true)
    expect(result.message).toEqual(insertedRow)
    expect(shardDb.insert).toHaveBeenCalledTimes(2)
    const [firstValues] = shardDb.chain.values.mock.calls[0] as [
      CreateMessageInput,
    ]
    const [retryValues] = shardDb.chain.values.mock.calls[1] as [
      CreateMessageInput,
    ]
    expect(firstValues.id).toBe("11708385501429760")
    expect(retryValues.id).not.toBe("11708385501429760")
    expect(retryValues.id).toMatch(NUMERIC_ID)
    expect(retryValues.createdAt).toEqual(message.createdAt)
    expect(retryValues.sourceId).toBe(message.sourceId)
  })

  test("createOrUpdate does not retry a second primary-key collision", async () => {
    const shardDb = makeInsertShardDb([])
    shardDb.chain.returning
      .mockRejectedValueOnce(makePkConflictError())
      .mockRejectedValueOnce(makePkConflictError())
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockResolvedValue(null)

    await expect(repo.createOrUpdate(makeMessage())).rejects.toThrow(
      FAILED_QUERY,
    )
    expect(shardDb.insert).toHaveBeenCalledTimes(2)
  })

  test("createOrUpdate surfaces a unique violation on a non-primary-key constraint unchanged", async () => {
    const shardDb = makeInsertShardDb([])
    shardDb.chain.returning.mockRejectedValueOnce(
      makePkConflictError("Message_some_other_unique_idx"),
    )
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockResolvedValue(null)

    await expect(repo.createOrUpdate(makeMessage())).rejects.toThrow(
      FAILED_QUERY,
    )
    expect(shardDb.insert).toHaveBeenCalledTimes(1)
  })

  test("create regenerates the id and retries once on a primary-key collision", async () => {
    const insertedRow = { ...existingRow, id: "fresh-id" }
    const shardDb = makeInsertShardDb([insertedRow])
    shardDb.chain.returning
      .mockRejectedValueOnce(makePkConflictError())
      .mockResolvedValueOnce([insertedRow])
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )

    const result = await repo.create(makeMessage({ id: "colliding" }))

    expect(result).toEqual(insertedRow)
    expect(shardDb.insert).toHaveBeenCalledTimes(2)
    const [retryValues] = shardDb.chain.values.mock.calls[1] as [
      CreateMessageInput,
    ]
    expect(retryValues.id).not.toBe("colliding")
  })

  test("createOrUpdateWithAttachments regenerates the id and re-runs the transaction on a primary-key collision", async () => {
    const message = makeMessage({ id: "colliding" })
    const insertedRow = { ...existingRow, id: "fresh-id" }
    const txChain = {
      values: vi.fn().mockReturnThis(),
      onConflictDoNothing: vi.fn().mockReturnThis(),
      returning: vi
        .fn()
        .mockRejectedValueOnce(makePkConflictError())
        .mockResolvedValueOnce([insertedRow])
        .mockResolvedValueOnce([]), // attachment insert on the retry
    }
    const tx = { insert: vi.fn().mockReturnValue(txChain) }
    const shardDb = {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    }
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )
    vi.spyOn(repo, "findBySourceId").mockResolvedValue(null)

    const result = await repo.createOrUpdateWithAttachments(message, [
      {
        id: "att-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        fileType: "image",
      } as never,
    ])

    expect(result.isNew).toBe(true)
    expect(result.result.id).toBe("fresh-id")
    expect(shardDb.transaction).toHaveBeenCalledTimes(2)
    const [retryValues] = txChain.values.mock.calls[1] as [CreateMessageInput]
    expect(retryValues.id).not.toBe("colliding")
    expect(retryValues.createdAt).toEqual(message.createdAt)
    // Attachments on the retry point at the row that was actually inserted.
    const [attachmentValues] = txChain.values.mock.calls[2] as [
      { messageId: string }[],
    ]
    expect(attachmentValues[0].messageId).toBe("fresh-id")
  })
})

describe("ShardedMessageRepository.createWithAttachments primary-key collision safety net", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("regenerates the id and re-runs the transaction once on a primary-key collision", async () => {
    const message = makeMessage({ id: "colliding", sourceId: null })
    const insertedRow = { ...existingRow, id: "fresh-id", sourceId: null }
    const txChain = {
      values: vi.fn().mockReturnThis(),
      onConflictDoNothing: vi.fn().mockReturnThis(),
      returning: vi
        .fn()
        .mockRejectedValueOnce(makePkConflictError())
        .mockResolvedValueOnce([insertedRow])
        .mockResolvedValueOnce([{ id: "att-1", messageId: "fresh-id" }]),
    }
    const tx = { insert: vi.fn().mockReturnValue(txChain) }
    const shardDb = {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    }
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )

    const result = await repo.createWithAttachments(message, [
      {
        id: "att-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        fileType: "image",
      } as never,
    ])

    expect(result.id).toBe("fresh-id")
    expect(shardDb.transaction).toHaveBeenCalledTimes(2)
    // Plain create path: never ON CONFLICT DO NOTHING.
    expect(txChain.onConflictDoNothing).not.toHaveBeenCalled()
    const [retryValues] = txChain.values.mock.calls[1] as [CreateMessageInput]
    expect(retryValues.id).not.toBe("colliding")
    expect(retryValues.createdAt).toEqual(message.createdAt)
    const [attachmentValues] = txChain.values.mock.calls[2] as [
      { messageId: string }[],
    ]
    expect(attachmentValues[0].messageId).toBe("fresh-id")
  })

  test("surfaces any other insert error unchanged without re-running the transaction", async () => {
    const txChain = {
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockRejectedValueOnce(new Error("connection reset")),
    }
    const tx = { insert: vi.fn().mockReturnValue(txChain) }
    const shardDb = {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    }
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )

    await expect(
      repo.createWithAttachments(makeMessage({ sourceId: null }), []),
    ).rejects.toThrow("connection reset")
    expect(shardDb.transaction).toHaveBeenCalledTimes(1)
  })
})

describe("ShardedMessageRepository primary-key recovery after a transport retry", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // "Commit succeeded, connection reset before the response": withShardRetry
  // re-sends the same row, the primary key rejects it, and that rejection must
  // NOT be mistaken for a cross-process id collision — minting a fresh id there
  // would insert the same logical message twice. The old behaviour (surface
  // the error) is preserved.
  test("create surfaces a primary-key violation that follows a transport retry instead of minting a fresh id", async () => {
    const connectionReset = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
    })
    const shardDb = makeInsertShardDb([])
    shardDb.chain.returning
      .mockRejectedValueOnce(connectionReset)
      .mockRejectedValueOnce(makePkConflictError())
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )

    await expect(repo.create(makeMessage({ id: "original" }))).rejects.toThrow(
      FAILED_QUERY,
    )
    expect(shardDb.insert).toHaveBeenCalledTimes(2)
    for (const [values] of shardDb.chain.values.mock.calls as [
      CreateMessageInput,
    ][]) {
      expect(values.id).toBe("original")
    }
  })

  test("create still recovers from a first-attempt primary-key collision after which the fresh insert needs a transport retry", async () => {
    const connectionReset = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
    })
    const insertedRow = { ...existingRow, id: "fresh-id" }
    const shardDb = makeInsertShardDb([])
    shardDb.chain.returning
      .mockRejectedValueOnce(makePkConflictError()) // genuine collision
      .mockRejectedValueOnce(connectionReset) // fresh-id insert: transient
      .mockResolvedValueOnce([insertedRow]) // retried fresh-id insert lands
    const shardManager = {
      getShardForWrite: vi.fn().mockResolvedValue(shardDb),
    }
    const repo = new ShardedMessageRepository(
      shardManager as never,
      passthroughLock as never,
    )

    const result = await repo.create(makeMessage({ id: "original" }))

    expect(result).toEqual(insertedRow)
    expect(shardDb.insert).toHaveBeenCalledTimes(3)
    const ids = (shardDb.chain.values.mock.calls as [CreateMessageInput][]).map(
      ([values]) => values.id,
    )
    expect(ids[0]).toBe("original")
    expect(ids[1]).not.toBe("original")
    expect(ids[2]).toBe(ids[1])
  })
})

function makeTranslationShardManager(
  rowsByShard: Record<string, unknown[]>,
  options: { failShard?: string } = {},
) {
  const clients = new Map<
    string,
    { select: ReturnType<typeof vi.fn>; where: ReturnType<typeof vi.fn> }
  >()
  for (const [shardId, rows] of Object.entries(rowsByShard)) {
    // `where` is the last call of findManyForTranslation, and is followed by
    // orderBy/limit in findInboundTextBefore: resolve at whichever comes last.
    const tail = {
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue(rows),
      // biome-ignore lint/suspicious/noThenProperty: a Drizzle query is awaitable
      then: (resolve: (value: unknown[]) => unknown) => resolve(rows),
    }
    const where = vi.fn().mockReturnValue(tail)
    const chain = { from: vi.fn().mockReturnThis(), where }
    clients.set(shardId, {
      select: vi.fn().mockReturnValue(chain),
      where,
    })
  }
  const shards = Object.keys(rowsByShard).map((id) =>
    makeShardInfo(`tr:${id}`, id),
  )
  return {
    clients,
    manager: {
      getShardsForTimeRange: vi.fn().mockResolvedValue(shards),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
      withShardClientForRead: vi.fn(
        (shard: { id: string }, fn: (client: unknown) => Promise<unknown>) => {
          if (shard.id === options.failShard) {
            throw new Error("shard unavailable")
          }
          return fn(clients.get(shard.id))
        },
      ),
    },
  }
}

describe("ShardedMessageRepository.findManyForTranslation", () => {
  const createdAt = new Date("2026-06-01T00:00:00Z")
  const row = (id: string) => ({
    id,
    createdAt,
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    direction: "incoming",
    type: "message",
    contentType: "text",
    text: `text ${id}`,
    deletedAt: null,
  })

  test("reads every shard in range, merges, and deduplicates by id", async () => {
    const { manager } = makeTranslationShardManager({
      a: [row("1"), row("2")],
      b: [row("2"), row("3")],
    })
    const repo = new ShardedMessageRepository(manager as never)

    const result = await repo.findManyForTranslation("ws-1", [
      { id: "1", createdAt },
      { id: "2", createdAt },
      { id: "3", createdAt },
    ])

    expect(result.map((message) => message.id).sort()).toEqual(["1", "2", "3"])
  })

  test("scopes the query by workspace and starts the shard range at the oldest ref", async () => {
    const { manager, clients } = makeTranslationShardManager({ a: [row("1")] })
    const repo = new ShardedMessageRepository(manager as never)
    const older = new Date("2026-05-01T00:00:00Z")

    await repo.findManyForTranslation("ws-1", [
      { id: "1", createdAt },
      { id: "0", createdAt: older },
    ])

    const whereArg = clients.get("a")?.where.mock.calls[0]?.[0]
    expect(objectContainsValue(whereArg, "ws-1")).toBe(true)
    expect(manager.getShardsForTimeRange).toHaveBeenCalledWith(
      older,
      expect.any(Date),
    )
  })

  test("returns nothing for no refs without touching a shard", async () => {
    const { manager } = makeTranslationShardManager({ a: [] })
    const repo = new ShardedMessageRepository(manager as never)

    await expect(repo.findManyForTranslation("ws-1", [])).resolves.toEqual([])
    expect(manager.withShardClientForRead).not.toHaveBeenCalled()
  })

  test("an unavailable shard fails the read instead of hiding its messages", async () => {
    const { manager } = makeTranslationShardManager(
      { a: [row("1")], b: [row("2")] },
      { failShard: "b" },
    )
    const repo = new ShardedMessageRepository(manager as never)

    await expect(
      repo.findManyForTranslation("ws-1", [
        { id: "1", createdAt },
        { id: "2", createdAt },
      ]),
    ).rejects.toThrow("shard unavailable")
  })
})

describe("ShardedMessageRepository.findInboundTextBefore", () => {
  const before = new Date("2026-06-01T00:00:00Z")
  const sinceTime = new Date("2026-05-01T00:00:00Z")
  const context = (id: string, createdAt: string, text: string | null) => ({
    id,
    createdAt: new Date(createdAt),
    text,
  })

  test("merges shards newest first, keeps `limit`, and scopes by workspace", async () => {
    const { manager, clients } = makeTranslationShardManager({
      a: [context("1", "2026-05-20T00:00:00Z", "old")],
      b: [
        context("3", "2026-05-31T00:00:00Z", "newest"),
        context("2", "2026-05-25T00:00:00Z", "middle"),
      ],
    })
    const repo = new ShardedMessageRepository(manager as never)

    const result = await repo.findInboundTextBefore({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      before,
      sinceTime,
      limit: 2,
    })

    expect(result.map((message) => message.text)).toEqual(["newest", "middle"])
    expect(
      objectContainsValue(clients.get("a")?.where.mock.calls[0]?.[0], "ws-1"),
    ).toBe(true)
  })

  test("drops a row with no text and returns nothing for a zero limit", async () => {
    const { manager } = makeTranslationShardManager({
      a: [context("1", "2026-05-20T00:00:00Z", null)],
    })
    const repo = new ShardedMessageRepository(manager as never)
    const base = {
      workspaceId: "ws-1",
      conversationId: "conv-1",
      before,
      sinceTime,
    }

    await expect(
      repo.findInboundTextBefore({ ...base, limit: 3 }),
    ).resolves.toEqual([])
    await expect(
      repo.findInboundTextBefore({ ...base, limit: 0 }),
    ).resolves.toEqual([])
  })
})

describe("ShardedMessageRepository.findOutgoingBefore", () => {
  const since = new Date("2026-01-01T00:00:00Z")
  const before = { createdAt: "2026-06-01T00:00:00.123456Z", id: "500" }
  const shardA = makeShardInfo("tr:a", "a")
  const shardB = makeShardInfo("tr:b", "b")
  const writeShard = makeShardInfo("tr:w", "w")
  const exact = (date: Date) => date.toISOString().replace("Z", "000Z")
  const baseParams = {
    before,
    conversationId: "conv-1",
    limit: 2,
    since,
    workspaceId: "ws-1",
  }

  function makeManager(
    clients: Map<string, ReturnType<typeof makeConversationReadClient>>,
    options: { failShardId?: string; writeShard?: unknown } = {},
  ) {
    return {
      getShardsForTimeRange: vi.fn().mockResolvedValue([shardA, shardB]),
      getWriteShardInfo: vi.fn().mockResolvedValue(options.writeShard ?? null),
      // The primary of each shard: the history read must never see a lagging replica.
      getShardClient: vi.fn((shard: { id: string }) =>
        shard.id === options.failShardId
          ? Promise.reject(new Error("shard unavailable"))
          : Promise.resolve(clients.get(shard.id)),
      ),
      withShardClientForRead: vi.fn(() => {
        throw new Error("findOutgoingBefore must not read a replica")
      }),
    }
  }

  test("filters to sent bot or system messages and bounds the tuple and lower bound", async () => {
    const client = makeConversationReadClient([])
    const manager = makeManager(
      new Map([
        ["a", client],
        ["b", client],
      ]),
    )
    const repo = new ShardedMessageRepository(manager as never)

    await repo.findOutgoingBefore(baseParams)

    const where = client.chain.where.mock.calls[0][0]
    const { sql, params } = new PgDialect().sqlToQuery(where)
    expect(sql).toContain('"messageType" = $')
    expect(sql).toContain('"senderType" in')
    expect(sql).toContain('"type" = $')
    expect(sql).toContain('"sendError" is null')
    expect(sql).toContain('"createdAt" >= $')
    expect(sql).toContain('"createdAt" < $')
    expect(sql).toContain("::timestamptz")
    expect(sql).toContain('"createdAt" = $')
    // The bound is the microsecond-exact text, never a JS Date.
    expect(params).toContain("2026-06-01T00:00:00.123456Z")
    expect(params).toEqual(
      expect.arrayContaining([
        "conv-1",
        "ws-1",
        "outgoing",
        "bot",
        "system",
        "message",
        "500",
      ]),
    )
    expect(client.chain.limit).toHaveBeenCalledWith(2)
  })

  test("queries the time-range shards for [since, before] plus the write shard", async () => {
    const client = makeConversationReadClient([])
    const manager = makeManager(
      new Map([
        ["a", client],
        ["b", client],
        ["w", client],
      ]),
      { writeShard },
    )
    const repo = new ShardedMessageRepository(manager as never)

    await repo.findOutgoingBefore(baseParams)

    expect(manager.getShardsForTimeRange).toHaveBeenCalledWith(
      startOfHour(since),
      endOfHour(new Date(before.createdAt)),
    )
    expect(manager.getShardClient).toHaveBeenCalledTimes(3)
    expect(manager.withShardClientForRead).not.toHaveBeenCalled()
  })

  test("merges shards globally, newest first, with a numeric id tie-break, and applies the limit", async () => {
    const t = new Date("2026-05-01T00:00:00Z")
    const clients = new Map([
      [
        "a",
        makeConversationReadClient([
          { id: "9", createdAtExact: exact(t) } as ReadMessage,
          {
            id: "3",
            createdAtExact: "2026-04-01T00:00:00.000000Z",
          },
        ] as ReadMessage[]),
      ],
      [
        "b",
        makeConversationReadClient([
          { id: "10", createdAtExact: exact(t) } as ReadMessage,
        ]),
      ],
    ])
    const repo = new ShardedMessageRepository(makeManager(clients) as never)

    const result = await repo.findOutgoingBefore(baseParams)

    expect(result.map((message) => message.id)).toEqual(["10", "9"])
  })

  test("merges by the microsecond-exact time, not the millisecond Date", async () => {
    // Same millisecond: shard b's row is 400us newer despite the lower id.
    const clients = new Map([
      [
        "a",
        makeConversationReadClient([
          {
            id: "90",
            createdAtExact: "2026-05-01T00:00:00.123100Z",
          },
        ] as ReadMessage[]),
      ],
      [
        "b",
        makeConversationReadClient([
          {
            id: "10",
            createdAtExact: "2026-05-01T00:00:00.123500Z",
          },
        ] as ReadMessage[]),
      ],
    ])
    const repo = new ShardedMessageRepository(makeManager(clients) as never)

    const result = await repo.findOutgoingBefore(baseParams)

    expect(result.map((message) => message.id)).toEqual(["10", "90"])
  })

  test("reads the primary of every shard, so replica lag cannot hide a newer bot message", async () => {
    const newer = {
      id: "20",
      createdAtExact: "2026-05-02T00:00:00.000000Z",
    } as ReadMessage
    const older = {
      id: "10",
      createdAtExact: "2026-05-01T00:00:00.000000Z",
    } as ReadMessage
    const primary = makeConversationReadClient([newer, older])
    const lagging = makeConversationReadClient([older])
    const manager = makeManager(new Map([["a", primary]]))
    manager.getShardsForTimeRange.mockResolvedValue([shardA])
    manager.withShardClientForRead = vi.fn(
      (_shard: unknown, fn: (client: unknown) => Promise<unknown>) =>
        fn(lagging),
    )
    const repo = new ShardedMessageRepository(manager as never)

    const result = await repo.findOutgoingBefore(baseParams)

    expect(result.map((message) => message.id)).toEqual(["20", "10"])
    expect(lagging.select).not.toHaveBeenCalled()
  })

  test("throws when a shard fails instead of deciding on partial history", async () => {
    const clients = new Map([
      ["a", makeConversationReadClient([])],
      ["b", makeConversationReadClient([])],
    ])
    const repo = new ShardedMessageRepository(
      makeManager(clients, { failShardId: "b" }) as never,
    )

    await expect(repo.findOutgoingBefore(baseParams)).rejects.toBeInstanceOf(
      MessageShardUnavailableError,
    )
  })

  test("throws when shard selection fails or no shard exists", async () => {
    const failing = {
      getShardsForTimeRange: vi.fn().mockRejectedValue(new Error("registry")),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
    }
    await expect(
      new ShardedMessageRepository(failing as never).findOutgoingBefore(
        baseParams,
      ),
    ).rejects.toBeInstanceOf(MessageShardUnavailableError)

    const empty = {
      getShardsForTimeRange: vi.fn().mockResolvedValue([]),
      getWriteShardInfo: vi.fn().mockResolvedValue(null),
    }
    await expect(
      new ShardedMessageRepository(empty as never).findOutgoingBefore(
        baseParams,
      ),
    ).rejects.toBeInstanceOf(MessageShardUnavailableError)
  })
})

describe("ShardedMessageRepository.findManyByRefs", () => {
  const params = {
    workspaceId: "ws-1",
    conversationId: "conv-1",
    contactInboxId: "ci-1",
  }
  const older = new Date("2026-05-01T10:30:00.000Z")
  const newer = new Date("2026-06-01T08:15:00.000Z")
  const refs = [
    { id: "11", createdAt: older },
    { id: "12", createdAt: newer },
  ]
  const row = (id: string, createdAt: Date) => ({
    id,
    createdAt,
    text: `text ${id}`,
  })

  // Per shard: the first select is the message query, the second the attachments.
  function makeRefShardManager(
    rowsByShard: Record<string, unknown[]>,
    options: { unavailable?: { error: unknown; shard: { id: string } }[] } = {},
  ) {
    const messageWhere = new Map<string, ReturnType<typeof vi.fn>>()
    const clients = new Map<string, { select: ReturnType<typeof vi.fn> }>()
    for (const [shardId, rows] of Object.entries(rowsByShard)) {
      const where = vi.fn().mockResolvedValue(rows)
      messageWhere.set(shardId, where)
      let call = 0
      clients.set(shardId, {
        select: vi.fn(() => ({
          from: vi.fn().mockReturnThis(),
          where: call++ === 0 ? where : vi.fn().mockResolvedValue([]),
        })),
      })
    }
    const readable = Object.keys(rowsByShard).map((id) => ({
      client: clients.get(id),
      shard: { id },
    }))
    return {
      messageWhere,
      manager: {
        getShardsForTimeRange: vi.fn(),
        getWriteShardInfo: vi.fn().mockResolvedValue(null),
        getShardClient: vi.fn(),
        discoverReadableShards: vi.fn().mockResolvedValue({
          readable,
          unavailable: options.unavailable ?? [],
        }),
      },
    }
  }

  test("scopes by workspace, conversation and contact inbox, one id array, and createdAt [oldest - 60 s, newest + 60 s)", async () => {
    const { manager, messageWhere } = makeRefShardManager({
      a: [row("11", older)],
    })
    const repo = new ShardedMessageRepository(manager as never)

    await repo.findManyByRefs({ ...params, refs })

    const { sql, params: bound } = new PgDialect().sqlToQuery(
      messageWhere.get("a")?.mock.calls[0]?.[0],
    )
    expect(sql).toContain('"workspaceId" = $')
    expect(sql).toContain('"conversationId" = $')
    expect(sql).toContain('"contactInboxId" = $')
    expect(sql).toContain('"id" = ANY($')
    expect(sql).toContain("::bigint[]")
    expect(sql).toContain('"createdAt" >= $')
    expect(sql).toContain('"createdAt" < $')
    expect(bound).toEqual(
      expect.arrayContaining([
        "ws-1",
        "conv-1",
        "ci-1",
        new Date(older.getTime() - 60_000).toISOString(),
        new Date(newer.getTime() + 60_000).toISOString(),
      ]),
    )
    // The ids travel as one array parameter, not one bind per id.
    expect(bound.filter((value) => Array.isArray(value))).toHaveLength(1)
    expect(bound).toHaveLength(6)
  })

  test("reads every readable shard, never selecting shards by time range", async () => {
    const { manager, messageWhere } = makeRefShardManager({ a: [], b: [] })
    const repo = new ShardedMessageRepository(manager as never)

    await repo.findManyByRefs({ ...params, refs })

    expect(manager.getShardsForTimeRange).not.toHaveBeenCalled()
    expect(messageWhere.get("a")).toHaveBeenCalledTimes(1)
    expect(messageWhere.get("b")).toHaveBeenCalledTimes(1)
  })

  test("deduplicates a message found on two shards", async () => {
    const { manager } = makeRefShardManager({
      a: [row("11", older), row("12", newer)],
      b: [row("11", older)],
    })
    const repo = new ShardedMessageRepository(manager as never)

    const result = await repo.findManyByRefs({ ...params, refs })

    expect(result.map((message) => message.id)).toEqual(["11", "12"])
  })

  test("an unavailable shard rejects instead of hiding its messages", async () => {
    const { manager } = makeRefShardManager(
      { a: [row("11", older)] },
      {
        unavailable: [
          { error: new Error("shard unavailable"), shard: { id: "b" } },
        ],
      },
    )
    const repo = new ShardedMessageRepository(manager as never)

    await expect(repo.findManyByRefs({ ...params, refs })).rejects.toThrow(
      "Message shard operation failed",
    )
  })

  test("returns nothing for no refs without touching a shard", async () => {
    const { manager } = makeRefShardManager({ a: [] })
    const repo = new ShardedMessageRepository(manager as never)

    await expect(repo.findManyByRefs({ ...params, refs: [] })).resolves.toEqual(
      [],
    )
    expect(manager.discoverReadableShards).not.toHaveBeenCalled()
  })
})
