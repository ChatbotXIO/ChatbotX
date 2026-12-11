// @vitest-environment node

/**
 * `ShardedMessageRepository.findEarliestContactMessages` (the reader of the
 * `firstCustomerMessageAt` backfill) against the real Message table, with the
 * same single-shard stub as the other sharded-message integration tests. Every
 * case runs in a transaction that is rolled back. Skipped unless `DATABASE_URL`
 * points at a reachable database.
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

const repositoryOn = (tx: DatabaseClient) => {
  const shard = { id: "local" }
  return new ShardedMessageRepository({
    discoverReadableShards: () =>
      Promise.resolve({
        readable: [{ client: tx, shard }],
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

const at = (time: string): Date => new Date(`2026-12-04T${time}Z`)

describe.skipIf(!databaseUrl)(
  "findEarliestContactMessages against real messages",
  () => {
    const workspaceId = createId()
    const otherWorkspaceId = createId()
    const contactInboxId = createId()

    type Row = {
      conversationId: string
      createdAt: Date
      senderType: "contact" | "user" | "bot"
      deletedAt?: Date
      /** A contact-authored reaction is an `activity` row, not a customer message. */
      isReaction?: boolean
      workspaceId?: string
    }

    const messageTypeOf = (row: Row) => {
      if (row.isReaction) {
        return "activity" as const
      }
      return row.senderType === "contact"
        ? ("incoming" as const)
        : ("outgoing" as const)
    }

    const seed = async (tx: DatabaseClient, rows: Row[]) => {
      await tx.insert(schema.messageModel).values(
        rows.map((row) => ({
          id: createId(),
          workspaceId: row.workspaceId ?? workspaceId,
          conversationId: row.conversationId,
          contactInboxId,
          createdAt: row.createdAt,
          messageType: messageTypeOf(row),
          senderType: row.senderType,
          contentType: "text" as const,
          type: "message" as const,
          text: "hi",
          deletedAt: row.deletedAt,
        })),
      )
    }

    const earliestOf = async (
      tx: DatabaseClient,
      conversationIds: string[],
      workspace = workspaceId,
    ): Promise<Record<string, string>> => {
      const rows = await repositoryOn(tx).findEarliestContactMessages({
        workspaceId: workspace,
        conversationIds,
      })
      return Object.fromEntries(
        rows.map((row) => [row.conversationId, row.createdAt.toISOString()]),
      )
    }

    test("returns the earliest contact message of each conversation of the batch, in one call", async () => {
      await withRolledBackTransaction(async (tx) => {
        const [first, second] = [createId(), createId()]
        await seed(tx, [
          {
            conversationId: first,
            createdAt: at("10:05:00"),
            senderType: "contact",
          },
          {
            conversationId: first,
            createdAt: at("10:01:00"),
            senderType: "contact",
          },
          {
            conversationId: first,
            createdAt: at("10:20:00"),
            senderType: "contact",
          },
          {
            conversationId: second,
            createdAt: at("09:30:00"),
            senderType: "contact",
          },
        ])

        expect(await earliestOf(tx, [first, second])).toEqual({
          [first]: at("10:01:00").toISOString(),
          [second]: at("09:30:00").toISOString(),
        })
      })
    })

    test("a reply of the business sent before the customer's first message does not count", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversation = createId()
        await seed(tx, [
          {
            conversationId: conversation,
            createdAt: at("09:00:00"),
            senderType: "bot",
          },
          {
            conversationId: conversation,
            createdAt: at("09:10:00"),
            senderType: "user",
          },
          {
            conversationId: conversation,
            createdAt: at("09:20:00"),
            senderType: "contact",
          },
        ])

        expect(await earliestOf(tx, [conversation])).toEqual({
          [conversation]: at("09:20:00").toISOString(),
        })
      })
    })

    test("a conversation without a contact message has no entry", async () => {
      await withRolledBackTransaction(async (tx) => {
        const [onlyBot, empty] = [createId(), createId()]
        await seed(tx, [
          {
            conversationId: onlyBot,
            createdAt: at("09:00:00"),
            senderType: "bot",
          },
        ])

        expect(await earliestOf(tx, [onlyBot, empty])).toEqual({})
      })
    })

    test("a reaction is not a customer message: before the first message it is ignored, alone it gives no date", async () => {
      await withRolledBackTransaction(async (tx) => {
        const [withMessage, reactionOnly] = [createId(), createId()]
        await seed(tx, [
          {
            conversationId: withMessage,
            createdAt: at("09:00:00"),
            senderType: "contact",
            isReaction: true,
          },
          {
            conversationId: withMessage,
            createdAt: at("09:30:00"),
            senderType: "contact",
          },
          {
            conversationId: reactionOnly,
            createdAt: at("09:00:00"),
            senderType: "contact",
            isReaction: true,
          },
        ])

        expect(await earliestOf(tx, [withMessage, reactionOnly])).toEqual({
          [withMessage]: at("09:30:00").toISOString(),
        })
      })
    })

    test("a customer message deleted since still counts as the customer's first", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversation = createId()
        await seed(tx, [
          {
            conversationId: conversation,
            createdAt: at("09:00:00"),
            senderType: "contact",
            deletedAt: at("11:00:00"),
          },
          {
            conversationId: conversation,
            createdAt: at("10:00:00"),
            senderType: "contact",
          },
        ])

        expect(await earliestOf(tx, [conversation])).toEqual({
          [conversation]: at("09:00:00").toISOString(),
        })
      })
    })

    test("another workspace's messages and conversations outside the batch are never read", async () => {
      await withRolledBackTransaction(async (tx) => {
        const [asked, notAsked] = [createId(), createId()]
        await seed(tx, [
          {
            conversationId: asked,
            createdAt: at("08:00:00"),
            senderType: "contact",
            workspaceId: otherWorkspaceId,
          },
          {
            conversationId: asked,
            createdAt: at("10:00:00"),
            senderType: "contact",
          },
          {
            conversationId: notAsked,
            createdAt: at("07:00:00"),
            senderType: "contact",
          },
        ])

        expect(await earliestOf(tx, [asked])).toEqual({
          [asked]: at("10:00:00").toISOString(),
        })
        expect(await earliestOf(tx, [asked], otherWorkspaceId)).toEqual({
          [asked]: at("08:00:00").toISOString(),
        })
      })
    })

    test("an empty batch reads nothing", async () => {
      await withRolledBackTransaction(async (tx) => {
        expect(await earliestOf(tx, [])).toEqual({})
      })
    })

    test("returns the stored time to the millisecond", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversation = createId()
        await seed(tx, [
          {
            conversationId: conversation,
            createdAt: new Date("2026-12-04T10:00:00.123Z"),
            senderType: "contact",
          },
        ])

        expect(await earliestOf(tx, [conversation])).toEqual({
          [conversation]: "2026-12-04T10:00:00.123Z",
        })
      })
    })
  },
)
