// @vitest-environment node

/**
 * `ConversationMessageFloor` and its AFTER INSERT trigger on the real Message
 * hypertable. Most cases run in a transaction that is rolled back; the deadlock
 * cases need two connections, so they commit rows under a throwaway workspace id
 * and delete them again. Skipped unless `DATABASE_URL` points at a reachable
 * database that already has the `conversation_message_floor` migration
 * (`pnpm --filter @chatbotx.io/database db:migrate`).
 */

import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { Pool } from "pg"
import { beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
import { workspacePurgeRepository } from "../../src/repositories/workspace-purge"
import { ShardedMessageRepository } from "../../src/sharding/message/repository"
import {
  CONVERSATION_FLOOR_MARKER_KEY,
  CONVERSATION_FLOOR_TRIGGER_NAME,
  CONVERSATION_FLOOR_VERSION,
  readConversationFloorState,
} from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import { realDatabaseUrl } from "./database-url"
import { writeFloorMarker } from "./scratch-message-database"

const databaseUrl = realDatabaseUrl()

const floorInstalled = async (): Promise<boolean> => {
  if (!databaseUrl) {
    return false
  }
  const result = await db.execute<{ installed: boolean }>(sql`
    SELECT to_regclass('"ConversationMessageFloor"') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM pg_trigger
         WHERE tgrelid = '"Message"'::regclass
           AND tgname = 'Message_conversation_message_floor_trigger'
       ) AS installed
  `)
  return result.rows[0]?.installed === true
}
const installed = await floorInstalled()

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

type FloorRow = { oldestMessageAt: string; ctid: string }

const workspaceId = createId()
let nextId = 1_000_000

/** `createdAt` is a timestamp literal, so microseconds survive. */
const messageValues = (row: {
  conversationId: string
  createdAt: string
  sourceId?: string
}) => sql`(
  ${String(nextId++)}::bigint, ${row.createdAt}::timestamptz,
  ${row.conversationId}::bigint, ${row.conversationId}::bigint, ${workspaceId}::bigint,
  'incoming', 'text', 'contact', 'message', ${row.sourceId ?? null}
)`

const insertMessages = (
  tx: DatabaseClient,
  rows: { conversationId: string; createdAt: string; sourceId?: string }[],
  onConflictDoNothing = false,
) =>
  tx.execute(sql`
    INSERT INTO "Message"
      ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
       "messageType", "contentType", "senderType", "type", "sourceId")
    VALUES ${sql.join(rows.map(messageValues), sql`, `)}
    ${onConflictDoNothing ? sql`ON CONFLICT DO NOTHING` : sql``}
  `)

const floorOf = async (
  tx: DatabaseClient,
  conversationId: string,
): Promise<FloorRow | undefined> => {
  const result = await tx.execute<FloorRow>(sql`
    SELECT "oldestMessageAt"::text AS "oldestMessageAt", ctid::text AS ctid
    FROM "ConversationMessageFloor"
    WHERE "workspaceId" = ${workspaceId} AND "conversationId" = ${conversationId}
  `)
  return result.rows[0]
}

/** Row writes the floor table saw inside this transaction. */
const floorWrites = async (
  tx: DatabaseClient,
): Promise<{ inserted: number; updated: number }> => {
  const result = await tx.execute<{ inserted: string; updated: string }>(sql`
    SELECT n_tup_ins::text AS inserted, n_tup_upd::text AS updated
    FROM pg_stat_xact_user_tables WHERE relname = 'ConversationMessageFloor'
  `)
  return {
    inserted: Number(result.rows[0]?.inserted ?? 0),
    updated: Number(result.rows[0]?.updated ?? 0),
  }
}

/**
 * Creates (and commits) the chunk the committed cases write into. Two sessions
 * that both have to create the same missing chunk serialize on it, which would
 * hide the floor-row lock order this suite is about.
 */
const ensureChunkExists = async (createdAt: string): Promise<void> => {
  const ws = createId()
  await db.execute(sql`
    INSERT INTO "Message"
      ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
       "messageType", "contentType", "senderType", "type")
    VALUES (${String(nextId++)}::bigint, ${createdAt}::timestamptz, 1, 1, ${ws}::bigint,
            'incoming', 'text', 'contact', 'message')
  `)
  await db.execute(
    sql`DELETE FROM "Message" WHERE "workspaceId" = ${ws}::bigint`,
  )
  await db.execute(
    sql`DELETE FROM "ConversationMessageFloor" WHERE "workspaceId" = ${ws}::bigint`,
  )
}

describe.skipIf(!(databaseUrl && installed))(
  "ConversationMessageFloor trigger against real messages",
  () => {
    test("the first insert of a conversation creates its floor", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversationId = createId()
        await insertMessages(tx, [
          { conversationId, createdAt: "2026-12-04T10:00:00.123456Z" },
        ])

        const floor = await floorOf(tx, conversationId)

        expect(floor?.oldestMessageAt).toBe("2026-12-04 10:00:00.123456+00")
      })
    })

    test("a newer or equal insert does not write the floor row", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversationId = createId()
        await insertMessages(tx, [
          { conversationId, createdAt: "2026-12-04T10:00:00.000000Z" },
        ])
        const before = await floorOf(tx, conversationId)
        const writesBefore = await floorWrites(tx)

        await insertMessages(tx, [
          { conversationId, createdAt: "2026-12-04T10:00:00.000000Z" },
          { conversationId, createdAt: "2026-12-05T10:00:00.000000Z" },
        ])

        expect(await floorOf(tx, conversationId)).toEqual(before)
        expect(await floorWrites(tx)).toEqual(writesBefore)
      })
    })

    test("a back-dated insert lowers the floor with one update", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversationId = createId()
        await insertMessages(tx, [
          { conversationId, createdAt: "2026-12-04T10:00:00.000000Z" },
        ])
        const writesBefore = await floorWrites(tx)

        await insertMessages(tx, [
          { conversationId, createdAt: "2026-12-01T10:00:00.000001Z" },
        ])

        expect((await floorOf(tx, conversationId))?.oldestMessageAt).toBe(
          "2026-12-01 10:00:00.000001+00",
        )
        const writes = await floorWrites(tx)
        expect(writes.updated - writesBefore.updated).toBe(1)
        expect(writes.inserted).toBe(writesBefore.inserted)
      })
    })

    test("a row skipped by ON CONFLICT DO NOTHING does not fire the trigger", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversationId = createId()
        const createdAt = "2026-12-04T10:00:00.000000Z"
        await insertMessages(tx, [
          { conversationId, createdAt, sourceId: "dup-source" },
        ])
        // Raise the floor by hand: a trigger run for the duplicate would put it back.
        await tx.execute(sql`
          UPDATE "ConversationMessageFloor"
          SET "oldestMessageAt" = ${"2026-12-09T00:00:00Z"}::timestamptz
          WHERE "workspaceId" = ${workspaceId} AND "conversationId" = ${conversationId}
        `)

        await insertMessages(
          tx,
          [{ conversationId, createdAt, sourceId: "dup-source" }],
          true,
        )

        expect((await floorOf(tx, conversationId))?.oldestMessageAt).toBe(
          "2026-12-09 00:00:00+00",
        )
      })
    })

    test("one bulk insert across conversations keeps the oldest row of each", async () => {
      await withRolledBackTransaction(async (tx) => {
        const [a, b, c] = [createId(), createId(), createId()] as [
          string,
          string,
          string,
        ]

        await insertMessages(tx, [
          { conversationId: c, createdAt: "2026-12-03T00:00:00Z" },
          { conversationId: a, createdAt: "2026-12-05T00:00:00Z" },
          { conversationId: b, createdAt: "2026-12-04T00:00:00Z" },
          { conversationId: a, createdAt: "2026-12-02T00:00:00Z" },
          { conversationId: a, createdAt: "2026-12-06T00:00:00Z" },
        ])

        expect((await floorOf(tx, a))?.oldestMessageAt).toBe(
          "2026-12-02 00:00:00+00",
        )
        expect((await floorOf(tx, b))?.oldestMessageAt).toBe(
          "2026-12-04 00:00:00+00",
        )
        expect((await floorOf(tx, c))?.oldestMessageAt).toBe(
          "2026-12-03 00:00:00+00",
        )
      })
    })

    test("readConversationFloorState returns one entry per conversation that has a floor", async () => {
      await withRolledBackTransaction(async (tx) => {
        const [a, b, withoutFloor] = [createId(), createId(), createId()] as [
          string,
          string,
          string,
        ]
        await insertMessages(tx, [
          { conversationId: a, createdAt: "2026-12-02T00:00:00Z" },
          { conversationId: b, createdAt: "2026-12-04T00:00:00Z" },
        ])

        const { floors } = await readConversationFloorState(tx as never, {
          workspaceId,
          conversationIds: [a, b, withoutFloor],
        })
        const { floors: otherWorkspace } = await readConversationFloorState(
          tx as never,
          { workspaceId: createId(), conversationIds: [a] },
        )

        expect(floors.get(a)).toEqual(new Date("2026-12-02T00:00:00Z"))
        expect(floors.get(b)).toEqual(new Date("2026-12-04T00:00:00Z"))
        expect(floors.has(withoutFloor)).toBe(false)
        expect(otherWorkspace.size).toBe(0)
      })
    })

    test("verified needs a marker bound to the current trigger row AND an enabled trigger on Message", async () => {
      await withRolledBackTransaction(async (tx) => {
        const read = async () =>
          (
            await readConversationFloorState(tx as never, {
              workspaceId,
              conversationIds: [],
            })
          ).verified
        const trigger = sql.raw(`"${CONVERSATION_FLOOR_TRIGGER_NAME}"`)
        await tx.execute(sql`
          DELETE FROM "_shard_meta" WHERE "key" = ${CONVERSATION_FLOOR_MARKER_KEY}
        `)
        expect(await read()).toBe(false)

        const mark = (value: string) =>
          tx.execute(sql`
            INSERT INTO "_shard_meta" ("key", "value")
            VALUES (${CONVERSATION_FLOOR_MARKER_KEY}, ${value})
            ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"
          `)
        await mark("0")
        expect(await read()).toBe(false)
        // The old format (the bare version) is not trusted.
        await mark(CONVERSATION_FLOOR_VERSION)
        expect(await read()).toBe(false)
        await writeFloorMarker(tx)
        expect(await read()).toBe(true)

        // `ALTER TABLE ... DISABLE TRIGGER` is refused on a columnstore hypertable,
        // so a disabled trigger is simulated in the catalog (what a replica-role
        // load or a manual catalog change leaves behind).
        const setEnabled = (state: "D" | "O") =>
          tx.execute(sql`
            UPDATE pg_trigger SET tgenabled = ${state}
            WHERE tgrelid = '"Message"'::regclass
              AND tgname = ${CONVERSATION_FLOOR_TRIGGER_NAME}
          `)
        await setEnabled("D")
        expect(await read()).toBe(false)
        // Enabled again, but the trigger row was rewritten: the marker no longer matches.
        await setEnabled("O")
        expect(await read()).toBe(false)
        await writeFloorMarker(tx)
        expect(await read()).toBe(true)

        await tx.execute(sql`DROP TRIGGER ${trigger} ON "Message"`)
        expect(await read()).toBe(false)
      })
    })

    // The plan's TimescaleDB 2.28 gate: a back-dated insert into a compressed
    // chunk succeeds, fires the trigger once, and the chunk stays readable.
    test("a back-dated insert into a compressed chunk fires once and the chunk stays readable", async () => {
      await withRolledBackTransaction(async (tx) => {
        const conversationId = createId()
        const otherConversationId = createId()
        // Uncommitted chunk of 2012 (rolled back), nothing else writes there.
        await insertMessages(tx, [
          { conversationId, createdAt: "2012-03-10T00:00:00Z" },
          { conversationId, createdAt: "2012-03-11T00:00:00Z" },
        ])
        await tx.execute(sql`
          SELECT compress_chunk(c, if_not_compressed => true)
          FROM show_chunks('"Message"',
            older_than => '2013-01-01'::timestamptz,
            newer_than => '2012-01-01'::timestamptz) c
        `)
        const compressed = await tx.execute<{ is_compressed: boolean }>(sql`
          SELECT is_compressed FROM timescaledb_information.chunks
          WHERE hypertable_name = 'Message'
            AND range_start <= '2012-03-10'::timestamptz
            AND range_end > '2012-03-10'::timestamptz
        `)
        expect(compressed.rows.map((r) => r.is_compressed)).toEqual([true])
        const writesBefore = await floorWrites(tx)

        // Same compressed chunk: lowers the existing floor, and a conversation
        // that has no floor yet gets one.
        await insertMessages(tx, [
          { conversationId, createdAt: "2012-03-08T00:00:00Z" },
        ])
        await insertMessages(tx, [
          {
            conversationId: otherConversationId,
            createdAt: "2012-03-09T00:00:00Z",
          },
        ])

        const writes = await floorWrites(tx)
        expect(writes.updated - writesBefore.updated).toBe(1)
        expect(writes.inserted - writesBefore.inserted).toBe(1)
        expect((await floorOf(tx, conversationId))?.oldestMessageAt).toBe(
          "2012-03-08 00:00:00+00",
        )
        expect((await floorOf(tx, otherConversationId))?.oldestMessageAt).toBe(
          "2012-03-09 00:00:00+00",
        )
        const readable = await tx.execute<{ n: string }>(sql`
          SELECT count(*)::text AS n FROM "Message"
          WHERE "workspaceId" = ${workspaceId} AND "conversationId" = ${conversationId}
        `)
        expect(readable.rows[0]?.n).toBe("3")
      })
    })

    test("the trigger exists on every chunk, including compressed ones", async () => {
      const result = await db.execute<{
        chunks: string
        with_trigger: string
      }>(sql`
        SELECT count(*)::text AS chunks,
               count(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM pg_trigger t
                 WHERE t.tgrelid = format('%I.%I', c.chunk_schema, c.chunk_name)::regclass
                   AND t.tgname = 'Message_conversation_message_floor_trigger'
               ))::text AS with_trigger
        FROM timescaledb_information.chunks c
        WHERE c.hypertable_name = 'Message'
      `)
      expect(result.rows[0]?.with_trigger).toBe(result.rows[0]?.chunks)
    })

    test("the workspace purge repository drains a workspace's floors only", async () => {
      await withRolledBackTransaction(async (tx) => {
        const [a, b] = [createId(), createId()] as [string, string]
        const otherWorkspaceId = createId()
        await insertMessages(tx, [
          { conversationId: a, createdAt: "2026-12-02T00:00:00Z" },
          { conversationId: b, createdAt: "2026-12-03T00:00:00Z" },
        ])
        await tx.execute(sql`
          INSERT INTO "ConversationMessageFloor" ("workspaceId", "conversationId", "oldestMessageAt")
          VALUES (${otherWorkspaceId}, ${a}, now())
        `)

        const first = await workspacePurgeRepository.deleteWorkspaceRowsBatch(
          "ConversationMessageFloor",
          workspaceId,
          1,
          tx,
        )
        const second = await workspacePurgeRepository.deleteWorkspaceRowsBatch(
          "ConversationMessageFloor",
          workspaceId,
          10,
          tx,
        )

        expect([first, second]).toEqual([1, 1])
        expect(
          await workspacePurgeRepository.hasWorkspaceRows(
            "ConversationMessageFloor",
            workspaceId,
            tx,
          ),
        ).toBe(false)
        expect(
          await workspacePurgeRepository.hasWorkspaceRows(
            "ConversationMessageFloor",
            otherWorkspaceId,
            tx,
          ),
        ).toBe(true)
      })
    })

    test("deleting a contact inbox's messages leaves the floors (another contact inbox may still have rows under them)", async () => {
      await withRolledBackTransaction(async (tx) => {
        const deleted = createId()
        const survivor = createId()
        const contactInboxId = createId()
        await insertMessages(tx, [
          { conversationId: deleted, createdAt: "2026-12-02T00:00:00Z" },
          { conversationId: survivor, createdAt: "2026-12-02T00:00:00Z" },
        ])
        await tx.execute(sql`
          UPDATE "Message" SET "contactInboxId" = ${contactInboxId}::bigint
          WHERE "workspaceId" = ${workspaceId}::bigint
        `)
        const shard = {
          id: "local",
          shard: { id: "local" },
          shardId: "local",
          startTime: new Date(0),
          endTime: null,
        }
        const repository = new ShardedMessageRepository({
          getShardsForTimeRange: () => Promise.resolve([shard]),
          getWriteShardInfo: () => Promise.resolve(null),
          getShardClient: () => Promise.resolve(tx),
          discoverReadableShards: () =>
            Promise.resolve({
              readable: [{ client: tx, shard: shard.shard }],
              unavailable: [],
            }),
          withShardClientForRead: (
            _shard: unknown,
            run: (client: DatabaseClient) => Promise<unknown>,
          ) => run(tx),
        } as never)

        await repository.hardDeleteAllByContactInbox({
          workspaceId,
          contactInboxId,
          conversationIds: [deleted, survivor],
        })

        expect(await floorOf(tx, deleted)).toBeDefined()
        expect(await floorOf(tx, survivor)).toBeDefined()
      })
    })
  },
)

// Two real connections and committed rows (cleaned up in `finally`). Floors are
// seeded above every inserted row, so each insert has to take the floor row's lock.
describe.skipIf(!(databaseUrl && installed))(
  "ConversationMessageFloor concurrent bulk inserts",
  () => {
    const BACK_DATED = "2026-12-01T00:00:00Z"
    const SEEDED_FLOOR = "2026-12-08T00:00:00Z"

    beforeAll(() => ensureChunkExists(BACK_DATED))

    test("a live insert older than the floor waits for the row lock, then lowers the floor again", async () => {
      const ws = createId()
      const conversationId = createId()
      const pool = new Pool({ connectionString: databaseUrl ?? "", max: 4 })
      const insertAt = (
        client: { query: (text: string, values: string[]) => Promise<unknown> },
        createdAt: string,
      ) =>
        client.query(
          `INSERT INTO "Message" ("id","createdAt","conversationId","contactInboxId","workspaceId",
             "messageType","contentType","senderType","type")
           VALUES ($1::bigint, $2::timestamptz, $3::bigint, $3::bigint, $4::bigint,
             'incoming','text','contact','message')`,
          [String(nextId++), createdAt, conversationId, ws],
        )
      const floorNow = async (): Promise<string | undefined> =>
        (
          (await pool.query(
            `SELECT "oldestMessageAt"::text AS floor FROM "ConversationMessageFloor"
             WHERE "workspaceId" = $1 AND "conversationId" = $2`,
            [ws, conversationId],
          )) as { rows: { floor: string }[] }
        ).rows[0]?.floor
      try {
        await pool.query(
          `INSERT INTO "ConversationMessageFloor" ("workspaceId","conversationId","oldestMessageAt")
           VALUES ($1,$2,$3)`,
          [ws, conversationId, SEEDED_FLOOR],
        )
        const first = await pool.connect()
        const second = await pool.connect()
        try {
          await first.query("BEGIN")
          await insertAt(first, "2026-12-02T00:00:00Z")
          // The first transaction holds the floor row (lowered, uncommitted).
          let secondDone = false
          const secondInsert = insertAt(second, BACK_DATED).then(() => {
            secondDone = true
          })
          await new Promise((resolve) => setTimeout(resolve, 300))
          expect(secondDone).toBe(false)

          await first.query("COMMIT")
          await secondInsert

          expect(await floorNow()).toBe("2026-12-01 00:00:00+00")
        } finally {
          await first.query("ROLLBACK").catch(() => undefined)
          first.release()
          second.release()
        }
      } finally {
        await pool.query(`DELETE FROM "Message" WHERE "workspaceId" = $1`, [ws])
        await pool.query(
          `DELETE FROM "ConversationMessageFloor" WHERE "workspaceId" = $1`,
          [ws],
        )
        await pool.end()
      }
    })

    // Two bulkCreate callers whose rows arrive in opposite conversation order.
    // Sorting inside bulkCreate gives both the same lock order.
    test("bulkCreate callers with opposite row orders do not deadlock", async () => {
      const ws = createId()
      const conversations = Array.from({ length: 150 }, () => createId())
      // Every attempt of a chunk asks for the write shard once, so a retried
      // deadlock victim shows up as a third call.
      let attempts = 0
      const repository = new ShardedMessageRepository({
        getShardForWrite: () => {
          attempts += 1
          return Promise.resolve(db)
        },
      } as never)
      const rowsFor = (ids: string[]) =>
        ids.map((conversationId) => ({
          conversationId,
          contactInboxId: conversationId,
          workspaceId: ws,
          createdAt: new Date(BACK_DATED),
          messageType: "incoming" as const,
          contentType: "text" as const,
          senderType: "contact" as const,
          type: "message" as const,
        }))
      try {
        for (let round = 0; round < 8; round += 1) {
          await db.execute(sql`
            INSERT INTO "ConversationMessageFloor" ("workspaceId","conversationId","oldestMessageAt")
            SELECT ${ws}::bigint, c::bigint, ${SEEDED_FLOOR}::timestamptz
            FROM unnest(${sql.raw(`ARRAY[${conversations.map((c) => `'${c}'`).join(",")}]`)}) c
            ON CONFLICT ("workspaceId","conversationId")
            DO UPDATE SET "oldestMessageAt" = EXCLUDED."oldestMessageAt"
          `)
          const results = await Promise.allSettled([
            repository.bulkCreate(rowsFor(conversations)),
            repository.bulkCreate(rowsFor([...conversations].reverse())),
          ])
          expect(results.map((r) => r.status)).toEqual([
            "fulfilled",
            "fulfilled",
          ])
          expect(attempts).toBe(2)
          attempts = 0
        }
      } finally {
        await db.execute(sql`DELETE FROM "Message" WHERE "workspaceId" = ${ws}`)
        await db.execute(
          sql`DELETE FROM "ConversationMessageFloor" WHERE "workspaceId" = ${ws}`,
        )
      }
    })
  },
)
