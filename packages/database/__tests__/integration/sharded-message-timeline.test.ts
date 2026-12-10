// @vitest-environment node

/**
 * The conversation timeline reader (`listByConversation`, `listComments`,
 * `countComments`) against REAL TimescaleDB message databases. The suite creates
 * two scratch databases next to `DATABASE_URL` from the shard migrations (the
 * schema a real message shard gets: Message hypertable, floor table + trigger,
 * `_shard_meta`), registers them as two readable shards with overlapping time
 * ranges, and drops them afterwards. It never touches the configured database.
 * Skipped unless `DATABASE_URL` points at a reachable server whose user may
 * create databases and the TimescaleDB extension.
 */

import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { Pool } from "pg"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import type { PaginationCursor } from "../../src/repositories/message/message-repository"
import {
  createMessageShardClient,
  type MessageShardDatabaseClient,
} from "../../src/sharding/message/client"
import { ShardedMessageRepository } from "../../src/sharding/message/repository/sharded-message-repository"
import { CONVERSATION_FLOOR_MARKER_KEY } from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import {
  buildConversationWindowQuery,
  planWindows,
} from "../../src/sharding/message/repository/timeline-reader/window-queries"

import { realDatabaseUrl } from "./database-url"
import {
  removeCompressionPolicies,
  writeFloorMarker,
} from "./scratch-message-database"

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, factory: () => unknown) => factory(),
}))

const databaseUrl = realDatabaseUrl()
const DAY_MS = 24 * 60 * 60 * 1000
// What a real message shard runs: its migrations, in order.
const SHARD_MIGRATIONS_DIR = join(
  import.meta.dirname,
  "../../src/sharding/migrations",
)
const SHARD_MIGRATIONS = readdirSync(SHARD_MIGRATIONS_DIR)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => readFileSync(join(SHARD_MIGRATIONS_DIR, file), "utf8"))

interface ScratchShard {
  client: MessageShardDatabaseClient
  id: string
  pool: Pool
}

const databaseNameSuffix = createId().slice(-8)
const names = {
  a: `timeline_a_${databaseNameSuffix}`,
  b: `timeline_b_${databaseNameSuffix}`,
}

const urlFor = (database: string): string => {
  const url = new URL(databaseUrl ?? "")
  url.pathname = `/${database}`
  return url.toString()
}

const workspaceId = createId()
const contactInboxId = createId()
let nextId = 20_000
const newId = (): string => String(nextId++)

// One instant per run, so rows seeded at "0.5 days ago" share a millisecond.
const NOW = new Date()

/** Exact UTC microsecond text of a time `daysAgo` before `base`, plus `micros` microseconds. */
const at = (daysAgo: number, micros = 0, base: Date = NOW): string => {
  const date = new Date(base.getTime() - daysAgo * DAY_MS)
  const millis = date.toISOString().slice(0, -1)
  return `${millis}${String(micros).padStart(3, "0")}Z`
}

interface SeedRow {
  at: string
  conversationId: string
  id?: string
  kind?: "comment" | "message"
}

describe.skipIf(!databaseUrl)(
  "conversation timeline across message databases",
  () => {
    let admin: Pool
    const shards: Record<"a" | "b", ScratchShard> = {} as never
    const readCalls: string[] = []

    const manager = {
      // Both scratch databases are registered, so the write shard is always listed.
      getWriteShardInfo: () => Promise.resolve(null),
      discoverReadableShards: () =>
        Promise.resolve({
          readable: [shards.a, shards.b].map((shard) => ({
            client: shard.client,
            shard: { id: shard.id },
          })),
          unavailable: [],
        }),
      withShardClientForRead: (
        shard: { id: string },
        run: (client: MessageShardDatabaseClient) => Promise<unknown>,
      ) => {
        readCalls.push(shard.id)
        const target = shard.id === shards.a.id ? shards.a : shards.b
        return run(target.client)
      },
    }
    const repository = new ShardedMessageRepository(manager as never)

    beforeAll(async () => {
      admin = new Pool({ connectionString: databaseUrl ?? "" })
      for (const key of ["a", "b"] as const) {
        await admin.query(`CREATE DATABASE "${names[key]}"`)
        const pool = new Pool({ connectionString: urlFor(names[key]) })
        for (const migration of SHARD_MIGRATIONS) {
          await pool.query(migration)
        }
        await removeCompressionPolicies(pool)
        shards[key] = { client: createMessageShardClient(pool), id: key, pool }
      }
    }, 120_000)

    afterAll(async () => {
      for (const key of ["a", "b"] as const) {
        await shards[key]?.pool.end()
        await admin.query(
          `DROP DATABASE IF EXISTS "${names[key]}" WITH (FORCE)`,
        )
      }
      await admin.end()
    }, 60_000)

    beforeEach(async () => {
      readCalls.length = 0
      for (const key of ["a", "b"] as const) {
        await shards[key].client.execute(sql`DELETE FROM "Message"`)
        await shards[key].client.execute(
          sql`DELETE FROM "ConversationMessageFloor"`,
        )
        await markVerified(key, true)
      }
    })

    const markVerified = async (key: "a" | "b", verified: boolean) => {
      await (verified
        ? writeFloorMarker(shards[key].client)
        : shards[key].client.execute(
            sql`DELETE FROM "_shard_meta" WHERE "key" = ${CONVERSATION_FLOOR_MARKER_KEY}`,
          ))
    }

    /** Rows are inserted oldest first, as the trigger's lock order expects. */
    const seed = async (key: "a" | "b", rows: SeedRow[]) => {
      const ordered = [...rows].sort((x, y) => (x.at < y.at ? -1 : 1))
      for (const row of ordered) {
        await shards[key].client.execute(sql`
        INSERT INTO "Message"
          ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
           "messageType", "contentType", "senderType", "type")
        VALUES (${row.id ?? newId()}::bigint, ${row.at}::timestamptz,
                ${row.conversationId}::bigint, ${contactInboxId}::bigint,
                ${workspaceId}::bigint, 'incoming', 'text', 'contact',
                ${row.kind ?? "message"}::"messageKind")
      `)
      }
    }

    /** Every row of the conversation on both databases, deduped, newest first: the oracle. */
    const bruteForce = async (
      conversationId: string,
      options: { before?: string; kind?: "comment" | "message" } = {},
    ): Promise<string[]> => {
      const seen = new Map<string, { at: string; id: string }>()
      for (const key of ["a", "b"] as const) {
        const result = await shards[key].client.execute<{
          at: string
          id: string
        }>(sql`
        SELECT id::text AS id,
               to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
        FROM "Message"
        WHERE "workspaceId" = ${workspaceId}::bigint
          AND "conversationId" = ${conversationId}::bigint
          AND "type" = ${options.kind ?? "message"}::"messageKind"
      `)
        for (const row of result.rows) {
          seen.set(`${row.at}|${row.id}`, row)
        }
      }
      return [...seen.values()]
        .filter((row) => !options.before || row.at < options.before)
        .sort(
          (x, y) =>
            y.at.localeCompare(x.at) || Number(BigInt(y.id) - BigInt(x.id)),
        )
        .map((row) => row.id)
    }

    const listAll = async (
      conversationId: string,
      limit: number,
      firstCursor?: PaginationCursor,
    ): Promise<string[]> => {
      const ids: string[] = []
      let cursor = firstCursor
      for (let page = 0; page < 100; page++) {
        const result = await repository.listByConversation({
          conversationId,
          pagination: { cursor, limit },
          workspaceId,
        })
        ids.push(...result.data.map((message) => message.id))
        if (!result.nextCursor) {
          return ids
        }
        cursor = result.nextCursor
      }
      throw new Error("pagination did not end")
    }

    /** A conversation whose history overlaps on both databases, with back-dated rows on the newer one. */
    const seedOverlapping = async (conversationId: string) => {
      await seed("a", [
        { at: at(400), conversationId },
        { at: at(300, 5), conversationId },
        { at: at(150), conversationId },
        { at: at(150), conversationId },
        { at: at(20, 100), conversationId },
        { at: at(3), conversationId },
      ])
      await seed("b", [
        { at: "1970-01-01T00:00:05.000000Z", conversationId },
        { at: at(380), conversationId },
        { at: at(150), conversationId },
        { at: at(40), conversationId },
        { at: at(20, 200), conversationId },
        { at: at(8), conversationId },
        { at: at(1), conversationId },
        { at: at(0, 0), conversationId },
      ])
    }

    describe.each([
      ["floors trusted", true],
      ["no trust marker (unbounded)", false],
    ])("paging two overlapping databases, %s", (_name, verified) => {
      test.each([
        1, 2, 3, 5, 50,
      ])("pages of %i return every row exactly once, equal to the brute-force merge", async (limit) => {
        await markVerified("a", verified)
        await markVerified("b", verified)
        const conversationId = newId()
        await seedOverlapping(conversationId)

        expect(await listAll(conversationId, limit)).toEqual(
          await bruteForce(conversationId),
        )
      })
    })

    test.each([
      ["floors trusted", true],
      ["no trust marker (unbounded)", false],
    ])("findTriggerMessage without sinceTime finds a message older than the rest of its conversation on any database, %s", async (_name, verified) => {
      await markVerified("a", verified)
      await markVerified("b", verified)
      const conversationId = newId()
      const imported = newId()
      const other = newId()
      await seed("a", [{ at: at(2), conversationId }])
      // A history import: the message predates everything else in the conversation.
      await seed("b", [
        { at: at(900), conversationId, id: imported },
        { at: at(900), conversationId: newId(), id: other },
      ])

      const found = await repository.findTriggerMessage({
        id: imported,
        conversationId,
        workspaceId,
      })

      expect(found?.id).toBe(imported)
      await expect(
        repository.findTriggerMessage({
          id: other,
          conversationId,
          workspaceId,
        }),
      ).resolves.toBeNull()
    })

    test("rows that share a millisecond but not a microsecond come back once each, across databases and pages", async () => {
      const conversationId = newId()
      await seed("a", [
        { at: at(0.5, 900), conversationId, id: "9999" },
        { at: at(0.5, 100), conversationId, id: "10000" },
        { at: at(0.5, 500), conversationId, id: "9998" },
      ])
      await seed("b", [
        { at: at(0.5, 500), conversationId, id: "10001" },
        { at: at(0.5, 500), conversationId, id: "10" },
        { at: at(0.5, 999), conversationId, id: "7" },
      ])

      const ids = await listAll(conversationId, 2)

      // µs 999, 900, then the 500 tie by numeric id (10001 > 9998 > 10), then 100.
      expect(ids).toEqual(["7", "9999", "10001", "9998", "10", "10000"])
      expect(ids).toEqual(await bruteForce(conversationId))
    })

    test("a listed message does not carry the cursor text", async () => {
      const conversationId = newId()
      await seed("a", [
        { at: at(0.5, 100), conversationId },
        { at: at(0.5, 900), conversationId },
      ])

      const result = await repository.listByConversation({
        conversationId,
        pagination: { limit: 1 },
        workspaceId,
      })

      expect(result.nextCursor?.createdAtText).toBe(at(0.5, 900))
      expect(result.data[0]).not.toHaveProperty("createdAtText")
    })

    test("the first page has no upper bound: a message in the last millisecond of an hour is on it", async () => {
      const conversationId = newId()
      await seed("a", [
        { at: "2026-12-09T10:59:59.999500Z", conversationId, id: "810" },
        { at: "2026-12-09T10:10:00.000000Z", conversationId, id: "811" },
      ])
      await seed("b", [
        { at: "2026-12-09T11:30:00.000000Z", conversationId, id: "812" },
      ])

      const result = await repository.listByConversation({
        conversationId,
        pagination: { limit: 10 },
        workspaceId,
      })

      expect(result.data.map((message) => message.id)).toEqual([
        "812",
        "810",
        "811",
      ])
    })

    test("a contact inbox listing reads every database unbounded and merges them", async () => {
      const first = newId()
      const second = newId()
      await seed("a", [{ at: at(5), conversationId: first }])
      await seed("b", [{ at: at(2), conversationId: second }])
      const ids: string[] = []
      let cursor: PaginationCursor | undefined
      for (let page = 0; page < 10; page++) {
        const result = await repository.listByContactInbox({
          contactInboxId,
          pagination: { cursor, limit: 1 },
          workspaceId,
        })
        ids.push(...result.data.map((message) => message.id))
        cursor = result.nextCursor ?? undefined
        if (!cursor) {
          break
        }
      }

      expect(ids).toHaveLength(2)
      expect(readCalls).toContain("a")
      expect(readCalls).toContain("b")
    })

    test("comments page across databases equals the brute-force merge", async () => {
      const conversationId = newId()
      await seed("a", [
        { at: at(50), conversationId, kind: "comment" },
        { at: at(5), conversationId, kind: "comment" },
      ])
      await seed("b", [
        { at: at(20), conversationId, kind: "comment" },
        { at: at(500), conversationId, kind: "comment" },
      ])
      const ids: string[] = []
      let cursor: PaginationCursor | undefined
      for (let page = 0; page < 10; page++) {
        const result = await repository.listComments({
          filter: {
            contactInboxIds: [contactInboxId],
            conversationIds: [conversationId],
          },
          pagination: { cursor, limit: 1 },
          workspaceId,
        })
        ids.push(...result.data.map((comment) => comment.id))
        cursor = result.nextCursor ?? undefined
        if (!cursor) {
          break
        }
      }

      expect(ids).toEqual(await bruteForce(conversationId, { kind: "comment" }))
    })

    test("countComments counts across databases and skips a verified database without the conversation", async () => {
      const conversationId = newId()
      await seed("a", [
        { at: at(50), conversationId, kind: "comment" },
        { at: at(5), conversationId, kind: "comment" },
      ])

      const count = await repository.countComments({
        filter: {
          contactInboxIds: [contactInboxId],
          conversationIds: [conversationId],
        },
        limit: 10,
        workspaceId,
      })

      expect(count).toEqual({ capped: false, count: 2 })
      expect(readCalls).toEqual(["a"])
    })

    test.each([
      ["a floor", new Date(Date.now() - 401 * DAY_MS)],
      ["no floor (unverified database)", null],
    ])("EXPLAIN of a first-window page with %s plans only the chunks of its window, compressed ones included", async (_name, lowerLimit) => {
      const conversationId = newId()
      const oldAt = at(400)
      const recentAt = at(3)
      await seed("a", [
        { at: oldAt, conversationId },
        { at: at(399), conversationId },
        { at: recentAt, conversationId },
      ])
      const { client } = shards.a
      await client.execute(sql`
      SELECT compress_chunk(c, if_not_compressed => true)
      FROM show_chunks('"Message"', older_than => now() - interval '30 days') c
    `)
      const chunkNameAt = async (instant: string): Promise<string> => {
        const chunks = await client.execute<{ chunk_name: string }>(sql`
        SELECT chunk_name FROM timescaledb_information.chunks
        WHERE hypertable_name = 'Message'
          AND range_start <= ${instant}::timestamptz
          AND range_end > ${instant}::timestamptz
      `)
        return chunks.rows[0]?.chunk_name ?? ""
      }
      const oldChunk = await chunkNameAt(oldAt)
      const recentChunk = await chunkNameAt(recentAt)
      expect(oldChunk).not.toBe(recentChunk)

      type PlanNode = { "Relation Name"?: string; Plans?: PlanNode[] }
      const relationsOf = (node: PlanNode): string[] => [
        ...(node["Relation Name"] ? [node["Relation Name"]] : []),
        ...(node.Plans ?? []).flatMap(relationsOf),
      ]
      const explain = async (
        window: ReturnType<typeof planWindows>[number],
      ): Promise<string[]> => {
        const query = buildConversationWindowQuery(
          client,
          {
            cursor: undefined,
            limit: 3,
            scan: {
              client,
              conversationIds: [conversationId],
              lowerLimit,
              shard: { id: "a" } as never,
            },
            window,
          },
          {
            conversationId,
            pagination: { limit: 3 },
            workspaceId,
          },
        )
        const plan = await client.execute<{
          "QUERY PLAN": { Plan: PlanNode }[]
        }>(sql`EXPLAIN (FORMAT JSON) ${query.getSQL()}`)
        return relationsOf(plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {})
      }
      const [firstWindow] = planWindows({ anchor: new Date(), lowerLimit })
      const unbounded = { lower: null, upper: null }

      const bounded = await explain(firstWindow as never)
      const everything = await explain(unbounded)

      expect(bounded).toContain(recentChunk)
      expect(bounded).not.toContain(oldChunk)
      // The control: with no window the planner has to look at the old chunk too.
      expect(everything).toContain(oldChunk)
    })
  },
)
