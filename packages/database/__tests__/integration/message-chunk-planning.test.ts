// @vitest-environment node

/**
 * Planning cost of the batched message reads on a hypertable with hundreds of
 * weekly chunks (older ones compressed), as on a production message database:
 * a statement that bounds the scan below by ONE constant plans every chunk since
 * it, so a stale conversation in a batch must not widen the recent ones. Runs on
 * a SCRATCH database built from the shard migrations. Skipped unless
 * `DATABASE_URL` points at a reachable server whose user may create databases.
 */

import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { bucketByAge } from "../../src/sharding/message/repository/age-buckets"
import { lastMessagesByConversationsSql } from "../../src/sharding/message/repository/last-messages"
import { ShardedMessageRepository } from "../../src/sharding/message/repository/sharded-message-repository"
import { planBatchConversationFloors } from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import {
  earliestContactGroups,
  earliestContactMessagesSql,
} from "../../src/sharding/message/repository/timeline-reader/window-queries"
import { realDatabaseUrl } from "./database-url"
import {
  createScratchMessageDatabase,
  insertMessage,
  type ScratchMessageDatabase,
  writeFloorMarker,
} from "./scratch-message-database"

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, factory: () => unknown) => factory(),
}))

const databaseUrl = realDatabaseUrl()

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS
const WEEKS = 400
const ago = (ms: number): Date => new Date(Date.now() - ms)

type Analyzed = {
  "QUERY PLAN": {
    Plan: { "Relation Name"?: string; Plans?: unknown[] }
    "Planning Time": number
    "Execution Time": number
  }[]
}

const relationNames = (node: {
  "Relation Name"?: string
  Plans?: unknown[]
}): string[] => [
  ...(node["Relation Name"] ? [node["Relation Name"]] : []),
  ...((node.Plans ?? []) as (typeof node)[]).flatMap(relationNames),
]

describe.skipIf(!databaseUrl)("message read planning on many chunks", () => {
  let scratch: ScratchMessageDatabase
  const workspaceId = createId()
  const recent = Array.from({ length: 40 }, () => createId())
  const weekOld = Array.from({ length: 5 }, () => createId())
  const stale = Array.from({ length: 5 }, () => createId())
  const noContact = createId()
  // A second workspace whose one stale conversation shares the old bucket.
  const otherWorkspaceId = createId()
  const otherStale = createId()

  const repository = () =>
    new ShardedMessageRepository({
      discoverReadableShards: () =>
        Promise.resolve({
          readable: [{ client: scratch.client, shard: { id: "local" } }],
          unavailable: [],
        }),
      discoverReadableShardsForWorkspaces: () =>
        Promise.resolve({
          readable: [{ client: scratch.client, shard: { id: "local" } }],
          unavailable: [],
        }),
      getShardsForTimeRange: () =>
        Promise.resolve([
          {
            id: "local",
            shardId: "local",
            shard: { id: "local" },
            startTime: new Date(0),
            endTime: null,
          },
        ]),
      getWriteShardInfo: () => Promise.resolve(null),
      getShardClient: () => Promise.resolve(scratch.client),
      withShardClientForRead: (
        _shard: unknown,
        run: (client: unknown) => Promise<unknown>,
      ) => run(scratch.client),
    } as never)

  beforeAll(async () => {
    scratch = await createScratchMessageDatabase("chunk_planning")
    // One decoy conversation with a message every week: 400 chunks.
    const decoy = createId()
    for (let week = 0; week < WEEKS; week++) {
      await insertMessage(scratch.client, {
        at: ago(week * WEEK_MS + DAY_MS).toISOString(),
        conversationId: decoy,
        workspaceId,
      })
    }
    for (const id of recent) {
      await insertMessage(scratch.client, {
        at: ago(2 * DAY_MS).toISOString(),
        conversationId: id,
        workspaceId,
      })
    }
    for (const id of weekOld) {
      await insertMessage(scratch.client, {
        at: ago(12 * DAY_MS).toISOString(),
        conversationId: id,
        workspaceId,
      })
    }
    for (const id of stale) {
      await insertMessage(scratch.client, {
        at: ago(300 * WEEK_MS).toISOString(),
        conversationId: id,
        workspaceId,
      })
      await insertMessage(scratch.client, {
        at: ago(2 * DAY_MS).toISOString(),
        conversationId: id,
        workspaceId,
      })
    }
    await insertMessage(scratch.client, {
      at: ago(300 * WEEK_MS).toISOString(),
      conversationId: otherStale,
      workspaceId: otherWorkspaceId,
    })
    await insertMessage(scratch.client, {
      at: ago(DAY_MS).toISOString(),
      conversationId: noContact,
      workspaceId,
      senderType: "system",
      messageType: "activity",
    })
    // Compress everything older than 30 days, as the shard's policy does.
    await scratch.pool.query(`
      SELECT compress_chunk(c, if_not_compressed => true)
      FROM show_chunks('"Message"', older_than => now() - interval '30 days') AS c`)
    await writeFloorMarker(scratch.client)
  }, 600_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  const explain = async (query: ReturnType<typeof sql>) => {
    const result = await scratch.client.execute<Analyzed>(
      sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
    )
    const top = result.rows[0]?.["QUERY PLAN"][0]
    return {
      planningMs: top?.["Planning Time"] ?? Number.NaN,
      executionMs: top?.["Execution Time"] ?? Number.NaN,
      relations: relationNames(top?.Plan ?? {}).length,
    }
  }

  const everyone = [...recent, ...weekOld, ...stale, noContact]

  const workspaces = [
    { conversationIds: everyone, workspaceId },
    { conversationIds: [otherStale], workspaceId: otherWorkspaceId },
  ]

  test("earliest contact messages: floor-bounded buckets return what the unbounded statement returns", async () => {
    const pairs = workspaces.flatMap(({ conversationIds, workspaceId: ws }) =>
      conversationIds.map((id) => ({ id, ws })),
    )
    const unbounded = await scratch.client.execute<{
      conversationId: string
      createdAtText: string
      workspaceId: string
    }>(
      earliestContactMessagesSql({
        conversationIds: pairs.map(({ id }) => id),
        floors: null,
        lowerLimit: null,
        workspaceIds: pairs.map(({ ws }) => ws),
      }),
    )
    const keyed = (
      rows: {
        conversationId: string
        createdAtText: string
        workspaceId: string
      }[],
    ) =>
      Object.fromEntries(
        rows.map((row) => [
          `${row.workspaceId}:${row.conversationId}`,
          row.createdAtText,
        ]),
      )

    const found = await repository().findEarliestContactMessages({
      workspaces,
      statementTimeout: "30s",
    })

    expect(keyed(found)).toEqual(keyed(unbounded.rows))
    // Every conversation but the one with no contact message is found.
    expect(found).toHaveLength(pairs.length - 1)
  }, 120_000)

  test("earliest contact messages: EXPLAIN ANALYZE unbounded vs floor buckets", async () => {
    const pairs = workspaces.flatMap(({ conversationIds, workspaceId: ws }) =>
      conversationIds.map((id) => ({ id, ws })),
    )
    const unbounded = await explain(
      earliestContactMessagesSql({
        conversationIds: pairs.map(({ id }) => id),
        floors: null,
        lowerLimit: null,
        workspaceIds: pairs.map(({ ws }) => ws),
      }),
    )
    // The floors are what the database's own trigger recorded for the seeded
    // messages, read the way a backfill step reads them.
    const plan = await planBatchConversationFloors({
      readable: [{ client: scratch.client, shard: { id: "local" } as never }],
      workspaces,
    })
    expect(plan.unavailable).toEqual([])
    const groups = earliestContactGroups(plan.scans)
    const bucketed = await Promise.all(
      groups.map(async (group) => ({
        conversations: group.conversationIds.length,
        ...(await explain(earliestContactMessagesSql(group))),
        lowerLimit: group.lowerLimit,
      })),
    )

    process.stdout.write(
      `${JSON.stringify({ message: "earliest EXPLAIN ANALYZE", unbounded, bucketed })}\n`,
    )
    const recentBucket = bucketed[0]
    expect(groups.length).toBeGreaterThan(1)
    // The stale conversations of both workspaces share the one old bucket; the
    // recent bucket's bound stays at its own floors, so the chunks below it are
    // never planned.
    expect(groups.at(-1)?.workspaceIds).toContain(otherWorkspaceId)
    expect(groups.at(-1)?.conversationIds).toContain(otherStale)
    expect(recentBucket?.lowerLimit?.getTime() ?? 0).toBeGreaterThan(
      ago(30 * DAY_MS).getTime(),
    )
    expect(recentBucket?.relations ?? Number.POSITIVE_INFINITY).toBeLessThan(
      unbounded.relations / 4,
    )
  }, 120_000)

  test("last messages: a stale anchor does not widen the planning of the recent ones", async () => {
    const lookups = [
      ...recent.map((conversationId) => ({
        conversationId,
        sinceTime: ago(3 * DAY_MS),
      })),
      ...stale.map((conversationId) => ({
        conversationId,
        sinceTime: ago(300 * WEEK_MS),
      })),
    ]
    const combined = await explain(
      lastMessagesByConversationsSql({
        lookups,
        lowerBound: ago(300 * WEEK_MS),
        workspaceId,
      }),
    )
    const buckets = bucketByAge(lookups, (lookup) => lookup.sinceTime)
    const bucketed = await Promise.all(
      buckets.map(async (bucket) => ({
        lookups: bucket.items.length,
        ...(await explain(
          lastMessagesByConversationsSql({
            lookups: bucket.items,
            lowerBound: bucket.lowerBound,
            workspaceId,
          }),
        )),
      })),
    )
    process.stdout.write(
      `${JSON.stringify({ message: "last EXPLAIN ANALYZE", combined, bucketed })}\n`,
    )

    expect(buckets).toHaveLength(2)
    expect(bucketed[0]?.relations ?? Number.POSITIVE_INFINITY).toBeLessThan(
      combined.relations / 4,
    )

    const found = await repository().findLastByConversations(lookups, {
      workspaceId,
    })
    for (const lookup of lookups) {
      expect(found.get(lookup.conversationId)).not.toBeNull()
    }
  }, 120_000)
})
