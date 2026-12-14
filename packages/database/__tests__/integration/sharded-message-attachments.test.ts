// @vitest-environment node

/**
 * Attachment reads and writes of `ShardedMessageRepository` against the real
 * Message and Attachment hypertables, with the same single-shard stub as the
 * find-many-by-refs test. Covers what mocks cannot: tenant scope, the
 * `createdAt` bound with its margin, grouping by (messageId, messageCreatedAt),
 * the writer's stamps, and that the bound prunes compressed chunks. Every case
 * runs in a transaction that is rolled back, on a SCRATCH database built from
 * the shard migrations (never the configured one). Skipped unless `DATABASE_URL`
 * points at a reachable server whose user may create databases.
 */

import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../../src/client"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { attachmentsOfMessagesWhere } from "../../src/sharding/message/repository/attachment-scope"
import { ShardedMessageRepository } from "../../src/sharding/message/repository/sharded-message-repository"
import { realDatabaseUrl } from "./database-url"
import {
  createScratchMessageDatabase,
  type ScratchMessageDatabase,
} from "./scratch-message-database"

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, factory: () => unknown) => factory(),
}))

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

let scratch: ScratchMessageDatabase

// The scratch client speaks the same table shapes as the main schema's Message
// and Attachment tables, which is all these cases use.
const withRolledBackTransaction = async (
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await scratch.client.transaction(async (tx) => {
      await fn(tx as unknown as DatabaseClient)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

const repositoryOn = (tx: DatabaseClient) => {
  const shard = {
    id: "local",
    shard: { id: "local" },
    shardId: "local",
    startTime: new Date(0),
    endTime: null,
  }
  return new ShardedMessageRepository({
    getShardForWrite: () => Promise.resolve(tx),
    discoverReadableShards: () =>
      Promise.resolve({
        readable: [{ shard: { id: "local" }, client: tx }],
        unavailable: [],
      }),
    getShardsForTimeRange: () => Promise.resolve([shard]),
    getWriteShardInfo: () => Promise.resolve(null),
    getShardClient: () => Promise.resolve(tx),
    withShardClientForRead: (
      _shard: unknown,
      run: (client: DatabaseClient) => Promise<unknown>,
    ) => run(tx),
  } as never)
}

// Fixed historical instants nothing else writes to, so the chunks are created
// inside this uncommitted transaction and compressing them is deterministic.
const MESSAGE_AT = new Date("2013-03-10T00:00:00.000Z")
const OLD_ATTACHMENT_AT = new Date("2013-01-05T00:00:00.000Z")
const COMPRESSED_WINDOW = {
  newerThan: "2013-01-01T00:00:00Z",
  olderThan: "2014-01-01T00:00:00Z",
}
const MARGIN_MS = 60_000

type PlanNode = { "Relation Name"?: string; Plans?: PlanNode[] }

describe.skipIf(!databaseUrl)("attachments of messages, real tables", () => {
  const workspaceId = createId()
  const otherWorkspaceId = createId()
  const conversationId = createId()
  const contactInboxId = createId()

  beforeAll(async () => {
    scratch = await createScratchMessageDatabase("attachments")
  }, 120_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  const seedMessage = async (
    tx: DatabaseClient,
    row: { id: string; createdAt: Date; workspaceId?: string },
  ) => {
    const [message] = await tx
      .insert(schema.messageModel)
      .values({
        id: row.id,
        workspaceId: row.workspaceId ?? workspaceId,
        conversationId,
        contactInboxId,
        createdAt: row.createdAt,
        messageType: "incoming",
        senderType: "contact",
        contentType: "text",
        type: "message",
        text: "hi",
      })
      .returning()
    if (!message) {
      throw new Error("message not inserted")
    }
    return message
  }

  const seedAttachment = (
    tx: DatabaseClient,
    row: {
      messageId: string
      messageCreatedAt: Date
      createdAt: Date
      workspaceId?: string
    },
  ) =>
    tx.insert(schema.attachmentModel).values({
      id: createId(),
      createdAt: row.createdAt,
      workspaceId: row.workspaceId ?? workspaceId,
      conversationId,
      messageId: row.messageId,
      messageCreatedAt: row.messageCreatedAt,
      fileType: "image",
      mimeType: "image/png",
      originPath: "/a.png",
    })

  /** attachmentCount of a message, read through the repository. */
  const countOf = async (
    tx: DatabaseClient,
    message: { id: string; createdAt: Date },
  ): Promise<number | undefined> => {
    const rows = await repositoryOn(tx).findLastByConversation(conversationId, {
      workspaceId,
      sinceTime: new Date(message.createdAt.getTime() - 1000),
      limit: 10,
      attachmentCountOnly: true,
    })
    return rows.find((row) => row.id === message.id)?.attachmentCount
  }

  const readParent = (message: { id: string; createdAt: Date }) => ({
    id: message.id,
    createdAt: message.createdAt,
    workspaceId,
    conversationId,
  })

  test("another workspace's attachment is excluded from rows and from counts", async () => {
    await withRolledBackTransaction(async (tx) => {
      const message = await seedMessage(tx, {
        id: createId(),
        createdAt: MESSAGE_AT,
      })
      await seedAttachment(tx, {
        messageId: message.id,
        messageCreatedAt: message.createdAt,
        createdAt: MESSAGE_AT,
      })
      await seedAttachment(tx, {
        messageId: message.id,
        messageCreatedAt: message.createdAt,
        createdAt: MESSAGE_AT,
        workspaceId: otherWorkspaceId,
      })

      const found = await repositoryOn(tx).findById({
        id: message.id,
        workspaceId,
        createdAt: message.createdAt,
      })

      expect(found?.attachments.map((a) => a.workspaceId)).toEqual([
        workspaceId,
      ])
      expect(await countOf(tx, message)).toBe(1)
    })
  })

  test("a late recording is found, and so is an attachment 6 ms older than its message", async () => {
    await withRolledBackTransaction(async (tx) => {
      const message = await seedMessage(tx, {
        id: createId(),
        createdAt: MESSAGE_AT,
      })
      const base = {
        messageId: message.id,
        messageCreatedAt: message.createdAt,
      }
      await seedAttachment(tx, {
        ...base,
        createdAt: new Date(MESSAGE_AT.getTime() + 9 * 24 * 3600 * 1000),
      })
      await seedAttachment(tx, {
        ...base,
        createdAt: new Date(MESSAGE_AT.getTime() - 6),
      })
      await seedAttachment(tx, {
        ...base,
        createdAt: new Date(MESSAGE_AT.getTime() - MARGIN_MS - 1),
      })

      const found = await repositoryOn(tx).findById({
        id: message.id,
        workspaceId,
        createdAt: message.createdAt,
      })

      // The row older than the margin is outside the bound by design.
      expect(found?.attachments).toHaveLength(2)
    })
  })

  test("a same-id row with another messageCreatedAt neither attaches nor counts", async () => {
    await withRolledBackTransaction(async (tx) => {
      const message = await seedMessage(tx, {
        id: createId(),
        createdAt: MESSAGE_AT,
      })
      await seedAttachment(tx, {
        messageId: message.id,
        messageCreatedAt: message.createdAt,
        createdAt: MESSAGE_AT,
      })
      await seedAttachment(tx, {
        messageId: message.id,
        messageCreatedAt: new Date(MESSAGE_AT.getTime() + 1000),
        createdAt: new Date(MESSAGE_AT.getTime() + 1000),
      })

      const found = await repositoryOn(tx).findById({
        id: message.id,
        workspaceId,
        createdAt: message.createdAt,
      })

      expect(found?.attachments).toHaveLength(1)
      expect(await countOf(tx, message)).toBe(1)
    })
  })

  test("bulkCreateAttachments stamps the parent's scope and never an older createdAt", async () => {
    await withRolledBackTransaction(async (tx) => {
      const message = await seedMessage(tx, {
        id: createId(),
        createdAt: MESSAGE_AT,
      })
      const repository = repositoryOn(tx)
      const base = {
        workspaceId,
        conversationId,
        messageId: message.id,
        messageCreatedAt: message.createdAt,
        fileType: "audio" as const,
        mimeType: "audio/ogg",
        originPath: "/r.ogg",
      }
      const ids = [createId(), createId()]

      await repository.bulkCreateAttachments([
        {
          ...base,
          id: ids[0] as string,
          createdAt: new Date(MESSAGE_AT.getTime() - 6),
        },
        { ...base, id: ids[1] as string },
      ])

      const rows = await tx
        .select()
        .from(schema.attachmentModel)
        .where(
          sql`${schema.attachmentModel.id} = ANY(${sql.param(ids)}::bigint[])`,
        )
      expect(rows).toHaveLength(2)
      for (const row of rows) {
        expect(row.conversationId).toBe(conversationId)
        expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(
          MESSAGE_AT.getTime(),
        )
      }
      expect(rows.find((row) => row.id === ids[0])?.createdAt.getTime()).toBe(
        MESSAGE_AT.getTime(),
      )
    })
  })

  test.each([
    ["an attachment whose conversationId is not the parent's", "conversation"],
    ["a parent from another workspace, and inserts the rest", "workspace"],
  ] as const)("bulkCreateAttachments skips %s", async (_name, kind) => {
    await withRolledBackTransaction(async (tx) => {
      const skipped = await seedMessage(tx, {
        id: createId(),
        createdAt: MESSAGE_AT,
        ...(kind === "workspace" ? { workspaceId: otherWorkspaceId } : {}),
      })
      const own = await seedMessage(tx, {
        id: createId(),
        createdAt: MESSAGE_AT,
      })
      const row = (
        message: { id: string; createdAt: Date },
        rowConversationId: string,
      ) => ({
        id: createId(),
        workspaceId,
        conversationId: rowConversationId,
        messageId: message.id,
        messageCreatedAt: message.createdAt,
        fileType: "image" as const,
        mimeType: "image/png",
        originPath: "/a.png",
      })

      const inserted = await repositoryOn(tx).bulkCreateAttachments([
        row(skipped, kind === "conversation" ? createId() : conversationId),
        row(own, conversationId),
      ])

      expect(inserted).toHaveLength(1)
      expect(await countOf(tx, own)).toBe(1)
    })
  })

  test("microsecond timestamps: locate, insert, rows and counts all match through the millisecond", async () => {
    await withRolledBackTransaction(async (tx) => {
      const id = createId()
      const messageAtUs = "2013-03-10T00:00:00.123456Z"
      await tx.insert(schema.messageModel).values({
        id,
        workspaceId,
        conversationId,
        contactInboxId,
        createdAt: sql`${messageAtUs}::timestamptz`,
        messageType: "incoming",
        senderType: "contact",
        contentType: "text",
        type: "message",
        text: "hi",
      })
      // The JS view of the message time (milliseconds), as every caller has it.
      const messageAt = new Date("2013-03-10T00:00:00.123Z")
      const repository = repositoryOn(tx)
      const input = (attachmentId: string) => ({
        id: attachmentId,
        workspaceId,
        conversationId,
        messageId: id,
        messageCreatedAt: messageAt,
        fileType: "image" as const,
        mimeType: "image/png",
        originPath: "/a.png",
      })

      // Located and inserted through the repository (JS ms key over a µs message).
      const inserted = await repository.bulkCreateAttachments([
        input(createId()),
      ])
      // Two further rows stored with µs parent times, as old rows can be.
      for (const us of ["123456", "123789"]) {
        await tx.insert(schema.attachmentModel).values({
          id: createId(),
          createdAt: sql`${`2013-03-10T00:00:01.${us}Z`}::timestamptz`,
          workspaceId,
          conversationId,
          messageId: id,
          messageCreatedAt: sql`${`2013-03-10T00:00:00.${us}Z`}::timestamptz`,
          fileType: "image",
          mimeType: "image/png",
          originPath: "/b.png",
        })
      }

      const found = await repository.findById({
        id,
        workspaceId,
        createdAt: messageAt,
      })
      expect(inserted).toHaveLength(1)
      expect(found?.attachments).toHaveLength(3)
      expect(await countOf(tx, { id, createdAt: messageAt })).toBe(3)
    })
  })

  const planRelations = (node: PlanNode): string[] => [
    ...(node["Relation Name"] ? [node["Relation Name"]] : []),
    ...(node.Plans ?? []).flatMap(planRelations),
  ]

  const chunkNameAt = async (tx: DatabaseClient, at: Date) => {
    const chunks = await tx.execute<{ chunk_name: string }>(sql`
      SELECT chunk_name FROM timescaledb_information.chunks
      WHERE hypertable_name = 'Attachment'
        AND range_start <= ${at.toISOString()}::timestamptz
        AND range_end > ${at.toISOString()}::timestamptz
    `)
    expect(chunks.rows).toHaveLength(1)
    return chunks.rows[0]?.chunk_name ?? ""
  }

  test("EXPLAIN of the attachment predicate reads no compressed chunk older than the bound", async () => {
    await withRolledBackTransaction(async (tx) => {
      const message = await seedMessage(tx, {
        id: createId(),
        createdAt: MESSAGE_AT,
      })
      const base = {
        messageId: message.id,
        messageCreatedAt: message.createdAt,
      }
      await seedAttachment(tx, { ...base, createdAt: OLD_ATTACHMENT_AT })
      await seedAttachment(tx, { ...base, createdAt: MESSAGE_AT })
      await tx.execute(sql`
        SELECT compress_chunk(c, if_not_compressed => true, recompress => true)
        FROM show_chunks('"Attachment"',
          older_than => ${COMPRESSED_WINDOW.olderThan}::timestamptz,
          newer_than => ${COMPRESSED_WINDOW.newerThan}::timestamptz) c
      `)
      const oldChunk = await chunkNameAt(tx, OLD_ATTACHMENT_AT)
      const messageChunk = await chunkNameAt(tx, MESSAGE_AT)
      expect(oldChunk).not.toBe(messageChunk)

      const query = tx
        .select()
        .from(schema.attachmentModel)
        .where(attachmentsOfMessagesWhere([readParent(message)]))
      const plan = await tx.execute<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
        sql`EXPLAIN (FORMAT JSON) ${query.getSQL()}`,
      )
      const relations = planRelations(
        plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {},
      )

      expect(relations).toContain(messageChunk)
      expect(relations).not.toContain(oldChunk)
    })
  })
})
