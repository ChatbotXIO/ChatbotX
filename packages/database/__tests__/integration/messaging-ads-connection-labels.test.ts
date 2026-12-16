// @vitest-environment node

/**
 * `messagingAdsConnectionRepository.listForWorkspaceWithLabels` against Postgres:
 * every connection of the workspace (invalid ones too) with its channel
 * integration's label columns, in a single statement, scoped to the workspace.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { messagingAdsConnectionRepository } from "../../src/repositories/messaging-ads-connection/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

let counter = 0

describe.skipIf(!databaseUrl)(
  "listForWorkspaceWithLabels against Postgres",
  () => {
    let client: Client
    let statements: string[]

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const run = async (fn: (tx: DatabaseClient) => Promise<void>) => {
      const database = drizzle({
        client,
        schema,
        relations,
        logger: { logQuery: (query: string) => statements.push(query) },
      })
      try {
        await database.transaction(async (tx) => {
          await fn(tx)
          throw new RollbackSignal()
        })
      } catch (error) {
        if (!(error instanceof RollbackSignal)) {
          throw error
        }
      }
    }

    const seedWorkspace = async (tx: DatabaseClient) => {
      counter += 1
      const suffix = `${Date.now()}-${counter}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({ email: `ads-labels-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [workspace] = await tx
        .insert(schema.workspaceModel)
        .values({ name: `ads-labels-${suffix}`, ownerId: owner.id })
        .returning({ id: schema.workspaceModel.id })
      return workspace.id
    }

    const seedInbox = async (tx: DatabaseClient, workspaceId: string) => {
      counter += 1
      const [inbox] = await tx
        .insert(schema.inboxModel)
        .values({
          name: `inbox-${counter}`,
          channel: "webchat",
          sourceId: `ads-labels-${Date.now()}-${counter}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      return inbox.id
    }

    const seedAllChannels = async (tx: DatabaseClient, workspaceId: string) => {
      counter += 1
      const auth = { ciphertext: "x" }
      const [whatsapp] = await tx
        .insert(schema.integrationWhatsappModel)
        .values({
          auth: {},
          phoneNumberId: `pn-${Date.now()}-${counter}`,
          wabaId: "waba-1",
          businessId: "biz-1",
          name: "WA name",
          displayPhoneNumber: "+84 90 000",
          workspaceId,
          inboxId: await seedInbox(tx, workspaceId),
        })
        .returning({ id: schema.integrationWhatsappModel.id })
      const [messenger] = await tx
        .insert(schema.integrationMessengerModel)
        .values({
          auth: {},
          conversationStarters: [],
          persistentMenus: [],
          personas: [],
          pageId: `page-${Date.now()}-${counter}`,
          name: "My Page",
          workspaceId,
          inboxId: await seedInbox(tx, workspaceId),
        })
        .returning({ id: schema.integrationMessengerModel.id })
      const [instagram] = await tx
        .insert(schema.integrationInstagramModel)
        .values({
          auth: {},
          igId: `ig-${Date.now()}-${counter}`,
          pageId: `igpage-${Date.now()}-${counter}`,
          name: "IG name",
          username: "my_ig",
          type: "instagram",
          conversationStarters: [],
          persistentMenus: [],
          workspaceId,
          inboxId: await seedInbox(tx, workspaceId),
        })
        .returning({ id: schema.integrationInstagramModel.id })
      await tx.insert(schema.messagingAdsConnectionModel).values([
        {
          id: `${Date.now()}1${counter}`,
          workspaceId,
          channel: "whatsapp",
          integrationWhatsappId: whatsapp.id,
          auth,
          status: "active",
        },
        {
          id: `${Date.now()}2${counter}`,
          workspaceId,
          channel: "messenger",
          integrationMessengerId: messenger.id,
          auth,
          status: "invalid",
        },
        {
          id: `${Date.now()}3${counter}`,
          workspaceId,
          channel: "instagram",
          integrationInstagramId: instagram.id,
          auth,
          status: "active",
        },
      ])
    }

    test("returns every channel's connection with its label columns in one statement", () => {
      statements = []
      return run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        await seedAllChannels(tx, workspaceId)
        const otherWorkspaceId = await seedWorkspace(tx)
        await seedAllChannels(tx, otherWorkspaceId)

        const before = statements.length
        const rows =
          await messagingAdsConnectionRepository.listForWorkspaceWithLabels(
            workspaceId,
            tx,
          )
        const issued = statements.slice(before)

        expect(issued).toHaveLength(1)
        expect(rows).toHaveLength(3)
        const byChannel = Object.fromEntries(
          rows.map((row) => [row.channel, row]),
        )
        expect(byChannel.whatsapp?.integrationWhatsapp).toEqual({
          name: "WA name",
          displayPhoneNumber: "+84 90 000",
        })
        expect(byChannel.messenger?.integrationMessenger).toEqual({
          name: "My Page",
        })
        expect(byChannel.messenger?.status).toBe("invalid")
        expect(byChannel.instagram?.integrationInstagram).toEqual({
          name: "IG name",
          username: "my_ig",
        })
        expect(byChannel.whatsapp?.integrationMessenger).toBeNull()
      })
    })

    test("a workspace without connections gets an empty list", () => {
      statements = []
      return run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)

        expect(
          await messagingAdsConnectionRepository.listForWorkspaceWithLabels(
            workspaceId,
            tx,
          ),
        ).toEqual([])
      })
    })
  },
)
