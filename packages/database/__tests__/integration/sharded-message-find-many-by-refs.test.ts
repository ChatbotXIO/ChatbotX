// @vitest-environment node

/**
 * `ShardedMessageRepository.findManyByRefs` against the real Message
 * hypertable, with the same single-shard stub as the has-incoming-before test.
 * Covers what mocks cannot: matching by id over microsecond rows with an
 * inexact ref `createdAt`, and that the shared query builder's SQL never reads a compressed chunk
 * outside the refs' time range. Every case runs in a transaction that is rolled
 * back. Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { describe, expect, test, vi } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  buildMessagesByRefsQuery,
  ShardedMessageRepository,
} from "../../src/sharding/message/repository/sharded-message-repository"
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
  const shard = {
    id: "local",
    shard: { id: "local" },
    shardId: "local",
    startTime: new Date(0),
    endTime: null,
  }
  return new ShardedMessageRepository({
    getShardsForTimeRange: () => Promise.resolve([shard]),
    getWriteShardInfo: () => Promise.resolve(null),
    getShardClient: () => Promise.resolve(tx),
    discoverReadableShards: () =>
      Promise.resolve({
        readable: [{ client: tx, shard: { id: "local" } }],
        unavailable: [],
      }),
    withShardClientForRead: (
      _shard: unknown,
      run: (client: DatabaseClient) => Promise<unknown>,
    ) => run(tx),
  } as never)
}

// Fixed historical instants nothing else writes to (the conversion suite uses
// 2010-03; the parity suite 1990-2001), so the chunks are created inside this
// uncommitted transaction and compressing them here is deterministic.
const OLD_AT = "2012-03-10T00:00:00.000Z"
const NEWER_AT = "2012-07-10T00:00:00.000Z"
const COMPRESSED_WINDOW = {
  newerThan: "2012-01-01T00:00:00Z",
  olderThan: "2013-01-01T00:00:00Z",
}

type PlanNode = { "Relation Name"?: string; Plans?: PlanNode[] }

describe.skipIf(!databaseUrl)("findManyByRefs against real messages", () => {
  const workspaceId = createId()
  const conversationId = createId()
  const contactInboxId = createId()
  const scope = { workspaceId, conversationId, contactInboxId }

  /** `createdAt` is a timestamp literal, so microseconds survive (a JS Date holds ms). */
  const seed = (
    tx: DatabaseClient,
    row: { id: string; createdAt: string; text?: string },
  ) =>
    tx.insert(schema.messageModel).values({
      id: row.id,
      workspaceId,
      conversationId,
      contactInboxId,
      createdAt: sql`${row.createdAt}::timestamptz`,
      messageType: "incoming",
      senderType: "contact",
      contentType: "text",
      type: "message",
      text: row.text ?? "hi",
    })

  test("a row is found by id whatever the ref's millisecond, microseconds or a few seconds of skew, and not outside the 60 s bound", async () => {
    await withRolledBackTransaction(async (tx) => {
      // Stored with microseconds, as the database's now() writes it.
      await seed(tx, { id: "700", createdAt: "2026-12-04T10:00:00.123456Z" })
      await seed(tx, { id: "701", createdAt: "2026-12-04T10:00:00.123456Z" })
      await seed(tx, { id: "702", createdAt: "2026-12-04T10:00:00.123456Z" })
      const repository = repositoryOn(tx)
      const findWith = async (id: string, createdAt: string) =>
        (
          await repository.findManyByRefs({
            ...scope,
            refs: [{ id, createdAt: new Date(createdAt) }],
          })
        ).map((message) => message.id)

      // Millisecond-truncated copy of the stored value.
      expect(await findWith("700", "2026-12-04T10:00:00.123Z")).toEqual(["700"])
      // Two seconds of clock skew, either way.
      expect(await findWith("701", "2026-12-04T10:00:02.123Z")).toEqual(["701"])
      expect(await findWith("701", "2026-12-04T09:59:58.123Z")).toEqual(["701"])
      // Past the 60 s bound the row is not looked for.
      expect(await findWith("702", "2026-12-04T10:05:00.123Z")).toEqual([])
    })
  })

  test("scope: another workspace, conversation or contact inbox is not returned", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, { id: "710", createdAt: "2026-12-04T10:00:00.500000Z" })
      const refs = [
        { id: "710", createdAt: new Date("2026-12-04T10:00:00.500Z") },
      ]
      const repository = repositoryOn(tx)

      expect(await repository.findManyByRefs({ ...scope, refs })).toHaveLength(
        1,
      )
      for (const other of [
        { workspaceId: createId() },
        { conversationId: createId() },
        { contactInboxId: createId() },
      ]) {
        expect(
          await repository.findManyByRefs({ ...scope, ...other, refs }),
        ).toEqual([])
      }
    })
  })

  const planRelations = (node: PlanNode): string[] => [
    ...(node["Relation Name"] ? [node["Relation Name"]] : []),
    ...(node.Plans ?? []).flatMap(planRelations),
  ]

  const chunkNameAt = async (tx: DatabaseClient, at: string) => {
    const chunks = await tx.execute<{ chunk_name: string }>(sql`
      SELECT chunk_name FROM timescaledb_information.chunks
      WHERE hypertable_name = 'Message'
        AND range_start <= ${at}::timestamptz AND range_end > ${at}::timestamptz
    `)
    expect(chunks.rows).toHaveLength(1)
    return chunks.rows[0]?.chunk_name ?? ""
  }

  test("EXPLAIN of the builder's SQL reads no compressed chunk outside the refs' time range", async () => {
    await withRolledBackTransaction(async (tx) => {
      await seed(tx, { id: "720", createdAt: OLD_AT })
      await seed(tx, { id: "721", createdAt: NEWER_AT })
      await tx.execute(sql`
        SELECT compress_chunk(c, if_not_compressed => true, recompress => true)
        FROM show_chunks('"Message"',
          older_than => ${COMPRESSED_WINDOW.olderThan}::timestamptz,
          newer_than => ${COMPRESSED_WINDOW.newerThan}::timestamptz) c
      `)
      const oldChunk = await chunkNameAt(tx, OLD_AT)
      const newerChunk = await chunkNameAt(tx, NEWER_AT)
      expect(oldChunk).not.toBe(newerChunk)
      const compressed = await tx.execute<{ chunk_name: string }>(sql`
        SELECT chunk_name FROM timescaledb_information.chunks
        WHERE hypertable_name = 'Message' AND is_compressed
          AND chunk_name IN (${oldChunk}, ${newerChunk})
      `)
      expect(compressed.rows.map((row) => row.chunk_name).sort()).toEqual(
        [oldChunk, newerChunk].sort(),
      )

      const query = buildMessagesByRefsQuery(tx as never, {
        ...scope,
        refs: [{ id: "721", createdAt: new Date(NEWER_AT) }],
      })
      const plan = await tx.execute<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
        sql`EXPLAIN (FORMAT JSON) ${query.getSQL()}`,
      )
      const relations = planRelations(
        plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {},
      )

      expect(relations).toContain(newerChunk)
      expect(relations).not.toContain(oldChunk)
    })
  })
})
