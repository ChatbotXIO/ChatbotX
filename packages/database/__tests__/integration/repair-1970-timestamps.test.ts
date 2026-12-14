// @vitest-environment node

/**
 * The 1970 thread-control repair against a REAL scratch TimescaleDB database
 * (shard migrations applied; a minimal `ContactInbox` table for the columns the
 * repair touches). The configured database is never
 * touched.
 */

import { minIdAtOrAfter } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { Pool } from "pg"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest"
import type { LockedShardClient } from "../../scripts/conversation-floor/database"
import { repairContactInboxTimestamps } from "../../scripts/repair-1970-timestamps/contact-inbox"
import {
  readAffectedContactInboxIds,
  repairThreadControlMessages,
} from "../../scripts/repair-1970-timestamps/messages"
import { repairShard } from "../../scripts/repair-1970-timestamps/shard"
import { createMessageShardClient } from "../../src/sharding/message/client"
import { realDatabaseUrl } from "./database-url"
import {
  createScratchMessageDatabase,
  floorOf,
  insertMessage,
  installFailureInjection,
  type ScratchMessageDatabase,
  setFailureInjection,
} from "./scratch-message-database"

const EXPLAINED_STATEMENT = /^\s*(SELECT 1 AS found|DELETE|INSERT)/
const FIRST_WORD = /\w+/
const databaseUrl = realDatabaseUrl()
const W = "9101"
const ISO_US = (ms: number): string =>
  new Date(ms).toISOString().replace("Z", "000Z")

/**
 * A real Unix second that is NOT a multiple of 1000: the old writer read it as
 * ms and floored to 1000 ms, so the row only keeps `k = floor(S / 1000)`.
 */
const S = 1_780_000_123
const K_MS = Math.floor(S / 1000) * 1000 // 1_780_000_000: the stored "ms"
const WINDOW_START = K_MS // seconds
const WINDOW_END = K_MS + 999
const wrongAt = ISO_US(K_MS)
const attributes = { event: "inboundReceived", type: "threadControl" }
const source = (ci: string, ms: number, prefix = "thread-control") =>
  `${prefix}:${ci}:inboundReceived:${ms}`
/** A snowflake id written at the given Unix second (+ some ms). */
const idAtSecond = (second: number, extraMs = 250): string =>
  minIdAtOrAfter(new Date(second * 1000 + extraMs))

describe.skipIf(!databaseUrl)("1970 thread-control repair", () => {
  let scratch: ScratchMessageDatabase
  const options = { batchSize: 2, dryRun: false }

  beforeAll(async () => {
    scratch = await createScratchMessageDatabase("repair_1970")
    await installFailureInjection(scratch.pool)
    await scratch.client.execute(sql`
      CREATE TABLE "ContactInbox" (
        "id" bigint PRIMARY KEY,
        "threadControlUpdatedAt" timestamp(6) with time zone,
        "lastMessageAt" timestamp(6) with time zone,
        "firstInteractionAt" timestamp(6) with time zone
      )`)
  }, 120_000)
  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)
  beforeEach(async () => {
    for (const table of [
      "Message",
      "Attachment",
      "ConversationMessageFloor",
      "ContactInbox",
    ]) {
      await scratch.client.execute(sql`DELETE FROM ${sql.identifier(table)}`)
    }
  })

  const activity = (
    conversationId: string,
    over: {
      at?: string
      id?: string
      prefix?: string
      sourceMs?: number
      type?: string
    },
  ) =>
    insertMessage(scratch.client, {
      at: over.at ?? wrongAt,
      contactInboxId: conversationId,
      contentAttributes: { ...attributes, type: over.type ?? "threadControl" },
      conversationId,
      id: over.id,
      messageType: "activity",
      senderType: "system",
      sourceId: source(conversationId, over.sourceMs ?? K_MS, over.prefix),
      workspaceId: W,
    })

  const rowsOf = async (conversationId: string) =>
    (
      await scratch.client.execute<{
        at: string
        id: string
        sourceId: string | null
      }>(sql`
        SELECT id::text AS id, "sourceId",
               to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
        FROM "Message" WHERE "conversationId" = ${conversationId}::bigint ORDER BY "createdAt", id`)
    ).rows

  test("recovers the real second from the id, clamps to the window, and rewrites sourceId to what the fixed writer produces", async () => {
    // id second inside the window: S + 2
    const inside = await activity("1", { id: idAtSecond(S + 2) })
    // id written before the window (clock skew) and long after it (processing delay)
    const early = await activity("2", { id: idAtSecond(WINDOW_START - 50) })
    const late = await activity("3", { id: idAtSecond(WINDOW_END + 400) })
    const context = await activity("4", {
      id: idAtSecond(S),
      prefix: "thread-control-context",
      type: "threadControlContext",
    })

    const dry = await repairThreadControlMessages(scratch.client, {
      ...options,
      dryRun: true,
    })
    expect(dry).toMatchObject({ clampedToWindow: 2, copied: 4, matched: 4 })
    expect((await rowsOf("1"))[0]?.at).toBe(wrongAt)

    const result = await repairThreadControlMessages(scratch.client, options)
    expect(result).toMatchObject({ clampedToWindow: 2, copied: 4 })

    const ms = (second: number) => second * 1000
    expect((await rowsOf("1"))[0]).toMatchObject({
      at: ISO_US(ms(S + 2)),
      id: inside,
      sourceId: source("1", ms(S + 2)),
    })
    expect((await rowsOf("2"))[0]).toMatchObject({
      at: ISO_US(ms(WINDOW_START)),
      id: early,
      sourceId: source("2", ms(WINDOW_START)),
    })
    expect((await rowsOf("3"))[0]).toMatchObject({
      at: ISO_US(ms(WINDOW_END)),
      id: late,
      sourceId: source("3", ms(WINDOW_END)),
    })
    expect((await rowsOf("4"))[0]).toMatchObject({
      id: context,
      sourceId: source("4", ms(S), "thread-control-context"),
    })
  })

  test("a row with another row of the same event type in the window is left alone; rows with no match are copied", async () => {
    // a row of the same event type in the window: ambiguous, reported and left alone
    await activity("1", { id: idAtSecond(S + 2) })
    await activity("1", {
      at: ISO_US(S * 1000),
      id: idAtSecond(S + 10),
      sourceMs: S * 1000,
    })
    // outside the window: a different event time is no match
    await activity("5", { id: idAtSecond(S + 1) })
    await activity("5", {
      at: ISO_US((S + 5000) * 1000),
      id: idAtSecond(S + 5000),
      sourceMs: (S + 5000) * 1000,
    })
    await activity("6", { id: idAtSecond(S, 251), sourceMs: K_MS + 1000 }) // wrong shape
    const incoming = await insertMessage(scratch.client, {
      at: wrongAt,
      conversationId: "7",
      workspaceId: W,
    })
    const result = await repairThreadControlMessages(scratch.client, options)
    expect(result).toMatchObject({
      skippedMatch: 1,
      skippedUnexpectedShape: 1,
    })
    expect(await rowsOf("1")).toHaveLength(2)
    expect((await rowsOf("1"))[0]?.at).toBe(wrongAt)
    expect(await rowsOf("5")).toHaveLength(2) // the 1970 row was copied, the later event stays
    expect((await rowsOf("6"))[0]?.at).toBe(wrongAt)
    expect((await rowsOf("7")).map((row) => row.id)).toEqual([incoming])
  })

  describe("failure injection (deterministic deadlocks)", () => {
    const seedFive = async () => {
      for (const [index, conversation] of ["1", "2", "3", "4", "5"].entries()) {
        await activity(conversation, { id: idAtSecond(S + 2 + index) })
      }
    }
    test("a batch that deadlocks once is rolled back whole and retried: every row is moved exactly once", async () => {
      await seedFive()
      await setFailureInjection(scratch.client, { failures: 1, skip: 0 })
      const result = await repairThreadControlMessages(scratch.client, options)
      expect(result).toMatchObject({ copied: 5 })
      for (const conversation of ["1", "2", "3", "4", "5"]) {
        expect(await rowsOf(conversation)).toHaveLength(1)
        expect((await rowsOf(conversation))[0]?.at).not.toBe(wrongAt)
      }
    })

    test("with the retries exhausted it stops cleanly, nothing is half applied, and a re-run completes", async () => {
      await seedFive()
      await setFailureInjection(scratch.client, { failures: 100, skip: 2 })
      await expect(
        repairThreadControlMessages(scratch.client, options),
      ).rejects.toThrow()
      // batch 1 (2 rows) committed; the failed batch left its rows untouched
      for (const conversation of ["3", "4", "5"]) {
        const rows = await rowsOf(conversation)
        expect(rows).toHaveLength(1)
        expect(rows[0]?.at).toBe(wrongAt)
      }
      await setFailureInjection(scratch.client, { failures: 0, skip: 0 })
      const result = await repairThreadControlMessages(scratch.client, options)
      expect(result).toMatchObject({ copied: 3, matched: 3 })
    })
  })

  test("the ContactInbox repair runs before the message repair of a shard, so a message repair that fails after a committed batch strands nothing", async () => {
    for (const [index, conversation] of ["1", "2", "3", "4", "5"].entries()) {
      await activity(conversation, { id: idAtSecond(S + 2 + index) })
    }
    await scratch.client.execute(sql`
      INSERT INTO "ContactInbox" ("id","threadControlUpdatedAt","firstInteractionAt") VALUES
        (1, ${wrongAt}::timestamptz, ${wrongAt}::timestamptz),
        (5, ${wrongAt}::timestamptz, ${wrongAt}::timestamptz)`)
    const threadOf = async (id: string) =>
      (
        await scratch.client.execute<{ thread: string }>(sql`
          SELECT to_char("threadControlUpdatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS thread
          FROM "ContactInbox" WHERE id = ${id}::bigint`)
      ).rows[0]?.thread
    const runShard = async () => {
      // The order of the script: read, repair ContactInbox, then messages.
      await repairContactInboxTimestamps(
        scratch.client,
        await readAffectedContactInboxIds(scratch.client),
        { dryRun: false },
      )
      await repairThreadControlMessages(scratch.client, options)
    }

    await setFailureInjection(scratch.client, { failures: 100, skip: 2 })
    await expect(runShard()).rejects.toThrow()
    expect(await threadOf("5")).toBe(ISO_US(K_MS * 1000))

    await setFailureInjection(scratch.client, { failures: 0, skip: 0 })
    await runShard()
    expect(await threadOf("1")).toBe(ISO_US(K_MS * 1000))
    expect(await readAffectedContactInboxIds(scratch.client)).toEqual([])
  })

  describe("compression jobs", () => {
    const jobScheduled = async (): Promise<boolean[]> =>
      (
        await scratch.client.execute<{ scheduled: boolean }>(sql`
          SELECT scheduled FROM timescaledb_information.jobs
          WHERE hypertable_name = 'Message' AND proc_name = 'policy_compression'`)
      ).rows.map((row) => row.scheduled)

    beforeEach(async () => {
      await scratch.pool.query(
        `SELECT add_compression_policy('"Message"', INTERVAL '30 days', initial_start => now() + INTERVAL '1 day')`,
      )
      await activity("1", { id: idAtSecond(S + 2) })
    })
    afterEach(async () => {
      await scratch.pool.query(
        `SELECT remove_compression_policy('"Message"', if_exists => true)`,
      )
    })

    /** Runs the shard repair and records the job state at every main-database statement (the ContactInbox repair runs inside the pause). */
    const run = async (dryRun: boolean): Promise<boolean[][]> => {
      const during: boolean[][] = []
      await repairShard(
        scratch.client,
        {
          execute: async (query) => {
            during.push(await jobScheduled())
            return await scratch.client.execute(query)
          },
        },
        { batchSize: 2, dryRun, label: "[test]" },
      )
      return during
    }

    test("--apply pauses the jobs while it works and resumes them after", async () => {
      const during = await run(false)
      expect(during.length).toBeGreaterThan(0)
      expect(during.every((state) => state[0] === false)).toBe(true)
      expect(await jobScheduled()).toEqual([true])
      expect((await rowsOf("1"))[0]?.at).not.toBe(wrongAt)
    })

    test.each([
      ["a healthy run", false],
      ["a cancelled run", true],
    ])(
      "%s on a pool of one connection works through the locked connection only",
      async (_name, cancelled) => {
        const single = new Pool({ ...scratch.pool.options, max: 1 })
        try {
          const abort = new AbortController()
          if (cancelled) {
            abort.abort()
          }
          const run = repairShard(
            createMessageShardClient(single),
            {
              execute: () => Promise.reject(new Error("main pool used")),
            },
            {
              abortSignal: abort.signal,
              batchSize: 2,
              dryRun: false,
              label: "[test]",
              sharesMainDatabase: true,
            },
          )
          if (cancelled) {
            await expect(run).rejects.toThrow()
          } else {
            await run
            expect((await rowsOf("1"))[0]?.at).not.toBe(wrongAt)
          }
          expect(await jobScheduled()).toEqual([true])
        } finally {
          await single.end()
        }
      },
      20_000,
    )

    test("a dry run leaves the jobs alone", async () => {
      const during = await run(true)
      expect(during.every((state) => state[0] === true)).toBe(true)
      expect(await jobScheduled()).toEqual([true])
      expect((await rowsOf("1"))[0]?.at).toBe(wrongAt)
    })
  })

  test("the floor stays at the 1970 time: too low, so it never hides a row", async () => {
    await activity("1", { id: idAtSecond(S + 2) })
    await repairThreadControlMessages(scratch.client, options)
    expect(await floorOf(scratch.client, W, "1")).toBe(wrongAt)
  })

  test("a dry run writes nothing, and a second run finds nothing to move", async () => {
    await activity("1", { id: idAtSecond(S + 2) })
    await repairThreadControlMessages(scratch.client, {
      ...options,
      dryRun: true,
    })
    expect((await rowsOf("1"))[0]?.at).toBe(wrongAt)
    await repairThreadControlMessages(scratch.client, options)
    const again = await repairThreadControlMessages(scratch.client, options)
    expect(again).toMatchObject({ copied: 0, matched: 0 })
  })

  test("reads the contact inboxes of the 1970 rows before the repair moves them", async () => {
    await activity("1", {})
    await activity("2", { type: "threadControlContext" })

    expect((await readAffectedContactInboxIds(scratch.client)).sort()).toEqual([
      "1",
      "2",
    ])
    await repairThreadControlMessages(scratch.client, options)
    expect(await readAffectedContactInboxIds(scratch.client)).toEqual([])
  })

  test("a compressed 1970 chunk is repaired too", async () => {
    await activity("1", { id: idAtSecond(S + 2) })
    await scratch.client.execute(
      sql`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Message"', older_than => '1971-01-01'::timestamptz) c`,
    )
    const result = await repairThreadControlMessages(scratch.client, options)
    expect(result).toMatchObject({ copied: 1 })
    expect((await rowsOf("1"))[0]?.at).toBe(ISO_US((S + 2) * 1000))
  })

  test("ContactInbox: one guarded UPDATE per column multiplies the epoch by 1000, only inside the sane band", async () => {
    await scratch.client.execute(sql`
      INSERT INTO "ContactInbox" ("id","threadControlUpdatedAt","firstInteractionAt","lastMessageAt") VALUES
        (1, ${wrongAt}::timestamptz, ${wrongAt}::timestamptz, ${wrongAt}::timestamptz),
        (2, ${wrongAt}::timestamptz, NULL, NULL),
        (3, ${ISO_US(5000)}::timestamptz, ${ISO_US(5000)}::timestamptz, NULL),
        (4, NULL, NULL, NULL),
        (5, ${ISO_US(S * 1000)}::timestamptz, NULL, NULL),
        (6, '1960-01-01T00:00:00Z'::timestamptz, NULL, NULL),
        (7, ${wrongAt}::timestamptz, ${wrongAt}::timestamptz, NULL)`)
    // Row 7 would match the guard but has no 1970 message: it is never looked at.
    const ids = ["1", "2", "3", "4", "5", "6"]
    const dry = await repairContactInboxTimestamps(scratch.client, ids, {
      dryRun: true,
    })
    expect(dry).toEqual({ firstInteractionAt: 1, threadControlUpdatedAt: 2 })
    const applied = await repairContactInboxTimestamps(scratch.client, ids, {
      dryRun: false,
    })
    expect(applied).toEqual(dry)
    const rows = await scratch.client.execute<{
      first: string | null
      id: string
      last: string | null
      thread: string | null
    }>(sql`
      SELECT id::text,
        to_char("threadControlUpdatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS thread,
        to_char("firstInteractionAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS first,
        to_char("lastMessageAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last
      FROM "ContactInbox" ORDER BY id`)
    const repaired = ISO_US(K_MS * 1000)
    expect(rows.rows.map((row) => [row.id, row.thread, row.first])).toEqual([
      ["1", repaired, repaired],
      ["2", repaired, null],
      ["3", ISO_US(5000), ISO_US(5000)], // x1000 is still 1970: out of band, untouched
      ["4", null, null],
      ["5", ISO_US(S * 1000), null], // already a good value
      ["6", "1960-01-01T00:00:00.000000Z", null], // before 1970: out of band, untouched
      ["7", wrongAt, wrongAt], // not in the id list: untouched
    ])
    expect(rows.rows[0]?.last).toBe(wrongAt) // lastMessageAt is left alone
    expect(
      await repairContactInboxTimestamps(scratch.client, ids, {
        dryRun: false,
      }),
    ).toEqual({ firstInteractionAt: 0, threadControlUpdatedAt: 0 })
    expect(
      await repairContactInboxTimestamps(scratch.client, [], {
        dryRun: false,
      }),
    ).toEqual({ firstInteractionAt: 0, threadControlUpdatedAt: 0 })
  })
  describe("compressed chunks with twin rows (production shape)", () => {
    const dialect = new PgDialect()
    const CHUNK_NAME = /\b_hyper_\d+_\d+_chunk\b/g
    const TWIN_ID = "777000111"
    afterEach(async () => {
      // Decompressing the twin batches fails on the PK, so a DELETE cannot clean up: drop the chunks.
      await scratch.pool.query(
        `SELECT drop_chunks('"Message"', older_than => now() + INTERVAL '1 year')`,
      )
    })
    const compressAll = () =>
      scratch.client.execute(
        sql`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Message"') c`,
      )
    const seedCandidates = (count: number, conversations: number) =>
      scratch.client.execute(sql`
        INSERT INTO "Message"
          ("id","createdAt","conversationId","contactInboxId","workspaceId","messageType",
           "contentType","senderType","type","sourceId","contentAttributes")
        SELECT ${idAtSecond(S + 2)}::bigint + g, ${wrongAt}::timestamptz,
               10000 + g % ${conversations}, 10000 + g % ${conversations}, ${W}::bigint,
               'activity', 'text', 'system', 'message',
               'thread-control:' || (10000 + g % ${conversations}) || ':inboundReceived:' || ${K_MS}::text,
               '{"event":"inboundReceived","type":"threadControl"}'::jsonb
        FROM generate_series(0, ${count - 1}) g
        WHERE g < ${conversations}`)

    const seedCandidatesMany = () =>
      scratch.client.execute(sql`
        INSERT INTO "Message"
          ("id","createdAt","conversationId","contactInboxId","workspaceId","messageType",
           "contentType","senderType","type","sourceId","contentAttributes")
        SELECT ${idAtSecond(S + 2)}::bigint + g, ${wrongAt}::timestamptz,
               10000 + g % 1500, 10000 + g % 1500, ${W}::bigint,
               'activity', 'text', 'system', 'message',
               CASE WHEN g < 1500 THEN 'thread-control:' ELSE 'thread-control-context:' END
                 || (10000 + g % 1500) || ':inboundReceived:' || ${K_MS}::text,
               ('{"event":"inboundReceived","type":"' || CASE WHEN g < 1500 THEN 'threadControl' ELSE 'threadControlContext' END || '"}')::jsonb
        FROM generate_series(0, 2999) g`)
    const seedFiller = (rows: number) =>
      scratch.client.execute(sql`
        INSERT INTO "Message"
          ("id","createdAt","conversationId","contactInboxId","workspaceId","messageType",
           "contentType","senderType","type","sourceId")
        SELECT 50000000 + g, '2026-05-01'::timestamptz + (g % 40) * interval '17 hours' + g * interval '1 second',
               1 + g % 2000, 1 + g % 2000, ${W}::bigint, 'incoming', 'text', 'contact', 'message', 'f' || g
        FROM generate_series(1, ${rows}) g`)
    const chunkNames = (plan: string): string[] => [
      ...new Set(plan.match(CHUNK_NAME) ?? []),
    ]

    /** Runs the repair through a client that EXPLAINs every per-candidate statement (no execution) first. */
    const explaining = (plans: Map<string, string[]>): LockedShardClient => {
      const explain = async (query: ReturnType<typeof sql>) => {
        const { sql: text, params } = dialect.sqlToQuery(query)
        if (EXPLAINED_STATEMENT.test(text)) {
          const kind = FIRST_WORD.exec(text)?.[0] ?? ""
          const rows = await scratch.pool.query(
            `EXPLAIN (COSTS OFF) ${text}`,
            params,
          )
          const plan = rows.rows.map((r) => r["QUERY PLAN"]).join("\n")
          plans.set(kind, [...(plans.get(kind) ?? []), plan])
        }
      }
      return {
        execute: async (query) => {
          await explain(query)
          return await scratch.client.execute(query)
        },
        transaction: (callback) =>
          scratch.client.transaction((tx) =>
            callback({
              ...tx,
              execute: async (query: ReturnType<typeof sql>) => {
                await explain(query)
                return await tx.execute(query)
              },
            } as typeof tx),
          ),
      } as LockedShardClient
    }

    test("twins in a compressed 2026 chunk: every candidate moves once, twins stay, each statement touches one chunk", async () => {
      await seedCandidates(5, 5)
      const ids = (
        await scratch.client.execute<{ id: string }>(
          sql`SELECT id::text FROM "Message" ORDER BY id`,
        )
      ).rows.map((row) => row.id)
      const target = ISO_US((S + 2) * 1000)
      // The twin pair: same (id, createdAt) in two conversations, inside a
      // compressed chunk (the PK is not enforced there). To write it in the
      // scratch database, the chunk PK indexes are marked non-unique in the
      // catalog for ONE dedicated connection, then restored before anything
      // else uses them; a later decompression of the twin batches then fails
      // on the PK exactly like production.
      await seedFiller(2000)
      const twinAt = ISO_US((S + 2 + 2 * 86_400) * 1000) // same chunk, outside the copies' time
      const setUnique = (unique: boolean) =>
        `UPDATE pg_index SET indisunique = ${unique}
         WHERE indisprimary AND indrelid IN (
           SELECT c FROM show_chunks('"Message"', newer_than => '2026-05-01'::timestamptz, older_than => '2026-07-01'::timestamptz) c)`
      const twinClient = await scratch.pool.connect()
      try {
        await twinClient.query(setUnique(false))
        await twinClient.query("SELECT pg_sleep(0)")
      } finally {
        twinClient.release(true) // new sessions read the catalog fresh
      }
      const writer = await scratch.pool.connect()
      try {
        for (const conversation of ["90000", "90001"]) {
          await writer.query(
            `INSERT INTO "Message" ("id","createdAt","conversationId","contactInboxId","workspaceId",
               "messageType","contentType","senderType","type","sourceId")
             VALUES ($1::bigint, $2::timestamptz, $3::bigint, $3::bigint, $4::bigint,
               'incoming','text','contact','message','twin')`,
            [TWIN_ID, twinAt, conversation, W],
          )
        }
        await writer.query(
          `SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Message"') c`,
        )
      } finally {
        writer.release(true)
      }
      await scratch.pool.query(setUnique(true))
      await compressAll()

      const plans = new Map<string, string[]>()
      const result = await repairThreadControlMessages(explaining(plans), {
        ...options,
        batchSize: 2,
      })
      expect(result).toMatchObject({ copied: 5, matched: 5 })

      const old = await scratch.client.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM "Message" WHERE "createdAt" < '1971-01-01'::timestamptz`,
      )
      expect(old.rows[0]?.n).toBe(0)
      const twins = await scratch.client.execute<{ conv: string }>(
        sql`SELECT "conversationId"::text AS conv FROM "Message"
            WHERE id = ${TWIN_ID}::bigint ORDER BY 1`,
      )
      expect(twins.rows.map((r) => r.conv)).toEqual(["90000", "90001"])
      const moved = await scratch.client.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM "Message"
            WHERE id = ANY(${sql.param(ids)}::bigint[]) AND "createdAt" = ${target}::timestamptz`,
      )
      expect(moved.rows[0]?.n).toBe(5)
      for (const [kind, statements] of plans) {
        for (const plan of statements) {
          expect(chunkNames(plan), `${kind}\n${plan}`).toHaveLength(1)
        }
      }
      expect([...plans.keys()].sort()).toEqual(["DELETE", "INSERT", "SELECT"])
      process.stdout.write(
        [...plans].map(([k, v]) => `--- ${k}\n${v[0]}\n`).join(""),
      )
    }, 120_000)

    test("timing: 3000 candidates over 1500 conversations and 100k compressed rows", async () => {
      await seedCandidatesMany()
      await seedFiller(100_000)
      await compressAll()
      const started = Date.now()
      const result = await repairThreadControlMessages(scratch.client, {
        batchSize: 200,
        dryRun: false,
      })
      const seconds = (Date.now() - started) / 1000
      process.stdout.write(
        `repair wall time: ${seconds}s ${JSON.stringify(result)}\n`,
      )
      expect(result).toMatchObject({ copied: 3000 })
      expect(seconds).toBeLessThan(120)
    }, 600_000)
  })
})
