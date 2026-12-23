// @vitest-environment node

/**
 * The conversation facts against real PostgreSQL, with real transactions and
 * the real per-contact-inbox advisory lock: a message stored late takes the
 * start from a later one, jobs racing on one message leave one fact, and a
 * duplicated job leaves one fact. Skipped unless `DATABASE_URL` points at
 * a reachable database; run it with `pnpm --filter @chatbotx.io/business test:db`.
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
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { adsAttributionService } from "../../src/ads-attribution/service"

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const databaseUrl = realDatabaseUrl()

const DAY_MS = 24 * 60 * 60 * 1000

type StoredMessage = { id: string; createdAt: Date }

describe.skipIf(!databaseUrl)("ads attribution facts", () => {
  let workspaceId: string
  let ownerId: string
  let inboxId: string

  /** A contact inbox with its direct conversation and no messages yet. */
  const newChat = async () => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    const contactId = contact?.id ?? ""
    const [contactInbox] = await db
      .insert(contactInboxModel)
      .values({
        contactId,
        originalContactId: contactId,
        inboxId,
        channel: "telegram",
        source: "telegram",
        sourceId: `ads-facts-${contactId}`,
      })
      .returning({ id: contactInboxModel.id })
    const [conversation] = await db
      .insert(conversationModel)
      .values({ workspaceId, contactId })
      .returning({ id: conversationModel.id })
    return {
      contactInboxId: contactInbox?.id ?? "",
      conversationId: conversation?.id ?? "",
    }
  }

  const insertIncoming = async (
    chat: { contactInboxId: string; conversationId: string },
    createdAt: Date,
  ): Promise<StoredMessage> => {
    const [row] = await db
      .insert(messageModel)
      .values({
        workspaceId,
        conversationId: chat.conversationId,
        contactInboxId: chat.contactInboxId,
        createdAt,
        messageType: "incoming",
        senderType: "contact",
        contentType: "text",
        type: "message",
        text: "hi",
      })
      .returning({ id: messageModel.id })
    return { id: row?.id ?? "", createdAt }
  }

  const runJob = (contactInboxId: string, message: StoredMessage) =>
    adsAttributionService.processMessage({
      workspaceId,
      contactInboxId,
      messageId: message.id,
      messageCreatedAt: message.createdAt.toISOString(),
      conversationCandidate: true,
      phone: false,
    })

  const runRecount = (contactInboxId: string, from: Date, to: Date) =>
    adsAttributionService.recount({
      workspaceId,
      contactInboxId,
      from: from.toISOString(),
      to: to.toISOString(),
    })

  const startsOf = async (contactInboxId: string) =>
    (
      await db.execute<{
        outcomeKey: string
        state: string
        revision: string
      }>(sql`
        SELECT "outcomeKey", "state"::text AS "state", "revision"::text AS "revision"
        FROM "AdvertisingAttributionFact"
        WHERE "workspaceId" = ${workspaceId}::bigint
          AND "contactInboxId" = ${contactInboxId}::bigint
          AND "outcomeType" = 'conversationStarted'
      `)
    ).rows

  const countedStarts = async (contactInboxId: string) =>
    (await startsOf(contactInboxId)).filter(
      (fact) => fact.state !== "retracted",
    )

  beforeAll(async () => {
    const [owner] = await db
      .insert(userModel)
      .values({
        email: `ads-facts-${Date.now()}-${Math.random()}@example.test`,
      })
      .returning({ id: userModel.id })
    ownerId = owner?.id ?? ""
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "ads-facts", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace?.id ?? ""
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "Telegram",
        channel: "telegram",
        sourceId: `ads-facts-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox?.id ?? ""
  })

  afterAll(async () => {
    await db.execute(
      sql`DELETE FROM "AdvertisingAttributionFact" WHERE "workspaceId" = ${workspaceId}::bigint`,
    )
    await db
      .delete(messageModel)
      .where(eq(messageModel.workspaceId, workspaceId))
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  test("an earlier message stored late takes the start from a later one counted before it, even when the later job runs again at once", async () => {
    const chat = await newChat()
    const later = await insertIncoming(chat, new Date(Date.now() - 60_000))
    await runJob(chat.contactInboxId, later)
    expect(await countedStarts(chat.contactInboxId)).toHaveLength(1)

    const earlier = await insertIncoming(
      chat,
      new Date(later.createdAt.getTime() - 3 * DAY_MS),
    )
    await Promise.all([
      runJob(chat.contactInboxId, earlier),
      runJob(chat.contactInboxId, later),
    ])

    const counted = await countedStarts(chat.contactInboxId)
    expect(counted.map((fact) => fact.outcomeKey)).toEqual([earlier.id])
    const laterFact = (await startsOf(chat.contactInboxId)).find(
      (fact) => fact.outcomeKey === later.id,
    )
    expect(laterFact?.state).toBe("retracted")
  })

  test("the job of an earlier message alone retracts the later start it ends", async () => {
    const chat = await newChat()
    const later = await insertIncoming(chat, new Date(Date.now() - 60_000))
    await runJob(chat.contactInboxId, later)

    const earlier = await insertIncoming(
      chat,
      new Date(later.createdAt.getTime() - 3 * DAY_MS),
    )
    await runJob(chat.contactInboxId, earlier)

    const counted = await countedStarts(chat.contactInboxId)
    expect(counted.map((fact) => fact.outcomeKey)).toEqual([earlier.id])
  })

  test("a live job and a recount settling one message at once leave one fact written once", async () => {
    const chat = await newChat()
    const message = await insertIncoming(chat, new Date(Date.now() - 60_000))

    await Promise.all([
      runJob(chat.contactInboxId, message),
      runRecount(
        chat.contactInboxId,
        new Date(message.createdAt.getTime() - 1000),
        new Date(message.createdAt.getTime() + 1000),
      ),
    ])

    const facts = await startsOf(chat.contactInboxId)
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({
      outcomeKey: message.id,
      state: "organic",
      revision: "1",
    })
  })

  test("the same job delivered twice at once leaves one fact", async () => {
    const chat = await newChat()
    const message = await insertIncoming(chat, new Date(Date.now() - 60_000))

    await Promise.all([
      runJob(chat.contactInboxId, message),
      runJob(chat.contactInboxId, message),
    ])

    expect(await countedStarts(chat.contactInboxId)).toHaveLength(1)
  })
})
