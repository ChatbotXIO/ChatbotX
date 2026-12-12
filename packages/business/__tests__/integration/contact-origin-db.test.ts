// @vitest-environment node

/**
 * The contact's origin against real PostgreSQL, through the same entry point
 * the inbound writers use (`conversationService.recordInboundActivity`): the
 * first contact message sets it from its ad and page touches, a strictly
 * earlier message replaces it, an equal time merges, a later message leaves it
 * alone, a comment never touches it, and the kill switch stops every delete
 * and insert.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run
 * __tests__/integration/contact-origin-db.test.ts`. Every row is written under
 * a workspace minted here and removed afterwards.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  messageModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"

const { emit } = vi.hoisted(() => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/event-bus")>()),
  emit,
}))

const { conversationService } = await import("../../src/conversation/service")
const { contactActivityService } = await import(
  "../../src/contact-activity/service"
)

const databaseUrl = (() => {
  const url = process.env.DATABASE_URL
  try {
    return url && new URL(url).port !== "1" ? url : null
  } catch {
    return null
  }
})()

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (offsetSeconds: number): Date =>
  new Date(T0.getTime() + offsetSeconds * 1000)

type Touches = {
  adId?: string
  pages?: string[]
}

describe.skipIf(!databaseUrl)("contact origin", () => {
  let workspaceId: string
  let ownerId: string
  let inboxId: string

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
        sourceId: `origin-${contact.id}`,
      })
      .returning({ id: contactInboxModel.id })
    const insertConversation = async (sourceId: string | null) => {
      const [conversation] = await db
        .insert(conversationModel)
        .values({ workspaceId, contactId: contact.id, sourceId })
        .returning({ id: conversationModel.id })
      return conversation.id
    }
    return {
      contactId: contact.id,
      contactInboxId: contactInbox.id,
      dm: await insertConversation(null),
      comment: await insertConversation("post-1"),
    }
  }
  type Fixture = Awaited<ReturnType<typeof newContact>>

  /** One contact message, with the conversation snapshot read the way a caller does. */
  const receive = async (
    fixture: Fixture,
    when: Date,
    touches: Touches = {},
    conversationId = fixture.dm,
  ) => {
    const conversation = await db.query.conversationModel.findFirst({
      where: { id: conversationId },
      columns: { firstCustomerMessageAt: true, sourceId: true },
    })
    if (!conversation) {
      throw new Error("fixture conversation missing")
    }
    await conversationService.recordInboundActivity({
      workspaceId,
      conversationId,
      contactInboxId: fixture.contactInboxId,
      contactId: fixture.contactId,
      tracking: touches.adId
        ? { referral: { adId: touches.adId, source: "ADS" } }
        : {},
      referralEventKey: `msg-${when.getTime()}-${touches.adId ?? "organic"}`,
      at: when,
      contactRepliedAt: when,
      origin: {
        conversation,
        webTouches: (touches.pages ?? []).map((referenceId) => ({
          referenceId,
          referenceType: "webPage" as const,
        })),
      },
    })
  }

  const originOf = async (fixture: Fixture) =>
    (
      await db.execute<{ referenceType: string; referenceId: string }>(sql`
        SELECT "referenceType"::text AS "referenceType", "referenceId"::text AS "referenceId"
        FROM "ContactActivity"
        WHERE "workspaceId" = ${workspaceId}::bigint
          AND "contactId" = ${fixture.contactId}::bigint
          AND "activityType" = 'originatedFrom'
        ORDER BY "referenceType", "referenceId"
      `)
    ).rows.map((row) => `${row.referenceType}:${row.referenceId}`)

  /** A stored contact message, as the backfill reads it. */
  const storeMessage = (fixture: Fixture, when: Date) =>
    db.insert(messageModel).values({
      workspaceId,
      conversationId: fixture.dm,
      contactInboxId: fixture.contactInboxId,
      createdAt: when,
      messageType: "incoming" as const,
      senderType: "contact" as const,
      contentType: "text" as const,
      type: "message" as const,
      text: "stored",
    })

  /** One backfill step over the DM of this fixture's workspace. */
  const backfill = (fixture: Fixture) =>
    conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId: (BigInt(fixture.dm) - 1n).toString(),
      runStart: new Date(Date.now() + 60_000),
      limit: 1000,
      scanWindowRows: 1000,
      maxWindows: 10,
      statementTimeout: "30s",
    })

  const markerOf = async (fixture: Fixture) =>
    (
      await db.query.conversationModel.findFirst({
        where: { id: fixture.dm },
        columns: { firstCustomerMessageAt: true },
      })
    )?.firstCustomerMessageAt?.getTime() ?? null

  const adClickedOf = async (fixture: Fixture) =>
    (
      await db.execute<{ referenceId: string }>(sql`
        SELECT "referenceId"::text AS "referenceId"
        FROM "ContactActivity"
        WHERE "workspaceId" = ${workspaceId}::bigint
          AND "contactId" = ${fixture.contactId}::bigint
          AND "activityType" = 'adClicked' AND "referenceType" = 'ad'
        ORDER BY "referenceId"
      `)
    ).rows.map((row) => row.referenceId)

  beforeAll(async () => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `origin-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "origin", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "Telegram",
        channel: "telegram",
        sourceId: `origin-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox.id
  })

  afterEach(() => {
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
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

  test("the first contact message sets the origin from its ad platform, ad and page", async () => {
    const fixture = await newContact()

    await receive(fixture, at(100), { adId: "5001", pages: ["7001"] })

    expect(await originOf(fixture)).toEqual([
      "ad:5001",
      "adProvider:1",
      "webPage:7001",
    ])
    expect(await adClickedOf(fixture)).toEqual(["5001"])
  })

  test("the backfill lowering a marker a live ad message set too late clears the origin that message wrote", async () => {
    const fixture = await newContact()
    // The conversation has an older stored message but its marker is still
    // NULL: a live ad message fills the marker and writes the origin.
    await storeMessage(fixture, at(10))
    await receive(fixture, at(500), { adId: "5001", pages: ["7001"] })
    expect(await originOf(fixture)).toEqual([
      "ad:5001",
      "adProvider:1",
      "webPage:7001",
    ])

    await backfill(fixture)

    // The marker is now the stored message, which carried no touches.
    expect(await originOf(fixture)).toEqual([])
    // What the live message was seen doing is still recorded.
    expect(await adClickedOf(fixture)).toEqual(["5001"])
  })

  test("a failed origin clear rolls the marker back with it: nothing is half written and a retry redoes both", async () => {
    const fixture = await newContact()
    await storeMessage(fixture, at(10))
    await receive(fixture, at(500), { adId: "5003" })
    const clear = vi
      .spyOn(contactActivityService, "clearActivityTypeForContacts")
      .mockRejectedValueOnce(new Error("origin delete failed"))

    try {
      await expect(backfill(fixture)).rejects.toThrow("origin delete failed")
      // The marker is still the live one and the stale origin is still there,
      // so a rerun sees a row to change and clears it.
      expect(await markerOf(fixture)).toBe(at(500).getTime())
      expect(await originOf(fixture)).toEqual(["ad:5003", "adProvider:1"])

      const retry = await backfill(fixture)

      expect(retry.changedCount).toBe(1)
      expect(await markerOf(fixture)).toBe(at(10).getTime())
      expect(await originOf(fixture)).toEqual([])
    } finally {
      clear.mockRestore()
    }
  })

  test("the backfill clears a superseded origin even while activity recording is switched off", async () => {
    const fixture = await newContact()
    await storeMessage(fixture, at(10))
    await receive(fixture, at(500), { adId: "5004" })
    process.env.CONTACT_ACTIVITY_WRITES_ENABLED = "false"

    await backfill(fixture)

    expect(await originOf(fixture)).toEqual([])
  })

  test("the backfill leaves the origin alone when the live marker was already the true earliest", async () => {
    const fixture = await newContact()
    await storeMessage(fixture, at(100))
    await receive(fixture, at(100), { adId: "5002" })
    expect(await originOf(fixture)).toEqual(["ad:5002", "adProvider:1"])

    const step = await backfill(fixture)

    expect(step.changedCount).toBe(0)
    expect(await originOf(fixture)).toEqual(["ad:5002", "adProvider:1"])
  })

  test("a later message adds its touches but leaves the origin as it was", async () => {
    const fixture = await newContact()
    await receive(fixture, at(100), { adId: "5001" })

    await receive(fixture, at(200), { adId: "5002", pages: ["7002"] })

    expect(await originOf(fixture)).toEqual(["ad:5001", "adProvider:1"])
    expect(await adClickedOf(fixture)).toEqual(["5001", "5002"])
  })

  test("a strictly earlier message replaces the origin with its own touches", async () => {
    const fixture = await newContact()
    await receive(fixture, at(300), { adId: "5001", pages: ["7001"] })

    await receive(fixture, at(100), { pages: ["7002"] })

    expect(await originOf(fixture)).toEqual(["webPage:7002"])
    // What the later message was seen doing is not undone.
    expect(await adClickedOf(fixture)).toEqual(["5001"])
  })

  test("an earlier message with no touches leaves the contact without an origin", async () => {
    const fixture = await newContact()
    await receive(fixture, at(300), { adId: "5001" })

    await receive(fixture, at(100))

    expect(await originOf(fixture)).toEqual([])
  })

  test("a message at the same time merges its touches into the origin", async () => {
    const fixture = await newContact()
    await receive(fixture, at(100), { adId: "5001" })

    await receive(fixture, at(100), { pages: ["7001"] })

    expect(await originOf(fixture)).toEqual([
      "ad:5001",
      "adProvider:1",
      "webPage:7001",
    ])
  })

  test("a redelivered first message leaves the origin unchanged", async () => {
    const fixture = await newContact()

    await receive(fixture, at(100), { adId: "5001", pages: ["7001"] })
    await receive(fixture, at(100), { adId: "5001", pages: ["7001"] })

    expect(await originOf(fixture)).toEqual([
      "ad:5001",
      "adProvider:1",
      "webPage:7001",
    ])
  })

  test("concurrent deliveries in any order settle on the touches of the earliest message", async () => {
    const fixture = await newContact()

    await Promise.all([
      receive(fixture, at(300), { adId: "5003" }),
      receive(fixture, at(100), { pages: ["7001"] }),
      receive(fixture, at(200), { adId: "5002" }),
    ])

    expect(await originOf(fixture)).toEqual(["webPage:7001"])
  })

  test("a comment never changes the origin, even one earlier than the direct message", async () => {
    const fixture = await newContact()
    await receive(fixture, at(300), { adId: "5001" })

    await receive(fixture, at(100), { pages: ["7002"] }, fixture.comment)

    expect(await originOf(fixture)).toEqual(["ad:5001", "adProvider:1"])
  })

  test("with the kill switch off nothing is deleted and nothing is inserted", async () => {
    const fixture = await newContact()
    await receive(fixture, at(300), { adId: "5001" })

    process.env.CONTACT_ACTIVITY_WRITES_ENABLED = "false"
    await receive(fixture, at(100), { pages: ["7002"] })

    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
    expect(await originOf(fixture)).toEqual(["ad:5001", "adProvider:1"])
  })

  describe("history that turns out earlier (bulkAdvanceActivityAndAiContextMarker)", () => {
    const bulk = (
      rows: { conversationId: string; firstCustomerMessageAt: Date | null }[],
    ) =>
      conversationService.bulkAdvanceActivityAndAiContextMarker({
        workspaceId,
        rows: rows.map((row) => ({
          ...row,
          newestMessageAt: null,
          aiMarkerMessageId: null,
        })),
      })

    test("an earlier imported message clears the origin a live message set, a later or equal one leaves it", async () => {
      const fixture = await newContact()
      await receive(fixture, at(300), { adId: "5001", pages: ["7001"] })

      await bulk([
        { conversationId: fixture.dm, firstCustomerMessageAt: at(400) },
      ])
      await bulk([
        { conversationId: fixture.dm, firstCustomerMessageAt: at(300) },
      ])
      await bulk([{ conversationId: fixture.dm, firstCustomerMessageAt: null }])
      expect(await originOf(fixture)).toEqual([
        "ad:5001",
        "adProvider:1",
        "webPage:7001",
      ])

      await bulk([
        { conversationId: fixture.dm, firstCustomerMessageAt: at(100) },
      ])

      expect(await originOf(fixture)).toEqual([])
      expect(await adClickedOf(fixture)).toEqual(["5001"])
    })

    test("a comment conversation in the batch clears nothing", async () => {
      const fixture = await newContact()
      await receive(fixture, at(300), { adId: "5001" })

      await bulk([
        { conversationId: fixture.comment, firstCustomerMessageAt: at(100) },
      ])

      expect(await originOf(fixture)).toEqual(["ad:5001", "adProvider:1"])
    })

    test("a marker that was empty before the import (nothing to supersede) clears nothing", async () => {
      const fixture = await newContact()
      await receive(fixture, at(300), { adId: "5001" })
      await db.execute(
        sql`UPDATE "Conversation" SET "firstCustomerMessageAt" = NULL WHERE "id" = ${fixture.dm}::bigint`,
      )

      await bulk([
        { conversationId: fixture.dm, firstCustomerMessageAt: at(100) },
      ])

      expect(await originOf(fixture)).toEqual(["ad:5001", "adProvider:1"])
    })

    test("with the kill switch off the marker moves and the origin stays", async () => {
      const fixture = await newContact()
      await receive(fixture, at(300), { adId: "5001" })

      process.env.CONTACT_ACTIVITY_WRITES_ENABLED = "false"
      await bulk([
        { conversationId: fixture.dm, firstCustomerMessageAt: at(100) },
      ])
      delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED

      expect(await originOf(fixture)).toEqual(["ad:5001", "adProvider:1"])
    })

    test("a 200-row batch clears exactly the contacts whose marker moved earlier", async () => {
      const fixtures = await Promise.all(
        Array.from({ length: 200 }, () => newContact()),
      )
      for (const fixture of fixtures) {
        await receive(fixture, at(300), { adId: "5001" })
      }

      await bulk(
        fixtures.map((fixture, index) => ({
          conversationId: fixture.dm,
          firstCustomerMessageAt: index % 2 === 0 ? at(100) : at(400),
        })),
      )

      const cleared = await Promise.all(
        fixtures.map(async (fixture) => (await originOf(fixture)).length === 0),
      )
      expect(cleared.filter(Boolean)).toHaveLength(100)
      expect(
        cleared.every((isCleared, index) => isCleared === (index % 2 === 0)),
      ).toBe(true)
    }, 60_000)
  })

  test("an echo of the business's own reply never reaches the origin", async () => {
    const fixture = await newContact()

    await conversationService.recordInboundActivity({
      workspaceId,
      conversationId: fixture.dm,
      contactInboxId: fixture.contactInboxId,
      contactId: fixture.contactId,
      tracking: {},
      at: at(100),
      isExternalHumanEcho: true,
    })

    expect(await originOf(fixture)).toEqual([])
  })
})
