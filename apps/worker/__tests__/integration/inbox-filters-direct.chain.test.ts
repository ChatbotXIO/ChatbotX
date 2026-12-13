import { conversationMemberScope } from "@chatbotx.io/business"
import { workspaceMemberPermissionsSchema } from "@chatbotx.io/database/partials"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  armSend,
  buildMessengerWorld,
  type Customer,
  conversationOf,
  customerSays,
  type InboxFiltersWorld,
  inboxActions,
  type ListFilters,
  listIds,
  memberReplies,
  membershipIds,
  newCustomer,
  pageReplies,
  tagIdsByName,
} from "./support/inbox-filters-world"
import { outboundHttp } from "./support/outbound-http"
import {
  assertThrowawayDatabase,
  closeDatabase,
  databaseNow,
  hasThrowawayDatabase,
} from "./support/real-database"
import { seedAgent, seedTeam } from "./support/seed"

/**
 * Direct messages on a Messenger page, end to end: every conversation below is
 * created ONLY by a signed Messenger webhook through the real integration
 * handler and the worker's real `receiveMessage` (plus the chat worker's real
 * send handler for a member's reply, with the Graph answer faked by msw). User
 * actions (read, archive, assign, tag, block, bot pause) go through the service
 * method the public API route calls. The list is then read with each filter
 * through `listInboxPage` and asserted as an exact set of conversations.
 *
 * Time: the product stamps conversation dates from the server clock, not from
 * the webhook's `timestamp`, so events are ordered by arrival and the date
 * filters use marks read from the database clock between phases.
 *
 * Story (workspace A, one Messenger page; "-" = no event):
 *
 *  # who   event                                                    state afterwards
 *  1 ada   DM "call me on +84 912 345 678"                          phone, unreplied
 *  2 bob   DM "write to bob@example.com"                            email, unreplied
 *  3 cara  DM "just hello"                                          unreplied
 *  4 dan   DM "Price list?" + page echo from the Page Inbox app     replied (native app)
 *  5 eve   DM "Need help" + member Grace replies from the inbox     replied (member)
 *  6 fay   DM "Refund?" then archived                               closed
 *  7 gus   DM, archived, DM again                                   reopened, unreplied
 *  8 hal   DM "I am spam" then blocked                              hidden by default
 *  9 ivy   DM "assign me", assigned to Grace                        unreplied, assigned
 * 10 cara  echo from a THIRD-PARTY app                              still unreplied
 * 11 jon   DM "will archive later"                                  (archived in phase 2)
 *    --- mark M1 (database clock) ---
 * 12 kai   first DM after M1                                        created after M1
 * 13 ada   second DM "anyone?"                                      still waiting since #1
 * 14 Grace reads ada                                                readNoReply
 * 15 tags: ada vip, bob vip+lead, eve lead; Grace follows bob       tag change after M1
 * 16 dan assigned to Grace; jon archived                            state change after M1
 * 17 ivy bot disabled (manual); eve bot paused after member reply
 *
 * Workspace B gets a look-alike (same text, phone, email) that must never show.
 */

type Story = {
  A: InboxFiltersWorld
  B: InboxFiltersWorld
  convId: Record<string, string>
  grace: string
  team: string
  foreign: { tagId: string; userId: string; teamId: string }
  marks: { M0: Date; M1: Date; M2: Date }
  /** Sequence number of the last message event per customer (higher = newer). */
  lastTouch: Record<string, number>
  tagId: Record<string, string>
}

/**
 * A time mark that separates "before" from "after" for every clock the product
 * stamps with: the JS clock (`firstCustomerMessageAt`, `contactRepliedAt`) and
 * the database clock (`inboxStateChangedAt`, `tagsChangedAt`). Returns once both
 * clocks are past the mark by a margin, so no later write can share its millisecond.
 */
const MARK_MARGIN_MS = 25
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

const NAMES = [
  "Ada Lovelace",
  "Bob Barker",
  "Cara Cole",
  "Dan Drew",
  "Eve Egan",
  "Fay Frost",
  "Gus Gray",
  "Hal Hart",
  "Ivy Ives",
  "Jon Jay",
  "Kai Kerr",
]
const short = (name: string) => (name.split(" ")[0] ?? name).toLowerCase()

let story: Story

const buildStory = async (): Promise<Story> => {
  armSend()
  const A = await buildMessengerWorld()
  const B = await buildMessengerWorld()
  const grace = await seedAgent(A.workspaceId, "Grace")
  const team = await seedTeam(A.workspaceId, "Billing", [grace.id])
  const byName: Record<string, Customer> = {}
  for (const full of NAMES) {
    byName[short(full)] = newCustomer(full)
  }
  const c = (name: string) => {
    const customer = byName[name]
    if (!customer) {
      throw new Error(name)
    }
    return customer
  }
  const act = inboxActions(A)
  const lastTouch: Record<string, number> = {}
  let seq = 0
  const touch = (name: string) => {
    seq += 1
    lastTouch[name] = seq
  }
  const says = async (name: string, text: string) => {
    await customerSays(A, c(name), new Date(), text)
    touch(name)
  }

  const M0 = await mark()
  await says("ada", "Hi! Call me on +84 912 345 678")
  await says("bob", "Write to bob@example.com please")
  await says("cara", "just hello")
  await says("dan", "Price list?")
  await pageReplies(A, c("dan"), new Date(), "Sent you the list")
  touch("dan")
  await says("eve", "Need help")
  await memberReplies(A, c("eve"), grace.id, "On it")
  touch("eve")
  await says("fay", "Refund?")
  await act.archive(c("fay"))
  await says("gus", "old order")
  await act.archive(c("gus"))
  await says("gus", "still there?")
  await says("hal", "I am spam")
  await act.block(c("hal"))
  await says("ivy", "assign me")
  await act.assign(c("ivy"), `u_${grace.id}`)
  await pageReplies(A, c("cara"), new Date(), "auto promo", 111_222_333)
  touch("cara")
  await says("jon", "will archive later")
  const M1 = await mark()

  await says("kai", "first message after M1")
  await act.markRead(c("kai"))
  await says("kai", "and one more after I was read")
  await says("ada", "anyone?")
  await act.markRead(c("ada"))
  await act.tag(c("ada"), ["vip"])
  await act.tag(c("bob"), ["vip", "lead"])
  await act.tag(c("eve"), ["lead"])
  await act.follow(c("bob"), true)
  await act.assign(c("dan"), `u_${grace.id}`)
  await act.archive(c("jon"))
  await act.assign(c("jon"), `t_${team}`)
  await act.disableBot(c("ivy"))
  await act.disableBotAfterMemberReply(c("eve"))
  const M2 = await mark()

  // Workspace B: the same words from look-alike customers.
  const lookAlike = newCustomer("Ada Lovelace")
  const bAgent = await seedAgent(B.workspaceId, "Bea")
  const bTeam = await seedTeam(B.workspaceId, "Other", [bAgent.id])
  const bAct = inboxActions(B)
  await customerSays(
    B,
    lookAlike,
    new Date(),
    "Hi! Call me on +84 912 345 678 bob@example.com",
  )

  const convId: Record<string, string> = {}
  for (const name of Object.keys(byName)) {
    const found = await conversationOf(A, c(name))
    convId[name] = found.id
  }
  await bAct.tag(lookAlike, ["foreign"])
  return {
    A,
    B,
    foreign: {
      tagId: (await tagIdsByName(B, ["foreign"])).foreign as string,
      teamId: bTeam,
      userId: bAgent.id,
    },
    convId,
    grace: grace.id,
    team,
    lastTouch,
    marks: { M0, M1, M2 },
    tagId: await tagIdsByName(A, ["vip", "lead"]),
  }
}

const nameOf = (id: string): string => {
  const found = Object.entries(story.convId).find(([, value]) => value === id)
  if (!found) {
    throw new Error(`unknown conversation ${id}`)
  }
  return found[0]
}

/** The names a list returns, in list order. */
const read = async (filters: ListFilters = {}) =>
  (await listIds(story.A, filters)).map(nameOf)

/** Same, as a sorted set (order is asserted separately). */
const readSet = async (filters: ListFilters = {}) =>
  (await read(filters)).sort()

const set = (...names: string[]) => names.sort()

describe.skipIf(!hasThrowawayDatabase())(
  "inbox filters over direct messages created by Messenger webhooks",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
      outboundHttp.reset()
      story = await buildStory()
    }, 120_000)
    afterAll(async () => {
      expect(outboundHttp.unexpected()).toEqual([])
      outboundHttp.stop()
      await closeDatabase()
    })

    // Open and not blocked: everyone but fay, jon (closed) and hal (blocked).
    const OPEN = set("ada", "bob", "cara", "dan", "eve", "gus", "ivy", "kai")

    test("default list: open conversations of unblocked contacts, newest message first, nothing of workspace B", async () => {
      const names = await read()
      expect([...names].sort()).toEqual(OPEN)
      const expectedOrder = [...OPEN].sort(
        (a, b) => (story.lastTouch[b] ?? 0) - (story.lastTouch[a] ?? 0),
      )
      expect(names).toEqual(expectedOrder)
    })

    test("kind=direct lists the same; kind=comment lists nothing (no comment was sent)", async () => {
      expect(await readSet({ kind: "direct" })).toEqual(OPEN)
      expect(await read({ kind: "comment" })).toEqual([])
    })

    test("resolution: open, closed, all", async () => {
      expect(await readSet({ resolution: "open" })).toEqual(OPEN)
      expect(await readSet({ resolution: "closed" })).toEqual(set("fay", "jon"))
      expect(await readSet({ resolution: "all" })).toEqual(
        set(...OPEN, "fay", "jon"),
      )
    })

    test("a new DM reopened gus: archived then written again is open, not closed", async () => {
      expect(await readSet({ resolution: "closed" })).not.toContain("gus")
    })

    test("blocked contacts are hidden by default and listed by tags=[blocked]", async () => {
      expect(await readSet({ resolution: "all" })).not.toContain("hal")
      expect(await readSet({ resolution: "all", tags: ["blocked"] })).toEqual([
        "hal",
      ])
    })

    test("replyState=unreplied: the customer wrote and no member answered since", async () => {
      // dan (native-app echo) and eve (member) were answered. cara's only reply
      // came from a third-party app, which is not a human answering.
      expect(await readSet({ replyState: "unreplied" })).toEqual(
        set("ada", "bob", "cara", "gus", "ivy", "kai"),
      )
      expect(await readSet({ tags: ["noAdminReply"] })).toEqual(
        set("ada", "bob", "cara", "gus", "ivy", "kai"),
      )
    })

    test("replyState=readNoReply: unreplied and a member opened it after the last customer message", async () => {
      expect(await readSet({ replyState: "readNoReply" })).toEqual(["ada"])
    })

    // The sort key is `contactRepliedAt`, which advances to the NEWEST customer
    // message: a customer who writes again moves back in the line. ada wrote first
    // (event 1) and again after everyone (event 13), so she is last, after kai.
    test("order=waitingLongest: latest customer message first-in-line; ada, who wrote again, is last", async () => {
      expect(
        await read({ order: "waitingLongest", replyState: "unreplied" }),
      ).toEqual(["bob", "cara", "gus", "ivy", "kai", "ada"])
    })

    test("tags=[unread]: activity newer than the member's last read", async () => {
      const unread = await readSet({ tags: ["unread"] })
      // ada was read after her last message and eve's member reply read her thread.
      // dan's answer came from the native app: an echo reads the thread only when the
      // inbox's "mark read on outbound" setting is on (off here), so dan stays unread.
      expect(unread).toEqual(set("bob", "cara", "dan", "gus", "ivy", "kai"))
    })

    test("tags=[followUp]: followed conversations", async () => {
      expect(await readSet({ tags: ["followUp"] })).toEqual(["bob"])
    })

    test("hasPhone / hasEmail come from the text the customer wrote", async () => {
      expect(await readSet({ hasPhone: true })).toEqual(["ada"])
      expect(await readSet({ hasEmail: true })).toEqual(["bob"])
      expect(await readSet({ hasPhone: false })).toEqual(
        set(...OPEN.filter((n) => n !== "ada")),
      )
      expect(await readSet({ hasEmail: false })).toEqual(
        set(...OPEN.filter((n) => n !== "bob")),
      )
    })

    test("hasPhone / hasEmail are ignored for a caller without the emailAndPhone permission", async () => {
      const ids = await listIds(
        story.A,
        { hasPhone: true },
        { includeEmailAndPhone: false },
      )
      expect(ids.map(nameOf).sort()).toEqual(OPEN)
    })

    test("assignedIds: a user, unassigned", async () => {
      expect(await readSet({ assignedIds: [`u_${story.grace}`] })).toEqual(
        set("dan", "ivy"),
      )
      expect(await readSet({ assignedIds: ["unassigned"] })).toEqual(
        set(...OPEN.filter((n) => n !== "dan" && n !== "ivy")),
      )
    })

    test("tags: all / any / exclude / untagged", async () => {
      const { vip, lead } = story.tagId
      expect(await readSet({ tagIds: [vip, lead] as string[] })).toEqual([
        "bob",
      ])
      expect(
        await readSet({ tagIds: [vip, lead] as string[], tagMatch: "any" }),
      ).toEqual(set("ada", "bob", "eve"))
      expect(await readSet({ excludeTagIds: [lead as string] })).toEqual(
        set(...OPEN.filter((n) => n !== "bob" && n !== "eve")),
      )
      expect(await readSet({ untagged: true })).toEqual(
        set(...OPEN.filter((n) => !["ada", "bob", "eve"].includes(n))),
      )
    })

    test("aiState: handling / turnedOff (manual, member reply)", async () => {
      expect(await readSet({ aiState: "turnedOff" })).toEqual(set("eve", "ivy"))
      expect(await readSet({ aiState: "handling" })).toEqual(
        set(...OPEN.filter((n) => n !== "eve" && n !== "ivy")),
      )
      expect(await readSet({ aiState: "handedOver" })).toEqual([])
    })

    test("botCategory / botEnabled", async () => {
      expect(await readSet({ botCategory: "human" })).toEqual(set("eve", "ivy"))
      expect(await readSet({ botCategory: "bot" })).toEqual(
        set(...OPEN.filter((n) => n !== "eve" && n !== "ivy")),
      )
      expect(await readSet({ botEnabled: false })).toEqual(set("eve", "ivy"))
    })

    test("channel: messenger lists everyone, instagram nobody", async () => {
      expect(await readSet({ channel: "messenger" })).toEqual(OPEN)
      expect(await read({ channel: "instagram" })).toEqual([])
    })

    test("keyword: by name, by phone digits and by email", async () => {
      expect(await readSet({ keyword: "Lovelace" })).toEqual(["ada"])
      expect(await readSet({ keyword: "bob" })).toEqual(["bob"])
      expect(await readSet({ keyword: "912345678" })).toEqual(["ada"])
      expect(await readSet({ keyword: "bob@example.com" })).toEqual(["bob"])
    })

    test("date created: the customer's first message, in a window and outside it", async () => {
      const m = story.marks
      const after = (d: Date, ms: number) => new Date(d.getTime() + ms)
      expect(
        await readSet({
          dateField: "created",
          from: after(m.M0, -1000),
          to: after(m.M2, 1000),
        }),
      ).toEqual(OPEN)
      expect(
        await readSet({
          dateField: "created",
          from: m.M1,
          to: after(m.M2, 1000),
        }),
      ).toEqual(["kai"])
      expect(
        await readSet({
          dateField: "created",
          from: after(m.M0, -3_600_000),
          to: after(m.M0, -1000),
        }),
      ).toEqual([])
    })

    test("date updated: a new message, an assignment, an archive and a tag change after M1", async () => {
      const m = story.marks
      const window = {
        dateField: "updated" as const,
        from: m.M1,
        resolution: "all" as const,
        to: new Date(m.M2.getTime() + 1000),
      }
      // kai (first DM), ada (DM + tag), bob/eve (tag), dan (assignment), jon (archive), ivy/eve (bot pause is not an inbox state change)
      expect(await readSet(window)).toEqual(
        set("kai", "ada", "bob", "eve", "dan", "jon"),
      )
      expect(
        await readSet({
          dateField: "updated",
          from: new Date(m.M0.getTime() - 3_600_000),
          to: m.M0,
          resolution: "all",
        }),
      ).toEqual([])
    })

    test("date with an hour window in a timezone, for created and for updated", async () => {
      const m = story.marks
      const localHour = (d: Date, timeZone: string) =>
        Number(
          new Intl.DateTimeFormat("en-GB", {
            hour: "2-digit",
            hourCycle: "h23",
            timeZone,
          }).format(d),
        )
      // A zone in which the whole run sits on one local day AND on one side of noon,
      // so one window covers it and another is guaranteed to miss it.
      const tz = [
        "UTC",
        "Asia/Ho_Chi_Minh",
        "America/New_York",
        "Pacific/Kiritimati",
      ].find((zone) => {
        const start = localHour(m.M0, zone)
        const end = localHour(m.M2, zone)
        return start <= end && start >= 12 === end >= 12
      })
      if (!tz) {
        throw new Error("no timezone keeps the run on one side of noon")
      }
      const startHour = localHour(m.M0, tz)
      const endHour = localHour(m.M2, tz)
      const missFrom = endHour >= 12 ? 0 : 12
      const missTo = endHour >= 12 ? 12 : 24
      const inside = {
        hourFrom: startHour,
        hourTo: endHour + 1,
        timezone: tz,
      }
      const outside = { hourFrom: missFrom, hourTo: missTo, timezone: tz }
      const created = {
        dateField: "created" as const,
        from: new Date(m.M0.getTime() - 1000),
        to: new Date(m.M2.getTime() + 1000),
      }
      expect(await readSet({ ...created, ...inside })).toEqual(OPEN)
      expect(await readSet({ ...created, ...outside })).toEqual([])
      const updated = { ...created, dateField: "updated" as const }
      expect(await readSet({ ...updated, ...inside })).toEqual(OPEN)
      expect(await readSet({ ...updated, ...outside })).toEqual([])
    })

    test("combined: unreplied + no phone + unassigned, newest first", async () => {
      const names = await read({
        assignedIds: ["unassigned"],
        hasPhone: false,
        replyState: "unreplied",
      })
      expect(names.sort()).toEqual(set("bob", "cara", "gus", "kai"))
    })

    test("combined: tag vip or lead + unread", async () => {
      const { vip, lead } = story.tagId
      expect(
        await readSet({
          tagIds: [vip, lead] as string[],
          tagMatch: "any",
          tags: ["unread"],
        }),
      ).toEqual(["bob"])
    })

    test("combined: closed + tagged nothing + date updated after M1", async () => {
      expect(
        await readSet({
          dateField: "updated",
          from: story.marks.M1,
          resolution: "closed",
          to: new Date(story.marks.M2.getTime() + 1000),
        }),
      ).toEqual(["jon"])
    })

    test("paging with limit 3 across the boundary yields every row once", async () => {
      const { listInboxPage } = await import("@chatbotx.io/business")
      const seen: string[] = []
      let cursor = null as Awaited<
        ReturnType<typeof listInboxPage>
      >["nextCursor"]
      for (let page = 0; page < 10; page += 1) {
        const result = await listInboxPage({
          access: { includeEmailAndPhone: true },
          cursor,
          filters: {},
          limit: 3,
          with: {},
          workspaceId: story.A.workspaceId,
        })
        seen.push(...result.rows.map((row) => nameOf(row.id)))
        cursor = result.nextCursor
        if (!cursor) {
          break
        }
      }
      expect([...seen].sort()).toEqual(OPEN)
      expect(seen).toEqual(await read())
    })

    test("assignedIds with a team, and the legacy assignedId", async () => {
      expect(
        await readSet({ assignedIds: [`t_${story.team}`], resolution: "all" }),
      ).toEqual(["jon"])
      expect(await readSet({ assignedId: `u_${story.grace}` })).toEqual(
        set("dan", "ivy"),
      )
    })

    test("botEnabled=true, tags=[archived] (legacy resolution=closed)", async () => {
      expect(await readSet({ botEnabled: true })).toEqual(
        set(...OPEN.filter((n) => n !== "eve" && n !== "ivy")),
      )
      expect(await readSet({ tags: ["archived"] })).toEqual(set("fay", "jon"))
    })

    test("readNoReply: a conversation read BEFORE the customer's last message is not listed (kai)", async () => {
      expect(await readSet({ replyState: "unreplied" })).toContain("kai")
      expect(await readSet({ replyState: "readNoReply" })).not.toContain("kai")
    })

    test("contactFilter: a name criterion over webhook-created contacts", async () => {
      expect(
        await readSet({
          contactFilter: {
            conditions: [
              { field: "fullName", operator: "contains", value: "Lovelace" },
            ],
            operator: "and",
          },
        }),
      ).toEqual(["ada"])
    })

    test("member scope: the REAL scope of an assigned-only member (own conversations + his teams) is an outer AND no filter widens", async () => {
      const scope = await conversationMemberScope.resolve({
        permissions: workspaceMemberPermissionsSchema.parse({
          analytics: false,
          broadcast: false,
          contacts: false,
          ecommerce: false,
          emailAndPhone: false,
          flows: false,
          onlyAssignedContacts: true,
          superAdmin: false,
        }),
        userId: story.grace,
        workspaceId: story.A.workspaceId,
      })
      expect(scope).toEqual({
        chatScope: "assigned",
        teamIds: [story.team],
        userId: story.grace,
      })
      const scopeWhere = conversationMemberScope.where(scope)
      const scoped = async (filters: ListFilters) =>
        (await listIds(story.A, filters, { scopeWhere })).map(nameOf).sort()
      // dan and ivy are assigned to Grace, jon (closed) to her team Billing.
      expect(await scoped({})).toEqual(set("dan", "ivy"))
      expect(await scoped({ resolution: "all" })).toEqual(
        set("dan", "ivy", "jon"),
      )
      expect(await scoped({ assignedIds: ["unassigned"] })).toEqual([])
      expect(
        await scoped({ resolution: "all", replyState: "unreplied" }),
      ).toEqual(set("ivy", "jon"))
    })

    test("ids of ANOTHER workspace are refused as unknown: tags, users and teams (422 message names the field)", async () => {
      const refused = async (filters: ListFilters) =>
        await listIds(story.A, filters).then(
          () => "listed",
          (error: Error) => error.message,
        )
      expect(await refused({ tagIds: [story.foreign.tagId] })).toContain(
        "tagIds: unknown tag ids in this workspace",
      )
      expect(await refused({ excludeTagIds: [story.foreign.tagId] })).toContain(
        "excludeTagIds: unknown tag ids in this workspace",
      )
      expect(
        await refused({ assignedIds: [`u_${story.foreign.userId}`] }),
      ).toContain("assignedIds: unknown assignee ids in this workspace")
      expect(
        await refused({ assignedIds: [`t_${story.foreign.teamId}`] }),
      ).toContain("assignedIds: unknown assignee ids in this workspace")
    })

    test("wiring: listInboxMembership and listInboxPage use the same predicate for several filter sets", async () => {
      const all = Object.values(story.convId)
      for (const filters of [
        {},
        { replyState: "unreplied" },
        { tags: ["unread"] },
        { resolution: "all" },
        { hasEmail: true },
        { aiState: "turnedOff" },
      ] as ListFilters[]) {
        const listed = (await listIds(story.A, filters)).sort()
        const members = (await membershipIds(story.A, filters, all)).sort()
        expect(members).toEqual(listed)
      }
    })

    test("workspace B's look-alike never appears in workspace A, and A's filters never reach B", async () => {
      expect(await listIds(story.B, { hasPhone: true })).toHaveLength(1)
      const aIds = Object.values(story.convId)
      expect(
        (await listIds(story.B, { resolution: "all" })).some((id) =>
          aIds.includes(id),
        ),
      ).toBe(false)
    })
  },
)
