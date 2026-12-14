import "@chatbotx.io/business/audit"
import {
  conversationService,
  inboxTeamService,
  tagService,
} from "@chatbotx.io/business"
import { db } from "@chatbotx.io/database/client"
import { channelPostSyncRepository } from "@chatbotx.io/database/repositories"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  comment,
  conversationIdOf,
  postWorld,
} from "./support/inbox-filters-comments"
import {
  armSend,
  buildMessengerWorld,
  customerSays,
  FIRST_PARTY_APP_ID,
  type InboxFiltersWorld,
  inboxActions,
  listIds,
  newCustomer,
  pageReplies,
  sendPrivateReply,
} from "./support/inbox-filters-world"
import { json, outboundHttp } from "./support/outbound-http"
import { META_VERSION } from "./support/post-channel-case-types"
import { newThumbUrl } from "./support/post-channel-cases"
import { messengerCase } from "./support/post-channel-cases-meta"
import {
  assertThrowawayDatabase,
  closeDatabase,
  databaseNow,
  hasThrowawayDatabase,
} from "./support/real-database"
import { seedAgent, seedTeam } from "./support/seed"

/**
 * The writers behind the inbox filter columns, driven the way production
 * drives them: signed Messenger webhooks through the real handler and the
 * worker's real handlers, member actions through the services the API calls,
 * and only the Graph HTTP faked. Each test uses its own workspace.
 *
 * Live messages are stamped with the worker's JS clock (`new Date()`), so the
 * clock is faked to place a message earlier or later than another; a webhook's
 * own timestamp is never read for that.
 */

const MINUTE = 60_000
const BASE = new Date("2026-12-01T10:00:00.000Z").getTime()
const T = (minutes: number): Date => new Date(BASE + minutes * MINUTE)

const conversationRow = async (id: string) => {
  const row = await db.query.conversationModel.findFirst({ where: { id } })
  if (!row) {
    throw new Error(`conversation ${id} not found`)
  }
  return row
}

/** The conversation of a customer, or null when no webhook created one. */
const findConversation = async (
  world: InboxFiltersWorld,
  customer: { psid: string },
) => {
  const contactInbox = await db.query.contactInboxModel.findFirst({
    where: { inboxId: world.inboxId, sourceId: customer.psid },
  })
  if (!contactInbox) {
    return null
  }
  return (
    (await db.query.conversationModel.findFirst({
      where: {
        contactId: contactInbox.contactId,
        workspaceId: world.workspaceId,
      },
    })) ?? null
  )
}

/** Waits until the database clock is past `since`, so the next stamp differs. */
const pastDatabaseClock = async (since: Date, marginMs = 5): Promise<void> => {
  while ((await databaseNow()).getTime() < since.getTime() + marginMs) {
    // polling the database clock: the margin elapses without a sleep call
  }
}

/**
 * A mark that separates earlier writes from later ones for every clock the
 * product stamps with: the JS clock (activity) and the database clock (state
 * and tag changes). Returns once both are past the mark by a margin.
 */
const MARK_MARGIN_MS = 25
const markAfterWrites = async (): Promise<Date> => {
  const at = new Date(Math.max(Date.now(), (await databaseNow()).getTime()))
  while (
    Date.now() < at.getTime() + MARK_MARGIN_MS ||
    (await databaseNow()).getTime() < at.getTime() + MARK_MARGIN_MS
  ) {
    // polling both clocks: the margin elapses without a sleep call
  }
  return at
}

describe.skipIf(!hasThrowawayDatabase())(
  "inbox filter writers on real rows",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
      outboundHttp.reset()
    })
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })
    afterAll(async () => {
      expect(outboundHttp.unexpected()).toEqual([])
      outboundHttp.stop()
      await closeDatabase()
    })

    describe("firstCustomerMessageAt and contactRepliedAt", () => {
      const clockAt = (minutes: number) =>
        vi.useFakeTimers({ toFake: ["Date"], now: T(minutes) })

      test("the first customer message sets both; a duplicate delivery and a clock-skewed older message only move the first backwards", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const ada = newCustomer("Ada First")

        clockAt(10)
        const { id } = await customerSays(world, ada, T(10), "hello", {
          mid: "m_dup_1",
        })
        const afterFirst = await conversationRow(id)
        expect(afterFirst.firstCustomerMessageAt).toEqual(T(10))
        expect(afterFirst.contactRepliedAt).toEqual(T(10))

        // the same message redelivered later changes nothing
        vi.setSystemTime(T(12))
        await customerSays(world, ada, T(12), "hello", { mid: "m_dup_1" })
        const afterDuplicate = await conversationRow(id)
        expect(afterDuplicate.firstCustomerMessageAt).toEqual(T(10))
        expect(afterDuplicate.contactRepliedAt).toEqual(T(10))
        expect(afterDuplicate.lastActivityAt).toEqual(afterFirst.lastActivityAt)

        // a worker whose clock is behind stamps an older time: the first moves
        // back, the last customer message does not
        vi.setSystemTime(T(5))
        await customerSays(world, ada, T(5), "from a slow worker")
        const afterOlder = await conversationRow(id)
        expect(afterOlder.firstCustomerMessageAt).toEqual(T(5))
        expect(afterOlder.contactRepliedAt).toEqual(T(10))
      })

      test("the created date filter follows the first message, not the later ones", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const bob = newCustomer("Bob Created")
        clockAt(10)
        const { id } = await customerSays(world, bob, T(10), "first")
        vi.setSystemTime(T(40))
        await customerSays(world, bob, T(40), "second")

        const created = (from: number, to: number) =>
          listIds(world, {
            dateField: "created",
            from: T(from),
            to: T(to),
          })

        expect(await created(9, 11)).toEqual([id])
        expect(await created(39, 41)).toEqual([])
        // `to` is exclusive, `from` inclusive
        expect(await created(10, 11)).toEqual([id])
        expect(await created(9, 10)).toEqual([])
      })

      test("a native-app echo, a third-party echo and a reaction before any customer message never set it", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const cara = newCustomer("Cara Echo")
        const dan = newCustomer("Dan Echo")
        clockAt(10)

        await pageReplies(world, cara, T(10), "reply from the page inbox app")
        await pageReplies(world, dan, T(10), "reply from a partner", 123_456)
        for (const customer of [cara, dan]) {
          const row = await findConversation(world, customer)
          expect(row?.firstCustomerMessageAt ?? null).toBeNull()
          expect(row?.contactRepliedAt ?? null).toBeNull()
        }

        // The customer's own first message is the first customer message: the
        // live writer proposes its time and the min-merge stores it.
        vi.setSystemTime(T(30))
        const { id } = await customerSays(world, cara, T(30), "now I write")
        expect((await conversationRow(id)).firstCustomerMessageAt).toEqual(
          T(30),
        )
        // The echo of the page after it does not move it.
        vi.setSystemTime(T(31))
        await pageReplies(world, cara, T(31), "answer", FIRST_PARTY_APP_ID)
        expect((await conversationRow(id)).firstCustomerMessageAt).toEqual(
          T(30),
        )
      })

      test("a customer reaction leaves activity, first message and reply time unchanged", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const eve = newCustomer("Eve React")
        clockAt(10)
        const { id } = await customerSays(world, eve, T(10), "hello", {
          mid: "m_to_react",
        })
        const before = await conversationRow(id)

        vi.setSystemTime(T(20))
        const { processMessageReaction } = await import(
          "../../src/integration/handlers/received-message"
        )
        await processMessageReaction({
          action: "react",
          contactSourceId: eve.psid,
          emoji: "x",
          integrationIdentifier: world.pageId,
          integrationType: "messenger",
          messageId: "m_to_react",
        })

        const after = await conversationRow(id)
        expect(after.firstCustomerMessageAt).toEqual(
          before.firstCustomerMessageAt,
        )
        expect(after.contactRepliedAt).toEqual(before.contactRepliedAt)
        expect(after.lastActivityAt).toEqual(before.lastActivityAt)
        const reactions = await db.query.messageModel.findMany({
          where: { conversationId: id, messageType: "activity" },
        })
        expect(reactions.length).toBeGreaterThan(0)
      })
    })

    describe("archive and reopen on a customer message", () => {
      /** Runs `during` inside the inbound activity write: before it, or right after it. */
      const interceptActivity = (hooks: {
        before?: () => Promise<void>
        after?: () => Promise<void>
      }) => {
        const original =
          conversationService.recordInboundActivity.bind(conversationService)
        vi.spyOn(
          conversationService,
          "recordInboundActivity",
        ).mockImplementation(async (props) => {
          await hooks.before?.()
          const result = await original(props)
          await hooks.after?.()
          return result
        })
      }

      const archived = async (id: string) =>
        (await conversationRow(id)).archivedAt !== null

      test("an archive that lands between the handler's lookup and the activity write is reopened by that message", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const act = inboxActions(world)
        const gus = newCustomer("Gus Race")
        const { id } = await customerSays(world, gus, new Date(), "first")

        interceptActivity({ before: () => act.archive(gus) })
        await customerSays(world, gus, new Date(), "second")
        vi.restoreAllMocks()

        expect(await archived(id)).toBe(false)
        expect(await listIds(world)).toContain(id)
      })

      test("an archive made after the activity write is never undone by that message", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const act = inboxActions(world)
        const hal = newCustomer("Hal Race")
        const { id } = await customerSays(world, hal, new Date(), "first")

        interceptActivity({ after: () => act.archive(hal) })
        await customerSays(world, hal, new Date(), "second")
        vi.restoreAllMocks()

        expect(await archived(id)).toBe(true)
        expect(await listIds(world)).not.toContain(id)
        expect(await listIds(world, { resolution: "closed" })).toEqual([id])
      })

      test("a redelivered message, a page echo and a reaction do not reopen an archived conversation", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const act = inboxActions(world)
        const ivy = newCustomer("Ivy Quiet")
        const { id } = await customerSays(world, ivy, new Date(), "hello", {
          mid: "m_archived_dup",
        })
        await act.archive(ivy)

        await customerSays(world, ivy, new Date(), "hello", {
          mid: "m_archived_dup",
        })
        expect(await archived(id)).toBe(true)

        await pageReplies(world, ivy, new Date(), "native reply")
        expect(await archived(id)).toBe(true)

        const { processMessageReaction } = await import(
          "../../src/integration/handlers/received-message"
        )
        await processMessageReaction({
          action: "react",
          contactSourceId: ivy.psid,
          emoji: "x",
          integrationIdentifier: world.pageId,
          integrationType: "messenger",
          messageId: "m_archived_dup",
        })
        expect(await archived(id)).toBe(true)

        // a genuinely new message does reopen it
        await customerSays(world, ivy, new Date(), "a new question")
        expect(await archived(id)).toBe(false)
      })
    })

    describe("inboxStateChangedAt and tagsChangedAt", () => {
      const stamps = async (
        world: InboxFiltersWorld,
        customer: { psid: string },
      ) => {
        const conversation = await findConversation(world, customer)
        if (!conversation) {
          throw new Error("no conversation")
        }
        const contact = await db.query.contactModel.findFirst({
          where: { id: conversation.contactId },
        })
        return {
          conversationId: conversation.id,
          contactId: conversation.contactId,
          inboxStateChangedAt: (await conversationRow(conversation.id))
            .inboxStateChangedAt,
          tagsChangedAt: contact?.tagsChangedAt ?? null,
        }
      }

      const updatedWithin = async (
        world: InboxFiltersWorld,
        since: Date,
      ): Promise<string[]> =>
        await listIds(world, {
          dateField: "updated",
          from: since,
          resolution: "all",
          to: new Date(since.getTime() + 60 * MINUTE),
        })

      test("repeating the same archive, assignment or tag changes no timestamp; a real change moves it", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const grace = await seedAgent(world.workspaceId, "Grace")
        const act = inboxActions(world)
        const jon = newCustomer("Jon State")
        await customerSays(world, jon, new Date(), "hi")
        const start = await stamps(world, jon)
        expect(start.inboxStateChangedAt).toBeNull()
        expect(start.tagsChangedAt).toBeNull()

        await act.archive(jon)
        const archivedOnce = (await stamps(world, jon)).inboxStateChangedAt
        expect(archivedOnce).not.toBeNull()
        await pastDatabaseClock(archivedOnce as Date)
        await act.archive(jon)
        expect((await stamps(world, jon)).inboxStateChangedAt).toEqual(
          archivedOnce,
        )

        await act.assign(jon, `u_${grace.id}`)
        const assignedOnce = (await stamps(world, jon)).inboxStateChangedAt
        expect((assignedOnce as Date).getTime()).toBeGreaterThan(
          (archivedOnce as Date).getTime(),
        )
        await pastDatabaseClock(assignedOnce as Date)
        await act.assign(jon, `u_${grace.id}`)
        expect((await stamps(world, jon)).inboxStateChangedAt).toEqual(
          assignedOnce,
        )
        await act.assign(jon, null)
        const unassigned = (await stamps(world, jon)).inboxStateChangedAt
        expect((unassigned as Date).getTime()).toBeGreaterThan(
          (assignedOnce as Date).getTime(),
        )
        await pastDatabaseClock(unassigned as Date)
        await act.assign(jon, null)
        expect((await stamps(world, jon)).inboxStateChangedAt).toEqual(
          unassigned,
        )

        await act.tag(jon, ["vip"])
        const tagged = (await stamps(world, jon)).tagsChangedAt
        expect(tagged).not.toBeNull()
        await pastDatabaseClock(tagged as Date)
        await act.tag(jon, ["vip"])
        expect((await stamps(world, jon)).tagsChangedAt).toEqual(tagged)
        // detaching a tag the contact does not have is no change either
        await tagService.detachByNamesFromContacts({
          contactIds: [start.contactId],
          names: ["ghost"],
          workspaceId: world.workspaceId,
        })
        expect((await stamps(world, jon)).tagsChangedAt).toEqual(tagged)
        await tagService.detachByNamesFromContacts({
          contactIds: [start.contactId],
          names: ["vip"],
          workspaceId: world.workspaceId,
        })
        expect(
          ((await stamps(world, jon)).tagsChangedAt as Date).getTime(),
        ).toBeGreaterThan((tagged as Date).getTime())
      })

      test("the updated filter selects only the rows whose state or tags really changed", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const act = inboxActions(world)
        const quiet = newCustomer("Quiet One")
        const archivedCustomer = newCustomer("Archived One")
        const taggedCustomer = newCustomer("Tagged One")
        const quietRow = (await customerSays(world, quiet, new Date(), "a")).id
        const archivedRow = (
          await customerSays(world, archivedCustomer, new Date(), "b")
        ).id
        const taggedRow = (
          await customerSays(world, taggedCustomer, new Date(), "c")
        ).id
        // Past the messages' own activity time, so only state changes count.
        const marker = await markAfterWrites()

        await act.archive(archivedCustomer)
        await act.tag(taggedCustomer, ["hot"])
        // a no-op repeat
        await act.archive(archivedCustomer)

        const updated = (await updatedWithin(world, marker)).sort()
        expect(updated).toEqual([archivedRow, taggedRow].sort())
        expect(updated).not.toContain(quietRow)
      })

      test("deleting a team unassigns its conversations and stamps the state change", async () => {
        armSend()
        const world = await buildMessengerWorld()
        const act = inboxActions(world)
        const member = await seedAgent(world.workspaceId, "Member")
        const team = await seedTeam(world.workspaceId, "Doomed", [member.id])
        const kai = newCustomer("Kai Team")
        const { id } = await customerSays(world, kai, new Date(), "hi")
        await act.assign(kai, `t_${team}`)
        const assigned = await conversationRow(id)
        expect(assigned.assignedInboxTeamId).toBe(team)
        expect(await listIds(world, { assignedIds: [`t_${team}`] })).toEqual([
          id,
        ])
        const marker = await markAfterWrites()

        await inboxTeamService.delete({
          ids: [team],
          workspaceId: world.workspaceId,
        })

        const after = await conversationRow(id)
        expect(after.assignedInboxTeamId).toBeNull()
        expect(after.inboxStateChangedAt?.getTime()).toBeGreaterThanOrEqual(
          marker.getTime(),
        )
        expect(await listIds(world, { assignedIds: ["unassigned"] })).toEqual([
          id,
        ])
        expect(await updatedWithin(world, marker)).toEqual([id])
      })
    })

    describe("privateReplyAt through the real send path", () => {
      const GRAPH = `https://graph.facebook.com/${META_VERSION}`

      const buildCommentWorld = async () => {
        outboundHttp.onHost(
          "PUT",
          new URL(process.env.S3_ENDPOINT ?? "https://s3.invalid").host,
          () => new Response(null, { headers: { ETag: '"e2e"' }, status: 200 }),
        )
        const world = await buildMessengerWorld()
        armSend([world.pageId])
        const grace = await seedAgent(world.workspaceId, "Grace")
        await channelPostSyncRepository.ensureRows({
          inboxes: [{ channel: "messenger", id: world.inboxId }],
          now: new Date(),
          workspaceId: world.workspaceId,
        })
        const externalId = messengerCase.newPostId(world.pageId)
        const thumbUrl = newThumbUrl()
        outboundHttp.on(
          "GET",
          messengerCase.detailUrl(postWorld(world, externalId, thumbUrl)),
          (request) =>
            messengerCase.ok(postWorld(world, externalId, thumbUrl), request),
        )
        return { externalId, grace, thumbUrl, world }
      }

      const commentThread = async (
        built: Awaited<ReturnType<typeof buildCommentWorld>>,
        label: string,
      ) => {
        const customer = newCustomer(`${label} Commenter`)
        await comment(
          built.world,
          { externalId: built.externalId, thumbUrl: built.thumbUrl },
          "none",
          customer,
          "Price?",
        )
        const conversation = await conversationRow(
          await conversationIdOf(built.world, customer, built.externalId),
        )
        return { conversation, customer }
      }

      const statusOf = async (
        world: InboxFiltersWorld,
        status: "sent" | "notSent",
      ) => await listIds(world, { privateReplyStatus: status })

      const graphSends = (world: InboxFiltersWorld): number =>
        outboundHttp.callsTo("POST", `${GRAPH}/${world.pageId}/messages`)
          .length + outboundHttp.callsTo("POST", `${GRAPH}/me/messages`).length

      const failSend = (respond: () => Response) =>
        outboundHttp.on("POST", `${GRAPH}/me/messages`, respond)

      test("an accepted private reply marks the thread sent", async () => {
        const built = await buildCommentWorld()
        const { conversation, customer } = await commentThread(
          built,
          "Accepted",
        )
        expect(await statusOf(built.world, "notSent")).toEqual([
          conversation.id,
        ])

        await sendPrivateReply(
          built.world,
          customer,
          conversation.id,
          built.grace.id,
          "check your DMs",
        )

        expect(await statusOf(built.world, "sent")).toEqual([conversation.id])
        expect(await statusOf(built.world, "notSent")).toEqual([])
      })

      test("a send the provider rejects outright leaves no mark, so the thread can be answered again", async () => {
        const built = await buildCommentWorld()
        const { conversation, customer } = await commentThread(
          built,
          "Rejected",
        )
        const rejection = () =>
          json(
            {
              error: {
                code: 100,
                error_subcode: 2_018_278,
                message: "(#100) Invalid parameter",
                type: "OAuthException",
              },
            },
            400,
          )
        outboundHttp.on(
          "POST",
          `${GRAPH}/${built.world.pageId}/messages`,
          rejection,
        )
        failSend(rejection)

        await sendPrivateReply(
          built.world,
          customer,
          conversation.id,
          built.grace.id,
          "will be rejected",
        ).catch(() => undefined)

        expect(graphSends(built.world)).toBeGreaterThan(0)
        expect(await statusOf(built.world, "sent")).toEqual([])
        expect(await statusOf(built.world, "notSent")).toEqual([
          conversation.id,
        ])
      })

      test("a send whose outcome is unknown (server error) keeps the mark", async () => {
        const built = await buildCommentWorld()
        const { conversation, customer } = await commentThread(built, "Unknown")
        const unavailable = () =>
          json({ error: { code: 2, message: "temporarily unavailable" } }, 500)
        outboundHttp.on(
          "POST",
          `${GRAPH}/${built.world.pageId}/messages`,
          unavailable,
        )
        failSend(unavailable)

        await sendPrivateReply(
          built.world,
          customer,
          conversation.id,
          built.grace.id,
          "outcome unknown",
        ).catch(() => undefined)

        expect(await statusOf(built.world, "sent")).toEqual([conversation.id])
        expect(await statusOf(built.world, "notSent")).toEqual([])
      })

      test("a second member's reply after a proven rejection can still mark the thread", async () => {
        const built = await buildCommentWorld()
        const { conversation, customer } = await commentThread(built, "Retry")
        const rejection = () =>
          json(
            { error: { code: 100, message: "(#100) Invalid parameter" } },
            400,
          )
        outboundHttp.on(
          "POST",
          `${GRAPH}/${built.world.pageId}/messages`,
          rejection,
        )
        failSend(rejection)
        await sendPrivateReply(
          built.world,
          customer,
          conversation.id,
          built.grace.id,
          "first try",
        ).catch(() => undefined)
        expect(await statusOf(built.world, "notSent")).toEqual([
          conversation.id,
        ])

        armSend([built.world.pageId])
        await sendPrivateReply(
          built.world,
          customer,
          conversation.id,
          built.grace.id,
          "second try",
        )

        expect(await statusOf(built.world, "sent")).toEqual([conversation.id])
      })
    })
  },
)
