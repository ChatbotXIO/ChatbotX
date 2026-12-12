import { db } from "@chatbotx.io/database/client"
import type { IntegrationJobReceiveComment } from "@chatbotx.io/worker-config"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  type ChannelDriver,
  deliverIgnoredEmail,
  emailDriver,
  tiktokDriver,
  voiceDriver,
  zaloDriver,
  zaloPersonalDriver,
} from "./support/inbox-filters-channels"
import {
  type Customer,
  conversationOf,
  type InboxFiltersWorld,
  inboxActions,
  type ListFilters,
  listIds,
  membershipIds,
  sendPrivateReply,
} from "./support/inbox-filters-world"
import { outboundHttp } from "./support/outbound-http"
import { PNG_1X1 } from "./support/post-channel-case-types"
import { newThumbUrl } from "./support/post-channel-cases"
import { tiktokCase } from "./support/post-channel-cases-tiktok"
import {
  assertThrowawayDatabase,
  closeDatabase,
  databaseNow,
  hasThrowawayDatabase,
} from "./support/real-database"
import { seedAgent } from "./support/seed"

/**
 * The inbox filter markers on the channels no other chain test covers: Zalo
 * Official Account, Zalo personal, email, TikTok and voice. Every conversation is
 * created ONLY by the channel's inbound event through the same path production
 * uses, ending in the worker's real `receiveMessage`; the list is read with
 * `listInboxPage` and asserted as exact sets. Only outbound HTTP is faked.
 *
 * Entry points (see `support/inbox-filters-channels.ts`):
 *  - zalo          signed-free OA webhook -> `integration.handleRequest` -> `receiveMessage`
 *  - zaloPersonal  the listener's `message` callback cannot run (it needs a live Zalo Web
 *                  socket), so the test enters at the first in-repo function that holds the
 *                  decoded event: `toZaloPersonalPayload` (the listener's decoder), then the
 *                  job `start.ts` queues, then `receiveMessage`. The owner's own message
 *                  (`fromSelf`) is the echo; a send needs a live login, so it is not driven.
 *  - email         inbound-parse webhook (the IMAP poller queues the same job) ->
 *                  `integration.handleRequest` -> `receiveMessage`; a member reply goes through
 *                  the chat worker with the SMTP server's acceptance faked
 *  - tiktok        signed `TikTok-Signature` webhook (`im_receive_msg`, `im_send_msg`,
 *                  `comment.update`) -> `integration.handleRequest` -> `receiveMessage` /
 *                  `receiveComment`
 *  - voice         Twilio `voice` / `status` webhooks through `integration.handleRequest` with
 *                  the real signature check and the real Redis call session ->
 *                  `processVoiceCallStarted` -> `receiveMessage`
 *
 * Story per channel (workspace A; time = arrival order; M = database-clock marks):
 *    M0
 *  ada   writes                                         open, unreplied
 *  bob   writes, then a human answers                   answered (where the channel can be answered)
 *  cara  writes, archived, the SAME event again         closed (a re-delivery never reopens)
 *  dan   writes, archived, then the business messages   closed (an outgoing message never reopens)
 *    M1
 *  eve   the business messages first (where possible)   no customer message yet
 *    M2
 *  eve   writes                                         first customer message after M2
 *    M3
 *  cara  writes a NEW event                             reopened
 * Workspace B gets a look-alike customer with the same text that must never show.
 */

const S3_HOST = new URL(process.env.S3_ENDPOINT ?? "https://s3.invalid").host

const MARK_MARGIN_MS = 25
/** A time after which no write of the JS clock or the database clock can share the mark's millisecond. */
const mark = async (): Promise<Date> => {
  const at = new Date(Math.max(Date.now(), (await databaseNow()).getTime()))
  while (
    Date.now() < at.getTime() + MARK_MARGIN_MS ||
    (await databaseNow()).getTime() < at.getTime() + MARK_MARGIN_MS
  ) {
    // polling both clocks: the margin elapses without a sleep call
  }
  return at
}

const PEOPLE = ["ada", "bob", "cara", "dan", "eve"] as const
type Person = (typeof PEOPLE)[number]

type Story = {
  A: InboxFiltersWorld
  B: InboxFiltersWorld
  bConversation: string
  conv: Record<Person, string>
  customers: Record<Person, Customer>
  /** `Conversation` columns of eve after the business messaged first, before she wrote. */
  eveBeforeWriting: { firstCustomerMessageAt: Date | null } | null
  marks: { M0: Date; M1: Date; M2: Date; M3: Date }
  messageCount: { afterDuplicate: number; beforeDuplicate: number }
  /** Names that were closed right after the re-delivery / the business's message. */
  closedAfterDuplicate: Person[]
  closedAfterOutgoing: Person[]
}

const nameOf = (story: Story, id: string): Person => {
  const found = Object.entries(story.conv).find(([, value]) => value === id)
  if (!found) {
    throw new Error(`unknown conversation ${id}`)
  }
  return found[0] as Person
}

const conversationRow = async (id: string) => {
  const row = await db.query.conversationModel.findFirst({ where: { id } })
  if (!row) {
    throw new Error(`no conversation ${id}`)
  }
  return row
}

const countMessages = async (conversationId: string): Promise<number> =>
  (await db.query.messageModel.findMany({ where: { conversationId } })).length

const buildStory = async (driver: ChannelDriver): Promise<Story> => {
  driver.arm()
  const A = await driver.build()
  const B = await driver.build()
  const grace = await seedAgent(A.workspaceId, "Grace")
  const customers = Object.fromEntries(
    PEOPLE.map((person) => [person, driver.customer(`${person} Tester`)]),
  ) as Record<Person, Customer>
  const act = inboxActions(A)
  const closed = async (people: Person[]): Promise<Person[]> => {
    const ids = await listIds(A, { resolution: "closed" })
    const found: Person[] = []
    for (const person of people) {
      const row = await conversationOf(A, customers[person])
      if (ids.includes(row.id)) {
        found.push(person)
      }
    }
    return found
  }

  const M0 = await mark()
  await driver.says(A, customers.ada, "Hello from ada")
  await driver.says(A, customers.bob, "Question from bob")
  if (driver.answers) {
    await driver.answers(A, customers.bob, grace.id)
  }
  const caraEvent = await driver.says(A, customers.cara, "Question from cara")
  await act.archive(customers.cara)
  const beforeDuplicate = await countMessages(
    (await conversationOf(A, customers.cara)).id,
  )
  await driver.says(A, customers.cara, "Question from cara", {
    id: caraEvent,
  })
  const afterDuplicate = await countMessages(
    (await conversationOf(A, customers.cara)).id,
  )
  const closedAfterDuplicate = await closed(["ada", "bob", "cara"])
  await driver.says(A, customers.dan, "Question from dan")
  await act.archive(customers.dan)
  await driver.afterArchive(A, customers.dan, grace.id)
  const closedAfterOutgoing = await closed(["ada", "bob", "cara", "dan"])
  const M1 = await mark()

  let eveBeforeWriting: Story["eveBeforeWriting"] = null
  if (driver.echoOnly) {
    await driver.echoOnly(A, customers.eve)
    const eveRow = await conversationOf(A, customers.eve)
    eveBeforeWriting = {
      firstCustomerMessageAt: (await conversationRow(eveRow.id))
        .firstCustomerMessageAt,
    }
  }
  const M2 = await mark()
  await driver.says(A, customers.eve, "Question from eve")
  const M3 = await mark()
  await driver.says(A, customers.cara, "Cara again, a new message")

  const lookAlike = driver.customer("ada Tester")
  await driver.says(B, lookAlike, "Hello from ada")

  const conv = {} as Record<Person, string>
  for (const person of PEOPLE) {
    conv[person] = (await conversationOf(A, customers[person])).id
  }
  return {
    A,
    B,
    bConversation: (await conversationOf(B, lookAlike)).id,
    closedAfterDuplicate,
    closedAfterOutgoing,
    conv,
    customers,
    eveBeforeWriting,
    marks: { M0, M1, M2, M3 },
    messageCount: { afterDuplicate, beforeDuplicate },
  }
}

const channelBlock = (
  driver: ChannelDriver,
  extra?: (story: () => Story, driver: ChannelDriver) => void,
) => {
  describe.skipIf(!hasThrowawayDatabase())(
    `inbox filters over ${driver.label}`,
    () => {
      let story: Story
      beforeAll(async () => {
        await assertThrowawayDatabase()
        outboundHttp.reset()
        outboundHttp.onHost(
          "PUT",
          S3_HOST,
          () => new Response(null, { headers: { ETag: '"e2e"' }, status: 200 }),
        )
        story = await buildStory(driver)
      }, 180_000)
      afterAll(() => {
        expect(outboundHttp.unexpected()).toEqual([])
      })

      const read = async (filters: ListFilters = {}) =>
        (await listIds(story.A, filters)).map((id) => nameOf(story, id)).sort()
      const set = (...names: Person[]) => names.sort()
      const afterM = (date: Date, ms: number) => new Date(date.getTime() + ms)
      const answered = driver.answers ? ["bob"] : []
      const open = set("ada", "bob", "cara", "eve")

      test("a customer message writes firstCustomerMessageAt and lastActivityAt on its conversation", async () => {
        const { M0, M1 } = story.marks
        for (const person of ["ada", "bob"] as const) {
          const row = await conversationRow(story.conv[person])
          const first = row.firstCustomerMessageAt
          expect(first).not.toBeNull()
          expect((first as Date).getTime()).toBeGreaterThan(M0.getTime())
          expect((first as Date).getTime()).toBeLessThan(M1.getTime())
          expect(row.lastActivityAt).not.toBeNull()
          expect((row.lastActivityAt as Date).getTime()).toBeGreaterThanOrEqual(
            (first as Date).getTime(),
          )
        }
      })

      test("Created filter finds the customer's first message in its window and nowhere else", async () => {
        const { M0, M1, M2, M3 } = story.marks
        const created = (from: Date, to: Date) =>
          read({ dateField: "created", from, resolution: "all", to })
        expect(await created(M0, M1)).toEqual(set("ada", "bob", "cara", "dan"))
        // The business's own first message (an echo) is not a customer message:
        // eve is in no window until she writes herself.
        expect(await created(M1, M2)).toEqual([])
        expect(await created(M2, M3)).toEqual(["eve"])
        // A later message moves the marker back only (LEAST): cara stays in M0..M1.
        expect(await created(afterM(M3, 1), afterM(M3, 3_600_000))).toEqual([])
      })

      test("an outgoing / echo message alone does not write firstCustomerMessageAt", () => {
        if (driver.echoOnly) {
          expect(story.eveBeforeWriting).toEqual({
            firstCustomerMessageAt: null,
          })
        } else {
          expect(story.eveBeforeWriting).toBeNull()
        }
      })

      test("a new customer message reopens an archived conversation; a re-delivered event does not", async () => {
        expect(story.closedAfterDuplicate).toEqual(["cara"])
        expect(story.messageCount.afterDuplicate).toBe(
          story.messageCount.beforeDuplicate,
        )
        expect(await read({ resolution: "closed" })).toEqual(["dan"])
        expect(await read()).toEqual(open)
      })

      test("an outgoing message or provider callback does not reopen an archived conversation", () => {
        expect(story.closedAfterOutgoing).toEqual(["cara", "dan"])
      })

      test("replyState: answered conversations leave unreplied", async () => {
        expect(await read({ replyState: "unreplied" })).toEqual(
          open.filter((name) => !answered.includes(name)),
        )
      })

      test("kind: every conversation is direct, none is a comment", async () => {
        expect(await read({ kind: "direct" })).toEqual(open)
        expect(await read({ kind: "comment" })).toEqual([])
      })

      test("channel filter lists this channel only", async () => {
        expect(await read({ channel: driver.channel as never })).toEqual(open)
        expect(await read({ channel: "messenger" })).toEqual([])
      })

      test("listInboxMembership and listInboxPage agree", async () => {
        const all = Object.values(story.conv)
        for (const filters of [
          {},
          { replyState: "unreplied" },
          { resolution: "closed" },
          { dateField: "created", from: story.marks.M2, to: story.marks.M3 },
        ] as ListFilters[]) {
          expect((await membershipIds(story.A, filters, all)).sort()).toEqual(
            (await listIds(story.A, filters)).sort(),
          )
        }
      })

      test("workspace B's look-alike never shows in A, and A's never in B", async () => {
        const inA = await listIds(story.A, { resolution: "all" })
        expect(inA).not.toContain(story.bConversation)
        expect(inA).toHaveLength(PEOPLE.length)
        expect(await listIds(story.B, { resolution: "all" })).toEqual([
          story.bConversation,
        ])
      })

      extra?.(() => story, driver)
    },
  )
}

describe("inbox filter markers on channels without another chain test", () => {
  beforeAll(() => {
    outboundHttp.start()
  })
  afterAll(async () => {
    outboundHttp.stop()
    await closeDatabase()
  })

  channelBlock(zaloDriver)
  channelBlock(zaloPersonalDriver)

  channelBlock(emailDriver, (story, driver) => {
    test("mail from the inbox's own address and auto-replies open no conversation", async () => {
      const s = story()
      const stranger = driver.customer("Out Of Office")
      await deliverIgnoredEmail(s.A, "ownAddress", stranger)
      await deliverIgnoredEmail(s.A, "autoReply", stranger)
      const contactInbox = await db.query.contactInboxModel.findFirst({
        where: { inboxId: s.A.inboxId, sourceId: stranger.psid },
      })
      expect(contactInbox).toBeUndefined()
      expect(await listIds(s.A, { resolution: "all" })).toHaveLength(
        PEOPLE.length,
      )
    })

    test("a reply in an existing thread stays in the sender's one conversation", async () => {
      const s = story()
      const mails = await db.query.conversationModel.findMany({
        where: {
          contactId: (await conversationOf(s.A, s.customers.cara)).contactId,
        },
      })
      expect(mails).toHaveLength(1)
    })
  })

  channelBlock(tiktokDriver, (story) => {
    const commentOn = async (
      s: Story,
      commenter: string,
      text: string,
    ): Promise<{ conversationId: string; postId: string }> => {
      const { receiveComment } = await import(
        "../../src/integration/handlers/received-message"
      )
      const world = {
        accountId: s.A.pageId,
        inboxId: s.A.inboxId,
        postId: tiktokCase.newPostId(s.A.pageId),
        thumbUrl: newThumbUrl(),
        workspaceId: s.A.workspaceId,
      }
      const comment = {
        commentId: tiktokCase.newPostId(s.A.pageId),
        commenterId: commenter,
        text,
      }
      outboundHttp.on(
        "GET",
        world.thumbUrl,
        () =>
          new Response(PNG_1X1, {
            headers: {
              "content-length": String(PNG_1X1.length),
              "content-type": "image/png",
            },
          }),
      )
      outboundHttp.on("GET", tiktokCase.detailUrl(world), (request) =>
        tiktokCase.ok(world, request),
      )
      tiktokCase.incidental(world, comment)
      const jobs = await tiktokCase.deliver(world, comment)
      expect(jobs).toHaveLength(1)
      await receiveComment(jobs[0] as IntegrationJobReceiveComment["data"])
      const conversation = await db.query.conversationModel.findFirst({
        where: { workspaceId: s.A.workspaceId },
        orderBy: { createdAt: "desc" },
      })
      expect(conversation?.sourceId).toContain(world.postId)
      return {
        conversationId: (conversation as { id: string }).id,
        postId: world.postId,
      }
    }

    test("a comment is a comment conversation: kind=comment lists it, kind=direct does not, and a private reply sets the marker", async () => {
      const s = story()
      const grace = await seedAgent(s.A.workspaceId, "Priya")
      const { conversationId } = await commentOn(s, "viewer_one", "Love it")
      const conversation = await conversationRow(conversationId)
      expect(conversation.firstCustomerMessageAt).not.toBeNull()
      expect(conversation.privateReplyAt).toBeNull()

      const ids = (filters: ListFilters) => listIds(s.A, filters)
      expect(await ids({ kind: "comment" })).toEqual([conversationId])
      expect(await ids({ kind: "direct" })).not.toContain(conversationId)
      expect(
        await ids({ kind: "comment", privateReplyStatus: "notSent" }),
      ).toEqual([conversationId])
      expect(await ids({ kind: "comment", replyState: "unreplied" })).toEqual([
        conversationId,
      ])

      const contactInbox = await db.query.contactInboxModel.findFirst({
        where: { contactId: conversation.contactId, inboxId: s.A.inboxId },
      })
      await sendPrivateReply(
        s.A,
        {
          name: "viewer_one",
          psid: (contactInbox as { sourceId: string }).sourceId,
        },
        conversationId,
        grace.id,
        "Thanks, here is the offer",
      )
      expect(
        (await conversationRow(conversationId)).privateReplyAt,
      ).not.toBeNull()
      expect(
        await ids({ kind: "comment", privateReplyStatus: "sent" }),
      ).toEqual([conversationId])
      expect(
        await ids({ kind: "comment", privateReplyStatus: "notSent" }),
      ).toEqual([])
      // The private reply does not turn the comment thread into a direct conversation.
      expect(await ids({ kind: "direct" })).not.toContain(conversationId)
    })
  })

  channelBlock(voiceDriver, (story) => {
    test("the call-ended callback stores no message and the call's start row is the one customer message", async () => {
      const s = story()
      // `afterArchive` ran the status callback for dan: his only message is the call start.
      expect(await countMessages(s.conv.dan)).toBe(1)
      expect(await countMessages(s.conv.ada)).toBe(1)
    })
  })
})
