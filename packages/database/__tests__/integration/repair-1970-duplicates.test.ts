// @vitest-environment node

/**
 * Deleting the 1970 thread-control duplicates against a REAL scratch
 * TimescaleDB database (shard migrations applied). The configured database is
 * never touched.
 */

import { minIdAtOrAfter } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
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
import { verifyConversationFloors } from "../../scripts/conversation-floor/verify"
import { deleteDuplicateThreadControlMessages } from "../../scripts/repair-1970-timestamps/duplicates"
import { repairShard } from "../../scripts/repair-1970-timestamps/shard"
import { realDatabaseUrl } from "./database-url"
import {
  createScratchMessageDatabase,
  floorOf,
  insertMessage,
  type ScratchMessageDatabase,
  writeFloorMarker,
} from "./scratch-message-database"

const databaseUrl = realDatabaseUrl()
const W = "9102"
const CHUNK_NAME = /\b_hyper_\d+_\d+_chunk\b/g
const ISO_US = (ms: number): string =>
  new Date(ms).toISOString().replace("Z", "000Z")
const S = 1_780_000_123
const K_MS = Math.floor(S / 1000) * 1000
const wrongAt = ISO_US(K_MS)
const fixedAt = ISO_US((S + 2) * 1000)
const attributes = {
  event: "standbyReceived",
  ownerRole: "ai_agent",
  type: "threadControl",
}
const idAtSecond = (second: number): string =>
  minIdAtOrAfter(new Date(second * 1000 + 250))
const options = { dryRun: false }
/** A 1970 row id written in the event's second (the corrected time is that second). */
const oldId = (n: number): string =>
  (BigInt(idAtSecond(S + 2)) + BigInt(n)).toString()

describe.skipIf(!databaseUrl)("1970 thread-control duplicates", () => {
  let scratch: ScratchMessageDatabase
  const dialect = new PgDialect()

  beforeAll(async () => {
    scratch = await createScratchMessageDatabase("repair_1970_dup")
  }, 120_000)
  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)
  beforeEach(async () => {
    for (const table of ["Message", "Attachment", "ConversationMessageFloor"]) {
      await scratch.client.execute(sql`DELETE FROM ${sql.identifier(table)}`)
    }
    await scratch.client.execute(sql`DELETE FROM "_shard_meta"`)
  })
  afterEach(async () => {
    // Chunks with twin batches cannot be emptied with DELETE: drop them.
    await scratch.pool.query(
      `SELECT drop_chunks('"Message"', older_than => now() + INTERVAL '1 year')`,
    )
  })

  const source = (conversation: string, ms: number) =>
    `thread-control:${conversation}:standbyReceived:${ms}`
  /** The 1970 row the old writer produced. */
  const old = (conversation: string, id = idAtSecond(S + 2)) =>
    insertMessage(scratch.client, {
      at: wrongAt,
      contentAttributes: attributes,
      conversationId: conversation,
      id,
      messageType: "activity",
      senderType: "system",
      sourceId: source(conversation, K_MS),
      workspaceId: W,
    })
  /** The row the fixed writer wrote again (same event, corrected time). */
  const twin = (
    conversation: string,
    over: { at?: string; attrs?: Record<string, unknown>; id?: string } = {},
  ) =>
    insertMessage(scratch.client, {
      at: over.at ?? fixedAt,
      contentAttributes: over.attrs ?? attributes,
      conversationId: conversation,
      id: over.id ?? idAtSecond(S + 3),
      messageType: "activity",
      senderType: "system",
      sourceId: source(
        conversation,
        over.at ? new Date(over.at).getTime() : (S + 2) * 1000,
      ),
      workspaceId: W,
    })
  const idsOf = async (conversation: string): Promise<string[]> =>
    (
      await scratch.client.execute<{ id: string }>(sql`
        SELECT id::text FROM "Message" WHERE "conversationId" = ${conversation}::bigint ORDER BY "createdAt", id`)
    ).rows.map((row) => row.id)
  const compressAll = () =>
    scratch.client.execute(
      sql`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Message"') c`,
    )
  test("deletes only a 1970 row whose one same-kind row is its exact twin; every other shape is kept and counted", async () => {
    await old("1", oldId(1))
    await twin("1", { id: "2001" })
    // a different event with the same prefix and window: another owner role
    await old("2", oldId(2))
    await twin("2", {
      attrs: { ...attributes, ownerRole: "human" },
      id: "2002",
    })
    // no twin at all
    await old("3", oldId(3))
    // a twin of another contact inbox
    await old("4", oldId(4))
    await insertMessage(scratch.client, {
      at: fixedAt,
      contactInboxId: "99",
      contentAttributes: attributes,
      conversationId: "4",
      id: "2004",
      messageType: "activity",
      senderType: "system",
      sourceId: source("99", (S + 2) * 1000),
      workspaceId: W,
    })
    // a twin whose text differs
    await old("5", oldId(5))
    await twin("5", { id: "2005" })
    await scratch.client.execute(
      sql`UPDATE "Message" SET "text" = 'x' WHERE id = 2005`,
    )
    // an exact twin, but the 1970 row has an attachment
    await old("6", oldId(6))
    await twin("6", { id: "2006" })
    await scratch.client.execute(sql`
      INSERT INTO "Attachment" ("id","createdAt","workspaceId","conversationId","messageId","messageCreatedAt","fileType","mimeType","originPath")
      VALUES (1, ${wrongAt}::timestamptz, ${W}::bigint, 6, ${oldId(6)}::bigint, ${wrongAt}::timestamptz, 'file', 'text/plain', 'p')`)
    // an exact twin plus another event of the same kind minutes later: which
    // one the 1970 row stands for is unknown
    await old("8", oldId(8))
    await twin("8", { id: "2008" })
    await twin("8", { at: ISO_US((S + 300) * 1000), id: "3008" })
    // the only same-kind row is identical but a minute away: another event
    await old("9", oldId(9))
    await twin("9", { at: ISO_US((S + 62) * 1000), id: "2009" })
    // the twin was deleted by a member
    await old("10", oldId(10))
    await twin("10", { id: "2010" })
    await scratch.client.execute(
      sql`UPDATE "Message" SET "deletedAt" = now() WHERE id = 2010`,
    )

    // a second 1970 row of the same kind and window (another shape, so it is
    // no candidate itself): the twin could belong to either
    await old("11", oldId(11))
    await twin("11", { id: "2011" })
    await insertMessage(scratch.client, {
      at: wrongAt,
      contentAttributes: attributes,
      conversationId: "11",
      id: oldId(12),
      messageType: "activity",
      senderType: "system",
      sourceId: `${source("11", K_MS)}0`,
      workspaceId: W,
    })

    const dry = await deleteDuplicateThreadControlMessages(scratch.client, {
      dryRun: true,
    })
    expect(dry).toEqual({
      candidates: 11,
      deletable: 1,
      keptAmbiguous: 4,
      keptAttachments: 1,
      keptChangedMeanwhile: 0,
      keptNoExactTwin: 4,
      keptUnexpectedShape: 1,
    })
    expect(await idsOf("1")).toEqual([oldId(1), "2001"])

    const result = await deleteDuplicateThreadControlMessages(
      scratch.client,
      options,
    )
    expect(result).toMatchObject({ deletable: 1 })
    expect(await idsOf("1")).toEqual(["2001"])
    for (const kept of ["2", "3", "4", "5", "6", "8", "9", "10", "11"]) {
      expect((await idsOf(kept))[0]).toBe(oldId(Number(kept)))
    }

    const again = await deleteDuplicateThreadControlMessages(
      scratch.client,
      options,
    )
    expect(again).toMatchObject({ candidates: 10, deletable: 0 })
  })

  test("runs with the floor marker present and leaves floors alone: they stay below every row, so verify still passes", async () => {
    await old("1", oldId(1))
    await twin("1", { id: "2001" })
    await writeFloorMarker(scratch.client)
    const run = (dryRun: boolean) =>
      repairShard(
        scratch.client,
        { execute: () => Promise.reject(new Error("main pool used")) },
        {
          batchSize: 2,
          deleteDuplicates: true,
          dryRun,
          label: "[test]",
          sharesMainDatabase: true,
        },
      )

    await run(true)
    expect(await idsOf("1")).toHaveLength(2)
    await run(false)

    expect(await idsOf("1")).toEqual(["2001"])
    expect(await floorOf(scratch.client, W, "1")).toBe(wrongAt)
    const verified = await verifyConversationFloors(scratch.client, {
      statementTimeout: "60000ms",
    })
    expect(verified).toMatchObject({
      floorTooHigh: 0,
      markerWritten: true,
      missingFloor: 0,
    })
  }, 60_000)

  describe("compressed chunks with twin rows (production shape)", () => {
    const TWIN_ID = "777000111"
    const seedPairs = (count: number, conversations: number) =>
      scratch.client.execute(sql`
        INSERT INTO "Message"
          ("id","createdAt","conversationId","contactInboxId","workspaceId","messageType",
           "contentType","senderType","type","sourceId","contentAttributes","text")
        SELECT t.id, t.at, 10000 + g % ${conversations}, 10000 + g % ${conversations}, ${W}::bigint,
               'activity', 'text', 'system', 'message',
               'thread-control:' || (10000 + g % ${conversations}) || ':standbyReceived:' || t.ms,
               ${JSON.stringify(attributes)}::jsonb, 'Handed over'
        FROM generate_series(0, ${count - 1}) g,
        LATERAL (VALUES
          (${idAtSecond(S + 2)}::bigint + g, ${wrongAt}::timestamptz, ${K_MS}::text),
          (60000000 + g, ${fixedAt}::timestamptz, ${(S + 2) * 1000}::text)) AS t(id, at, ms)`)
    const seedFiller = (rows: number) =>
      scratch.client.execute(sql`
        INSERT INTO "Message"
          ("id","createdAt","conversationId","contactInboxId","workspaceId","messageType",
           "contentType","senderType","type","sourceId")
        SELECT 50000000 + g, '2026-05-01'::timestamptz + (g % 40) * interval '17 hours' + g * interval '1 second',
               1 + g % 2000, 1 + g % 2000, ${W}::bigint, 'incoming', 'text', 'contact', 'message', 'f' || g
        FROM generate_series(1, ${rows}) g`)
    /** The most chunks of one hypertable (`_hyper_<table>_<chunk>`) a plan reads. */
    const chunksPerTable = (plan: string): number => {
      const byTable = new Map<string, Set<string>>()
      for (const name of new Set(plan.match(CHUNK_NAME) ?? [])) {
        const table = name.split("_")[2] ?? ""
        byTable.set(table, (byTable.get(table) ?? new Set()).add(name))
      }
      return Math.max(0, ...[...byTable.values()].map((names) => names.size))
    }
    const explaining = (plans: Map<string, string[]>): LockedShardClient => {
      const explain = async (query: ReturnType<typeof sql>) => {
        const { sql: text, params } = dialect.sqlToQuery(query)
        const kind = [
          ['DELETE FROM "Message"', "DELETE"],
          ['AS "sameKind"', "classify"],
        ].find(([needle]) => text.includes(needle as string))?.[1]
        if (kind) {
          const rows = await scratch.pool.query(
            `EXPLAIN (COSTS OFF) ${text}`,
            params,
          )
          plans.set(kind, [
            ...(plans.get(kind) ?? []),
            rows.rows.map((r) => r["QUERY PLAN"]).join("\n"),
          ])
        }
      }
      return {
        execute: async (query: ReturnType<typeof sql>) => {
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

    test("compressed 1970 and 2026 chunks with a twin-pair batch: duplicates deleted, twins stay, one chunk per table per statement", async () => {
      await seedPairs(5, 5)
      await seedFiller(2000)
      const twinAt = ISO_US((S + 2 + 2 * 86_400) * 1000)
      const setUnique = (unique: boolean) =>
        `UPDATE pg_index SET indisunique = ${unique}
         WHERE indisprimary AND indrelid IN (
           SELECT c FROM show_chunks('"Message"', newer_than => '2026-05-01'::timestamptz, older_than => '2026-07-01'::timestamptz) c)`
      const twinClient = await scratch.pool.connect()
      try {
        await twinClient.query(setUnique(false))
        await twinClient.query("SELECT pg_sleep(0)")
      } finally {
        twinClient.release(true)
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
      const result = await deleteDuplicateThreadControlMessages(
        explaining(plans),
        options,
      )
      expect(result).toMatchObject({ candidates: 5, deletable: 5 })
      const left = await scratch.client.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM "Message" WHERE "createdAt" < '1971-01-01'::timestamptz`,
      )
      expect(left.rows[0]?.n).toBe(0)
      const twins = await scratch.client.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM "Message" WHERE id >= 60000000 AND id < 60000005`,
      )
      expect(twins.rows[0]?.n).toBe(5)
      const pair = await scratch.client.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM "Message" WHERE id = ${TWIN_ID}::bigint`,
      )
      expect(pair.rows[0]?.n).toBe(2)
      for (const [kind, statements] of plans) {
        for (const plan of statements) {
          // Each statement reads the twin's chunk and the 1970 one (the
          // DELETE deletes from the latter): one chunk per role.
          expect(
            plan.match(/Delete on _hyper_/g)?.length ?? 0,
            `${kind}\n${plan}`,
          ).toBeLessThanOrEqual(1)
          expect(chunksPerTable(plan), `${kind}\n${plan}`).toBeLessThanOrEqual(
            2,
          )
        }
      }
      expect([...plans.keys()].sort()).toEqual(["DELETE", "classify"])
      process.stdout.write(
        [...plans].map(([k, v]) => `--- ${k}\n${v[0]}\n`).join(""),
      )
    }, 120_000)

    test("timing: 3000 candidates over 3000 conversations and 100k compressed rows", async () => {
      await seedPairs(3000, 3000)
      await seedFiller(100_000)
      await compressAll()
      const started = Date.now()
      const result = await deleteDuplicateThreadControlMessages(
        scratch.client,
        options,
      )
      process.stdout.write(
        `duplicate deletion wall time: ${(Date.now() - started) / 1000}s ${JSON.stringify(result)}\n`,
      )
      expect(result).toMatchObject({ candidates: 3000, deletable: 3000 })
    }, 600_000)
  })
})
