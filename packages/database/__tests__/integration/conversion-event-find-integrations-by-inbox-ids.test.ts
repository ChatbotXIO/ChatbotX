// @vitest-environment node

/**
 * `findIntegrationsByInboxIds` (the inverse of `findInboxIds`) against a real
 * PostgreSQL: one `UNION ALL` over the three ads-eligible integration tables,
 * workspace-scoped, unknown ids absent.
 *
 * Every case runs in a transaction that is rolled back. Skipped unless
 * `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db:parallel <file>`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { conversionEventRepository as repository } from "../../src/repositories/conversion-event/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedInbox,
  seedMessengerIntegration,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

let counter = 0

/** A workspace with one inbox + integration per ads-eligible channel. */
const seedWorkspace = async (tx: DatabaseClient) => {
  counter += 1
  const suffix = `${Date.now()}-${counter}`
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "find-by-inbox",
    suffix,
  })
  const inbox = (channel: string, name: string) =>
    seedInbox(tx, {
      name,
      channel,
      sourceId: `${name}-${suffix}`,
      workspaceId,
    })

  const whatsappInboxId = await inbox("whatsapp", "wa")
  const [whatsapp] = await tx
    .insert(schema.integrationWhatsappModel)
    .values({
      auth: {},
      phoneNumberId: `pn-${suffix}`,
      wabaId: "waba-1",
      businessId: "biz-1",
      name: "WA",
      displayPhoneNumber: "+84 90 000",
      workspaceId,
      inboxId: whatsappInboxId,
    })
    .returning({ id: schema.integrationWhatsappModel.id })

  const messengerInboxId = await inbox("messenger", "ms")
  const messengerId = await seedMessengerIntegration(tx, {
    pageId: `page-${suffix}`,
    name: "Page",
    workspaceId,
    inboxId: messengerInboxId,
  })

  const instagramInboxId = await inbox("instagram", "ig")
  const [instagram] = await tx
    .insert(schema.integrationInstagramModel)
    .values({
      auth: {},
      igId: `ig-${suffix}`,
      pageId: `igpage-${suffix}`,
      name: "IG",
      username: "my_ig",
      type: "facebook",
      conversationStarters: [],
      persistentMenus: [],
      workspaceId,
      inboxId: instagramInboxId,
    })
    .returning({ id: schema.integrationInstagramModel.id })

  // A webchat inbox has no integration in any of the three tables.
  const webchatInboxId = await inbox("webchat", "web")

  return {
    workspaceId,
    whatsapp: { inboxId: whatsappInboxId, integrationId: whatsapp?.id ?? "" },
    messenger: { inboxId: messengerInboxId, integrationId: messengerId },
    instagram: {
      inboxId: instagramInboxId,
      integrationId: instagram?.id ?? "",
    },
    webchatInboxId,
  }
}

const inboxIntegration = (seeded: {
  inboxId: string
  integrationId: string
}) => ({
  id: seeded.inboxId,
  integrationId: seeded.integrationId,
})

describe.skipIf(!databaseUrl)(
  "conversionEventRepository.findIntegrationsByInboxIds",
  () => {
    let client: Client
    let db: DatabaseClient

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl ?? undefined })
      await client.connect()
      db = drizzle({ client, schema, relations }) as unknown as DatabaseClient
    })

    afterAll(async () => {
      await client.end()
    })

    test("maps inboxes of all three channels to their integration in one call", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const seed = await seedWorkspace(tx)

        const rows = await repository.findIntegrationsByInboxIds(
          {
            workspaceId: seed.workspaceId,
            inboxIds: [
              seed.whatsapp.inboxId,
              seed.messenger.inboxId,
              seed.instagram.inboxId,
            ],
          },
          tx,
        )

        expect(
          [...rows].sort((a, b) => a.channel.localeCompare(b.channel)),
        ).toEqual([
          { channel: "instagram", ...inboxIntegration(seed.instagram) },
          { channel: "messenger", ...inboxIntegration(seed.messenger) },
          { channel: "whatsapp", ...inboxIntegration(seed.whatsapp) },
        ])
      })
    })

    test("returns only the asked inboxes, and omits unknown ids and inboxes without an integration", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const seed = await seedWorkspace(tx)

        const rows = await repository.findIntegrationsByInboxIds(
          {
            workspaceId: seed.workspaceId,
            inboxIds: [
              seed.messenger.inboxId,
              seed.webchatInboxId,
              "9223372036854775000",
            ],
          },
          tx,
        )

        expect(rows).toEqual([
          { channel: "messenger", ...inboxIntegration(seed.messenger) },
        ])
      })
    })

    test("never resolves another workspace's inbox", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const mine = await seedWorkspace(tx)
        const theirs = await seedWorkspace(tx)

        const rows = await repository.findIntegrationsByInboxIds(
          {
            workspaceId: mine.workspaceId,
            inboxIds: [theirs.whatsapp.inboxId, theirs.messenger.inboxId],
          },
          tx,
        )

        expect(rows).toEqual([])
      })
    })

    test("an empty list is an empty result, not every inbox", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const seed = await seedWorkspace(tx)

        await expect(
          repository.findIntegrationsByInboxIds(
            { workspaceId: seed.workspaceId, inboxIds: [] },
            tx,
          ),
        ).resolves.toEqual([])
      })
    })
  },
)
