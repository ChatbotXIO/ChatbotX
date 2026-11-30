// @vitest-environment node

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { metaCapiEventRepository } from "../../src/repositories/meta-capi-event/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const CHECK_VIOLATION = "23514"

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

const seedEvent = async (tx: DatabaseClient, sourceKey: string) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `meta-capi-event-${suffix}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: `meta-capi-event-${suffix}`, ownerId: owner.id })
    .returning({ id: schema.workspaceModel.id })
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId: workspace.id })
    .returning({ id: schema.contactModel.id })
  const [inbox] = await tx
    .insert(schema.inboxModel)
    .values({
      name: "meta-capi-event",
      channel: "webchat",
      sourceId: `meta-capi-event-${suffix}`,
      workspaceId: workspace.id,
    })
    .returning({ id: schema.inboxModel.id })
  const [contactInbox] = await tx
    .insert(schema.contactInboxModel)
    .values({
      inboxId: inbox.id,
      originalContactId: contact.id,
      contactId: contact.id,
      channel: "webchat",
      source: "webchat",
      sourceId: `meta-capi-event-${suffix}`,
    })
    .returning({ id: schema.contactInboxModel.id })
  const event = await metaCapiEventRepository.insertIgnoreDuplicate(
    {
      workspaceId: workspace.id,
      channel: "messenger",
      integrationId: "1",
      contactInboxId: contactInbox.id,
      eventName: "Purchase",
      source: "manual",
      sourceKey,
      occurredAt: new Date("2026-11-29T00:00:00Z"),
    },
    tx,
  )
  return { workspaceId: workspace.id, id: event?.id ?? "" }
}

const age = (tx: DatabaseClient, id: string, at: Date) =>
  tx
    .update(schema.metaCapiEventModel)
    .set({ createdAt: at, updatedAt: at })
    .where(eqId(id))

const eqId = (id: string) => eq(schema.metaCapiEventModel.id, id)

describe.skipIf(!databaseUrl)("MetaCapiEvent repository", () => {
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

  test("the first claim of a generation wins; a second claim or another generation gets null", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seedEvent(tx, "capi-claim")

      const first = await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 0, claimToken: "a" },
        tx,
      )
      const second = await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 0, claimToken: "b" },
        tx,
      )

      expect(first?.capiStatus).toBe("sending")
      expect(first?.claimToken).toBe("a")
      expect(first?.claimedAt).toBeInstanceOf(Date)
      expect(second).toBeNull()
    }))

  test("another generation cannot claim a pending row", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seedEvent(tx, "capi-gen")

      const stale = await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 1, claimToken: "a" },
        tx,
      )

      expect(stale).toBeNull()
    }))

  test("finish and release with a rotated token return null and change nothing", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seedEvent(tx, "capi-token")
      await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 0, claimToken: "a" },
        tx,
      )

      const finished = await metaCapiEventRepository.finishSending(
        { ...ref, claimToken: "other", to: "sent", capiSentAt: new Date() },
        tx,
      )
      const released = await metaCapiEventRepository.releaseClaim(
        { ...ref, claimToken: "other" },
        tx,
      )
      const stored = await metaCapiEventRepository.findWorkspaceEvent(ref, tx)

      expect(finished).toBeNull()
      expect(released).toBeNull()
      expect(stored?.capiStatus).toBe("sending")
      expect(stored?.claimToken).toBe("a")
    }))

  test("finish with the owning token clears the lease and stores the outcome", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seedEvent(tx, "capi-finish")
      await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 0, claimToken: "a" },
        tx,
      )

      const finished = await metaCapiEventRepository.finishSending(
        { ...ref, claimToken: "a", to: "failed", capiError: "capi:expired" },
        tx,
      )

      expect(finished?.capiStatus).toBe("failed")
      expect(finished?.capiError).toBe("capi:expired")
      expect(finished?.claimToken).toBeNull()
      expect(finished?.claimedAt).toBeNull()
    }))

  test("release returns the row to pending on the same generation and it can be claimed again", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seedEvent(tx, "capi-release")
      await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 0, claimToken: "a" },
        tx,
      )

      const released = await metaCapiEventRepository.releaseClaim(
        { ...ref, claimToken: "a" },
        tx,
      )
      const reclaimed = await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 0, claimToken: "b" },
        tx,
      )

      expect(released?.capiStatus).toBe("pending")
      expect(released?.attempt).toBe(0)
      expect(released?.claimToken).toBeNull()
      expect(reclaimed?.claimToken).toBe("b")
    }))

  test("redrive moves a pending row to the next generation; a stale expectedAttempt gets null", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seedEvent(tx, "capi-redrive")

      const stale = await metaCapiEventRepository.redrive(
        { ...ref, expectedAttempt: 3 },
        tx,
      )
      const redriven = await metaCapiEventRepository.redrive(
        { ...ref, expectedAttempt: 0 },
        tx,
      )
      const again = await metaCapiEventRepository.redrive(
        { ...ref, expectedAttempt: 0 },
        tx,
      )

      expect(stale).toBeNull()
      expect(redriven?.attempt).toBe(1)
      expect(again).toBeNull()
    }))

  test("redrive does not touch a row that is being sent", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seedEvent(tx, "capi-redrive-sending")
      await metaCapiEventRepository.claimForSending(
        { ...ref, attempt: 0, claimToken: "a" },
        tx,
      )

      const redriven = await metaCapiEventRepository.redrive(
        { ...ref, expectedAttempt: 0 },
        tx,
      )

      expect(redriven).toBeNull()
    }))

  test("listStranded returns stale sending and old pending rows, not fresh or just-touched ones", () =>
    withRolledBackTransaction(db, async (tx) => {
      const now = Date.now()
      const stalePending = await seedEvent(tx, "capi-stranded-pending")
      const freshPending = await seedEvent(tx, "capi-stranded-fresh")
      const touchedPending = await seedEvent(tx, "capi-stranded-touched")
      const staleSending = await seedEvent(tx, "capi-stranded-sending")
      const freshSending = await seedEvent(tx, "capi-stranded-sending-fresh")
      const old = new Date(now - 60 * 60 * 1000)
      for (const row of [stalePending, touchedPending]) {
        await age(tx, row.id, old)
      }
      await metaCapiEventRepository.touchStranded(
        { ...touchedPending, attempt: 0 },
        tx,
      )
      for (const row of [staleSending, freshSending]) {
        await metaCapiEventRepository.claimForSending(
          { ...row, attempt: 0, claimToken: `t-${row.id}` },
          tx,
        )
      }
      await tx
        .update(schema.metaCapiEventModel)
        .set({ claimedAt: old })
        .where(eqId(staleSending.id))

      const stranded = await metaCapiEventRepository.listStranded(
        {
          pendingOlderThan: new Date(now - 10 * 60 * 1000),
          sendingOlderThan: new Date(now - 15 * 60 * 1000),
          limit: 5000,
        },
        tx,
      )
      const ids = new Set(stranded.map((row) => row.id))

      expect(ids.has(stalePending.id)).toBe(true)
      expect(ids.has(staleSending.id)).toBe(true)
      expect(ids.has(freshPending.id)).toBe(false)
      expect(ids.has(touchedPending.id)).toBe(false)
      expect(ids.has(freshSending.id)).toBe(false)
    }))

  test("a sending row without a claim violates the CHECK", async () => {
    await expect(
      withRolledBackTransaction(db, async (tx) => {
        const ref = await seedEvent(tx, "capi-check")
        await tx
          .update(schema.metaCapiEventModel)
          .set({ capiStatus: "sending" })
          .where(eqId(ref.id))
      }),
    ).rejects.toMatchObject({
      cause: { code: CHECK_VIOLATION },
    })
  })
})
