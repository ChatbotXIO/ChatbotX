// @vitest-environment node

/**
 * `ShardedMessageRepository.findLastByConversations` against the real Message
 * and Attachment hypertables: the batched read must return exactly what one
 * `findLastByConversation(..., { attachmentCountOnly: true, limit: 1 })` call per
 * conversation returns, and its SQL must leave out the chunks older than the
 * whole batch. Every case runs in a transaction that is rolled back, on a
 * SCRATCH database built from the shard migrations (never the configured one).
 * Skipped unless `DATABASE_URL` points at a reachable server whose user may
 * create databases.
 */

import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../../src/client"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { lastMessagesByConversationsSql } from "../../src/sharding/message/repository/last-messages"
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

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-01T12:00:00.000Z")
const ago = (ms: number): Date => new Date(NOW.getTime() - ms)

type PlanNode = { "Relation Name"?: string; Plans?: PlanNode[] }

const planRelations = (node: PlanNode): string[] => [
  ...(node["Relation Name"] ? [node["Relation Name"]] : []),
  ...(node.Plans ?? []).flatMap(planRelations),
]

describe.skipIf(!databaseUrl)("findLastByConversations, real tables", () => {
  const workspaceId = createId()
  const otherWorkspaceId = createId()
  const contactInboxId = createId()

  beforeAll(async () => {
    scratch = await createScratchMessageDatabase("last_by_conversations")
  }, 120_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  const seedMessage = async (
    tx: DatabaseClient,
    row: {
      conversationId: string
      createdAt: Date
      id?: string
      messageType?: "incoming" | "outgoing" | "activity"
      workspaceId?: string
    },
  ) => {
    const [message] = await tx
      .insert(schema.messageModel)
      .values({
        id: row.id ?? createId(),
        workspaceId: row.workspaceId ?? workspaceId,
        conversationId: row.conversationId,
        contactInboxId,
        createdAt: row.createdAt,
        messageType: row.messageType ?? "incoming",
        senderType: "contact",
        contentType: "text",
        type: "message",
        text: "hi",
        // One value of every non-scalar column kind, so the row shape is compared too.
        contentAttributes: { buttons: [{ id: 1 }] },
        attributes: { liked: true, hidden: false },
        sourceId: createId(),
        deletedAt: new Date("2026-11-30T00:00:00.000Z"),
      })
      .returning()
    if (!message) {
      throw new Error("message not inserted")
    }
    return message
  }

  const seedAttachments = async (
    tx: DatabaseClient,
    message: { conversationId: string; id: string; createdAt: Date },
    count: number,
  ) => {
    for (let index = 0; index < count; index++) {
      await tx.insert(schema.attachmentModel).values({
        id: createId(),
        createdAt: message.createdAt,
        workspaceId,
        conversationId: message.conversationId,
        messageId: message.id,
        messageCreatedAt: message.createdAt,
        fileType: "image",
        mimeType: "image/png",
        originPath: "/a.png",
      })
    }
  }

  const singleCalls = async (
    tx: DatabaseClient,
    lookups: { conversationId: string; sinceTime: Date }[],
  ) => {
    const repository = repositoryOn(tx)
    const found = new Map<
      string,
      | Awaited<ReturnType<typeof repository.findLastByConversation>>[number]
      | null
    >()
    // One connection runs one statement at a time inside the transaction.
    for (const lookup of lookups) {
      const [message] = await repository.findLastByConversation(
        lookup.conversationId,
        {
          attachmentCountOnly: true,
          limit: 1,
          sinceTime: lookup.sinceTime,
          workspaceId,
        },
      )
      found.set(lookup.conversationId, message ?? null)
    }
    return found
  }

  test("returns what one single call per conversation returns, on mixed data", async () => {
    await withRolledBackTransaction(async (tx) => {
      const [chunked, sameMs, empty, fullHistory, foreign, withFiles, tooOld] =
        Array.from({ length: 7 }, () => createId())
      const sameInstant = ago(2 * DAY_MS)

      // Three chunks of one conversation: the newest wins.
      for (const age of [9 * WEEK_MS, 3 * WEEK_MS, DAY_MS]) {
        await seedMessage(tx, { conversationId: chunked, createdAt: ago(age) })
      }
      // Same millisecond: the larger id wins.
      await seedMessage(tx, {
        conversationId: sameMs,
        createdAt: sameInstant,
        id: "9000000000000000001",
      })
      await seedMessage(tx, {
        conversationId: sameMs,
        createdAt: sameInstant,
        id: "9000000000000000009",
      })
      await seedMessage(tx, {
        conversationId: sameMs,
        createdAt: sameInstant,
        id: "9000000000000000005",
      })
      // Only history older than every anchor: found by the full-history lookup.
      await seedMessage(tx, {
        conversationId: fullHistory,
        createdAt: new Date("2020-02-02T00:00:00.000Z"),
      })
      // The same conversation id in another workspace is never returned.
      await seedMessage(tx, {
        conversationId: foreign,
        createdAt: ago(DAY_MS),
        workspaceId: otherWorkspaceId,
      })
      const withFilesLast = await seedMessage(tx, {
        conversationId: withFiles,
        createdAt: ago(DAY_MS),
      })
      await seedAttachments(tx, withFilesLast, 2)
      // Older than its own window: not found.
      await seedMessage(tx, {
        conversationId: tooOld,
        createdAt: ago(5 * WEEK_MS),
      })

      const lookups = [
        { conversationId: chunked, sinceTime: ago(10 * WEEK_MS) },
        { conversationId: sameMs, sinceTime: ago(3 * DAY_MS) },
        { conversationId: empty, sinceTime: ago(3 * DAY_MS) },
        { conversationId: fullHistory, sinceTime: new Date(0) },
        { conversationId: foreign, sinceTime: ago(3 * DAY_MS) },
        { conversationId: withFiles, sinceTime: ago(3 * DAY_MS) },
        { conversationId: tooOld, sinceTime: ago(2 * WEEK_MS) },
      ]

      const batch = await repositoryOn(tx).findLastByConversations(lookups, {
        workspaceId,
      })
      const singles = await singleCalls(tx, lookups)

      expect(batch).toEqual(singles)
      expect(batch.get(sameMs)?.id).toBe("9000000000000000009")
      expect(batch.get(withFiles)?.attachmentCount).toBe(2)
      expect(batch.get(chunked)?.createdAt).toEqual(ago(DAY_MS))
      expect(batch.get(fullHistory)).not.toBeNull()
      for (const id of [empty, foreign, tooOld]) {
        expect(batch.get(id)).toBeNull()
      }
    })
  })

  test("a lookup listed twice keeps the widest window", async () => {
    await withRolledBackTransaction(async (tx) => {
      const conversationId = createId()
      const message = await seedMessage(tx, {
        conversationId,
        createdAt: ago(3 * WEEK_MS),
      })

      const batch = await repositoryOn(tx).findLastByConversations(
        [
          { conversationId, sinceTime: ago(DAY_MS) },
          { conversationId, sinceTime: ago(4 * WEEK_MS) },
        ],
        { workspaceId },
      )

      expect(batch.get(conversationId)?.id).toBe(message.id)
    })
  })

  test("EXPLAIN reads no chunk older than the oldest window of the batch", async () => {
    await withRolledBackTransaction(async (tx) => {
      const conversationId = createId()
      const old = await seedMessage(tx, {
        conversationId,
        createdAt: ago(40 * WEEK_MS),
      })
      const recent = await seedMessage(tx, {
        conversationId,
        createdAt: ago(DAY_MS),
      })
      const chunkOf = async (at: Date) => {
        const chunks = await tx.execute<{ chunk_name: string }>(sql`
          SELECT chunk_name FROM timescaledb_information.chunks
          WHERE hypertable_name = 'Message'
            AND range_start <= ${at.toISOString()}::timestamptz
            AND range_end > ${at.toISOString()}::timestamptz
        `)
        return chunks.rows[0]?.chunk_name ?? ""
      }
      const sinceTime = ago(2 * DAY_MS)

      const plan = await tx.execute<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
        sql`EXPLAIN (FORMAT JSON) ${lastMessagesByConversationsSql({
          lookups: [{ conversationId, sinceTime }],
          lowerBound: sinceTime,
          workspaceId,
        })}`,
      )
      const relations = planRelations(
        plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {},
      )

      expect(relations).toContain(await chunkOf(recent.createdAt))
      expect(relations).not.toContain(await chunkOf(old.createdAt))
    })
  })

  test("EXPLAIN ANALYZE: a recent lookup reads only its newest chunk next to a years-old anchor, and what the old anchor costs to plan", async () => {
    await withRolledBackTransaction(async (tx) => {
      const recentConversation = createId()
      const oldConversation = createId()
      const decoyConversation = createId()
      const YEAR_MS = 365 * DAY_MS
      const recent = await seedMessage(tx, {
        conversationId: recentConversation,
        createdAt: ago(DAY_MS),
      })
      const staleOfRecent = await seedMessage(tx, {
        conversationId: recentConversation,
        createdAt: ago(40 * WEEK_MS),
      })
      await seedMessage(tx, {
        conversationId: oldConversation,
        createdAt: ago(3 * YEAR_MS),
      })
      // One chunk per week for ~3 years, so planning sees a realistic chunk count.
      for (let week = 2; week < 160; week += 8) {
        await tx.insert(schema.messageModel).values(
          Array.from({ length: 8 }, (_, offset) => ({
            id: createId(),
            workspaceId,
            conversationId: decoyConversation,
            contactInboxId,
            createdAt: ago((week + offset) * WEEK_MS),
            messageType: "incoming" as const,
            senderType: "contact" as const,
            contentType: "text" as const,
            type: "message" as const,
            text: "decoy",
            sourceId: createId(),
          })),
        )
      }
      const chunkCount = await tx.execute<{ count: string }>(
        sql`SELECT count(*)::text AS count FROM timescaledb_information.chunks WHERE hypertable_name = 'Message'`,
      )

      type AnalyzedNode = PlanNode & { "Actual Loops"?: number }
      type Explained = {
        "QUERY PLAN": {
          Plan: AnalyzedNode
          "Planning Time": number
          "Execution Time": number
        }[]
      }
      const analyze = async (
        lookups: { conversationId: string; sinceTime: Date }[],
        lowerBound: Date,
      ) => {
        const result = await tx.execute<Explained>(
          sql`EXPLAIN (ANALYZE, FORMAT JSON) ${lastMessagesByConversationsSql({
            lookups,
            lowerBound,
            workspaceId,
          })}`,
        )
        const top = result.rows[0]?.["QUERY PLAN"][0]
        const executed = (node: AnalyzedNode): string[] => [
          ...(node["Relation Name"] && (node["Actual Loops"] ?? 0) > 0
            ? [node["Relation Name"]]
            : []),
          ...(node.Plans ?? []).flatMap((child) => executed(child)),
        ]
        return {
          planningMs: top?.["Planning Time"] ?? Number.NaN,
          executionMs: top?.["Execution Time"] ?? Number.NaN,
          executed: executed(top?.Plan ?? {}),
        }
      }
      const chunkOf = async (at: Date) => {
        const chunks = await tx.execute<{ chunk_name: string }>(sql`
          SELECT chunk_name FROM timescaledb_information.chunks
          WHERE hypertable_name = 'Message'
            AND range_start <= ${at.toISOString()}::timestamptz
            AND range_end > ${at.toISOString()}::timestamptz
        `)
        return chunks.rows[0]?.chunk_name ?? ""
      }

      const recentLookup = {
        conversationId: recentConversation,
        sinceTime: ago(2 * DAY_MS),
      }
      const oldLookup = {
        conversationId: oldConversation,
        sinceTime: ago(4 * YEAR_MS),
      }
      // Warm the catalog caches so the timings compare like with like.
      await analyze([recentLookup], recentLookup.sinceTime)
      const recentOnly = await analyze([recentLookup], recentLookup.sinceTime)
      // The batch's lower bound is its oldest anchor: no constant exclusion left.
      const recentUnderOldBound = await analyze(
        [recentLookup],
        oldLookup.sinceTime,
      )
      const mixed = await analyze(
        [recentLookup, oldLookup],
        oldLookup.sinceTime,
      )

      process.stdout.write(
        `${JSON.stringify({
          message: "last-by-conversations EXPLAIN ANALYZE",
          chunks: Number(chunkCount.rows[0]?.count),
          recentOnly,
          recentUnderOldBound: {
            ...recentUnderOldBound,
            executed: recentUnderOldBound.executed.length,
          },
          mixed: { ...mixed, executed: mixed.executed.length },
        })}\n`,
      )

      // Runtime exclusion: even under the oldest bound, the recent lookup reads
      // its newest chunk and never the chunk holding its stale message.
      expect(recentUnderOldBound.executed).toContain(
        await chunkOf(recent.createdAt),
      )
      expect(recentUnderOldBound.executed).not.toContain(
        await chunkOf(staleOfRecent.createdAt),
      )
    })
  }, 120_000)
})
