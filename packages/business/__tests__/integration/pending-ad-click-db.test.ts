// @vitest-environment node

/**
 * The pending ad click against real PostgreSQL: the live path through
 * `conversationService.recordInboundActivity` and the repair through
 * `pendingAdClickService.repair`, stopped at each point between the write of
 * the click and its removal. In the end there is exactly one touch (and its
 * "Clicked ad" activity), a duplicate delivery adds nothing, and deleting the
 * contact or the workspace removes the rows.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database that has the
 * `PendingAdClick` migration applied; run it with `pnpm --filter
 * @chatbotx.io/business exec dotenv -e ../../.env -- vitest run
 * __tests__/integration/pending-ad-click-db.test.ts`. Every row is written
 * under a workspace minted here and removed afterwards.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import { pendingAdClickRepository } from "@chatbotx.io/database/repositories"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  messageModel,
  pendingAdClickModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

const { emit } = vi.hoisted(() => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/event-bus")>()),
  emit,
}))

const { conversationService } = await import("../../src/conversation/service")
const { pendingAdClickService } = await import("../../src/pending-ad-click")

const databaseUrl = (() => {
  const url = process.env.DATABASE_URL
  try {
    return url && new URL(url).port !== "1" ? url : null
  } catch {
    return null
  }
})()

const referral = { adId: "5001", source: "ADS" }

describe.skipIf(!databaseUrl)("pending ad click", () => {
  let workspaceId: string
  let ownerId: string
  let inboxId: string
  let sequence = 0

  const newContact = async () => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    const [contactInbox] = await db
      .insert(contactInboxModel)
      .values({
        contactId: contact.id,
        originalContactId: contact.id,
        inboxId,
        channel: "telegram",
        source: "telegram",
        sourceId: `pending-${contact.id}`,
      })
      .returning({ id: contactInboxModel.id })
    const [conversation] = await db
      .insert(conversationModel)
      .values({ workspaceId, contactId: contact.id, sourceId: null })
      .returning({ id: conversationModel.id })
    sequence += 1
    return {
      contactId: contact.id,
      contactInboxId: contactInbox.id,
      conversationId: conversation.id,
      sourceId: `mid.${sequence}`,
      // Stamped at save time, which is right after the pending row is written.
      messageAt: new Date(),
    }
  }
  type Fixture = Awaited<ReturnType<typeof newContact>>

  const remember = (fixture: Fixture) =>
    pendingAdClickService.record({
      workspaceId,
      contactInboxId: fixture.contactInboxId,
      sourceId: fixture.sourceId,
      referral,
    })

  const storeMessage = (fixture: Fixture) =>
    db.insert(messageModel).values({
      workspaceId,
      conversationId: fixture.conversationId,
      contactInboxId: fixture.contactInboxId,
      sourceId: fixture.sourceId,
      createdAt: fixture.messageAt,
      messageType: "incoming" as const,
      senderType: "contact" as const,
      contentType: "text" as const,
      type: "message" as const,
      text: "hello",
    })

  /** The live write, as `persistNewMessageSideEffects` makes it. */
  const liveTouch = (fixture: Fixture) =>
    conversationService.recordInboundActivity({
      workspaceId,
      conversationId: fixture.conversationId,
      contactInboxId: fixture.contactInboxId,
      contactId: fixture.contactId,
      tracking: { referral },
      referralEventKey: fixture.sourceId,
      at: fixture.messageAt,
      contactRepliedAt: fixture.messageAt,
    })

  /** One repair of this fixture's row (the window reaches a minute ahead, so none is "too new"). */
  const repair = async (fixture: Fixture) => {
    const due = (
      await pendingAdClickRepository.listDue({
        after: null,
        createdAfter: new Date(0),
        createdBefore: new Date(Date.now() + 60_000),
        limit: 10_000,
      })
    ).find((candidate) => candidate.contactInboxId === fixture.contactInboxId)
    return due
      ? (await pendingAdClickService.repair(due.workspaceId, [due])) > 0
      : null
  }

  const touches = async (fixture: Fixture) =>
    (
      await db.execute<{ occurredAt: Date }>(sql`
        SELECT "occurredAt" FROM "ContactReferralEvent"
        WHERE "workspaceId" = ${workspaceId}::bigint
          AND "contactInboxId" = ${fixture.contactInboxId}::bigint
      `)
    ).rows

  const pendingCount = async (fixture: Fixture) =>
    (
      await db
        .select({ id: pendingAdClickModel.id })
        .from(pendingAdClickModel)
        .where(eq(pendingAdClickModel.contactInboxId, fixture.contactInboxId))
    ).length

  beforeAll(async () => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `pending-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "pending", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "Telegram",
        channel: "telegram",
        sourceId: `pending-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox.id
  })

  afterAll(async () => {
    await db
      .delete(messageModel)
      .where(eq(messageModel.workspaceId, workspaceId))
    for (const table of ["ContactActivity", "ContactReferralEvent"]) {
      await db.execute(
        sql`DELETE FROM ${sql.identifier(table)} WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
    }
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  test("stopped right after the message is saved: the repair writes one touch with the message time", async () => {
    const fixture = await newContact()
    await remember(fixture)
    await storeMessage(fixture)

    expect(await repair(fixture)).toBe(true)

    const rows = await touches(fixture)
    expect(rows).toHaveLength(1)
    expect(new Date(rows[0].occurredAt).getTime()).toBe(
      fixture.messageAt.getTime(),
    )
    expect(await pendingCount(fixture)).toBe(0)
  })

  test("stopped before the pending write: the live path alone writes one touch", async () => {
    const fixture = await newContact()
    await storeMessage(fixture)

    await liveTouch(fixture)

    expect(await touches(fixture)).toHaveLength(1)
    expect(await pendingCount(fixture)).toBe(0)
  })

  test("stopped after the pending write, before the save: the row waits, no touch", async () => {
    const fixture = await newContact()
    await remember(fixture)

    expect(await repair(fixture)).toBe(false)

    expect(await touches(fixture)).toHaveLength(0)
    expect(await pendingCount(fixture)).toBe(1)
  })

  test("the live touch and a later repair give one touch", async () => {
    const fixture = await newContact()
    await remember(fixture)
    await storeMessage(fixture)
    await liveTouch(fixture)
    // The live write removed the row in its own transaction.
    expect(await pendingCount(fixture)).toBe(0)

    // The row is back (stopped before marking done): the repair adds nothing.
    await remember(fixture)
    expect(await repair(fixture)).toBe(true)

    expect(await touches(fixture)).toHaveLength(1)
    expect(await pendingCount(fixture)).toBe(0)
  })

  test("a duplicate delivery keeps one pending row", async () => {
    const fixture = await newContact()

    await Promise.all([remember(fixture), remember(fixture)])
    await remember(fixture)

    expect(await pendingCount(fixture)).toBe(1)
  })

  test("two repairs at once give one touch", async () => {
    const fixture = await newContact()
    await remember(fixture)
    await storeMessage(fixture)

    await Promise.all([repair(fixture), repair(fixture)])

    expect(await touches(fixture)).toHaveLength(1)
  })

  /** Writes a pending row dated `createdAt`, as the repair window sees it. */
  const insertPendingAt = async (
    fixture: Fixture,
    sourceId: string,
    createdAt: Date,
  ) => {
    const [row] = await db
      .insert(pendingAdClickModel)
      .values({
        workspaceId,
        contactInboxId: fixture.contactInboxId,
        sourceId,
        referral,
        createdAt,
      })
      .returning({ id: pendingAdClickModel.id })
    return row.id
  }

  test("a row past the 24 hour expiry is deleted whatever its message, one just under stays", async () => {
    const expired = await newContact()
    const kept = await newContact()
    const minute = 60_000
    const expiry = 24 * 60 * minute
    await insertPendingAt(
      expired,
      expired.sourceId,
      new Date(Date.now() - expiry - minute),
    )
    await insertPendingAt(
      kept,
      kept.sourceId,
      new Date(Date.now() - expiry + minute),
    )
    await storeMessage(expired)

    await pendingAdClickService.expire({ limit: 10_000, now: new Date() })

    expect(await touches(expired)).toHaveLength(0)
    expect(await pendingCount(expired)).toBe(0)
    expect(await pendingCount(kept)).toBe(1)
  })

  test("pages rows that share one createdAt exactly once, and leaves out rows outside the window", async () => {
    const fixture = await newContact()
    const minute = 60_000
    const at = new Date(Date.now() - 90 * minute)
    const inWindow = new Set<string>()
    for (let index = 0; index < 5; index += 1) {
      inWindow.add(await insertPendingAt(fixture, `same-${index}`, at))
    }
    await insertPendingAt(
      fixture,
      "too-old",
      new Date(at.getTime() - 2 * minute),
    )
    await insertPendingAt(
      fixture,
      "too-new",
      new Date(at.getTime() + 2 * minute),
    )

    const seen: string[] = []
    let after: { createdAtExact: string; id: string } | null = null
    for (let page = 0; page < 10; page += 1) {
      const rows = await pendingAdClickRepository.listDue({
        after,
        createdAfter: new Date(at.getTime() - minute),
        createdBefore: new Date(at.getTime() + minute),
        limit: 2,
      })
      seen.push(...rows.map((row) => row.id))
      after = rows.at(-1) ?? after
      if (rows.length < 2) {
        break
      }
    }

    expect([...seen].sort()).toEqual([...inWindow].sort())
  })

  test("deleting the contact removes its pending rows, so the repair recreates nothing", async () => {
    const fixture = await newContact()
    await remember(fixture)
    await storeMessage(fixture)

    await db.delete(contactModel).where(eq(contactModel.id, fixture.contactId))

    expect(await pendingCount(fixture)).toBe(0)
    expect(await repair(fixture)).toBeNull()
    expect(await touches(fixture)).toHaveLength(0)
  })

  test("deleting the workspace removes its pending rows", async () => {
    const [owner] = await db
      .insert(userModel)
      .values({
        email: `pending-ws-${Date.now()}-${Math.random()}@example.test`,
      })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "pending-ws", ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId: workspace.id,
        name: "Telegram",
        channel: "telegram",
        sourceId: `pending-ws-${workspace.id}`,
      })
      .returning({ id: inboxModel.id })
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId: workspace.id })
      .returning({ id: contactModel.id })
    const [contactInbox] = await db
      .insert(contactInboxModel)
      .values({
        contactId: contact.id,
        originalContactId: contact.id,
        inboxId: inbox.id,
        channel: "telegram",
        source: "telegram",
        sourceId: `pending-ws-${contact.id}`,
      })
      .returning({ id: contactInboxModel.id })
    await pendingAdClickService.record({
      workspaceId: workspace.id,
      contactInboxId: contactInbox.id,
      sourceId: "mid.ws",
      referral,
    })

    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspace.id))

    const rows = await db
      .select({ id: pendingAdClickModel.id })
      .from(pendingAdClickModel)
      .where(eq(pendingAdClickModel.workspaceId, workspace.id))
    expect(rows).toHaveLength(0)
    await db.delete(userModel).where(eq(userModel.id, owner.id))
  })
})
