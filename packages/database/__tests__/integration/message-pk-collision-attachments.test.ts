// @vitest-environment node

/**
 * `Message` is unique on `(id, createdAt)`, but TimescaleDB does not enforce
 * that on a COMPRESSED chunk: a second row with an occupied pair is stored
 * beside the first (history imports wrote such "twins" in other workspaces and
 * conversations). What the code guarantees for them: attachments are written to
 * the twin of their own workspace and conversation, and every attachment read
 * (rows and counts) is scoped by workspace and conversation, so a conversation
 * only ever shows its own attachments.
 *
 * Runs on a scratch database next to `DATABASE_URL` (never the configured one):
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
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

const CREATED_AT = new Date("2001-03-03T03:03:03.000Z")

type Twin = { workspaceId: string; conversationId: string; attachments: number }

describe.skipIf(!databaseUrl)(
  "twin messages with one (id, createdAt) on a compressed chunk",
  () => {
    let scratch: ScratchMessageDatabase
    let repository: ShardedMessageRepository
    const id = createId()
    const workspaceA = createId()
    const workspaceB = createId()
    const twins: Record<"a" | "b" | "sameWorkspace", Twin> = {
      a: {
        workspaceId: workspaceA,
        conversationId: createId(),
        attachments: 2,
      },
      b: {
        workspaceId: workspaceB,
        conversationId: createId(),
        attachments: 1,
      },
      sameWorkspace: {
        workspaceId: workspaceA,
        conversationId: createId(),
        attachments: 3,
      },
    }

    const insertTwin = (twin: Twin) =>
      scratch.pool.query(
        `INSERT INTO "Message" (id, "createdAt", "workspaceId", "conversationId", "contactInboxId", "sourceId", "messageType", "contentType", "senderType", type)
         VALUES ($1, $2, $3, $4, $5, $6, 'incoming', 'text', 'contact', 'message')
         ON CONFLICT ("contactInboxId", "sourceId", "createdAt") DO NOTHING`,
        [
          id,
          CREATED_AT,
          twin.workspaceId,
          twin.conversationId,
          createId(),
          `mid-${createId()}`,
        ],
      )

    const attachmentsOf = (twin: Twin) =>
      Array.from({ length: twin.attachments }, (_, index) => ({
        id: createId(),
        workspaceId: twin.workspaceId,
        conversationId: twin.conversationId,
        messageId: id,
        messageCreatedAt: CREATED_AT,
        fileType: "image" as const,
        mimeType: "image/jpeg",
        originPath: `https://example.test/${twin.conversationId}/${index}.jpg`,
        size: 0,
      }))

    const messageOf = (twin: Twin) =>
      repository.findById({
        id,
        createdAt: CREATED_AT,
        workspaceId: twin.workspaceId,
        conversationId: twin.conversationId,
      })

    beforeAll(async () => {
      scratch = await createScratchMessageDatabase("pk_twins")
      const { client } = scratch
      repository = new ShardedMessageRepository({
        getShardForWrite: () => Promise.resolve(client),
        discoverReadableShards: () =>
          Promise.resolve({
            readable: [{ shard: { id: "local" }, client }],
            unavailable: [],
          }),
        getShardsForTimeRange: () =>
          Promise.resolve([{ shard: { id: "local" } }]),
        getWriteShardInfo: () => Promise.resolve(null),
        withShardClientForRead: (
          _shard: unknown,
          run: (db: typeof client) => Promise<unknown>,
        ) => run(client),
      } as never)

      // The twins reach the compressed chunk the way the importers wrote them
      // (ON CONFLICT on the dedup index, so no primary-key check is made); the
      // chunk is compressed again after each, as an uncompressed row would be
      // checked against the key.
      for (const twin of [twins.a, twins.b, twins.sameWorkspace]) {
        await insertTwin(twin)
        await scratch.pool.query(
          `SELECT compress_chunk(c, true) FROM show_chunks('"Message"') c`,
        )
      }
      for (const twin of Object.values(twins)) {
        await repository.bulkCreateAttachments(attachmentsOf(twin))
      }
    })

    afterAll(async () => {
      await scratch.drop()
    })

    test("bulkCreateAttachments writes each attachment under its own workspace and conversation", async () => {
      for (const twin of Object.values(twins)) {
        const { rows } = await scratch.pool.query<{ originPath: string }>(
          `SELECT "originPath" FROM "Attachment" WHERE "workspaceId" = $1 AND "conversationId" = $2`,
          [twin.workspaceId, twin.conversationId],
        )
        expect(rows).toHaveLength(twin.attachments)
        for (const stored of rows) {
          expect(stored.originPath).toContain(twin.conversationId)
        }
      }
      const { rows: all } = await scratch.pool.query<{ count: string }>(
        `SELECT count(*) FROM "Attachment" WHERE "messageId" = $1`,
        [id],
      )
      expect(Number(all[0].count)).toBe(6)
    })

    test.each([
      "a",
      "b",
      "sameWorkspace",
    ] as const)("the conversation of twin %s shows only its own attachment rows", async (name) => {
      const twin = twins[name]
      const message = await messageOf(twin)

      expect(message?.conversationId).toBe(twin.conversationId)
      expect(message?.attachments).toHaveLength(twin.attachments)
      for (const attachment of message?.attachments ?? []) {
        expect(attachment.workspaceId).toBe(twin.workspaceId)
        expect(attachment.conversationId).toBe(twin.conversationId)
      }
    })

    test.each([
      "a",
      "b",
      "sameWorkspace",
    ] as const)("the conversation of twin %s counts only its own attachments", async (name) => {
      const twin = twins[name]
      const [message] = await repository.findLastByConversation(
        twin.conversationId,
        {
          workspaceId: twin.workspaceId,
          sinceTime: new Date(CREATED_AT.getTime() - 1000),
          limit: 5,
          attachmentCountOnly: true,
        },
      )

      expect(message.attachmentCount).toBe(twin.attachments)
    })
  },
)
