// @vitest-environment node

/**
 * `ShardedMessageRepository.hasIncomingBefore` (the "is this the first reply"
 * lookup of Auto send) against the real Message table, with the same
 * single-shard stub the post-comments integration test uses. Every case runs
 * in a transaction that is rolled back. Skipped unless `DATABASE_URL` points
 * at a reachable database.
 */

import { createId } from "@chatbotx.io/utils"
import { describe, expect, test, vi } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { ShardedMessageRepository } from "../../src/sharding/message/repository/sharded-message-repository"
import { realDatabaseUrl } from "./database-url"

// The shard-range lookup is cached in Redis; the test reads straight through.
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, factory: () => unknown) => factory(),
}))

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const withRolledBackTransaction = async (
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

const AT = new Date("2026-12-04T10:00:00.000Z")

const repositoryOn = (tx: DatabaseClient) => {
  const shard = {
    id: "local",
    shard: { id: "local" },
    shardId: "local",
    startTime: new Date(0),
    endTime: null,
  }
  return new ShardedMessageRepository({
    discoverReadableShards: () =>
      Promise.resolve({
        readable: [{ client: tx, shard: shard.shard }],
        unavailable: [],
      }),
    getWriteShardInfo: () => Promise.resolve(null),
    getShardClient: () => Promise.resolve(tx),
    withShardClientForRead: (
      _shard: unknown,
      run: (client: DatabaseClient) => Promise<unknown>,
    ) => run(tx),
  } as never)
}

type Row = {
  contactInboxId: string
  id?: string
  createdAt: Date
  messageType: "incoming" | "outgoing" | "activity"
  type?: "message" | "comment"
}

describe.skipIf(!databaseUrl)("hasIncomingBefore against real messages", () => {
  const workspaceId = createId()
  const conversationId = createId()
  const contactInboxId = createId()
  const otherContactInboxId = createId()

  const seed = async (tx: DatabaseClient, rows: Row[]) => {
    await tx.insert(schema.messageModel).values(
      rows.map((row) => ({
        id: row.id ?? createId(),
        workspaceId,
        conversationId,
        contactInboxId: row.contactInboxId,
        createdAt: row.createdAt,
        messageType: row.messageType,
        senderType:
          row.messageType === "incoming"
            ? ("contact" as const)
            : ("user" as const),
        contentType: "text" as const,
        type: row.type ?? "message",
        text: "hi",
      })),
    )
  }

  const hasEarlier = (
    tx: DatabaseClient,
    before: { createdAt: Date; id: string },
  ) =>
    repositoryOn(tx).hasIncomingBefore({
      workspaceId,
      contactInboxId,
      conversationId,
      before: { createdAt: before.createdAt.toISOString(), id: before.id },
    })

  const earlier = (ms: number) => new Date(AT.getTime() - ms)
  const here = { createdAt: AT, id: "500" }

  test("no earlier incoming message: false", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        { contactInboxId, id: "500", createdAt: AT, messageType: "incoming" },
      ])

      expect(await hasEarlier(tx, here)).toBe(false)
    })
  })

  test("an earlier incoming direct message: true", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        { contactInboxId, createdAt: earlier(60_000), messageType: "incoming" },
      ])

      expect(await hasEarlier(tx, here)).toBe(true)
    })
  })

  test("only earlier outgoing messages: false", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        { contactInboxId, createdAt: earlier(60_000), messageType: "outgoing" },
      ])

      expect(await hasEarlier(tx, here)).toBe(false)
    })
  })

  test("an earlier incoming comment is not a direct message: false", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        {
          contactInboxId,
          createdAt: earlier(60_000),
          messageType: "incoming",
          type: "comment",
        },
      ])

      expect(await hasEarlier(tx, here)).toBe(false)
    })
  })

  test("a later incoming message is not earlier: false", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        {
          contactInboxId,
          createdAt: new Date(AT.getTime() + 60_000),
          messageType: "incoming",
        },
      ])

      expect(await hasEarlier(tx, here)).toBe(false)
    })
  })

  test("the same createdAt: a smaller id is earlier, a larger id is not", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        { contactInboxId, id: "400", createdAt: AT, messageType: "incoming" },
      ])
      expect(await hasEarlier(tx, here)).toBe(true)
    })
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        { contactInboxId, id: "600", createdAt: AT, messageType: "incoming" },
      ])
      expect(await hasEarlier(tx, here)).toBe(false)
    })
  })

  test("another contact inbox's messages are ignored", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, [
        {
          contactInboxId: otherContactInboxId,
          createdAt: earlier(60_000),
          messageType: "incoming",
        },
      ])

      expect(await hasEarlier(tx, here)).toBe(false)
    })
  })
})
