// @vitest-environment node

/**
 * The queries behind the conversation and phone attribution facts, against a
 * real PostgreSQL: the messages that count for a conversation start, the ad
 * touch an outcome is credited to, and the fact upsert's revision rule. Every
 * case runs in a transaction that is rolled back. Skipped unless `DATABASE_URL`
 * points at a reachable database.
 */

import { createId } from "@chatbotx.io/utils"
import { describe, expect, test, vi } from "vitest"
import { type DatabaseClient, db, eq, sql } from "../../src/client"
import {
  advertisingAttributionFactRepository,
  NO_ORDER_COLUMNS,
} from "../../src/repositories/advertising-attribution-fact"
import { contactReferralEventRepository } from "../../src/repositories/contact-referral-event/repository"
import { orderRepository } from "../../src/repositories/order"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import { ShardedMessageRepository } from "../../src/sharding/message/repository/sharded-message-repository"
import {
  seedInbox,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

// The shard-range lookup is cached in Redis; the test reads straight through.
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, factory: () => unknown) => factory(),
}))

const databaseUrl = realDatabaseUrl()

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const T = new Date("2026-12-10T10:00:00.000Z")
const before = (ms: number) => new Date(T.getTime() - ms)
const bound = (date: Date, plusMicros?: number) => ({
  at: date.toISOString(),
  plusMicros,
})

const repositoryOn = (
  tx: DatabaseClient,
  options: { shardDown?: boolean } = {},
) => {
  const shard = { id: "local" }
  return new ShardedMessageRepository({
    discoverReadableShards: () =>
      Promise.resolve({
        readable: [{ client: tx, shard }],
        unavailable: options.shardDown
          ? [{ error: new Error("shard down"), shard: { id: "down" } }]
          : [],
      }),
    getWriteShardInfo: () => Promise.resolve(null),
    getShardClient: () => Promise.resolve(tx),
    withShardClientForRead: (
      _shard: unknown,
      run: (client: DatabaseClient) => Promise<unknown>,
    ) => run(tx),
  } as never)
}

describe.skipIf(!databaseUrl)("listEligibleDirectMessages", () => {
  const workspaceId = createId()
  const contactInboxId = createId()
  const otherContactInboxId = createId()
  const dm = createId()
  const emailThread = createId()
  const commentThread = createId()

  type Row = {
    id: string
    createdAt: Date
    messageType?: "incoming" | "outgoing" | "activity"
    type?: "message" | "comment"
    conversationId?: string
    contactInboxId?: string
    deletedAt?: Date
    sendError?: string
  }

  const seed = async (tx: DatabaseClient, rows: Row[]) => {
    await tx.insert(schema.messageModel).values(
      rows.map((row) => ({
        id: row.id,
        workspaceId,
        conversationId: row.conversationId ?? dm,
        contactInboxId: row.contactInboxId ?? contactInboxId,
        createdAt: row.createdAt,
        messageType: row.messageType ?? "incoming",
        senderType:
          (row.messageType ?? "incoming") === "incoming"
            ? ("contact" as const)
            : ("user" as const),
        contentType: "text" as const,
        type: row.type ?? "message",
        deletedAt: row.deletedAt,
        sendError: row.sendError,
        text: "hi",
      })),
    )
  }

  const list = async (
    tx: DatabaseClient,
    params: {
      createdAfter?: Date
      createdThrough?: Date
      incomingOnly?: boolean
      limit?: number
      after?: { createdAt: string; id: string }
      conversationIds?: string[]
    } = {},
  ) =>
    (
      await repositoryOn(tx).listEligibleDirectMessages({
        workspaceId,
        contactInboxId,
        conversationIds: params.conversationIds ?? [dm, emailThread],
        createdAfter: bound(params.createdAfter ?? before(30 * DAY_MS)),
        createdThrough: bound(params.createdThrough ?? T),
        incomingOnly: params.incomingOnly ?? false,
        limit: params.limit ?? 50,
        after: params.after,
      })
    ).map((row) => row.id)

  test("counts messages and the shop's own sends, never comments, activities, deleted or failed ones", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      await seed(tx, [
        { id: "101", createdAt: before(6 * HOUR_MS) },
        { id: "102", createdAt: before(5 * HOUR_MS), messageType: "outgoing" },
        { id: "103", createdAt: before(4 * HOUR_MS), type: "comment" },
        {
          id: "104",
          createdAt: before(3 * HOUR_MS),
          messageType: "activity",
        },
        {
          id: "105",
          createdAt: before(2 * HOUR_MS),
          deletedAt: before(HOUR_MS),
        },
        {
          id: "106",
          createdAt: before(HOUR_MS),
          messageType: "outgoing",
          sendError: "rejected",
        },
      ])

      expect(await list(tx)).toEqual(["101", "102"])
      expect(await list(tx, { incomingOnly: true })).toEqual(["101"])
    })
  })

  test("stays inside the contact inbox and its direct conversations", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      await seed(tx, [
        { id: "201", createdAt: before(5 * HOUR_MS) },
        {
          id: "202",
          createdAt: before(4 * HOUR_MS),
          conversationId: emailThread,
        },
        {
          id: "203",
          createdAt: before(3 * HOUR_MS),
          conversationId: commentThread,
        },
        {
          id: "204",
          createdAt: before(2 * HOUR_MS),
          contactInboxId: otherContactInboxId,
        },
      ])

      expect(await list(tx)).toEqual(["201", "202"])
    })
  })

  test("the lower bound is exclusive and the upper bound inclusive", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      await seed(tx, [
        { id: "301", createdAt: before(7 * DAY_MS) },
        { id: "302", createdAt: before(7 * DAY_MS - 1) },
        { id: "303", createdAt: T },
        { id: "304", createdAt: new Date(T.getTime() + 1) },
      ])

      expect(await list(tx, { createdAfter: before(7 * DAY_MS) })).toEqual([
        "302",
        "303",
      ])
    })
  })

  test("resumes after a keyset and breaks a shared time by id", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const same = before(HOUR_MS)
      await seed(tx, [
        { id: "401", createdAt: before(2 * HOUR_MS) },
        { id: "402", createdAt: same },
        { id: "403", createdAt: same },
      ])
      const page = await repositoryOn(tx).listEligibleDirectMessages({
        workspaceId,
        contactInboxId,
        conversationIds: [dm],
        createdAfter: bound(before(DAY_MS)),
        createdThrough: bound(T),
        incomingOnly: true,
        limit: 2,
      })

      expect(page.map((row) => row.id)).toEqual(["401", "402"])
      const last = page.at(-1)
      expect(
        await list(tx, {
          after: { createdAt: last?.createdAtText ?? "", id: last?.id ?? "" },
          incomingOnly: true,
        }),
      ).toEqual(["403"])
    })
  })

  test("bounds keep microseconds: a message a microsecond past the exclusive bound is in, one at it is out", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      await tx.execute(sql`
        INSERT INTO "Message" ("id", "workspaceId", "conversationId", "contactInboxId", "createdAt", "messageType", "senderType", "contentType", "type", "text")
        VALUES
          (601, ${workspaceId}, ${dm}, ${contactInboxId}, '2026-12-10T09:00:00.000100Z', 'incoming', 'contact', 'text', 'message', 'a'),
          (602, ${workspaceId}, ${dm}, ${contactInboxId}, '2026-12-10T09:00:00.000900Z', 'incoming', 'contact', 'text', 'message', 'b')`)

      const read = async (afterMicros: number) =>
        (
          await repositoryOn(tx).listEligibleDirectMessages({
            workspaceId,
            contactInboxId,
            conversationIds: [dm],
            createdAfter: {
              at: "2026-12-10T09:00:00.000000Z",
              plusMicros: afterMicros,
            },
            createdThrough: { at: "2026-12-10T09:00:00.000900Z" },
            incomingOnly: false,
            limit: 10,
          })
        ).map((row) => row.id)

      expect(await read(100)).toEqual(["602"])
      expect(await read(99)).toEqual(["601", "602"])
    })
  })

  test("several threads are merged oldest first and the limit applies to the merge", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      await seed(tx, [
        { id: "701", createdAt: before(5 * HOUR_MS) },
        {
          id: "702",
          createdAt: before(4 * HOUR_MS),
          conversationId: emailThread,
        },
        { id: "703", createdAt: before(3 * HOUR_MS) },
        {
          id: "704",
          createdAt: before(2 * HOUR_MS),
          conversationId: emailThread,
        },
      ])

      expect(await list(tx, { limit: 3 })).toEqual(["701", "702", "703"])
    })
  })

  test("a message database that cannot be read fails the read instead of returning nothing", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      await seed(tx, [{ id: "501", createdAt: before(HOUR_MS) }])

      await expect(
        repositoryOn(tx, { shardDown: true }).listEligibleDirectMessages({
          workspaceId,
          contactInboxId,
          conversationIds: [dm],
          createdAfter: bound(before(DAY_MS)),
          createdThrough: bound(T),
          incomingOnly: false,
          limit: 10,
        }),
      ).rejects.toThrow()
    })
  })
})

describe.skipIf(!databaseUrl)("findWinningAdTouch", () => {
  const seedChat = async (tx: DatabaseClient) => {
    const suffix = `${Date.now()}-${Math.random()}`
    const { workspaceId } = await seedOwnerWorkspace(tx, {
      prefix: "ads-attr",
      suffix,
    })
    const [contact] = await tx
      .insert(schema.contactModel)
      .values({ workspaceId })
      .returning({ id: schema.contactModel.id })
    const contactId = contact?.id ?? ""
    const inboxId = await seedInbox(tx, {
      name: "page",
      channel: "messenger",
      sourceId: `page-${suffix}`,
      workspaceId,
    })
    const addChat = async (name: string) => {
      const [row] = await tx
        .insert(schema.contactInboxModel)
        .values({
          originalContactId: contactId,
          contactId,
          inboxId,
          channel: "messenger",
          source: "messenger",
          sourceId: `${name}-${suffix}`,
        })
        .returning({ id: schema.contactInboxModel.id })
      return row?.id ?? ""
    }
    let counter = 0
    const addTouch = async (input: {
      contactInboxId: string
      occurredAt: Date
      adId: string
      /** When the touch was stored; defaults to its own time. */
      storedAt?: Date
      type?: "ad" | "refLink"
    }) => {
      counter += 1
      const [row] = await tx
        .insert(schema.contactReferralEventModel)
        .values({
          workspaceId,
          contactId,
          contactInboxId: input.contactInboxId,
          channel: "messenger",
          type: input.type ?? "ad",
          provider: "meta",
          occurredAt: input.occurredAt,
          createdAt: input.storedAt ?? input.occurredAt,
          adId: input.adId,
          dedupKey: `${input.adId}:${counter}`,
        })
        .returning({ id: schema.contactReferralEventModel.id })
      return row?.id ?? ""
    }
    const winner = async (contactInboxId: string, at: Date | string = T) =>
      (
        await contactReferralEventRepository.findWinningAdTouch(
          {
            workspaceId,
            contactInboxId,
            at: typeof at === "string" ? at : at.toISOString(),
          },
          tx,
        )
      )?.adId ?? null
    return { addChat, addTouch, winner }
  }

  test("the 7-day bound keeps microseconds", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedChat(tx)
      const chat = await addChat("micro")
      const id = await addTouch({
        contactInboxId: chat,
        occurredAt: T,
        adId: "edge",
      })
      await tx
        .update(schema.contactReferralEventModel)
        .set({
          occurredAt: sql`'2026-12-03T10:00:00.000500Z'::timestamptz`,
          createdAt: sql`'2026-12-03T10:00:00.000500Z'::timestamptz`,
        })
        .where(eq(schema.contactReferralEventModel.id, id))

      expect(await winner(chat, "2026-12-10T10:00:00.000400Z")).toBe("edge")
      expect(await winner(chat, "2026-12-10T10:00:00.000600Z")).toBeNull()
    })
  })

  test("the newest touch in the 7 days up to the outcome wins", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedChat(tx)
      const chat = await addChat("a")
      await addTouch({
        contactInboxId: chat,
        occurredAt: before(3 * DAY_MS),
        adId: "old",
      })
      await addTouch({
        contactInboxId: chat,
        occurredAt: before(DAY_MS),
        adId: "new",
      })

      expect(await winner(chat)).toBe("new")
    })
  })

  test("a touch exactly 7 days before counts, one older does not", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedChat(tx)
      const chat = await addChat("a")
      await addTouch({
        contactInboxId: chat,
        occurredAt: before(7 * DAY_MS + 1),
        adId: "stale",
      })
      expect(await winner(chat)).toBeNull()

      await addTouch({
        contactInboxId: chat,
        occurredAt: before(7 * DAY_MS),
        adId: "edge",
      })
      expect(await winner(chat)).toBe("edge")
    })
  })

  test("a touch after the outcome never wins it", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedChat(tx)
      const chat = await addChat("a")
      await addTouch({
        contactInboxId: chat,
        occurredAt: new Date(T.getTime() + 1000),
        adId: "later",
      })

      expect(await winner(chat)).toBeNull()
    })
  })

  test("a touch stored within 72 hours of the outcome counts, one stored later does not", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedChat(tx)
      const chat = await addChat("a")
      await addTouch({
        contactInboxId: chat,
        occurredAt: before(HOUR_MS),
        adId: "late-72h",
        storedAt: new Date(T.getTime() + 72 * HOUR_MS),
      })
      expect(await winner(chat)).toBe("late-72h")

      await addTouch({
        contactInboxId: chat,
        occurredAt: before(30 * 60 * 1000),
        adId: "too-late",
        storedAt: new Date(T.getTime() + 72 * HOUR_MS + 1000),
      })
      expect(await winner(chat)).toBe("late-72h")
    })
  })

  test("only ad touches of the same contact inbox count; a tie on time goes to the later id", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedChat(tx)
      const chat = await addChat("a")
      const other = await addChat("b")
      await addTouch({
        contactInboxId: chat,
        occurredAt: before(HOUR_MS),
        adId: "link",
        type: "refLink",
      })
      await addTouch({
        contactInboxId: other,
        occurredAt: before(HOUR_MS),
        adId: "elsewhere",
      })
      expect(await winner(chat)).toBeNull()

      await addTouch({
        contactInboxId: chat,
        occurredAt: before(2 * HOUR_MS),
        adId: "first",
      })
      await addTouch({
        contactInboxId: chat,
        occurredAt: before(2 * HOUR_MS),
        adId: "second",
      })
      expect(await winner(chat)).toBe("second")
    })
  })
})

describe.skipIf(!databaseUrl)("fact upsert", () => {
  const workspaceId = String(
    BigInt(9_100_000_000_000) + BigInt(Date.now()) * BigInt(1000),
  )
  const payload = {
    workspaceId,
    outcomeType: "conversationStarted" as const,
    outcomeKey: "msg-1",
    outcomeOccurredAt: T,
    contactId: "11",
    contactInboxId: "12",
    inboxId: "13",
    channel: "messenger",
    state: "organic" as const,
    network: null,
    adKey: null,
    campaignId: null,
    referralEventId: null,
    touchAt: null,
    ...NO_ORDER_COLUMNS,
  }
  const read = async (tx: DatabaseClient) =>
    (
      await advertisingAttributionFactRepository.findMany(
        { ...payload, outcomeKeys: [payload.outcomeKey] },
        tx,
      )
    )[0]
  const write = async (
    tx: DatabaseClient,
    next: Parameters<typeof advertisingAttributionFactRepository.upsert>[0],
  ) =>
    await advertisingAttributionFactRepository.upsert(
      next,
      (await read(tx)) ?? null,
      tx,
    )

  test("the first write is revision 1, an identical write changes nothing, a change bumps it", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      expect(await write(tx, payload)).toBe(true)
      expect((await read(tx))?.revision).toBe("1")

      expect(await write(tx, payload)).toBe(false)
      expect((await read(tx))?.revision).toBe("1")

      const credited = {
        ...payload,
        state: "attributed" as const,
        network: "meta",
        adKey: "ad-1",
      }
      expect(await write(tx, credited)).toBe(true)
      expect(await read(tx)).toMatchObject({
        revision: "2",
        state: "attributed",
        adKey: "ad-1",
      })
    })
  })
})

describe.skipIf(!databaseUrl)("order fact upsert", () => {
  const orderPayload = {
    workspaceId: String(
      BigInt(9_100_000_000_000) + BigInt(Date.now()) * BigInt(1000) + 7n,
    ),
    outcomeType: "orderCreated" as const,
    outcomeKey: "order-1",
    outcomeOccurredAt: T,
    contactId: "11",
    contactInboxId: "12",
    inboxId: "13",
    channel: "messenger",
    state: "attributed" as const,
    network: "meta",
    adKey: "ad-1",
    campaignId: null,
    referralEventId: "14",
    touchAt: before(DAY_MS),
    orderStatus: "accepted" as const,
    paymentStatus: "unpaid" as const,
    orderAcceptedAt: before(HOUR_MS),
    orderAcceptedAtSource: "orderEvent" as const,
    value: "12.5",
    currency: "USD",
  }
  const read = async (tx: DatabaseClient) =>
    (
      await advertisingAttributionFactRepository.findMany(
        { ...orderPayload, outcomeKeys: [orderPayload.outcomeKey] },
        tx,
      )
    )[0]
  const write = async (
    tx: DatabaseClient,
    next: Parameters<typeof advertisingAttributionFactRepository.upsert>[0],
  ) =>
    await advertisingAttributionFactRepository.upsert(
      next,
      (await read(tx)) ?? null,
      tx,
    )

  test("stores the order columns, ignores a rewrite of the same amount, and revises a change", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      expect(await write(tx, orderPayload)).toBe(true)
      expect(await read(tx)).toMatchObject({
        orderStatus: "accepted",
        orderAcceptedAtSource: "orderEvent",
        currency: "USD",
        revision: "1",
      })

      // The column reads back as 12.500000; the same amount is not a change.
      expect(await write(tx, orderPayload)).toBe(false)

      expect(
        await write(tx, {
          ...orderPayload,
          orderStatus: "cancelled" as const,
          paymentStatus: "refunded" as const,
          value: "20",
        }),
      ).toBe(true)
      expect(await read(tx)).toMatchObject({
        orderStatus: "cancelled",
        paymentStatus: "refunded",
        revision: "2",
      })
    })
  })
})

describe.skipIf(!databaseUrl)("contact-wide winner and order range", () => {
  const seedContact = async (tx: DatabaseClient) => {
    const suffix = `${Date.now()}-${Math.random()}`
    const { workspaceId } = await seedOwnerWorkspace(tx, {
      prefix: "ads-order",
      suffix,
    })
    const [contact] = await tx
      .insert(schema.contactModel)
      .values({ workspaceId })
      .returning({ id: schema.contactModel.id })
    const contactId = contact?.id ?? ""
    const addChat = async (name: string) => {
      const inboxId = await seedInbox(tx, {
        name,
        channel: "messenger",
        sourceId: `${name}-${suffix}`,
        workspaceId,
      })
      const [row] = await tx
        .insert(schema.contactInboxModel)
        .values({
          originalContactId: contactId,
          contactId,
          inboxId,
          channel: "messenger",
          source: "messenger",
          sourceId: `${name}-chat-${suffix}`,
        })
        .returning({ id: schema.contactInboxModel.id })
      return { contactInboxId: row?.id ?? "", inboxId }
    }
    let counter = 0
    const addTouch = async (input: {
      contactInboxId: string
      occurredAt: Date
      adId: string
      storedAt?: Date
    }) => {
      counter += 1
      await tx.insert(schema.contactReferralEventModel).values({
        workspaceId,
        contactId,
        contactInboxId: input.contactInboxId,
        channel: "messenger",
        type: "ad",
        provider: "meta",
        occurredAt: input.occurredAt,
        createdAt: input.storedAt ?? input.occurredAt,
        adId: input.adId,
        dedupKey: `${input.adId}:${counter}`,
      })
    }
    const winner = (at: Date) =>
      contactReferralEventRepository.findWinningAdTouchForContact(
        { workspaceId, contactId, at: at.toISOString() },
        tx,
      )
    const addOrder = async (createdAt: Date) => {
      counter += 1
      const [row] = await tx
        .insert(schema.orderModel)
        .values({
          workspaceId,
          contactId,
          createdAt,
          currency: "USD",
          discountTotal: 0,
          number: counter,
          serviceFeeTotal: 0,
          shippingTotal: 0,
          source: "manual",
          subtotal: 0,
          taxTotal: 0,
          total: 0,
        })
        .returning({ id: schema.orderModel.id })
      return row?.id ?? ""
    }
    return { addChat, addTouch, addOrder, winner, workspaceId, contactId }
  }

  test("the newest touch of the contact wins, whichever chat it came on", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedContact(tx)
      const first = await addChat("first")
      const second = await addChat("second")
      await addTouch({
        contactInboxId: first.contactInboxId,
        occurredAt: before(2 * DAY_MS),
        adId: "old",
      })
      await addTouch({
        contactInboxId: second.contactInboxId,
        occurredAt: before(DAY_MS),
        adId: "new",
      })

      const touch = await winner(T)

      expect(touch?.adId).toBe("new")
      expect(touch?.contactInboxId).toBe(second.contactInboxId)
    })
  })

  test("a click after the order never wins it, and one 7 days or more before does not either", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedContact(tx)
      const chat = await addChat("a")
      await addTouch({
        contactInboxId: chat.contactInboxId,
        occurredAt: new Date(T.getTime() + 1000),
        adId: "after",
      })
      await addTouch({
        contactInboxId: chat.contactInboxId,
        occurredAt: before(7 * DAY_MS + 1),
        adId: "stale",
      })

      expect(await winner(T)).toBeNull()
    })
  })

  test("a click stored within 72 hours of the order counts, one stored later does not", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addChat, addTouch, winner } = await seedContact(tx)
      const chat = await addChat("a")
      await addTouch({
        contactInboxId: chat.contactInboxId,
        occurredAt: before(HOUR_MS),
        adId: "late",
        storedAt: new Date(T.getTime() + 72 * HOUR_MS),
      })
      expect((await winner(T))?.adId).toBe("late")

      await addTouch({
        contactInboxId: chat.contactInboxId,
        occurredAt: before(30 * 60 * 1000),
        adId: "too-late",
        storedAt: new Date(T.getTime() + 72 * HOUR_MS + 1000),
      })
      expect((await winner(T))?.adId).toBe("late")
    })
  })

  test("lists the contact's orders created in the range, ascending, after a cursor", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { addOrder, workspaceId, contactId } = await seedContact(tx)
      const early = await addOrder(before(2 * DAY_MS))
      const inRange1 = await addOrder(before(HOUR_MS))
      const inRange2 = await addOrder(T)
      await addOrder(new Date(T.getTime() + DAY_MS))
      const list = (afterId?: string, limit = 10) =>
        orderRepository.listIdsByContactCreatedBetween(
          {
            workspaceId,
            contactId,
            from: before(DAY_MS),
            to: T,
            afterId,
            limit,
          },
          tx,
        )

      expect(early).not.toBe(inRange1)
      expect(await list()).toEqual([inRange1, inRange2])
      expect(await list(inRange1)).toEqual([inRange2])
      expect(await list(undefined, 1)).toEqual([inRange1])
    })
  })
})
