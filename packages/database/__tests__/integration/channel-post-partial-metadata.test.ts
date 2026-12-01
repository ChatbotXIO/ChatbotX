// @vitest-environment node

/**
 * `channelPostRepository.savePartialMetadata` against a real database: it keeps
 * an existing permalink, stamps the attempt and never sets `metadataFetchedAt`
 * (a post that is only partly described must stay retryable).
 *
 * Runs only against an explicitly configured local database after the approved
 * migrations were applied: `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { channelPostRepository } from "../../src/repositories/channel-post/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const LINK = "https://www.tiktok.com/@shop/video/1"

describe.skipIf(!databaseUrl)(
  "partial post metadata against a real database",
  () => {
    let client: Client
    let workspaceId: string
    let userId: string
    let inboxId: string

    const unique = () => `partial-${Date.now()}-${Math.random()}`

    const insert = async () => {
      const externalPostId = unique()
      const id = await channelPostRepository.insertBare({
        channel: "tiktok",
        externalPostId,
        inboxId,
        integrationId: "5",
        sourceAccountId: "acct-1",
        workspaceId,
      })
      return id as string
    }

    const row = async (id: string) =>
      (
        await client.query(
          `SELECT "permalink", "metadataFetchedAt", "metadataAttemptedAt" FROM "ChannelPost" WHERE "id" = $1`,
          [id],
        )
      ).rows[0]

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
      const database = drizzle({ client, relations, schema })
      const suffix = `${Date.now()}-${Math.random()}`
      const [user] = await database
        .insert(schema.userModel)
        .values({ email: `post-partial-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      userId = user.id
      const [workspace] = await database
        .insert(schema.workspaceModel)
        .values({ name: `post-partial-${suffix}`, ownerId: user.id })
        .returning({ id: schema.workspaceModel.id })
      workspaceId = workspace.id
      const [inbox] = await database
        .insert(schema.inboxModel)
        .values({
          channel: "tiktok",
          name: "Partial inbox",
          sourceId: `tiktok-partial-${suffix}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      inboxId = inbox.id
    })

    afterAll(async () => {
      if (client) {
        const database = drizzle({ client, relations, schema })
        await database
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
        await database
          .delete(schema.userModel)
          .where(eq(schema.userModel.id, userId))
        await client.end()
      }
    })

    test("stores the link and the attempt but never marks the post described", async () => {
      const id = await insert()

      const written = await channelPostRepository.savePartialMetadata({
        id,
        permalink: LINK,
        workspaceId,
      })

      expect(written).toBe(true)
      const stored = await row(id)
      expect(stored.permalink).toBe(LINK)
      expect(stored.metadataFetchedAt).toBeNull()
      expect(stored.metadataAttemptedAt).not.toBeNull()
    })

    test("keeps a permalink the post already has", async () => {
      const id = await insert()
      await channelPostRepository.savePartialMetadata({
        id,
        permalink: LINK,
        workspaceId,
      })

      await channelPostRepository.savePartialMetadata({
        id,
        permalink: "https://example.test/other",
        workspaceId,
      })

      expect((await row(id)).permalink).toBe(LINK)
    })

    test("a null permalink leaves the column as it was", async () => {
      const id = await insert()

      await channelPostRepository.savePartialMetadata({
        id,
        permalink: null,
        workspaceId,
      })

      expect((await row(id)).permalink).toBeNull()
    })

    test("a post already described is not touched", async () => {
      const id = await insert()
      await channelPostRepository.saveMetadata({
        id,
        metadata: {
          caption: "Real caption",
          mediaType: null,
          permalink: "https://example.test/real",
          publishedAt: null,
          thumbnail: null,
        },
        workspaceId,
      })

      const written = await channelPostRepository.savePartialMetadata({
        id,
        permalink: LINK,
        workspaceId,
      })

      expect(written).toBe(false)
      const stored = await row(id)
      expect(stored.permalink).toBe("https://example.test/real")
      expect(stored.metadataFetchedAt).not.toBeNull()
    })

    test("is scoped to the workspace", async () => {
      const id = await insert()

      const written = await channelPostRepository.savePartialMetadata({
        id,
        permalink: LINK,
        workspaceId: "1",
      })

      expect(written).toBe(false)
      expect((await row(id)).permalink).toBeNull()
    })
  },
)
