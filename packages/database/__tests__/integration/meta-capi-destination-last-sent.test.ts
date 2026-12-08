// @vitest-environment node

/**
 * The stored "last sent" of a Conversions API destination (`capiLastSentAt` on
 * the three integration tables) against a real database: the once-a-minute
 * throttle of the live write and the never-backwards bulk advance of the
 * backfill. Every test runs in a transaction that is rolled back. Opt-in:
 * skipped unless `DATABASE_URL` points at a reachable database that has the
 * conversions migrations applied (`pnpm --filter @chatbotx.io/database test:db`).
 */

import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { integrationByChannel } from "../../src/repositories/meta-capi-destination/channels"
import { metaCapiDestinationRepository } from "../../src/repositories/meta-capi-destination/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const withRolledBackTransaction = async (
  db: DatabaseClient,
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

const BASE = new Date("2026-12-04T12:00:00.000Z")
const at = (seconds: number) => new Date(BASE.getTime() + seconds * 1000)

describe.skipIf(!databaseUrl)("destination last sent", () => {
  let client: Client
  let db: DatabaseClient
  let counter = 0

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  const seedWorkspace = async (tx: DatabaseClient) => {
    counter += 1
    const suffix = `${Date.now()}-${counter}`
    const [owner] = await tx
      .insert(schema.userModel)
      .values({ email: `capi-last-sent-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const [workspace] = await tx
      .insert(schema.workspaceModel)
      .values({ name: `capi-last-sent-${suffix}`, ownerId: owner.id })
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
        sourceId: `capi-last-sent-${Date.now()}-${counter}`,
        workspaceId,
      })
      .returning({ id: schema.inboxModel.id })
    return inbox.id
  }

  const seedMessenger = async (tx: DatabaseClient, workspaceId: string) => {
    const inboxId = await seedInbox(tx, workspaceId)
    counter += 1
    const [integration] = await tx
      .insert(schema.integrationMessengerModel)
      .values({
        auth: {},
        conversationStarters: [],
        persistentMenus: [],
        personas: [],
        pageId: `page-${Date.now()}-${counter}`,
        name: `Page ${counter}`,
        workspaceId,
        inboxId,
      })
      .returning({ id: schema.integrationMessengerModel.id })
    return integration.id
  }

  const seedWhatsapp = async (tx: DatabaseClient, workspaceId: string) => {
    const inboxId = await seedInbox(tx, workspaceId)
    counter += 1
    const [integration] = await tx
      .insert(schema.integrationWhatsappModel)
      .values({
        auth: {},
        phoneNumberId: `pn-${Date.now()}-${counter}`,
        wabaId: "waba-1",
        businessId: "biz-1",
        name: `WA ${counter}`,
        displayPhoneNumber: "+84 90",
        workspaceId,
        inboxId,
      })
      .returning({ id: schema.integrationWhatsappModel.id })
    return integration.id
  }

  const storedOf = async (
    tx: DatabaseClient,
    channel: MetaCapiChannel,
    integrationId: string,
  ): Promise<Date | null> => {
    const table = integrationByChannel[channel]
    const [row] = await tx
      .select({ lastSentAt: table.capiLastSentAt })
      .from(table)
      .where(eq(table.id, integrationId))
    return row?.lastSentAt ?? null
  }

  describe("touchLastSent", () => {
    test("sets the first value, then writes at most once a minute, and never goes back", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const integrationId = await seedMessenger(tx, workspaceId)
        const touch = (sentAt: Date) =>
          metaCapiDestinationRepository.touchLastSent(
            { workspaceId, channel: "messenger", integrationId, sentAt },
            tx,
          )

        await touch(at(0))
        expect(await storedOf(tx, "messenger", integrationId)).toEqual(at(0))

        // Inside the minute: a no-op.
        await touch(at(30))
        await touch(at(60))
        expect(await storedOf(tx, "messenger", integrationId)).toEqual(at(0))

        // Past the minute: advances to the new event's time.
        await touch(at(61))
        expect(await storedOf(tx, "messenger", integrationId)).toEqual(at(61))

        // An older event (a retry finishing late) never moves it back.
        await touch(at(-3600))
        expect(await storedOf(tx, "messenger", integrationId)).toEqual(at(61))
      })
    })

    test("lets a send through the throttle when the last test failed after the stored send", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const integrationId = await seedMessenger(tx, workspaceId)
        const touch = (sentAt: Date) =>
          metaCapiDestinationRepository.touchLastSent(
            { workspaceId, channel: "messenger", integrationId, sentAt },
            tx,
          )

        await touch(at(0))
        await metaCapiDestinationRepository.updateSetupAudit(
          {
            workspaceId,
            channel: "messenger",
            integrationId,
            values: { capiLastTestedAt: at(20) },
          },
          tx,
        )

        // Newer than the stored send and the test: not throttled.
        await touch(at(40))
        expect(await storedOf(tx, "messenger", integrationId)).toEqual(at(40))

        // The test no longer follows the stored send: throttled again.
        await touch(at(50))
        expect(await storedOf(tx, "messenger", integrationId)).toEqual(at(40))
      })
    })

    test("writes the integration table of the channel, scoped to the workspace", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const otherWorkspaceId = await seedWorkspace(tx)
        const whatsappId = await seedWhatsapp(tx, workspaceId)

        await metaCapiDestinationRepository.touchLastSent(
          {
            workspaceId: otherWorkspaceId,
            channel: "whatsapp",
            integrationId: whatsappId,
            sentAt: at(0),
          },
          tx,
        )
        expect(await storedOf(tx, "whatsapp", whatsappId)).toBeNull()

        await metaCapiDestinationRepository.touchLastSent(
          {
            workspaceId,
            channel: "whatsapp",
            integrationId: whatsappId,
            sentAt: at(0),
          },
          tx,
        )
        expect(await storedOf(tx, "whatsapp", whatsappId)).toEqual(at(0))
      })
    })
  })

  describe("advanceLastSent", () => {
    test("moves each destination to its newest time in one call, with GREATEST semantics across channels", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const ahead = await seedMessenger(tx, workspaceId)
        const behind = await seedMessenger(tx, workspaceId)
        const empty = await seedMessenger(tx, workspaceId)
        const whatsapp = await seedWhatsapp(tx, workspaceId)
        await metaCapiDestinationRepository.advanceLastSent(
          [
            {
              workspaceId,
              channel: "messenger",
              integrationId: ahead,
              sentAt: at(5000),
            },
            {
              workspaceId,
              channel: "messenger",
              integrationId: behind,
              sentAt: at(100),
            },
          ],
          tx,
        )

        await metaCapiDestinationRepository.advanceLastSent(
          [
            // The same destination twice in one batch: the newest wins.
            {
              workspaceId,
              channel: "messenger",
              integrationId: ahead,
              sentAt: at(10),
            },
            {
              workspaceId,
              channel: "messenger",
              integrationId: behind,
              sentAt: at(200),
            },
            {
              workspaceId,
              channel: "messenger",
              integrationId: behind,
              sentAt: at(300),
            },
            {
              workspaceId,
              channel: "messenger",
              integrationId: empty,
              sentAt: at(7),
            },
            {
              workspaceId,
              channel: "whatsapp",
              integrationId: whatsapp,
              sentAt: at(9),
            },
          ],
          tx,
        )

        // Older than the stored value: untouched.
        expect(await storedOf(tx, "messenger", ahead)).toEqual(at(5000))
        expect(await storedOf(tx, "messenger", behind)).toEqual(at(300))
        expect(await storedOf(tx, "messenger", empty)).toEqual(at(7))
        expect(await storedOf(tx, "whatsapp", whatsapp)).toEqual(at(9))
      })
    })

    test("does not write another workspace's integration, and an empty list is a no-op", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const otherWorkspaceId = await seedWorkspace(tx)
        const integrationId = await seedMessenger(tx, workspaceId)

        await metaCapiDestinationRepository.advanceLastSent([], tx)
        await metaCapiDestinationRepository.advanceLastSent(
          [
            {
              workspaceId: otherWorkspaceId,
              channel: "messenger",
              integrationId,
              sentAt: at(1),
            },
          ],
          tx,
        )

        expect(await storedOf(tx, "messenger", integrationId)).toBeNull()
      })
    })
  })
})
