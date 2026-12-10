// @vitest-environment node

/**
 * The contact-inbox reads and deletes that used to take a guessed lower bound
 * (`firstInteractionAt ?? createdAt`): "delete my data" (`hardDeleteAllByContactInbox`),
 * "show my data" (`listIncomingTextsByContactInbox`), contact deletion (the same
 * delete) and the first-reply check (`hasIncomingBefore`). Against REAL TimescaleDB
 * message databases: two scratch databases (overlapping history, one holding rows
 * the other never saw), compressed old chunks, floors trusted and not. A message
 * older than anything the contact inbox "knows" must be found and removed.
 * Never touches the configured database. Skipped unless `DATABASE_URL` points at
 * a reachable server whose user may create databases.
 */

import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { isMessageStorageError } from "../../src/errors"
import type { MessageShardDatabaseClient } from "../../src/sharding/message/client"
import { ShardedMessageRepository } from "../../src/sharding/message/repository/sharded-message-repository"
import { CONVERSATION_FLOOR_MARKER_KEY } from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import {
  buildEarlierIncomingWindowQuery,
  planWindows,
} from "../../src/sharding/message/repository/timeline-reader/window-queries"
import { realDatabaseUrl } from "./database-url"
import {
  createScratchMessageDatabase,
  type ScratchMessageDatabase,
  writeFloorMarker,
} from "./scratch-message-database"

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, factory: () => unknown) => factory(),
}))

const databaseUrl = realDatabaseUrl()
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date()

/** Exact UTC microsecond text of a time `daysAgo` before now, plus `micros` microseconds. */
const at = (daysAgo: number, micros = 0): string =>
  `${new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString().slice(0, -1)}${String(micros).padStart(3, "0")}Z`

const workspaceId = createId()
const otherWorkspaceId = createId()
const contactInboxId = createId()
const otherContactInboxId = createId()
const conversationId = createId()
const otherConversationId = createId()
let nextId = 50_000
const newId = (): string => String(nextId++)

type ShardKey = "a" | "b"

interface SeedRow {
  at: string
  contactInboxId?: string
  conversationId?: string
  deleted?: boolean
  id?: string
  messageType?: "incoming" | "outgoing"
  text?: string | null
  type?: "comment" | "message"
  workspaceId?: string
}

describe.skipIf(!databaseUrl)(
  "contact inbox reads and deletes need no guessed lower bound",
  () => {
    const scratch = {} as Record<ShardKey, ScratchMessageDatabase>
    const readClients: ShardKey[] = []
    const unavailable = { fail: false }
    const hooks: { beforeTransaction: (() => Promise<void>) | null } = {
      beforeTransaction: null,
    }

    const manager = {
      getWriteShardInfo: () => Promise.resolve(null),
      discoverReadableShards: () => {
        if (unavailable.fail) {
          return Promise.reject(new Error("registry down"))
        }
        return Promise.resolve({
          readable: (["a", "b"] as const).map((key) => ({
            client: scratch[key].client,
            shard: { id: key },
          })),
          unavailable: [],
        })
      },
      getShardClient: (shard: { id: string }) => {
        readClients.push(shard.id as ShardKey)
        const client = scratch[shard.id as ShardKey].client
        // A hook that runs right before the next transaction: a concurrent writer.
        return Promise.resolve(
          new Proxy(client, {
            get: (target, key, receiver) =>
              key === "transaction"
                ? async (run: Parameters<typeof target.transaction>[0]) => {
                    const hook = hooks.beforeTransaction
                    hooks.beforeTransaction = null
                    await hook?.()
                    return await target.transaction(run)
                  }
                : Reflect.get(target, key, receiver),
          }),
        )
      },
      withShardClientForRead: (
        shard: { id: string },
        run: (client: MessageShardDatabaseClient) => Promise<unknown>,
      ) => {
        readClients.push(shard.id as ShardKey)
        return run(scratch[shard.id as ShardKey].client)
      },
    }
    const repository = new ShardedMessageRepository(manager as never)

    beforeAll(async () => {
      scratch.a = await createScratchMessageDatabase("ci_full_a")
      scratch.b = await createScratchMessageDatabase("ci_full_b")
    }, 120_000)

    afterAll(async () => {
      await scratch.a?.drop()
      await scratch.b?.drop()
    }, 60_000)

    const markVerified = (key: ShardKey, verified: boolean) =>
      verified
        ? writeFloorMarker(scratch[key].client)
        : scratch[key].client.execute(
            sql`DELETE FROM "_shard_meta" WHERE "key" = ${CONVERSATION_FLOOR_MARKER_KEY}`,
          )

    beforeEach(async () => {
      unavailable.fail = false
      hooks.beforeTransaction = null
      readClients.length = 0
      for (const key of ["a", "b"] as const) {
        await scratch[key].client.execute(sql`DELETE FROM "Message"`)
        await scratch[key].client.execute(sql`DELETE FROM "Attachment"`)
        await scratch[key].client.execute(
          sql`DELETE FROM "ConversationMessageFloor"`,
        )
        await markVerified(key, true)
      }
    })

    /** Rows go in oldest first, as the floor trigger's lock order expects. */
    const seed = async (key: ShardKey, rows: SeedRow[]): Promise<string[]> => {
      const ids: string[] = []
      for (const row of [...rows].sort((x, y) => (x.at < y.at ? -1 : 1))) {
        const id = row.id ?? newId()
        ids.push(id)
        await scratch[key].client.execute(sql`
          INSERT INTO "Message"
            ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
             "messageType", "contentType", "senderType", "type", "text", "deletedAt")
          VALUES (${id}::bigint, ${row.at}::timestamptz,
                  ${row.conversationId ?? conversationId}::bigint,
                  ${row.contactInboxId ?? contactInboxId}::bigint,
                  ${row.workspaceId ?? workspaceId}::bigint,
                  ${row.messageType ?? "incoming"}::"messageType", 'text',
                  ${row.messageType === "outgoing" ? "user" : "contact"}::"senderType",
                  ${row.type ?? "message"}::"messageKind",
                  ${row.text === undefined ? `text ${id}` : row.text},
                  ${row.deleted ? sql`now()` : sql`NULL`})
        `)
      }
      return ids
    }

    const seedAttachment = (
      key: ShardKey,
      message: { at: string; id: string; conversationId?: string },
      originPath: string,
    ) =>
      scratch[key].client.execute(sql`
        INSERT INTO "Attachment"
          ("id", "createdAt", "workspaceId", "conversationId", "messageId",
           "messageCreatedAt", "fileType", "mimeType", "originPath", "thumbnailPath")
        VALUES (${newId()}::bigint, ${message.at}::timestamptz, ${workspaceId}::bigint,
                ${message.conversationId ?? conversationId}::bigint, ${message.id}::bigint,
                date_trunc('milliseconds', ${message.at}::timestamptz), 'image',
                'image/jpeg', ${originPath}, ${`${originPath}.thumb`})
      `)

    const compressAll = async () => {
      for (const key of ["a", "b"] as const) {
        await scratch[key].pool.query(
          `SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Message"') c`,
        )
        await scratch[key].pool.query(
          `SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Attachment"') c`,
        )
      }
    }

    const messageIds = async (
      key: ShardKey,
      where = sql`TRUE`,
    ): Promise<string[]> => {
      const result = await scratch[key].client.execute<{ id: string }>(
        sql`SELECT id::text AS id FROM "Message" WHERE ${where} ORDER BY id`,
      )
      return result.rows.map((row) => row.id)
    }

    const scenarios = [
      ["floors trusted", true, [conversationId]],
      ["floors trusted, conversations unknown", true, []],
      ["no trust marker (unbounded)", false, [conversationId]],
    ] as const

    describe.each(scenarios)("%s", (_name, verified, knownConversations) => {
      const conversationIds = [...knownConversations]
      beforeEach(async () => {
        await markVerified("a", verified)
        await markVerified("b", verified)
      })

      test("hardDeleteAllByContactInbox removes every row of the contact inbox, however old, on every database, including compressed chunks", async () => {
        const [oldestOnA, recentOnA] = await seed("a", [
          { at: at(400, 7) },
          { at: at(2) },
        ])
        const [oldestOnB] = await seed("b", [
          { at: at(30) },
          // Older than anything else, on the database the others never saw.
          { at: "1970-01-01T00:00:07.000123Z" },
        ])
        const kept = {
          otherInbox: await seed("a", [
            { at: at(400), contactInboxId: otherContactInboxId },
          ]),
          otherWorkspace: await seed("b", [
            { at: at(401), workspaceId: otherWorkspaceId },
          ]),
        }
        await seedAttachment("a", { at: at(400, 7), id: oldestOnA }, "old.jpg")
        await seedAttachment("a", { at: at(2), id: recentOnA }, "recent.jpg")
        await seedAttachment(
          "b",
          { at: "1970-01-01T00:00:07.000123Z", id: oldestOnB as string },
          "b.jpg",
        )
        await seedAttachment(
          "a",
          { at: at(400), id: kept.otherInbox[0] as string },
          "kept.jpg",
        )
        await compressAll()

        const result = await repository.hardDeleteAllByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })

        expect(
          await messageIds(
            "a",
            sql`"contactInboxId" = ${contactInboxId}::bigint AND "workspaceId" = ${workspaceId}::bigint`,
          ),
        ).toEqual([])
        expect(
          await messageIds(
            "b",
            sql`"contactInboxId" = ${contactInboxId}::bigint AND "workspaceId" = ${workspaceId}::bigint`,
          ),
        ).toEqual([])
        expect(await messageIds("a")).toEqual(kept.otherInbox)
        expect(await messageIds("b")).toEqual(kept.otherWorkspace)
        expect([...result.attachmentPaths].sort()).toEqual(
          [
            "b.jpg",
            "b.jpg.thumb",
            "old.jpg",
            "old.jpg.thumb",
            "recent.jpg",
            "recent.jpg.thumb",
          ].sort(),
        )
        const attachments = await scratch.a.client.execute<{ path: string }>(
          sql`SELECT "originPath" AS path FROM "Attachment"`,
        )
        expect(attachments.rows.map((row) => row.path)).toEqual(["kept.jpg"])
      })

      test("deletes more rows than one batch, in batches", async () => {
        await scratch.a.client.execute(sql`
          INSERT INTO "Message"
            ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
             "messageType", "contentType", "senderType", "type", "text")
          SELECT ${newId()}::bigint + g, ${at(500)}::timestamptz + (g || ' minutes')::interval,
                 ${conversationId}::bigint, ${contactInboxId}::bigint, ${workspaceId}::bigint,
                 'incoming', 'text', 'contact', 'message', 'bulk'
          FROM generate_series(1, 450) AS g
        `)
        nextId += 500
        await compressAll()

        await repository.hardDeleteAllByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })

        expect(await messageIds("a")).toEqual([])
      })

      test("two contact inboxes sharing a conversation: purging both leaves no row and keeps the floors", async () => {
        const second = createId()
        for (const key of ["a", "b"] as const) {
          await seed(key, [
            { at: at(40) },
            { at: at(3) },
            { at: at(41), contactInboxId: second },
            { at: at(2), contactInboxId: second },
          ])
        }

        await repository.hardDeleteAllByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })
        await repository.hardDeleteAllByContactInbox({
          contactInboxId: second,
          conversationIds,
          workspaceId,
        })

        expect(await messageIds("a")).toEqual([])
        expect(await messageIds("b")).toEqual([])
        const floors = await scratch.b.client.execute(
          sql`SELECT 1 FROM "ConversationMessageFloor"`,
        )
        expect(floors.rows).toHaveLength(1)
      })

      test("same-instant rows past one batch are all deleted (the batch cursor moves by id)", async () => {
        await scratch.a.client.execute(sql`
          INSERT INTO "Message"
            ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
             "messageType", "contentType", "senderType", "type", "text")
          SELECT ${newId()}::bigint + g, ${at(20)}::timestamptz,
                 ${conversationId}::bigint, ${contactInboxId}::bigint, ${workspaceId}::bigint,
                 'incoming', 'text', 'contact', 'message', 'same'
          FROM generate_series(1, 450) AS g
        `)
        nextId += 500

        await repository.hardDeleteAllByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })

        expect(await messageIds("a")).toEqual([])
      })

      test("rows another writer deletes between the read and the delete are not an error", async () => {
        const [first, second] = await seed("a", [{ at: at(9) }, { at: at(8) }])
        hooks.beforeTransaction = async () => {
          await scratch.a.client.execute(
            sql`DELETE FROM "Message" WHERE "id" = ANY(${sql.param([first, second])}::bigint[])`,
          )
        }

        await expect(
          repository.hardDeleteAllByContactInbox({
            contactInboxId,
            conversationIds,
            workspaceId,
          }),
        ).resolves.toEqual({ attachmentPaths: [] })
        expect(await messageIds("a")).toEqual([])
      })

      test("a row under a conversation that is not in the list is still listed and deleted (the list only plans floors)", async () => {
        await seed("a", [{ at: at(10), text: "dm" }])
        await seed("a", [
          { at: at(8), conversationId: otherConversationId, text: "elsewhere" },
        ])

        const listed = await repository.listIncomingTextsByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })
        await repository.hardDeleteAllByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })

        expect(listed).toEqual(["elsewhere", "dm"])
        expect(await messageIds("a")).toEqual([])
      })

      test("listIncomingTextsByContactInbox returns every incoming text, however old, newest first across databases", async () => {
        await seed("a", [
          { at: at(400), text: "a-400" },
          { at: at(5), text: "a-5" },
          { at: at(1), text: "removed", deleted: true },
          { at: at(3), text: "out", messageType: "outgoing" },
          { at: at(4), text: null },
          { at: at(6), text: "other", contactInboxId: otherContactInboxId },
        ])
        await seed("b", [
          { at: "1970-01-01T00:00:07.000000Z", text: "b-1970" },
          { at: at(100), text: "b-100" },
          { at: at(2), text: "b-2" },
        ])
        await compressAll()

        const all = await repository.listIncomingTextsByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })
        const limited = await repository.listIncomingTextsByContactInbox({
          contactInboxId,
          conversationIds,
          limit: 2,
          workspaceId,
        })
        const since = await repository.listIncomingTextsByContactInbox({
          contactInboxId,
          conversationIds,
          sinceTime: new Date(NOW.getTime() - 50 * DAY_MS),
          workspaceId,
        })

        expect(all).toEqual(["b-2", "a-5", "b-100", "a-400", "b-1970"])
        expect(limited).toEqual(["b-2", "a-5"])
        expect(since).toEqual(["b-2", "a-5"])
      })

      test("listIncomingTextsByContactInbox pages past one batch without skipping or repeating", async () => {
        await scratch.a.client.execute(sql`
          INSERT INTO "Message"
            ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
             "messageType", "contentType", "senderType", "type", "text")
          SELECT ${newId()}::bigint + g, ${at(300)}::timestamptz + (g || ' minutes')::interval,
                 ${conversationId}::bigint, ${contactInboxId}::bigint, ${workspaceId}::bigint,
                 'incoming', 'text', 'contact', 'message', 'm' || g
          FROM generate_series(1, 1250) AS g
        `)
        nextId += 1300

        const texts = await repository.listIncomingTextsByContactInbox({
          contactInboxId,
          conversationIds,
          workspaceId,
        })

        expect(texts).toHaveLength(1250)
        expect(texts[0]).toBe("m1250")
        expect(texts.at(-1)).toBe("m1")
        expect(new Set(texts).size).toBe(1250)
      })

      test("hasIncomingBefore sees an earlier incoming message older than anything else, on a database that is not the newest", async () => {
        const [before] = await seed("a", [
          { at: at(1), id: "9000000000000001" },
        ])
        await seed("b", [{ at: at(500) }])
        await compressAll()

        await expect(
          repository.hasIncomingBefore({
            before: { createdAt: at(1), id: before as string },
            contactInboxId,
            conversationId,
            workspaceId,
          }),
        ).resolves.toBe(true)
      })

      test("hasIncomingBefore is false with no earlier direct incoming message (a comment, an outgoing, a later message and another inbox do not count)", async () => {
        const [before] = await seed("a", [
          { at: at(1), id: "9000000000000002" },
        ])
        await seed("a", [
          { at: at(30), type: "comment" },
          { at: at(31), messageType: "outgoing" },
          { at: at(0, 500) },
          { at: at(40), contactInboxId: otherContactInboxId },
        ])
        await seed("b", [{ at: at(60), workspaceId: otherWorkspaceId }])
        await compressAll()

        await expect(
          repository.hasIncomingBefore({
            before: { createdAt: at(1), id: before as string },
            contactInboxId,
            conversationId,
            workspaceId,
          }),
        ).resolves.toBe(false)
      })

      test("hasIncomingBefore orders the same instant by id", async () => {
        const instant = at(2)
        await seed("a", [{ at: instant, id: "9000000000000010" }])

        const query = (id: string) =>
          repository.hasIncomingBefore({
            before: { createdAt: instant, id },
            contactInboxId,
            conversationId,
            workspaceId,
          })

        await expect(query("9000000000000011")).resolves.toBe(true)
        await expect(query("9000000000000010")).resolves.toBe(false)
      })
    })

    test("floors trusted: a database with none of the contact's conversations is not touched", async () => {
      await seed("a", [{ at: at(10) }])
      await seed("b", [{ at: at(5), conversationId: otherConversationId }])

      await repository.listIncomingTextsByContactInbox({
        contactInboxId,
        conversationIds: [conversationId],
        workspaceId,
      })
      await repository.hardDeleteAllByContactInbox({
        contactInboxId,
        conversationIds: [conversationId],
        workspaceId,
      })

      expect(readClients).not.toContain("b")
      expect(readClients).toContain("a")
    })

    test.each([
      [
        "listIncomingTextsByContactInbox",
        () =>
          repository.listIncomingTextsByContactInbox({
            contactInboxId,
            conversationIds: [conversationId],
            workspaceId,
          }),
      ],
      [
        "hardDeleteAllByContactInbox",
        () =>
          repository.hardDeleteAllByContactInbox({
            contactInboxId,
            conversationIds: [conversationId],
            workspaceId,
          }),
      ],
      [
        "hasIncomingBefore",
        () =>
          repository.hasIncomingBefore({
            before: { createdAt: at(1), id: "1" },
            contactInboxId,
            conversationId,
            workspaceId,
          }),
      ],
    ])("%s fails closed when a database cannot be planned", async (_name, call) => {
      unavailable.fail = true

      await expect(call()).rejects.toSatisfy(isMessageStorageError)
    })

    describe("hasIncomingBefore plans", () => {
      /** Weekly rows for two years on another contact inbox: ~104 chunks to be (not) planned. */
      const seedManyChunks = async () => {
        await scratch.a.client.execute(sql`
          INSERT INTO "Message"
            ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
             "messageType", "contentType", "senderType", "type", "text")
          SELECT ${newId()}::bigint + g, now() - (g * 7 || ' days')::interval,
                 ${otherConversationId}::bigint, ${otherContactInboxId}::bigint,
                 ${workspaceId}::bigint, 'incoming', 'text', 'contact', 'message', 'x'
          FROM generate_series(1, 104) AS g
        `)
        nextId += 200
        await compressAll()
      }

      const plannedChunks = async (window: {
        lower: Date | null
        upper: Date | null
      }): Promise<{
        chunks: number
        planningMs: number
        executionMs: number
      }> => {
        const query = buildEarlierIncomingWindowQuery(
          scratch.a.client,
          window,
          {
            before: { createdAt: at(0), id: "9000000000000099" },
            contactInboxId,
            conversationId: otherConversationId,
            workspaceId,
          },
        ).toSQL()
        const result = await scratch.a.pool.query(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${query.sql}`,
          query.params as unknown[],
        )
        const plan = result.rows[0]["QUERY PLAN"][0] as {
          "Execution Time": number
          "Planning Time": number
        }
        const text = JSON.stringify(plan)
        return {
          chunks: new Set(
            text.match(/(?<!compress)_hyper_\d+_\d+_chunk/g) ?? [],
          ).size,
          executionMs: plan["Execution Time"],
          planningMs: plan["Planning Time"],
        }
      }

      test("the common answer reads the newest window only, and a floor bounds the 'no earlier message' answer", async () => {
        await seedManyChunks()
        const anchor = new Date(at(0))
        const unbounded = planWindows({ anchor, lowerLimit: null })
        const floor = new Date(NOW.getTime() - 10 * DAY_MS)
        const floored = planWindows({ anchor, lowerLimit: floor })

        const newestWindow = await plannedChunks(unbounded[0] as never)
        const lastUnboundedWindow = await plannedChunks(
          unbounded.at(-1) as never,
        )
        const lastFlooredWindow = await plannedChunks(floored.at(-1) as never)

        expect(newestWindow.chunks).toBeLessThanOrEqual(2)
        expect(lastFlooredWindow.chunks).toBeLessThanOrEqual(3)
        expect(lastUnboundedWindow.chunks).toBeGreaterThan(
          lastFlooredWindow.chunks,
        )
      })
    })
  },
)
