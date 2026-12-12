// @vitest-environment node

/**
 * The inbox list filters (kind, reply state, order, resolution, tags,
 * assignees, orders, posts) against real rows, through the one entry point both
 * the public and private lists use (`listInboxPage`). Every filter is checked
 * against an explicit, hand-written expectation over a seeded workspace; a
 * second workspace proves ids from another workspace are rejected. The
 * fixtures are committed and removed again in `afterAll` (deleting the
 * workspaces cascades to everything below them).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run __tests__/integration/inbox-list-filters-db.test.ts`.
 */

import { db, eq, inArray } from "@chatbotx.io/database/client"
import type { OrderStatus } from "@chatbotx.io/database/partials"
import type { InboxListCursor } from "@chatbotx.io/database/repositories"
import {
  channelPostModel,
  contactInboxModel,
  contactModel,
  contactsToTagsModel,
  conversationModel,
  inboxModel,
  inboxTeamModel,
  orderModel,
  tagModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { conversationMemberScope } from "../../src/conversation/member-scope"

const { listInboxMembership, listInboxPage } = await import(
  "../../src/conversation/inbox-list"
)
type InboxListRequestFilters = Parameters<typeof listInboxPage>[0]["filters"]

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

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000)

type Seed = {
  /** Conversation `sourceId`: a post's external id, `email:…`, or null for a DM. */
  sourceId?: string | null
  lastActivityAt: Date | null
  contactRepliedAt?: Date | null
  adminRepliedAt?: Date | null
  agentLastReadAt?: Date | null
  archived?: boolean
  assignedUser?: "u1" | "u2"
  assignedTeam?: "t1"
  tags?: ("t1" | "t2" | "t3")[]
  orders?: OrderStatus[]
  /** The inboxes the contact has a `ContactInbox` in; defaults to the DM inbox. */
  inboxes?: ("dm" | "i1" | "i2")[]
}

/**
 * Name -> seed. Direct: r1-r7 (r5 is an email thread). Comments: c1-c4 under
 * the post external id shared by two inboxes, c5 under another post.
 * r1/r5/r6 share contactRepliedAt and lastActivityAt on purpose (ties).
 */
const SEEDS: Record<string, Seed> = {
  // never replied by a human
  r1: {
    lastActivityAt: at(10),
    contactRepliedAt: at(10),
    assignedUser: "u1",
    tags: ["t1", "t2"],
    orders: ["pending"],
  },
  // contact wrote after a human reply, and a member read it afterwards
  r2: {
    lastActivityAt: at(25),
    contactRepliedAt: at(20),
    adminRepliedAt: at(5),
    agentLastReadAt: at(25),
    assignedTeam: "t1",
    tags: ["t1"],
    orders: ["cancelled"],
  },
  // answered
  r3: {
    lastActivityAt: at(40),
    contactRepliedAt: at(30),
    adminRepliedAt: at(40),
    assignedUser: "u2",
    tags: ["t2"],
    orders: ["pending", "shipped"],
  },
  // the contact never wrote; no activity at all
  r4: { lastActivityAt: null },
  // an email thread is direct; ties with r1
  r5: {
    sourceId: "email:thread-1",
    lastActivityAt: at(10),
    contactRepliedAt: at(10),
    tags: ["t1", "t2"],
  },
  // archived, unreplied, ties with r1
  r6: {
    lastActivityAt: at(10),
    contactRepliedAt: at(10),
    archived: true,
    tags: ["t1"],
  },
  r7: {
    lastActivityAt: at(50),
    contactRepliedAt: at(45),
    orders: ["concluded"],
  },
  // comment threads under the post id shared by two inboxes
  c1: {
    sourceId: "ext-shared",
    lastActivityAt: at(60),
    contactRepliedAt: at(60),
    inboxes: ["i1"],
    tags: ["t3"],
  },
  c2: {
    sourceId: "ext-shared",
    lastActivityAt: at(61),
    contactRepliedAt: at(61),
    inboxes: ["i2"],
  },
  c3: {
    sourceId: "ext-shared",
    lastActivityAt: at(62),
    contactRepliedAt: at(62),
    inboxes: ["i1", "i2"],
  },
  c4: {
    sourceId: "ext-shared",
    lastActivityAt: at(63),
    contactRepliedAt: at(63),
    // in neither post's inbox
    inboxes: ["dm"],
  },
  c5: {
    sourceId: "ext-other",
    lastActivityAt: at(64),
    contactRepliedAt: at(64),
    adminRepliedAt: at(70),
    inboxes: ["i1"],
  },
}

const INBOX_CHANNEL = {
  dm: "telegram",
  i1: "messenger",
  i2: "instagram",
} as const

const DIRECT = ["r1", "r2", "r3", "r4", "r5", "r6", "r7"]
const COMMENT = ["c1", "c2", "c3", "c4", "c5"]
const OPEN = (names: string[]) => names.filter((name) => name !== "r6")
const DEFAULT_OPEN = [...OPEN(DIRECT), ...COMMENT].sort()

describe.skipIf(!realDatabaseUrl())("inbox list filters on real rows", () => {
  const workspaceIds: string[] = []
  const userIds: string[] = []
  let wsA: string
  let wsB: string
  const idByName = new Map<string, string>()
  const nameById = new Map<string, string>()
  const ref: {
    tag: Record<"t1" | "t2" | "t3", string>
    user: Record<"u1" | "u2", string>
    teamA: string
    postShared1: string
    postShared2: string
    postOther: string
    tagB: string
    userB: string
    teamB: string
    postB: string
  } = {
    tag: { t1: "", t2: "", t3: "" },
    user: { u1: "", u2: "" },
    teamA: "",
    postShared1: "",
    postShared2: "",
    postOther: "",
    tagB: "",
    userB: "",
    teamB: "",
    postB: "",
  }

  const newUser = async (label: string): Promise<string> => {
    const [user] = await db
      .insert(userModel)
      .values({
        email: `ilf-${label}-${Date.now()}-${Math.random()}@example.test`,
      })
      .returning({ id: userModel.id })
    userIds.push(user.id)
    return user.id
  }

  const newWorkspace = async (
    ownerId: string,
  ): Promise<{ id: string; dm: string; i1: string; i2: string }> => {
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "ilf", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceIds.push(workspace.id)
    await db.insert(workspaceMemberModel).values({
      id: createId(),
      workspaceId: workspace.id,
      userId: ownerId,
      role: "owner",
    })
    const inbox = async (name: string, channel: string) => {
      const [row] = await db
        .insert(inboxModel)
        .values({
          workspaceId: workspace.id,
          name,
          channel: channel as "telegram",
          sourceId: `ilf-${name}-${workspace.id}`,
        })
        .returning({ id: inboxModel.id })
      return row.id
    }
    return {
      id: workspace.id,
      dm: await inbox("dm", "telegram"),
      i1: await inbox("i1", "messenger"),
      i2: await inbox("i2", "instagram"),
    }
  }

  const newPost = async (
    workspaceId: string,
    inboxId: string,
    channel: string,
    externalPostId: string,
  ): Promise<string> => {
    const [post] = await db
      .insert(channelPostModel)
      .values({
        workspaceId,
        inboxId,
        channel,
        integrationId: "1",
        sourceAccountId: "acct",
        externalPostId,
      })
      .returning({ id: channelPostModel.id })
    return post.id
  }

  beforeAll(async () => {
    const ownerA = await newUser("a")
    const ownerB = await newUser("b")
    ref.user.u1 = ownerA
    ref.user.u2 = await newUser("a2")
    ref.userB = ownerB
    const a = await newWorkspace(ownerA)
    const b = await newWorkspace(ownerB)
    wsA = a.id
    wsB = b.id
    await db.insert(workspaceMemberModel).values({
      id: createId(),
      workspaceId: wsA,
      userId: ref.user.u2,
      role: "agent",
    })

    const tags = await db
      .insert(tagModel)
      .values([
        { workspaceId: wsA, name: "t1" },
        { workspaceId: wsA, name: "t2" },
        { workspaceId: wsA, name: "t3" },
        { workspaceId: wsB, name: "tb" },
      ])
      .returning({ id: tagModel.id, name: tagModel.name })
    const tagId = (name: string) => tags.find((t) => t.name === name)?.id ?? ""
    ref.tag = { t1: tagId("t1"), t2: tagId("t2"), t3: tagId("t3") }
    ref.tagB = tagId("tb")

    const [teamA] = await db
      .insert(inboxTeamModel)
      .values({ workspaceId: wsA, name: "team a" })
      .returning({ id: inboxTeamModel.id })
    const [teamB] = await db
      .insert(inboxTeamModel)
      .values({ workspaceId: wsB, name: "team b" })
      .returning({ id: inboxTeamModel.id })
    ref.teamA = teamA.id
    ref.teamB = teamB.id

    // One external post id in two inboxes (two channels), one in a single inbox.
    ref.postShared1 = await newPost(wsA, a.i1, "messenger", "ext-shared")
    ref.postShared2 = await newPost(wsA, a.i2, "instagram", "ext-shared")
    ref.postOther = await newPost(wsA, a.i1, "messenger", "ext-other")
    ref.postB = await newPost(wsB, b.i1, "messenger", "ext-b")

    const inboxByKey = { dm: a.dm, i1: a.i1, i2: a.i2 }
    for (const [name, seed] of Object.entries(SEEDS)) {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId: wsA })
        .returning({ id: contactModel.id })
      for (const key of seed.inboxes ?? ["dm"]) {
        await db.insert(contactInboxModel).values({
          contactId: contact.id,
          originalContactId: contact.id,
          inboxId: inboxByKey[key],
          channel: INBOX_CHANNEL[key],
          source: INBOX_CHANNEL[key],
          sourceId: `ilf-${name}-${key}-${contact.id}`,
        })
      }
      const [conversation] = await db
        .insert(conversationModel)
        .values({
          workspaceId: wsA,
          contactId: contact.id,
          sourceId: seed.sourceId ?? null,
          lastActivityAt: seed.lastActivityAt,
          contactRepliedAt: seed.contactRepliedAt ?? null,
          adminRepliedAt: seed.adminRepliedAt ?? null,
          agentLastReadAt: seed.agentLastReadAt ?? null,
          archivedAt: seed.archived ? at(1) : null,
          assignedUserId: seed.assignedUser
            ? ref.user[seed.assignedUser]
            : null,
          assignedInboxTeamId: seed.assignedTeam ? ref.teamA : null,
        })
        .returning({ id: conversationModel.id })
      idByName.set(name, conversation.id)
      nameById.set(conversation.id, name)
      if (seed.tags?.length) {
        await db.insert(contactsToTagsModel).values(
          seed.tags.map((tag) => ({
            contactId: contact.id,
            tagId: ref.tag[tag],
          })),
        )
      }
      for (const [index, status] of (seed.orders ?? []).entries()) {
        await db.insert(orderModel).values({
          workspaceId: wsA,
          conversationId: conversation.id,
          number: Number(`${conversation.id.slice(-6)}${index}`),
          source: "manual",
          status,
          currency: "USD",
          subtotal: 0,
          discountTotal: 0,
          shippingTotal: 0,
          serviceFeeTotal: 0,
          taxTotal: 0,
          total: 0,
        })
      }
    }
  })

  afterAll(async () => {
    if (workspaceIds.length > 0) {
      await db
        .delete(workspaceModel)
        .where(inArray(workspaceModel.id, workspaceIds))
    }
    if (userIds.length > 0) {
      await db.delete(userModel).where(inArray(userModel.id, userIds))
    }
  })

  const run = async (
    filters: InboxListRequestFilters,
    options: {
      cursor?: InboxListCursor | null
      limit?: number
      scopeWhere?: Record<string, unknown>
    } = {},
  ) =>
    await listInboxPage({
      workspaceId: wsA,
      filters,
      cursor: options.cursor ?? null,
      access: {
        includeEmailAndPhone: true,
        scopeWhere: options.scopeWhere,
      },
      limit: options.limit ?? 500,
      with: {},
    })

  /** The seeded conversations a filter returns, as sorted names. */
  const names = async (
    filters: InboxListRequestFilters,
    scopeWhere?: Record<string, unknown>,
  ): Promise<string[]> =>
    (await run(filters, { scopeWhere })).rows
      .map((row) => nameById.get(row.id))
      .filter((name): name is string => name !== undefined)
      .sort()

  /** Pages through the whole list `limit` rows at a time, in returned order. */
  const walk = async (
    filters: InboxListRequestFilters,
    limit: number,
  ): Promise<string[]> => {
    const seen: string[] = []
    let cursor: InboxListCursor | null = null
    for (let page = 0; page < 50; page++) {
      const result = await run(filters, { cursor, limit })
      seen.push(...result.rows.map((row) => nameById.get(row.id) ?? row.id))
      if (!result.nextCursor) {
        return seen
      }
      cursor = result.nextCursor
    }
    throw new Error("the cursor never ended")
  }

  describe("resolution and kind", () => {
    test("the default list is open conversations of every kind", async () => {
      expect(await names({})).toEqual(DEFAULT_OPEN)
    })

    test.each([
      ["open (explicit)", { resolution: "open" as const }, DEFAULT_OPEN],
      ["closed", { resolution: "closed" as const }, ["r6"]],
      ["all", { resolution: "all" as const }, [...DIRECT, ...COMMENT].sort()],
      ["the legacy archived tag", { tags: ["archived" as const] }, ["r6"]],
    ])("resolution %s", async (_label, filters, expected) => {
      expect(await names(filters)).toEqual(expected)
    })

    test("direct covers DMs and email threads, comment covers post threads", async () => {
      expect(await names({ kind: "direct" })).toEqual(OPEN(DIRECT))
      expect(await names({ kind: "comment" })).toEqual(COMMENT)
    })
  })

  describe("reply state", () => {
    test("unreplied includes never-replied rows and excludes answered and silent ones", async () => {
      expect(await names({ replyState: "unreplied" })).toEqual([
        "c1",
        "c2",
        "c3",
        "c4",
        "r1",
        "r2",
        "r5",
        "r7",
      ])
      // c5 was answered later; r3 was answered; r4 never wrote.
    })

    test("the legacy noAdminReply tag is the same filter", async () => {
      expect(await names({ tags: ["noAdminReply"] })).toEqual(
        await names({ replyState: "unreplied" }),
      )
    })

    test("readNoReply keeps only rows a member opened after the contact wrote", async () => {
      expect(await names({ replyState: "readNoReply" })).toEqual(["r2"])
    })

    test("combines with kind", async () => {
      expect(await names({ replyState: "unreplied", kind: "direct" })).toEqual([
        "r1",
        "r2",
        "r5",
        "r7",
      ])
    })
  })

  describe("ordering and paging", () => {
    test("recentActivity pages through every row exactly once, newest first, ties by id", async () => {
      const all = await walk({ resolution: "all" }, 3)

      expect(all).toHaveLength(DIRECT.length + COMMENT.length)
      expect(new Set(all).size).toBe(all.length)
      // r1, r5 and r6 tie on lastActivityAt: higher id first. null activity (r4) last.
      expect(all.at(-1)).toBe("r4")
      expect(all).toEqual(await walk({ resolution: "all" }, 500))
      const tied = all.filter((name) => ["r1", "r5", "r6"].includes(name))
      expect(tied.map((n) => idByName.get(n))).toEqual(
        [...tied.map((n) => idByName.get(n) ?? "")].sort((a, b) =>
          BigInt(b) > BigInt(a) ? 1 : -1,
        ),
      )
    })

    test("waitingLongest pages through every unreplied row once, oldest message first, ties by id", async () => {
      const filters: InboxListRequestFilters = {
        replyState: "unreplied",
        order: "waitingLongest",
        resolution: "all",
      }
      const paged = await walk(filters, 2)
      const unpaged = await walk(filters, 500)

      expect(paged).toEqual(unpaged)
      expect(new Set(paged).size).toBe(paged.length)
      expect(paged).toHaveLength(9)
      // r1, r5 and r6 wrote at the same minute: ascending id.
      expect(paged.slice(0, 3).sort()).toEqual(["r1", "r5", "r6"])
      expect(
        paged.slice(0, 3).map((n) => BigInt(idByName.get(n) ?? 0)),
      ).toEqual(
        paged
          .slice(0, 3)
          .map((n) => BigInt(idByName.get(n) ?? 0))
          .sort((a, b) => (a < b ? -1 : 1)),
      )
      expect(paged.slice(3)).toEqual(["r2", "r7", "c1", "c2", "c3", "c4"])
    })

    test("a page boundary inside a run of ties neither repeats nor skips a row", async () => {
      const filters: InboxListRequestFilters = {
        replyState: "unreplied",
        order: "waitingLongest",
        resolution: "all",
      }

      expect(await walk(filters, 1)).toEqual(await walk(filters, 500))
    })
  })

  describe("contact tags", () => {
    test("all of several tags", async () => {
      expect(await names({ tagIds: [ref.tag.t1, ref.tag.t2] })).toEqual([
        "r1",
        "r5",
      ])
    })

    test("a repeated tag id does not inflate the all-of count", async () => {
      expect(
        await names({ tagIds: [ref.tag.t1, ref.tag.t1, ref.tag.t2] }),
      ).toEqual(["r1", "r5"])
    })

    test("any of several tags", async () => {
      expect(
        await names({ tagIds: [ref.tag.t2, ref.tag.t3], tagMatch: "any" }),
      ).toEqual(["c1", "r1", "r3", "r5"])
    })

    test("exclude keeps untagged and differently tagged conversations", async () => {
      expect(await names({ excludeTagIds: [ref.tag.t1] })).toEqual(
        OPEN([...DIRECT, ...COMMENT])
          .filter((n) => !["r1", "r2", "r5"].includes(n))
          .sort(),
      )
    })

    test("include and exclude combine", async () => {
      expect(
        await names({ tagIds: [ref.tag.t1], excludeTagIds: [ref.tag.t2] }),
      ).toEqual(["r2"])
    })

    test("all of a single tag is that tag's contacts (r6 is archived)", async () => {
      expect(await names({ tagIds: [ref.tag.t1], tagMatch: "all" })).toEqual([
        "r1",
        "r2",
        "r5",
      ])
      expect(await names({ tagIds: [ref.tag.t1], tagMatch: "any" })).toEqual([
        "r1",
        "r2",
        "r5",
      ])
    })

    test("untagged", async () => {
      expect(await names({ untagged: true })).toEqual([
        "c2",
        "c3",
        "c4",
        "c5",
        "r4",
        "r7",
      ])
    })
  })

  describe("assignees", () => {
    test.each([
      ["a user", () => [`u_${ref.user.u1}`], ["r1"]],
      ["a team", () => [`t_${ref.teamA}`], ["r2"]],
      [
        "a user and a team",
        () => [`u_${ref.user.u2}`, `t_${ref.teamA}`],
        ["r2", "r3"],
      ],
      [
        "unassigned",
        () => ["unassigned"],
        [...COMMENT, "r4", "r5", "r7"].sort(),
      ],
      [
        "a user or unassigned",
        () => [`u_${ref.user.u1}`, "unassigned"],
        ["r1", ...COMMENT, "r4", "r5", "r7"].sort(),
      ],
    ])("assignedIds: %s", async (_label, ids, expected) => {
      expect(await names({ assignedIds: ids() })).toEqual(expected)
    })

    test("the legacy assignedId still works", async () => {
      expect(await names({ assignedId: `u_${ref.user.u1}` })).toEqual(["r1"])
    })
  })

  describe("linked orders", () => {
    test("has an order / has none", async () => {
      expect(await names({ hasOrder: true })).toEqual(["r1", "r2", "r3", "r7"])
      expect(await names({ hasOrder: false })).toEqual(
        OPEN([...DIRECT, ...COMMENT])
          .filter((n) => !["r1", "r2", "r3", "r7"].includes(n))
          .sort(),
      )
    })

    test("status include matches a conversation with any order in one of the statuses", async () => {
      expect(await names({ orderStatuses: ["pending"] })).toEqual(["r1", "r3"])
      expect(await names({ orderStatuses: ["shipped", "concluded"] })).toEqual([
        "r3",
        "r7",
      ])
    })

    test("excludeOrderStatuses alone still matches conversations with no order", async () => {
      const result = await names({ excludeOrderStatuses: ["pending"] })

      expect(result).not.toContain("r1")
      expect(result).not.toContain("r3")
      expect(result).toContain("r2")
      expect(result).toContain("c1")
    })

    test("include and exclude statuses combine", async () => {
      expect(
        await names({
          orderStatuses: ["pending", "shipped"],
          excludeOrderStatuses: ["shipped"],
        }),
      ).toEqual(["r1"])
    })
  })

  describe("posts", () => {
    test("a post reused by two inboxes matches only the threads of contacts in its own inbox", async () => {
      expect(await names({ postIds: [ref.postShared1] })).toEqual(["c1", "c3"])
      expect(await names({ postIds: [ref.postShared2] })).toEqual(["c2", "c3"])
    })

    test("several posts are alternatives", async () => {
      expect(
        await names({ postIds: [ref.postShared1, ref.postOther] }),
      ).toEqual(["c1", "c3", "c5"])
    })

    test("exclude drops the matching threads and leaves other comment threads", async () => {
      expect(await names({ excludePostIds: [ref.postShared1] })).toEqual([
        "c2",
        "c4",
        "c5",
      ])
    })

    test("exclude never matches direct conversations", async () => {
      const result = await names({ excludePostIds: [ref.postOther] })

      expect(result.some((name) => name.startsWith("r"))).toBe(false)
    })

    test("include and exclude combine", async () => {
      expect(
        await names({
          postIds: [ref.postShared1, ref.postShared2],
          excludePostIds: [ref.postOther],
        }),
      ).toEqual(["c1", "c2", "c3"])
    })

    test("postSourceMode alone limits the list to comment threads", async () => {
      expect(await names({ postSourceMode: "commentThread" })).toEqual(COMMENT)
    })
  })

  describe("tags + posts + orders + date range on one comment thread", () => {
    // c1: tag t3, thread of postShared1, first customer message at(55).
    // It gets a pending order and an order mark for these tests only.
    const mark = async (on: boolean) => {
      await db
        .update(conversationModel)
        .set({
          firstCustomerMessageAt: on ? at(55) : null,
          orderMarkedAt: on ? at(56) : null,
        })
        .where(eq(conversationModel.id, idByName.get("c1") ?? ""))
    }
    let orderId = ""

    beforeAll(async () => {
      await mark(true)
      const [order] = await db
        .insert(orderModel)
        .values({
          workspaceId: wsA,
          conversationId: idByName.get("c1") ?? "",
          number: Number(`${(idByName.get("c1") ?? "").slice(-6)}9`),
          source: "manual",
          status: "pending",
          currency: "USD",
          subtotal: 0,
          discountTotal: 0,
          shippingTotal: 0,
          serviceFeeTotal: 0,
          taxTotal: 0,
          total: 0,
        })
        .returning({ id: orderModel.id })
      orderId = order.id
    })

    afterAll(async () => {
      await mark(false)
      if (orderId) {
        await db.delete(orderModel).where(eq(orderModel.id, orderId))
      }
    })

    const all = (): InboxListRequestFilters => ({
      tagIds: [ref.tag.t3],
      postIds: [ref.postShared1],
      orderStatuses: ["pending"],
      dateField: "created",
      from: at(50),
      to: at(60),
    })

    test("every filter holds for c1 and only c1", async () => {
      expect(await names(all())).toEqual(["c1"])
    })

    test("each filter alone is enough to drop it", async () => {
      expect(await names({ ...all(), tagIds: [ref.tag.t1] })).toEqual([])
      expect(await names({ ...all(), postIds: [ref.postOther] })).toEqual([])
      expect(await names({ ...all(), orderStatuses: ["shipped"] })).toEqual([])
      // `to` is exclusive: the first message sits exactly on it
      expect(await names({ ...all(), to: at(55) })).toEqual([])
    })

    test("hasOrder alone replaces the status list, and the updated date range reads the last activity", async () => {
      const { orderStatuses: _statuses, ...withoutStatuses } = all()

      expect(await names({ ...withoutStatuses, hasOrder: true })).toEqual([
        "c1",
      ])
      expect(await names({ ...withoutStatuses, hasOrder: false })).toEqual([])
      // c1's last activity is at(60): `from` inclusive, `to` exclusive
      const updated = {
        ...all(),
        dateField: "updated" as const,
        from: at(60),
        to: at(61),
      }
      expect(await names(updated)).toEqual(["c1"])
      expect(await names({ ...updated, from: at(50), to: at(60) })).toEqual([])
    })

    test("excludePostIds with orderMarked keeps the unmarked threads of the other posts", async () => {
      expect(
        await names({ excludePostIds: [ref.postOther], orderMarked: true }),
      ).toEqual(["c1"])
      // c5 is a thread of the excluded post; c1 is marked
      expect(
        await names({ excludePostIds: [ref.postOther], orderMarked: false }),
      ).toEqual(["c2", "c3", "c4"])
    })

    test("the membership read agrees", async () => {
      expect(
        (
          await listInboxMembership({
            workspaceId: wsA,
            filters: all(),
            conversationIds: [...idByName.values()],
            access: { includeEmailAndPhone: true },
          })
        ).map((row) => nameById.get(row.id)),
      ).toEqual(["c1"])
    })
  })

  describe("combinations and member scope", () => {
    test("the filters a rail combination uses compose with AND", async () => {
      expect(
        await names({
          kind: "direct",
          replyState: "unreplied",
          tagIds: [ref.tag.t1],
          tagMatch: "any",
          hasOrder: true,
        }),
      ).toEqual(["r1", "r2"])
    })

    test("a member's scope stays an outer AND that no filter can widen", async () => {
      const scopeWhere = conversationMemberScope.where({
        chatScope: "assigned",
        teamIds: [ref.teamA],
        userId: ref.user.u1,
      })

      expect(await names({}, scopeWhere)).toEqual(["r1", "r2"])
      // r3 matches the tag but belongs to another member.
      expect(
        await names({ tagIds: [ref.tag.t2], tagMatch: "any" }, scopeWhere),
      ).toEqual(["r1"])
      expect(await names({ assignedIds: ["unassigned"] }, scopeWhere)).toEqual(
        [],
      )
      expect(
        await names({ resolution: "all", kind: "comment" }, scopeWhere),
      ).toEqual([])
    })
  })

  describe("ids from another workspace", () => {
    test.each([
      ["a tag", () => ({ tagIds: [ref.tagB] }), "tagIds"],
      [
        "an excluded tag",
        () => ({ excludeTagIds: [ref.tagB] }),
        "excludeTagIds",
      ],
      ["a post", () => ({ postIds: [ref.postB] }), "postIds"],
      [
        "an excluded post",
        () => ({ excludePostIds: [ref.postB] }),
        "excludePostIds",
      ],
      ["a user", () => ({ assignedIds: [`u_${ref.userB}`] }), "assignedIds"],
      ["a team", () => ({ assignedIds: [`t_${ref.teamB}`] }), "assignedIds"],
      ["an id that exists nowhere", () => ({ tagIds: ["1"] }), "tagIds"],
    ])("%s is a 422 on its field", async (_label, filters, field) => {
      await expect(run(filters())).rejects.toMatchObject({
        code: "validation",
        httpStatusCode: 422,
        field,
      })
    })

    test("one bad id among good ones rejects the whole request", async () => {
      await expect(
        run({ tagIds: [ref.tag.t1, ref.tagB] }),
      ).rejects.toMatchObject({ field: "tagIds" })
    })

    test("a deleted tag does not resolve", async () => {
      await db
        .update(tagModel)
        .set({ deletedAt: new Date() })
        .where(eq(tagModel.id, ref.tag.t3))
      try {
        await expect(run({ tagIds: [ref.tag.t3] })).rejects.toMatchObject({
          field: "tagIds",
        })
      } finally {
        await db
          .update(tagModel)
          .set({ deletedAt: null })
          .where(eq(tagModel.id, ref.tag.t3))
      }
    })
  })
  describe("membership read", () => {
    const members = async (
      filters: InboxListRequestFilters,
      asked: string[],
      options: {
        workspaceId?: string
        scopeWhere?: Record<string, unknown>
      } = {},
    ) =>
      await listInboxMembership({
        workspaceId: options.workspaceId ?? wsA,
        filters,
        conversationIds: asked.map((name) => idByName.get(name) ?? name),
        access: {
          includeEmailAndPhone: true,
          scopeWhere: options.scopeWhere,
        },
      })
    const memberNames = async (
      ...args: Parameters<typeof members>
    ): Promise<string[]> =>
      (await members(...args))
        .map((row) => nameById.get(row.id) ?? row.id)
        .sort()

    test("answers exactly what the list shows among the asked ids", async () => {
      const asked = [...DIRECT, ...COMMENT]
      for (const filters of [
        {},
        { replyState: "unreplied" },
        { tagIds: [ref.tag.t1], tagMatch: "any" },
        { hasOrder: false },
        { kind: "comment", postIds: [ref.postShared1] },
        { assignedIds: ["unassigned"], resolution: "all" },
      ] satisfies InboxListRequestFilters[]) {
        expect(await memberNames(filters, asked)).toEqual(await names(filters))
      }
    })

    test("only the asked ids are looked at", async () => {
      expect(await memberNames({}, ["r1", "r3"])).toEqual(["r1", "r3"])
      // r6 is archived: not in the default (open) list.
      expect(await memberNames({}, ["r1", "r6"])).toEqual(["r1"])
    })

    test("ids of another workspace never match", async () => {
      expect(await memberNames({}, ["r1", "r2"], { workspaceId: wsB })).toEqual(
        [],
      )
    })

    test("a member's scope stays an outer AND", async () => {
      const scopeWhere = conversationMemberScope.where({
        chatScope: "assigned",
        teamIds: [ref.teamA],
        userId: ref.user.u1,
      })
      expect(
        await memberNames({}, ["r1", "r2", "r3", "r7"], { scopeWhere }),
      ).toEqual(["r1", "r2"])
    })

    test("returns the keys the list sorts by", async () => {
      const [row] = await members({}, ["r2"])
      expect(row.lastActivityAt).toEqual(at(25))
      expect(row.contactRepliedAt).toEqual(at(20))
    })

    test("more ids than the bound are cut, never an error", async () => {
      const many = Array.from({ length: 80 }, (_, i) => String(9_000_000 + i))
      expect(await members({}, ["r1", ...many])).toHaveLength(1)
    })
  })
})
