// @vitest-environment node

/**
 * The repository methods behind the Conversions services, against a real
 * database. Every test runs in a transaction that is rolled back. Opt-in:
 * skipped unless `DATABASE_URL` points at a reachable database that has the
 * conversions migrations applied (`pnpm --filter @chatbotx.io/database test:db`).
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { adsConversionRuleRepository } from "../../src/repositories/ads-conversion-rule/repository"
import { contactRepository } from "../../src/repositories/contact/repository"
import { contactInboxRepository } from "../../src/repositories/contact-inbox/repository"
import { integrationMessengerRepository } from "../../src/repositories/integration-messenger/repository"
import { metaCapiDestinationRepository } from "../../src/repositories/meta-capi-destination/repository"
import { metaCapiEventRepository } from "../../src/repositories/meta-capi-event/repository"
import { triggerRepository } from "../../src/repositories/trigger/repository"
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

const seedWorkspace = async (tx: DatabaseClient) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
    prefix: "meta-conv-repo",
    suffix,
  })
  return { workspaceId, ownerId, suffix }
}

const seedMessenger = async (
  tx: DatabaseClient,
  workspaceId: string,
  suffix: string,
  overrides: Partial<
    Omit<typeof schema.integrationMessengerModel.$inferInsert, "auth">
  > = {},
) => {
  const inboxId = await seedInbox(tx, {
    name: "messenger",
    channel: "messenger",
    sourceId: `page-${suffix}-${Math.random()}`,
    workspaceId,
  })
  const integrationId = await seedMessengerIntegration(tx, {
    pageId: `page-${suffix}-${Math.random()}`,
    name: "page",
    workspaceId,
    inboxId,
    ...overrides,
  })
  return { inboxId, integrationId }
}

const seedContactInbox = async (
  tx: DatabaseClient,
  input: {
    workspaceId: string
    inboxId: string
    sourceId: string
    lastMessageAt?: Date | null
    referral?: typeof schema.contactInboxModel.$inferInsert.referral
    contactId?: string
  },
) => {
  const contactId =
    input.contactId ??
    (
      await tx
        .insert(schema.contactModel)
        .values({ workspaceId: input.workspaceId })
        .returning({ id: schema.contactModel.id })
    )[0]?.id ??
    ""
  const [row] = await tx
    .insert(schema.contactInboxModel)
    .values({
      inboxId: input.inboxId,
      originalContactId: contactId,
      contactId,
      channel: "messenger",
      source: "messenger",
      sourceId: input.sourceId,
      lastMessageAt: input.lastMessageAt ?? null,
      referral: input.referral ?? null,
    })
    .returning({ id: schema.contactInboxModel.id })
  return { id: row?.id ?? "", contactId }
}

const insertFailedOffline = async (
  tx: DatabaseClient,
  ref: { workspaceId: string; integrationId: string },
  overrides: Partial<typeof schema.metaCapiEventModel.$inferInsert> = {},
) => {
  const row = await metaCapiEventRepository.insertIgnoreDuplicate(
    {
      workspaceId: ref.workspaceId,
      channel: "messenger",
      integrationId: ref.integrationId,
      contactInboxId: null,
      eventName: "Purchase",
      actionSource: "physical_store",
      userData: { em: ["hash"] },
      source: "offline",
      sourceKey: `offline:${ref.integrationId}:${Math.random()}`,
      occurredAt: new Date(),
      capiStatus: "failed",
      capiError: "boom",
      attempt: 2,
      ...overrides,
    },
    tx,
  )
  return row?.id ?? ""
}

describe.skipIf(!databaseUrl)("Conversions repositories", () => {
  let client: Client
  let db: DatabaseClient

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, schema, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  describe("metaCapiDestinationRepository", () => {
    test("lists the workspace's integrations with their connection columns and never a token", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const connected = await seedMessenger(tx, workspaceId, suffix, {
          datasetId: "ds-1",
          hasCapiScope: true,
          capiAccessToken: { iv: "x", data: "y", tag: "z" } as never,
        })
        const bare = await seedMessenger(tx, workspaceId, suffix)
        const other = await seedWorkspace(tx)
        await seedMessenger(tx, other.workspaceId, other.suffix)

        const rows = await metaCapiDestinationRepository.listByWorkspace(
          workspaceId,
          tx,
        )

        expect(rows.map((row) => row.integrationId).sort()).toEqual(
          [connected.integrationId, bare.integrationId].sort(),
        )
        const row = rows.find(
          (r) => r.integrationId === connected.integrationId,
        )
        expect(row).toMatchObject({
          channel: "messenger",
          inboxId: connected.inboxId,
          datasetId: "ds-1",
          hasCapiAccessToken: true,
          hasCapiScope: true,
          capiDisconnectedAt: null,
        })
        expect(JSON.stringify(rows)).not.toContain("iv")
      }))

    test("findByInbox is scoped to the workspace and the channel", () =>
      withRolledBackTransaction(db, async (tx) => {
        const a = await seedWorkspace(tx)
        const b = await seedWorkspace(tx)
        const mine = await seedMessenger(tx, a.workspaceId, a.suffix)

        const own = await metaCapiDestinationRepository.findByInbox(
          {
            channel: "messenger",
            workspaceId: a.workspaceId,
            inboxId: mine.inboxId,
          },
          tx,
        )
        const crossWorkspace = await metaCapiDestinationRepository.findByInbox(
          {
            channel: "messenger",
            workspaceId: b.workspaceId,
            inboxId: mine.inboxId,
          },
          tx,
        )
        const wrongChannel = await metaCapiDestinationRepository.findByInbox(
          {
            channel: "whatsapp",
            workspaceId: a.workspaceId,
            inboxId: mine.inboxId,
          },
          tx,
        )

        expect(own?.integrationId).toBe(mine.integrationId)
        expect(crossWorkspace).toBeNull()
        expect(wrongChannel).toBeNull()
      }))

    test("lockForCreate reports the disconnect marker and the dataset, and is scoped to the workspace", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const pageId = `page-lock-${suffix}`
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix, {
          datasetId: "ds-9",
          pageId,
        })
        const ref = {
          channel: "messenger" as const,
          workspaceId,
          integrationId,
        }

        expect(
          await metaCapiDestinationRepository.lockForCreate(ref, tx),
        ).toEqual({
          isDisconnected: false,
          datasetId: "ds-9",
          metaResourceId: pageId,
          orderEventDedup: "oncePerOrder",
        })
        await tx
          .update(schema.workspaceModel)
          .set({ orderEventDedup: "perSource" })
          .where(eq(schema.workspaceModel.id, workspaceId))
        expect(
          await metaCapiDestinationRepository.lockForCreate(ref, tx),
        ).toMatchObject({ orderEventDedup: "perSource" })
        await tx
          .update(schema.integrationMessengerModel)
          .set({ capiDisconnectedAt: new Date() })
          .where(eq(schema.integrationMessengerModel.id, integrationId))
        expect(
          await metaCapiDestinationRepository.lockForCreate(ref, tx),
        ).toMatchObject({
          isDisconnected: true,
        })
        expect(
          await metaCapiDestinationRepository.lockForCreate(
            { ...ref, workspaceId: "1" },
            tx,
          ),
        ).toBeNull()
      }))

    test("connectCustomCapi stamps the connection method, disconnecting clears it, and a foreign workspace is never touched", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const ref = { id: integrationId, workspaceId }
        const methodOf = async () => {
          const [row] = await tx
            .select({
              method: schema.integrationMessengerModel.capiConnectionMethod,
            })
            .from(schema.integrationMessengerModel)
            .where(eq(schema.integrationMessengerModel.id, integrationId))
          return row?.method
        }

        expect(await methodOf()).toBeNull()
        await integrationMessengerRepository.connectCustomCapi(
          {
            ...ref,
            datasetId: "123",
            capiAccessToken: { iv: "i", tag: "t", data: "d" } as never,
            capiConnectionMethod: "facebookLogin",
          },
          tx,
        )
        expect(await methodOf()).toBe("facebookLogin")

        await integrationMessengerRepository.connectCustomCapi(
          {
            ...ref,
            datasetId: "123",
            capiAccessToken: { iv: "i", tag: "t", data: "d" } as never,
            capiConnectionMethod: "customDataset",
          },
          tx,
        )
        expect(await methodOf()).toBe("customDataset")

        const foreign =
          await integrationMessengerRepository.setCapiDisconnectedAt(
            {
              id: integrationId,
              workspaceId: "1",
              capiDisconnectedAt: new Date(),
            },
            tx,
          )
        expect(foreign).toBeNull()
        expect(await methodOf()).toBe("customDataset")

        await integrationMessengerRepository.setCapiDisconnectedAt(
          { ...ref, capiDisconnectedAt: new Date() },
          tx,
        )
        expect(await methodOf()).toBeNull()
      }))

    test("a successful connect or a reconnect ends the last connect failure; a foreign workspace keeps it", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const ref = { id: integrationId, workspaceId }
        const failureOf = async () => {
          const [row] = await tx
            .select({
              at: schema.integrationMessengerModel.capiLastConnectFailedAt,
              code: schema.integrationMessengerModel.capiLastConnectFailureCode,
            })
            .from(schema.integrationMessengerModel)
            .where(eq(schema.integrationMessengerModel.id, integrationId))
          return row
        }
        const failConnect = () =>
          metaCapiDestinationRepository.updateSetupAudit(
            {
              channel: "messenger",
              workspaceId,
              integrationId,
              values: {
                capiLastConnectFailedAt: new Date(),
                capiLastConnectFailureCode: "datasetFailed",
              },
            },
            tx,
          )

        await failConnect()
        await integrationMessengerRepository.clearCapiDisconnectedAt(
          { id: integrationId, workspaceId: "1" },
          tx,
        )
        expect(await failureOf()).toMatchObject({ code: "datasetFailed" })

        await integrationMessengerRepository.clearCapiDisconnectedAt(ref, tx)
        expect(await failureOf()).toEqual({ at: null, code: null })

        await failConnect()
        await integrationMessengerRepository.connectCustomCapi(
          {
            ...ref,
            datasetId: "123",
            capiAccessToken: { iv: "i", tag: "t", data: "d" } as never,
            capiConnectionMethod: "facebookLogin",
          },
          tx,
        )
        expect(await failureOf()).toEqual({ at: null, code: null })
      }))

    test("a disconnect ends the last connect failure; a foreign workspace keeps it", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const ref = { id: integrationId, workspaceId }
        await metaCapiDestinationRepository.updateSetupAudit(
          {
            channel: "messenger",
            workspaceId,
            integrationId,
            values: {
              capiLastConnectFailedAt: new Date(),
              capiLastConnectFailureCode: "datasetFailed",
            },
          },
          tx,
        )
        const failureOf = async () => {
          const [row] = await tx
            .select({
              at: schema.integrationMessengerModel.capiLastConnectFailedAt,
              code: schema.integrationMessengerModel.capiLastConnectFailureCode,
            })
            .from(schema.integrationMessengerModel)
            .where(eq(schema.integrationMessengerModel.id, integrationId))
          return row
        }

        await integrationMessengerRepository.setCapiDisconnectedAt(
          {
            id: integrationId,
            workspaceId: "1",
            capiDisconnectedAt: new Date(),
          },
          tx,
        )
        expect(await failureOf()).toMatchObject({ code: "datasetFailed" })

        await integrationMessengerRepository.setCapiDisconnectedAt(
          { ...ref, capiDisconnectedAt: new Date() },
          tx,
        )
        expect(await failureOf()).toEqual({ at: null, code: null })
      }))

    test("updateSetupAudit writes only the named columns of this workspace's integration", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const ref = {
          channel: "messenger" as const,
          workspaceId,
          integrationId,
        }

        const written = await metaCapiDestinationRepository.updateSetupAudit(
          {
            ...ref,
            values: {
              capiLastConnectFailedAt: new Date(),
              capiLastConnectFailureCode: "noScope",
            },
          },
          tx,
        )
        const foreign = await metaCapiDestinationRepository.updateSetupAudit(
          {
            ...ref,
            workspaceId: "1",
            values: { capiLastConnectFailureCode: "failed" },
          },
          tx,
        )

        expect(written).toBe(true)
        expect(foreign).toBe(false)
        const [row] = await tx
          .select()
          .from(schema.integrationMessengerModel)
          .where(eq(schema.integrationMessengerModel.id, integrationId))
        expect(row).toMatchObject({
          capiLastConnectFailureCode: "noScope",
          capiLastTestedAt: null,
        })
      }))
  })

  describe("metaCapiEventRepository.retryFailed", () => {
    const window = (workspaceId: string, id: string) => ({
      id,
      workspaceId,
      occurredNotBefore: new Date(Date.now() - 62 * 24 * 3600 * 1000),
      excludedError: "capi:outcomeUnknown",
    })

    test("moves a failed event to pending on the next generation and clears its failure; a second retry moves nothing", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const id = await insertFailedOffline(tx, { workspaceId, integrationId })

        const first = await metaCapiEventRepository.retryFailed(
          window(workspaceId, id),
          tx,
        )
        const second = await metaCapiEventRepository.retryFailed(
          window(workspaceId, id),
          tx,
        )

        expect(first).toMatchObject({
          capiStatus: "pending",
          attempt: 3,
          capiError: null,
        })
        expect(second).toBeNull()
      }))

    test.each([
      ["outcomeUnknown", { capiError: "capi:outcomeUnknown" }],
      ["not failed", { capiStatus: "sent" as const, capiError: null }],
      [
        "past the window",
        { occurredAt: new Date(Date.now() - 70 * 24 * 3600 * 1000) },
      ],
    ])("does not move an event that is %s", (_label, overrides) =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const id = await insertFailedOffline(
          tx,
          { workspaceId, integrationId },
          overrides,
        )

        expect(
          await metaCapiEventRepository.retryFailed(
            window(workspaceId, id),
            tx,
          ),
        ).toBeNull()
      }))

    test("a failure with no error text is retryable, and another workspace's event is untouchable", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const id = await insertFailedOffline(
          tx,
          { workspaceId, integrationId },
          { capiError: null },
        )
        const foreign = await seedWorkspace(tx)

        expect(
          await metaCapiEventRepository.retryFailed(
            window(foreign.workspaceId, id),
            tx,
          ),
        ).toBeNull()
        expect(
          await metaCapiEventRepository.retryFailed(
            window(workspaceId, id),
            tx,
          ),
        ).not.toBeNull()
      }))

    test("listResendAncestorIds walks the lineage nearest first, scoped to the workspace and capped", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const a = await insertFailedOffline(tx, { workspaceId, integrationId })
        const b = await insertFailedOffline(
          tx,
          { workspaceId, integrationId },
          { resendOfEventId: a, sourceKey: `resend:${a}:1` },
        )
        const c = await insertFailedOffline(
          tx,
          { workspaceId, integrationId },
          { resendOfEventId: b, sourceKey: `resend:${b}:1` },
        )

        expect(
          await metaCapiEventRepository.listResendAncestorIds(
            { id: c, workspaceId },
            tx,
          ),
        ).toEqual([b, a])
        expect(
          await metaCapiEventRepository.listResendAncestorIds(
            { id: a, workspaceId },
            tx,
          ),
        ).toEqual([])
        expect(
          await metaCapiEventRepository.listResendAncestorIds(
            { id: c, workspaceId: "0" },
            tx,
          ),
        ).toEqual([])
      }))

    test("countResends counts only the event's own copies", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const original = await insertFailedOffline(tx, {
          workspaceId,
          integrationId,
        })
        const other = await insertFailedOffline(tx, {
          workspaceId,
          integrationId,
        })
        for (const n of [1, 2]) {
          await insertFailedOffline(
            tx,
            { workspaceId, integrationId },
            {
              resendOfEventId: original,
              sourceKey: `resend:${original}:${n}`,
            },
          )
        }

        expect(
          await metaCapiEventRepository.countResends(
            { id: original, workspaceId },
            tx,
          ),
        ).toBe(2)
        expect(
          await metaCapiEventRepository.countResends(
            { id: other, workspaceId },
            tx,
          ),
        ).toBe(0)
      }))

    test("listResendIds lists the event's own copies, newest first, inside its workspace and up to the limit", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const original = await insertFailedOffline(tx, {
          workspaceId,
          integrationId,
        })
        const copies: string[] = []
        for (const n of [1, 2, 3]) {
          copies.push(
            await insertFailedOffline(
              tx,
              { workspaceId, integrationId },
              {
                resendOfEventId: original,
                sourceKey: `resend:${original}:${n}`,
              },
            ),
          )
        }
        const foreign = await seedWorkspace(tx)

        expect(
          await metaCapiEventRepository.listResendIds(
            { id: original, workspaceId, limit: 10 },
            tx,
          ),
        ).toEqual([...copies].reverse())
        expect(
          await metaCapiEventRepository.listResendIds(
            { id: original, workspaceId, limit: 2 },
            tx,
          ),
        ).toHaveLength(2)
        expect(
          await metaCapiEventRepository.listResendIds(
            { id: original, workspaceId: foreign.workspaceId, limit: 10 },
            tx,
          ),
        ).toEqual([])
      }))

    test("an offline event reads back through every relation with no contact inbox", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const id = await insertFailedOffline(tx, { workspaceId, integrationId })

        const row = await tx.query.metaCapiEventModel.findFirst({
          where: { id },
          with: { contactInbox: true, import: true, resendOf: true },
        })

        expect(row).toMatchObject({
          id,
          contactInbox: null,
          import: null,
          resendOf: null,
        })
      }))
  })

  describe("contactInboxRepository.findNewestForDestination", () => {
    test("returns the named contact's conversation on the inbox, workspace-scoped", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { inboxId } = await seedMessenger(tx, workspaceId, suffix)
        const other = await seedMessenger(tx, workspaceId, suffix)
        const old = await seedContactInbox(tx, {
          workspaceId,
          inboxId,
          sourceId: "old",
          lastMessageAt: new Date("2026-11-01T00:00:00Z"),
        })
        await seedContactInbox(tx, {
          workspaceId,
          inboxId,
          sourceId: "new",
          lastMessageAt: new Date("2026-12-01T00:00:00Z"),
        })
        const elsewhere = await seedContactInbox(tx, {
          workspaceId,
          inboxId: other.inboxId,
          sourceId: "elsewhere",
          lastMessageAt: new Date("2026-12-03T00:00:00Z"),
        })

        const forContact =
          await contactInboxRepository.findNewestForDestination(
            {
              workspaceId,
              inboxId,
              contactId: old.contactId,
              requireCtwaClid: false,
            },
            tx,
          )
        const otherInbox =
          await contactInboxRepository.findNewestForDestination(
            {
              workspaceId,
              inboxId,
              contactId: elsewhere.contactId,
              requireCtwaClid: false,
            },
            tx,
          )
        const foreignWorkspace =
          await contactInboxRepository.findNewestForDestination(
            {
              workspaceId: "1",
              inboxId,
              contactId: old.contactId,
              requireCtwaClid: false,
            },
            tx,
          )

        expect(forContact?.id).toBe(old.id)
        expect(otherInbox).toBeNull()
        expect(foreignWorkspace).toBeNull()
      }))

    test("requireCtwaClid refuses a contact whose conversation has no ad click", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { inboxId } = await seedMessenger(tx, workspaceId, suffix)
        const clicked = await seedContactInbox(tx, {
          workspaceId,
          inboxId,
          sourceId: "clicked",
          referral: { ctwaClid: "CLICK" },
        })
        const plain = await seedContactInbox(tx, {
          workspaceId,
          inboxId,
          sourceId: "plain",
        })
        const find = (contactId: string) =>
          contactInboxRepository.findNewestForDestination(
            { workspaceId, inboxId, contactId, requireCtwaClid: true },
            tx,
          )

        expect((await find(clicked.contactId))?.id).toBe(clicked.id)
        expect(await find(plain.contactId)).toBeNull()
      }))
  })

  describe("bulk lookups", () => {
    test("insertManyIgnoreDuplicate skips held and repeated source keys; findBySourceKeys reads them in one query", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const row = (sourceKey: string) => ({
          workspaceId,
          channel: "messenger" as const,
          integrationId,
          contactInboxId: null,
          eventName: "Purchase",
          actionSource: "physical_store" as const,
          userData: { em: ["h"] },
          source: "offline" as const,
          sourceKey,
          occurredAt: new Date(),
        })
        await metaCapiEventRepository.insertIgnoreDuplicate(row("k-held"), tx)

        const inserted =
          await metaCapiEventRepository.insertManyIgnoreDuplicate(
            [row("k-other"), row("k-held"), row("k-new"), row("k-new")],
            tx,
          )
        const found = await metaCapiEventRepository.findBySourceKeys(
          {
            workspaceId,
            channel: "messenger",
            sourceKeys: ["k-held", "k-new", "k-none"],
          },
          tx,
        )

        // Inserted in sourceKey order whatever the caller's order, so concurrent
        // batches take their row locks in the same order and cannot deadlock.
        expect(inserted.map((r) => r.sourceKey)).toEqual(["k-new", "k-other"])
        expect(found.map((r) => r.sourceKey).sort()).toEqual([
          "k-held",
          "k-new",
        ])
        expect(
          await metaCapiEventRepository.insertManyIgnoreDuplicate([], tx),
        ).toEqual([])
        expect(
          await metaCapiEventRepository.findBySourceKeys(
            { workspaceId: "1", channel: "messenger", sourceKeys: ["k-held"] },
            tx,
          ),
        ).toEqual([])
      }))

    test("listByIdentities finds contacts by id, email or phone inside the workspace only", () =>
      withRolledBackTransaction(db, async (tx) => {
        const a = await seedWorkspace(tx)
        const b = await seedWorkspace(tx)
        const [byEmail] = await tx
          .insert(schema.contactModel)
          .values({ workspaceId: a.workspaceId, email: "bulk@example.com" })
          .returning({ id: schema.contactModel.id })
        const [byPhone] = await tx
          .insert(schema.contactModel)
          .values({ workspaceId: a.workspaceId, phoneNumber: "+84900000001" })
          .returning({ id: schema.contactModel.id })
        await tx
          .insert(schema.contactModel)
          .values({ workspaceId: b.workspaceId, email: "bulk@example.com" })

        const rows = await contactRepository.listByIdentities(
          {
            workspaceId: a.workspaceId,
            ids: [],
            emails: ["bulk@example.com"],
            phoneNumbers: ["+84900000001"],
          },
          tx,
        )

        expect(rows.map((r) => r.id).sort()).toEqual(
          [byEmail?.id, byPhone?.id].sort(),
        )
        expect(
          await contactRepository.listByIdentities(
            {
              workspaceId: a.workspaceId,
              ids: [],
              emails: [],
              phoneNumbers: [],
            },
            tx,
          ),
        ).toEqual([])
      }))

    test("listNewestForDestinationByContacts returns each contact's newest chat on the destination in one query", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { inboxId } = await seedMessenger(tx, workspaceId, suffix)
        const first = await seedContactInbox(tx, {
          workspaceId,
          inboxId,
          sourceId: "c1-old",
          lastMessageAt: new Date("2026-11-01T00:00:00Z"),
        })
        const firstNew = await seedContactInbox(tx, {
          workspaceId,
          inboxId,
          sourceId: "c1-new",
          lastMessageAt: new Date("2026-12-01T00:00:00Z"),
          contactId: first.contactId,
        })
        const second = await seedContactInbox(tx, {
          workspaceId,
          inboxId,
          sourceId: "c2",
          lastMessageAt: new Date("2026-10-01T00:00:00Z"),
        })

        const rows =
          await contactInboxRepository.listNewestForDestinationByContacts(
            {
              workspaceId,
              inboxId,
              contactIds: [first.contactId, second.contactId],
              requireCtwaClid: false,
            },
            tx,
          )
        const clickOnly =
          await contactInboxRepository.listNewestForDestinationByContacts(
            {
              workspaceId,
              inboxId,
              contactIds: [first.contactId],
              requireCtwaClid: true,
            },
            tx,
          )

        expect(rows.map((r) => r.id).sort()).toEqual(
          [firstNew.id, second.id].sort(),
        )
        expect(clickOnly).toEqual([])
        expect(
          await contactInboxRepository.listNewestForDestinationByContacts(
            {
              workspaceId: "1",
              inboxId,
              contactIds: [first.contactId],
              requireCtwaClid: false,
            },
            tx,
          ),
        ).toEqual([])
      }))
  })

  describe("adsConversionRuleRepository", () => {
    const insertRule = async (
      tx: DatabaseClient,
      workspaceId: string,
      integrationMessengerId: string,
      overrides: Partial<
        typeof schema.adsConversionRuleModel.$inferInsert
      > = {},
    ) => {
      const [row] = await tx
        .insert(schema.adsConversionRuleModel)
        .values({
          workspaceId,
          channel: "messenger",
          integrationMessengerId,
          eventType: "lead",
          trigger: { type: "tagApplied", tagIds: ["t1"] },
          ...overrides,
        })
        .returning()
      if (!row) {
        throw new Error("rule not inserted")
      }
      return row
    }

    test("update with expectedUpdatedAt is a compare-and-swap: only the first writer of a version wins", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, ownerId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const rule = await insertRule(tx, workspaceId, integrationId)
        const input = (markAs: string) => ({
          id: rule.id,
          workspaceId,
          values: { markAs, updatedById: ownerId },
          expectedUpdatedAt: rule.updatedAt,
        })

        const first = await adsConversionRuleRepository.update(input("a"), tx)
        // `updatedAt` is the transaction's CURRENT_TIMESTAMP, which does not move
        // inside one transaction: move it as a later commit would.
        await tx
          .update(schema.adsConversionRuleModel)
          .set({ updatedAt: new Date(rule.updatedAt.getTime() + 1000) })
          .where(eq(schema.adsConversionRuleModel.id, rule.id))
        const stale = await adsConversionRuleRepository.update(input("b"), tx)

        expect(first).toMatchObject({ markAs: "a", updatedById: ownerId })
        expect(stale).toBeNull()
        const [stored] = await tx
          .select()
          .from(schema.adsConversionRuleModel)
          .where(eq(schema.adsConversionRuleModel.id, rule.id))
        expect(stored?.markAs).toBe("a")
      }))

    test("two updates in one millisecond advance the CAS token so a stale value conflicts", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, ownerId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const rule = await insertRule(tx, workspaceId, integrationId)
        const sameMillisecond = new Date("2026-12-07T01:02:03.456Z")
        await tx
          .update(schema.adsConversionRuleModel)
          .set({ updatedAt: sameMillisecond })
          .where(eq(schema.adsConversionRuleModel.id, rule.id))

        const first = await adsConversionRuleRepository.update(
          {
            id: rule.id,
            workspaceId,
            values: { markAs: "first", updatedById: ownerId },
            expectedUpdatedAt: sameMillisecond,
          },
          tx,
        )
        const stale = await adsConversionRuleRepository.update(
          {
            id: rule.id,
            workspaceId,
            values: { markAs: "stale", updatedById: ownerId },
            expectedUpdatedAt: sameMillisecond,
          },
          tx,
        )
        const current = await adsConversionRuleRepository.update(
          {
            id: rule.id,
            workspaceId,
            values: { markAs: "current", updatedById: ownerId },
            expectedUpdatedAt: first?.updatedAt,
          },
          tx,
        )

        expect(first?.updatedAt.getTime()).toBeGreaterThan(
          sameMillisecond.getTime(),
        )
        expect(stale).toBeNull()
        expect(current).toMatchObject({ markAs: "current" })
      }))

    test("without a version the update is unconditional, and a foreign workspace never matches", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const { integrationId } = await seedMessenger(tx, workspaceId, suffix)
        const rule = await insertRule(tx, workspaceId, integrationId)

        expect(
          await adsConversionRuleRepository.update(
            { id: rule.id, workspaceId, values: { enabled: false } },
            tx,
          ),
        ).toMatchObject({ enabled: false })
        expect(
          await adsConversionRuleRepository.update(
            { id: rule.id, workspaceId: "1", values: { enabled: true } },
            tx,
          ),
        ).toBeNull()
      }))

    test("listEnabledRuleGroups groups the connected destinations' enabled rules in one query", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const target = await seedMessenger(tx, workspaceId, suffix)
        const other = await seedMessenger(tx, workspaceId, suffix)
        const another = await seedMessenger(tx, workspaceId, suffix)
        const notConnected = await seedMessenger(tx, workspaceId, suffix)
        const shared = {
          eventType: "purchase" as const,
          valueSource: "fixed" as const,
          value: "5",
          currency: "USD",
        }
        await insertRule(tx, workspaceId, target.integrationId)
        await insertRule(tx, workspaceId, other.integrationId, shared)
        await insertRule(tx, workspaceId, another.integrationId, shared)
        // The same configuration twice on one destination counts that destination once.
        await insertRule(tx, workspaceId, another.integrationId, shared)
        // Another audience is another configuration.
        await insertRule(tx, workspaceId, other.integrationId, {
          ...shared,
          audience: "everyone",
        })
        await insertRule(tx, workspaceId, other.integrationId, {
          enabled: false,
        })
        // An integration-specific template rule is never offered to another destination.
        await insertRule(tx, workspaceId, other.integrationId, {
          trigger: { type: "templateSent", templateIds: ["1"] },
        })
        await insertRule(tx, workspaceId, notConnected.integrationId, {
          trigger: { type: "tagApplied", tagIds: ["gone"] },
        })
        const foreign = await seedWorkspace(tx)
        const foreignIntegration = await seedMessenger(
          tx,
          foreign.workspaceId,
          foreign.suffix,
        )
        await insertRule(
          tx,
          foreign.workspaceId,
          foreignIntegration.integrationId,
        )

        const groups = await adsConversionRuleRepository.listEnabledRuleGroups(
          {
            workspaceId,
            connectedIntegrationIds: {
              integrationWhatsappId: [],
              integrationMessengerId: [
                target.integrationId,
                other.integrationId,
                another.integrationId,
              ],
              integrationInstagramId: [],
            },
          },
          tx,
        )

        // The target's own configuration is a group of its own: the caller drops it.
        expect(groups).toHaveLength(3)
        expect(
          groups.find((group) => group.audience === "everyone")?.destinations,
        ).toEqual([`messenger:${other.integrationId}`])
        const sharedGroup = groups.find(
          (group) => group.value === "5" && group.audience === "adAttributed",
        )
        expect(sharedGroup).toMatchObject({ eventType: "purchase" })
        expect([...(sharedGroup?.destinations ?? [])].sort()).toEqual(
          [
            `messenger:${other.integrationId}`,
            `messenger:${another.integrationId}`,
          ].sort(),
        )
      }))

    test("listEnabledRuleGroups with no connected destination reads nothing", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const target = await seedMessenger(tx, workspaceId, suffix)
        await insertRule(tx, workspaceId, target.integrationId)

        expect(
          await adsConversionRuleRepository.listEnabledRuleGroups(
            {
              workspaceId,
              connectedIntegrationIds: {
                integrationWhatsappId: [],
                integrationMessengerId: [],
                integrationInstagramId: [],
              },
            },
            tx,
          ),
        ).toEqual([])
      }))

    test("listOwnedTemplateIds answers only the templates of the destination's own integration", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId, suffix } = await seedWorkspace(tx)
        const mine = await seedMessenger(tx, workspaceId, suffix)
        const theirs = await seedMessenger(tx, workspaceId, suffix)
        const template = async (
          integrationMessengerId: string,
          name: string,
        ) => {
          const [row] = await tx
            .insert(schema.messengerMessageTemplateModel)
            .values({
              name,
              integrationMessengerId,
              sourceId: `${name}-${suffix}`,
              language: "en",
              category: "UTILITY",
              status: "APPROVED",
            })
            .returning({ id: schema.messengerMessageTemplateModel.id })
          return String(row?.id)
        }
        const own = await template(mine.integrationId, "own")
        const foreign = await template(theirs.integrationId, "foreign")

        expect(
          await adsConversionRuleRepository.listOwnedTemplateIds(
            {
              channel: "messenger",
              integrationId: mine.integrationId,
              templateIds: [own, foreign],
            },
            tx,
          ),
        ).toEqual([own])

        // Free text and ids beyond int8 name no row and never reach Postgres.
        expect(
          await adsConversionRuleRepository.listOwnedTemplateIds(
            {
              channel: "messenger",
              integrationId: mine.integrationId,
              templateIds: [
                "not-a-number",
                "9223372036854775808",
                "99999999999999999999",
                "",
                own,
                foreign,
              ],
            },
            tx,
          ),
        ).toEqual([own])
        expect(
          await adsConversionRuleRepository.listOwnedTemplateIds(
            {
              channel: "whatsapp",
              integrationId: mine.integrationId,
              templateIds: ["abc", "9223372036854775808"],
            },
            tx,
          ),
        ).toEqual([])
      }))

    test("lockDestination can be taken inside a transaction", () =>
      withRolledBackTransaction(db, async (tx) => {
        await expect(
          adsConversionRuleRepository.lockDestination("meta:messenger:1", tx),
        ).resolves.toBeUndefined()
      }))
  })

  describe("triggerRepository.listActiveSendingMetaCapiEvent", () => {
    const insertTrigger = async (
      tx: DatabaseClient,
      workspaceId: string,
      overrides: {
        name: string
        active?: boolean
        eventName?: string
        conditions: { type: string; sourceId?: string }[]
      },
    ) => {
      const [trigger] = await tx
        .insert(schema.triggerModel)
        .values({
          name: overrides.name,
          active: overrides.active ?? true,
          workspaceId,
          actions: [
            {
              type: "sendMetaCapiEvent",
              eventName: overrides.eventName ?? "LeadSubmitted",
            },
          ],
        })
        .returning({ id: schema.triggerModel.id })
      for (const condition of overrides.conditions) {
        await tx.insert(schema.conditionModel).values({
          triggerId: trigger?.id,
          type: condition.type,
          sourceId: condition.sourceId ?? null,
        })
      }
      return trigger?.id ?? ""
    }

    test("finds active triggers listening to the event that send the same Meta event, and nothing else", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const match = await insertTrigger(tx, workspaceId, {
          name: "match",
          conditions: [{ type: "tagApplied", sourceId: "t1" }],
        })
        await insertTrigger(tx, workspaceId, {
          name: "inactive",
          active: false,
          conditions: [{ type: "tagApplied", sourceId: "t1" }],
        })
        await insertTrigger(tx, workspaceId, {
          name: "other event",
          eventName: "Purchase",
          conditions: [{ type: "tagApplied", sourceId: "t1" }],
        })
        await insertTrigger(tx, workspaceId, {
          name: "other tag",
          conditions: [{ type: "tagApplied", sourceId: "t2" }],
        })
        await insertTrigger(tx, workspaceId, {
          name: "other type",
          conditions: [{ type: "tagRemoved", sourceId: "t1" }],
        })
        const foreign = await seedWorkspace(tx)
        await insertTrigger(tx, foreign.workspaceId, {
          name: "match",
          conditions: [{ type: "tagApplied", sourceId: "t1" }],
        })

        const found = await triggerRepository.listActiveSendingMetaCapiEvent(
          {
            workspaceId,
            metaEventName: "LeadSubmitted",
            events: [{ type: "tagApplied", sourceIds: ["t1", "t9"] }],
          },
          tx,
        )

        expect(found).toEqual([{ id: match, name: "match" }])
      }))

    test("an event without source ids matches the event alone, and no events match nothing", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const id = await insertTrigger(tx, workspaceId, {
          name: "orders",
          eventName: "Purchase",
          conditions: [{ type: "orderPaid" }],
        })

        expect(
          await triggerRepository.listActiveSendingMetaCapiEvent(
            {
              workspaceId,
              metaEventName: "Purchase",
              events: [{ type: "orderPaid" }],
            },
            tx,
          ),
        ).toEqual([{ id, name: "orders" }])
        expect(
          await triggerRepository.listActiveSendingMetaCapiEvent(
            { workspaceId, metaEventName: "Purchase", events: [] },
            tx,
          ),
        ).toEqual([])
        // An event that names no source matches no condition (and is no SQL syntax error).
        expect(
          await triggerRepository.listActiveSendingMetaCapiEvent(
            {
              workspaceId,
              metaEventName: "Purchase",
              events: [{ type: "orderPaid", sourceIds: [] }],
            },
            tx,
          ),
        ).toEqual([])
      }))
  })
})
