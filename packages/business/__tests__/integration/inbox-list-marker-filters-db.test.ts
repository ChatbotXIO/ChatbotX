// @vitest-environment node

/**
 * The contact phone / email, marker, AI state and date filters of the inbox
 * list (`hasPhone`, `hasEmail`, `orderMarked`, `privateReplyStatus`,
 * `postLiveState`, `aiState`, and
 * `dateField` with `from`, `to`, `hourFrom`, `hourTo`, `timezone`) against real
 * rows, through the one entry point both the public and private lists use
 * (`listInboxPage`). Every expectation is written by hand over a seeded
 * workspace; a second workspace proves the "updated" candidates stay inside the
 * caller's workspace. Fixtures are committed and removed in `afterAll`
 * (deleting the workspaces cascades to everything below them).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run __tests__/integration/inbox-list-marker-filters-db.test.ts`.
 */

import { db, eq, inArray } from "@chatbotx.io/database/client"
import type { ConversationBotPauseReason } from "@chatbotx.io/database/partials"
import type { InboxListCursor } from "@chatbotx.io/database/repositories"
import {
  contactModel,
  conversationModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { conversationMemberScope } from "../../src/conversation/member-scope"

const { listInboxPage } = await import("../../src/conversation/inbox-list")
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

const iso = (value: string): Date => new Date(value)

/** Seed creation times; the private-reply filter has no creation cutoff. */
const BEFORE_TRACKING = iso("2026-11-01T00:00:00.000Z")
const AFTER_TRACKING = iso("2026-12-13T00:00:00.000Z")
const DAY = iso("2026-03-10T00:00:00.000Z")

type Seed = {
  sourceId?: string | null
  createdAt?: Date
  lastActivityAt?: Date | null
  contactRepliedAt?: Date | null
  firstCustomerMessageAt?: Date | null
  inboxStateChangedAt?: Date | null
  privateReplyAt?: Date | null
  orderMarkedAt?: Date | null
  sourcePostLiveState?: "live" | "notLive" | null
  botEnabled?: boolean
  botPauseReason?: ConversationBotPauseReason | null
  botResumeAt?: Date | null
  assignedUser?: "u1" | "u2"
  /** The contact's own `tagsChangedAt`. */
  tagsChangedAt?: Date | null
  /** Reuse the contact of an earlier seed (a contact has a DM and comment threads). */
  contactOf?: string
  /** The contact's own phone and email; omitted = NULL. */
  phoneNumber?: string | null
  email?: string | null
}

const COMMENT_SOURCE = "ext-marker-post"
const OLD = iso("2026-01-01T00:00:00.000Z")

/**
 * Name -> seed. p*: plain direct conversations, c*: the contact's phone and
 * email, k*: comment markers, a*: AI state, e*: date ranges, n*: a DST change,
 * x: another workspace.
 */
const SEEDS: Record<string, Seed> = {
  // plain direct conversations, no phone and no email on the contact
  p1: { createdAt: BEFORE_TRACKING, assignedUser: "u1" },
  p2: { createdAt: AFTER_TRACKING, assignedUser: "u2" },
  p3: { createdAt: BEFORE_TRACKING },

  // The contact's phone and email. c1 has a phone and three threads (DM,
  // comment, email); c2 holds empty strings; c3 holds a webchat guest's
  // identifier in the email field; c4 a whitespace-only phone; c5 is an
  // old conversation with a phone and email; c6 an old one with neither.
  c1: {
    phoneNumber: "+84900000001",
    lastActivityAt: iso("2026-12-05T00:00:00.000Z"),
    contactRepliedAt: iso("2026-12-05T00:00:00.000Z"),
  },
  c1c: {
    sourceId: "ext-contact-post",
    contactOf: "c1",
    lastActivityAt: iso("2026-12-04T00:00:00.000Z"),
    contactRepliedAt: iso("2026-12-04T00:00:00.000Z"),
  },
  c1m: {
    sourceId: "email:c1-thread",
    contactOf: "c1",
    lastActivityAt: iso("2026-12-03T00:00:00.000Z"),
    contactRepliedAt: iso("2026-12-03T00:00:00.000Z"),
  },
  c2: {
    phoneNumber: "",
    email: "",
    lastActivityAt: iso("2026-12-02T00:00:00.000Z"),
    contactRepliedAt: iso("2026-12-02T00:00:00.000Z"),
  },
  c3: {
    email: "guest-7f3a9c1d",
    lastActivityAt: iso("2026-12-01T00:00:00.000Z"),
    contactRepliedAt: iso("2026-12-01T00:00:00.000Z"),
  },
  c4: {
    phoneNumber: " ",
    lastActivityAt: iso("2026-11-30T00:00:00.000Z"),
    contactRepliedAt: iso("2026-11-30T00:00:00.000Z"),
  },
  c5: {
    phoneNumber: "+84900000005",
    email: "ada@example.test",
    createdAt: iso("2020-01-01T00:00:00.000Z"),
    lastActivityAt: iso("2026-11-29T00:00:00.000Z"),
    contactRepliedAt: iso("2026-11-29T00:00:00.000Z"),
  },
  c6: {
    createdAt: iso("2020-01-01T00:00:00.000Z"),
    lastActivityAt: iso("2026-11-28T00:00:00.000Z"),
    contactRepliedAt: iso("2026-11-28T00:00:00.000Z"),
  },

  // comments
  k1: {
    sourceId: COMMENT_SOURCE,
    createdAt: BEFORE_TRACKING,
    privateReplyAt: iso("2026-11-03T00:00:00.000Z"),
    orderMarkedAt: iso("2026-11-04T00:00:00.000Z"),
    sourcePostLiveState: "live",
  },
  k2: {
    sourceId: COMMENT_SOURCE,
    createdAt: AFTER_TRACKING,
    sourcePostLiveState: "notLive",
  },
  // an old comment thread with no private reply marker: notSent; live state unknown
  k3: { sourceId: COMMENT_SOURCE, createdAt: BEFORE_TRACKING },
  k4: {
    sourceId: COMMENT_SOURCE,
    createdAt: AFTER_TRACKING,
    privateReplyAt: iso("2026-12-21T00:00:00.000Z"),
    sourcePostLiveState: "live",
  },

  // direct AI states
  a1: { createdAt: BEFORE_TRACKING, botEnabled: true },
  a2: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "manual",
  },
  a3: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "memberReply",
  },
  // paused before reasons were recorded
  a4: { createdAt: BEFORE_TRACKING, botEnabled: false, botPauseReason: null },
  a5: { createdAt: BEFORE_TRACKING, botEnabled: false, botPauseReason: "flow" },
  a6: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "trigger",
  },
  a7: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "aiHandoff",
  },
  a8: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "threadControl",
  },
  // a pause whose resume time has passed is over (the next check resumes it):
  // the bot counts as on whatever the reason, like the contact filter
  a9: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "flow",
    botResumeAt: iso("2026-12-01T00:00:00.000Z"),
  },
  a12: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "manual",
    botResumeAt: iso("2026-12-01T00:00:00.000Z"),
  },
  // a timed pause that has not lapsed yet is still a pause, by its reason
  a13: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "manual",
    botResumeAt: iso("2099-01-01T00:00:00.000Z"),
  },
  a14: {
    createdAt: BEFORE_TRACKING,
    botEnabled: false,
    botPauseReason: "flow",
    botResumeAt: iso("2099-01-01T00:00:00.000Z"),
  },
  // handed over, created after tracking
  a10: {
    createdAt: AFTER_TRACKING,
    botEnabled: false,
    botPauseReason: "aiHandoff",
  },
  a11: {
    createdAt: AFTER_TRACKING,
    botEnabled: false,
    botPauseReason: "aiHandoff",
    phoneNumber: "+84900000011",
  },

  // date ranges, window [2026-03-10, 2026-03-11)
  e1: {
    firstCustomerMessageAt: DAY,
    lastActivityAt: OLD,
    contactRepliedAt: iso("2026-03-10T01:00:00.000Z"),
  },
  // exactly at `to`: excluded
  e2: {
    firstCustomerMessageAt: iso("2026-03-11T00:00:00.000Z"),
    lastActivityAt: OLD,
  },
  // never had a first message recorded; active inside the window (19:00 +07)
  e3: {
    lastActivityAt: iso("2026-03-10T12:00:00.000Z"),
    contactRepliedAt: iso("2026-03-10T02:00:00.000Z"),
    assignedUser: "u2",
  },
  // only an archive / assignment change inside the window (12:00 +07)
  e4: {
    lastActivityAt: OLD,
    inboxStateChangedAt: iso("2026-03-10T05:00:00.000Z"),
    contactRepliedAt: iso("2026-03-10T03:00:00.000Z"),
    assignedUser: "u1",
  },
  // only the contact's tag change inside the window; the contact also has a
  // comment thread, which "updated" reaches through the contact
  e5: {
    lastActivityAt: OLD,
    tagsChangedAt: iso("2026-03-10T08:00:00.000Z"),
    contactRepliedAt: iso("2026-03-10T04:00:00.000Z"),
  },
  e5c: {
    sourceId: "ext-marker-e5",
    contactOf: "e5",
    lastActivityAt: OLD,
  },
  // all three timestamps inside the window: still one row
  e6: {
    firstCustomerMessageAt: iso("2026-03-10T03:00:00.000Z"),
    lastActivityAt: iso("2026-03-10T04:00:00.000Z"),
    inboxStateChangedAt: iso("2026-03-10T05:00:00.000Z"),
    tagsChangedAt: iso("2026-03-10T06:00:00.000Z"),
    contactRepliedAt: iso("2026-03-10T05:00:00.000Z"),
  },
  // nothing inside the window
  e7: { firstCustomerMessageAt: OLD, lastActivityAt: OLD },
  // first message at 10:00 +07
  e8: {
    firstCustomerMessageAt: iso("2026-03-10T03:00:00.000Z"),
    lastActivityAt: OLD,
  },
  // first message and activity at 19:00 +07, an archive at 12:00 +07
  e9: {
    firstCustomerMessageAt: iso("2026-03-10T12:00:00.000Z"),
    lastActivityAt: iso("2026-03-10T12:00:00.000Z"),
    inboxStateChangedAt: iso("2026-03-10T05:00:00.000Z"),
  },

  // 20:30 New York time on each side of the 2026-03-08 DST change
  n1: {
    firstCustomerMessageAt: iso("2026-03-08T01:30:00.000Z"),
    lastActivityAt: OLD,
  },
  n2: {
    firstCustomerMessageAt: iso("2026-03-09T00:30:00.000Z"),
    lastActivityAt: OLD,
  },
  // 21:30 New York time (it would read 20:30 with the winter offset)
  n3: {
    firstCustomerMessageAt: iso("2026-03-09T01:30:00.000Z"),
    lastActivityAt: OLD,
  },
}

/** Seeds that live in the second workspace. */
const OTHER_WORKSPACE_SEEDS: Record<string, Seed> = {
  x: {
    firstCustomerMessageAt: DAY,
    lastActivityAt: iso("2026-03-10T12:00:00.000Z"),
    phoneNumber: "+84900000099",
    email: "other@example.test",
    tagsChangedAt: DAY,
  },
}

const DIRECT_P = ["p1", "p2", "p3"]
/** Seeds whose contact holds a (non-empty) phone / email. */
const WITH_PHONE = ["a11", "c1", "c1c", "c1m", "c4", "c5"]
const WITH_EMAIL = ["c3", "c5"]
const COMMENT_K = ["k1", "k2", "k3", "k4"]
const AI = [
  "a1",
  "a2",
  "a3",
  "a4",
  "a5",
  "a6",
  "a7",
  "a8",
  "a9",
  "a10",
  "a11",
  "a12",
  "a13",
  "a14",
]

describe.skipIf(!realDatabaseUrl())(
  "inbox marker, AI state and date filters on real rows",
  () => {
    const workspaceIds: string[] = []
    const userIds: string[] = []
    let wsA: string
    let wsB: string
    const ref: { u1: string; u2: string } = { u1: "", u2: "" }
    const idByName = new Map<string, string>()
    const nameById = new Map<string, string>()

    const newUser = async (label: string): Promise<string> => {
      const [user] = await db
        .insert(userModel)
        .values({
          email: `ilm-${label}-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: userModel.id })
      userIds.push(user.id)
      return user.id
    }

    const newWorkspace = async (ownerId: string): Promise<string> => {
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "ilm", ownerId })
        .returning({ id: workspaceModel.id })
      workspaceIds.push(workspace.id)
      await db.insert(workspaceMemberModel).values({
        id: createId(),
        workspaceId: workspace.id,
        userId: ownerId,
        role: "owner",
      })
      return workspace.id
    }

    const contactByName = new Map<string, string>()

    const seedConversation = async (
      workspaceId: string,
      name: string,
      seed: Seed,
    ): Promise<void> => {
      let contactId = seed.contactOf
        ? contactByName.get(seed.contactOf)
        : undefined
      if (contactId === undefined) {
        const [contact] = await db
          .insert(contactModel)
          .values({
            workspaceId,
            tagsChangedAt: seed.tagsChangedAt ?? null,
            phoneNumber: seed.phoneNumber ?? null,
            email: seed.email ?? null,
          })
          .returning({ id: contactModel.id })
        contactId = contact.id
      }
      contactByName.set(name, contactId)
      const [conversation] = await db
        .insert(conversationModel)
        .values({
          workspaceId,
          contactId,
          sourceId: seed.sourceId ?? null,
          // Never "now": the row must sit on a known side of the tracking starts.
          createdAt: seed.createdAt ?? BEFORE_TRACKING,
          lastActivityAt: seed.lastActivityAt ?? null,
          contactRepliedAt: seed.contactRepliedAt ?? null,
          firstCustomerMessageAt: seed.firstCustomerMessageAt ?? null,
          inboxStateChangedAt: seed.inboxStateChangedAt ?? null,
          privateReplyAt: seed.privateReplyAt ?? null,
          orderMarkedAt: seed.orderMarkedAt ?? null,
          sourcePostLiveState: seed.sourcePostLiveState ?? null,
          botEnabled: seed.botEnabled ?? true,
          botPauseReason: seed.botPauseReason ?? null,
          botResumeAt: seed.botResumeAt ?? null,
          assignedUserId: seed.assignedUser ? ref[seed.assignedUser] : null,
        })
        .returning({ id: conversationModel.id })
      idByName.set(name, conversation.id)
      nameById.set(conversation.id, name)
    }

    beforeAll(async () => {
      const ownerA = await newUser("a")
      const ownerB = await newUser("b")
      ref.u1 = ownerA
      ref.u2 = await newUser("a2")
      wsA = await newWorkspace(ownerA)
      wsB = await newWorkspace(ownerB)
      for (const [name, seed] of Object.entries(SEEDS)) {
        await seedConversation(wsA, name, seed)
      }
      for (const [name, seed] of Object.entries(OTHER_WORKSPACE_SEEDS)) {
        await seedConversation(wsB, name, seed)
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
        includeEmailAndPhone?: boolean
      } = {},
    ) =>
      await listInboxPage({
        workspaceId: wsA,
        filters: { resolution: "all", ...filters },
        cursor: options.cursor ?? null,
        access: {
          includeEmailAndPhone: options.includeEmailAndPhone ?? true,
          scopeWhere: options.scopeWhere,
        },
        limit: options.limit ?? 500,
        with: {},
      })

    /** The seeded conversations a filter returns, as sorted names. */
    const names = async (
      filters: InboxListRequestFilters,
      options: Parameters<typeof run>[1] = {},
    ): Promise<string[]> =>
      (await run(filters, options)).rows
        .map((row) => nameById.get(row.id))
        .filter((name): name is string => name !== undefined)
        .sort()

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

    describe("hasPhone and hasEmail read the conversation's contact", () => {
      /** Every seeded conversation of the first workspace, unfiltered. */
      const everything = async (): Promise<string[]> =>
        await names({ kind: undefined })

      const without = (all: string[], present: string[]): string[] =>
        all.filter((name) => !present.includes(name))

      test("hasPhone true is a non-empty phone on the contact, for every thread and age", async () => {
        // c1's DM, comment and email thread move together; a whitespace-only
        // value counts as present; the 2020 conversation has no unknown state.
        expect(await names({ hasPhone: true })).toEqual([...WITH_PHONE].sort())
      })

      test("hasPhone false is the exact complement: NULL, empty string and old rows included", async () => {
        const all = await everything()

        expect(await names({ hasPhone: false })).toEqual(
          without(all, WITH_PHONE),
        )
        expect(await names({ hasPhone: false })).toEqual(
          expect.arrayContaining(["c2", "c3", "c6", "p3"]),
        )
      })

      test("hasEmail true / false split on the email field; a webchat guest id counts as present", async () => {
        const all = await everything()

        expect(await names({ hasEmail: true })).toEqual([...WITH_EMAIL].sort())
        expect(await names({ hasEmail: false })).toEqual(
          without(all, WITH_EMAIL),
        )
        expect(await names({ hasEmail: true })).toContain("c3")
      })

      test("both together are ANDed, and each side keeps the other restriction", async () => {
        expect(await names({ hasPhone: true, hasEmail: true })).toEqual(["c5"])
        expect(await names({ hasPhone: true, hasEmail: false })).toEqual([
          "a11",
          "c1",
          "c1c",
          "c1m",
          "c4",
        ])
        expect(
          await names({ hasPhone: false, hasEmail: true, kind: "direct" }),
        ).toEqual(["c3"])
        expect(await names({ hasPhone: true, kind: "comment" })).toEqual([
          "c1c",
        ])
      })

      test("another workspace's contact never matches", async () => {
        expect(await names({ hasPhone: true })).not.toContain("x")
        expect(await names({ hasEmail: true })).not.toContain("x")
      })

      test("setting, changing and clearing the contact's field moves all its conversations on the next read", async () => {
        const contactId = contactByName.get("c1")
        if (!contactId) {
          throw new Error("c1 was not seeded")
        }
        const writePhone = async (phoneNumber: string | null) =>
          await db
            .update(contactModel)
            .set({ phoneNumber })
            .where(eq(contactModel.id, contactId))
        try {
          await writePhone(null)
          expect(await names({ hasPhone: true })).not.toEqual(
            expect.arrayContaining(["c1", "c1c", "c1m"]),
          )
          expect(await names({ hasPhone: false })).toEqual(
            expect.arrayContaining(["c1", "c1c", "c1m"]),
          )

          await writePhone("+84911111111")
          expect(await names({ hasPhone: true })).toEqual(
            expect.arrayContaining(["c1", "c1c", "c1m"]),
          )

          await writePhone("")
          expect(await names({ hasPhone: false })).toEqual(
            expect.arrayContaining(["c1", "c1c", "c1m"]),
          )
        } finally {
          await writePhone("+84900000001")
        }
      })

      test("keyset paging crosses page boundaries under each filter in both orders", async () => {
        const orders = [
          {},
          { replyState: "unreplied", order: "waitingLongest" },
        ] as const
        for (const order of orders) {
          for (const filters of [
            { hasPhone: true },
            { hasPhone: false },
            { hasEmail: true },
            { hasEmail: false },
            { hasPhone: true, hasEmail: false },
          ] satisfies InboxListRequestFilters[]) {
            const request = { ...filters, ...order }
            const paged = await walk(request, 2)

            expect(new Set(paged).size).toBe(paged.length)
            expect([...paged].sort()).toEqual(await names(request))
            expect(paged).toEqual(await walk(request, 500))
          }
        }
      })

      test("is ignored for a caller without the emailAndPhone permission", async () => {
        const unfiltered = await names({}, { includeEmailAndPhone: false })

        for (const filters of [
          { hasPhone: true },
          { hasPhone: false },
          { hasEmail: true },
          { hasEmail: false },
        ] satisfies InboxListRequestFilters[]) {
          expect(await names(filters, { includeEmailAndPhone: false })).toEqual(
            unfiltered,
          )
        }
      })

      test("a member's scope stays an outer AND", async () => {
        const scopeWhere = conversationMemberScope.where({
          chatScope: "assigned",
          teamIds: [],
          userId: ref.u1,
        })

        // u1 is assigned p1 and e4, neither has a phone: the scope still
        // bounds the result whatever the phone filter says
        expect(await names({ hasPhone: true }, { scopeWhere })).toEqual([])
        expect(await names({ hasPhone: false }, { scopeWhere })).toEqual([
          "e4",
          "p1",
        ])
      })
    })

    describe("comment markers", () => {
      test("orderMarked true / false; each implies comment threads", async () => {
        expect(await names({ orderMarked: true })).toEqual(["k1"])
        expect(await names({ orderMarked: false })).toEqual(
          COMMENT_K.concat("e5c", "c1c")
            .filter((name) => name !== "k1")
            .sort(),
        )
      })

      test("privateReplyStatus sent is the marker, notSent is every comment thread without it, old ones included", async () => {
        expect(await names({ privateReplyStatus: "sent" })).toEqual([
          "k1",
          "k4",
        ])
        // k3 is old with no marker: it counts as notSent (no tracking cutoff),
        // as do the other comment threads (c1c, e5c) without one.
        expect(await names({ privateReplyStatus: "notSent" })).toEqual([
          "c1c",
          "e5c",
          "k2",
          "k3",
        ])
      })

      test("postLiveState matches the stored state; an unknown row matches neither", async () => {
        expect(await names({ postLiveState: "live" })).toEqual(["k1", "k4"])
        expect(await names({ postLiveState: "notLive" })).toEqual(["k2"])
      })

      test("combines with AND, as the Comments submenu would send", async () => {
        expect(
          await names({
            kind: "comment",
            privateReplyStatus: "notSent",
            orderMarked: false,
            postLiveState: "notLive",
          }),
        ).toEqual(["k2"])
        expect(
          await names({ privateReplyStatus: "sent", postLiveState: "live" }),
        ).toEqual(["k1", "k4"])
        expect(
          await names({ privateReplyStatus: "sent", orderMarked: true }),
        ).toEqual(["k1"])
      })

      test("a comment-only filter never lists a direct conversation", async () => {
        const listed = await names({ orderMarked: false })

        for (const name of [...DIRECT_P, ...AI]) {
          expect(listed).not.toContain(name)
        }
      })
    })

    describe("aiState", () => {
      test("handling is the bot enabled, on direct conversations", async () => {
        const handling = await names({ aiState: "handling" })

        expect(handling).toContain("a1")
        expect(handling).not.toContain("a2")
        // a lapsed pause is over, whatever its reason; a pending one is not
        expect(handling).toContain("a9")
        expect(handling).toContain("a12")
        expect(handling).not.toContain("a13")
        expect(handling).not.toContain("a14")
        // comment threads never appear
        for (const name of COMMENT_K) {
          expect(handling).not.toContain(name)
        }
      })

      test("turnedOff is a manual or member-reply pause, or a pause with no reason", async () => {
        expect(
          (await names({ aiState: "turnedOff" })).filter((n) => AI.includes(n)),
        ).toEqual(["a13", "a2", "a3", "a4"])
      })

      test("handedOver is an automatic transfer that is still pending", async () => {
        expect(
          (await names({ aiState: "handedOver" })).filter((n) =>
            AI.includes(n),
          ),
        ).toEqual(["a10", "a11", "a14", "a5", "a6", "a7", "a8"])
      })

      test("paused is every pending pause: turnedOff and handedOver together", async () => {
        const paused = await names({ aiState: "paused" })

        expect(paused.filter((n) => AI.includes(n))).toEqual(
          [
            "a13",
            "a2",
            "a3",
            "a4",
            "a10",
            "a11",
            "a14",
            "a5",
            "a6",
            "a7",
            "a8",
          ].sort(),
        )
        // a lapsed pause is over, so it is not paused
        expect(paused).not.toContain("a9")
        expect(paused).not.toContain("a12")
        expect(paused).not.toContain("a1")
      })

      test("handling and paused partition the paused and enabled direct conversations", async () => {
        const all = [
          ...(await names({ aiState: "handling" })),
          ...(await names({ aiState: "paused" })),
        ]

        expect(new Set(all).size).toBe(all.length)
        expect(all.sort()).toEqual(await names({ kind: "direct" }))
      })

      test("combines with hasPhone", async () => {
        // only a11's contact holds a phone
        expect(
          (await names({ aiState: "handedOver", hasPhone: false })).filter(
            (n) => AI.includes(n),
          ),
        ).toEqual(["a10", "a14", "a5", "a6", "a7", "a8"])
        expect(
          (await names({ aiState: "handedOver", hasPhone: true })).filter((n) =>
            AI.includes(n),
          ),
        ).toEqual(["a11"])
      })
    })

    describe("combinations with the archive state and the reply state", () => {
      test("resolution closed / open / all with a marker filter", async () => {
        const id = idByName.get("k1") ?? ""
        try {
          await db
            .update(conversationModel)
            .set({ archivedAt: DAY })
            .where(eq(conversationModel.id, id))
          // k1 is the only order-marked thread, and it is now archived
          expect(
            await names({ orderMarked: true, resolution: "closed" }),
          ).toEqual(["k1"])
          expect(
            await names({ orderMarked: true, resolution: "open" }),
          ).toEqual([])
          expect(await names({ orderMarked: true, resolution: "all" })).toEqual(
            ["k1"],
          )
          expect(
            await names({ postLiveState: "live", resolution: "open" }),
          ).toEqual(["k4"])
          // k1 (live) is archived, k4 (live) is open
          expect(
            await names({ postLiveState: "live", resolution: "closed" }),
          ).toEqual(["k1"])
          expect(
            await names({ postLiveState: "live", resolution: "all" }),
          ).toEqual(["k1", "k4"])
          expect(
            await names({ postLiveState: "notLive", resolution: "closed" }),
          ).toEqual([])
        } finally {
          await db
            .update(conversationModel)
            .set({ archivedAt: null })
            .where(eq(conversationModel.id, id))
        }
      })

      test("replyState with aiState: both must hold", async () => {
        // a1 (bot on) and a5 (handed over by a flow) get a contact message
        // nobody answered; a2 (turned off) was answered
        const write = async (
          name: string,
          set: { contactRepliedAt: Date | null; adminRepliedAt?: Date | null },
        ) =>
          await db
            .update(conversationModel)
            .set(set)
            .where(eq(conversationModel.id, idByName.get(name) ?? ""))
        try {
          await write("a1", { contactRepliedAt: DAY })
          await write("a5", { contactRepliedAt: DAY })
          await write("a2", {
            contactRepliedAt: DAY,
            adminRepliedAt: new Date(DAY.getTime() + 60_000),
          })
          const onlyAi = async (filters: InboxListRequestFilters) =>
            (await names(filters)).filter((n) => AI.includes(n))

          expect(
            await onlyAi({ replyState: "unreplied", aiState: "handedOver" }),
          ).toEqual(["a5"])
          expect(
            await onlyAi({ replyState: "unreplied", aiState: "handling" }),
          ).toEqual(["a1"])
          expect(
            await onlyAi({ replyState: "unreplied", aiState: "turnedOff" }),
          ).toEqual([])
          expect(await onlyAi({ aiState: "turnedOff" })).toContain("a2")
        } finally {
          for (const name of ["a1", "a5", "a2"]) {
            await write(name, { contactRepliedAt: null, adminRepliedAt: null })
          }
        }
      })
    })

    describe("date range: created", () => {
      const created = (extra: InboxListRequestFilters = {}) => ({
        dateField: "created" as const,
        from: DAY,
        to: iso("2026-03-11T00:00:00.000Z"),
        ...extra,
      })

      test("is firstCustomerMessageAt, from inclusive and to exclusive; a null never matches", async () => {
        // e1 sits exactly on `from`, e2 exactly on `to`, e3-e5 have no first message
        expect(await names(created())).toEqual(["e1", "e6", "e8", "e9"])
      })

      test("an hour window reads the hour in the timezone", async () => {
        // 09:00-17:00 +07 is 02:00-10:00 UTC: e6 (03:00Z) and e8 (03:00Z) in, e9 (12:00Z) out
        expect(
          await names(
            created({ hourFrom: 9, hourTo: 17, timezone: "Asia/Ho_Chi_Minh" }),
          ),
        ).toEqual(["e6", "e8"])
        // e1 is 00:00Z = 07:00 +07
        expect(
          await names(
            created({ hourFrom: 7, hourTo: 8, timezone: "Asia/Ho_Chi_Minh" }),
          ),
        ).toEqual(["e1"])
      })

      test("the window end is exclusive and the day can end at 24", async () => {
        // e9 is 19:00 +07
        expect(
          await names(
            created({ hourFrom: 19, hourTo: 24, timezone: "Asia/Ho_Chi_Minh" }),
          ),
        ).toEqual(["e9"])
        expect(
          await names(
            created({ hourFrom: 0, hourTo: 19, timezone: "Asia/Ho_Chi_Minh" }),
          ),
        ).toEqual(["e1", "e6", "e8"])
      })

      test("the hour is read across a daylight-saving change, not at a fixed offset", async () => {
        const around = {
          dateField: "created" as const,
          from: iso("2026-03-07T12:00:00.000Z"),
          to: iso("2026-03-09T12:00:00.000Z"),
          timezone: "America/New_York",
        }

        // 20:30 EST (before the change) and 20:30 EDT (after) are both in
        // [20, 21); 21:30 EDT is out
        expect(await names({ ...around, hourFrom: 20, hourTo: 21 })).toEqual([
          "n1",
          "n2",
        ])
        expect(await names({ ...around, hourFrom: 21, hourTo: 22 })).toEqual([
          "n3",
        ])
      })

      test("another workspace's rows never match", async () => {
        expect(await names(created())).not.toContain("x")
      })
    })

    describe("date range: updated", () => {
      const updated = (extra: InboxListRequestFilters = {}) => ({
        dateField: "updated" as const,
        from: DAY,
        to: iso("2026-03-11T00:00:00.000Z"),
        ...extra,
      })

      test("matches through activity, state change or the contact's tag change", async () => {
        // e5c is a comment thread of e5's contact: reached through the tag change
        expect(await names(updated())).toEqual([
          "e3",
          "e4",
          "e5",
          "e5c",
          "e6",
          "e9",
        ])
      })

      test("a row matching through several timestamps is listed once", async () => {
        const rows = (await run(updated())).rows.filter(
          (row) => nameById.get(row.id) === "e6",
        )

        expect(rows).toHaveLength(1)
      })

      test("only the first message does not count as an update", async () => {
        // e1, e2, e7, e8 have only firstCustomerMessageAt (or old dates)
        const listed = await names(updated())

        for (const name of ["e1", "e2", "e7", "e8"]) {
          expect(listed).not.toContain(name)
        }
      })

      test("the hour window applies to each of the three dates; one inside both range and window is enough", async () => {
        // 11:00-13:00 +07 is 04:00-06:00Z: the archive of e4, e6 and e9 (05:00Z)
        // is inside; e3's and e9's activity (19:00 +07) and e5's tag change
        // (15:00 +07) are not, and e6's tag change (13:00 +07) is out too.
        expect(
          await names(
            updated({ hourFrom: 11, hourTo: 13, timezone: "Asia/Ho_Chi_Minh" }),
          ),
        ).toEqual(["e4", "e6", "e9"])
        // 18:00-20:00 +07 = 11:00-13:00Z: e3 and e9 by their activity
        expect(
          await names(
            updated({ hourFrom: 18, hourTo: 20, timezone: "Asia/Ho_Chi_Minh" }),
          ),
        ).toEqual(["e3", "e9"])
        // 15:00-16:00 +07 = 08:00-09:00Z: only e5's contact's tag change
        expect(
          await names(
            updated({ hourFrom: 15, hourTo: 16, timezone: "Asia/Ho_Chi_Minh" }),
          ),
        ).toEqual(["e5", "e5c"])
      })

      test("the tag-change branch stays inside the caller's workspace", async () => {
        // x (another workspace) has activity and a tag change inside the window
        expect(await names(updated())).not.toContain("x")
      })

      test("a member's scope stays an outer AND", async () => {
        const scopeWhere = conversationMemberScope.where({
          chatScope: "assigned",
          teamIds: [],
          userId: ref.u1,
        })

        // e3 is u2's, e4 is u1's; e5, e6 and e9 are unassigned
        expect(await names(updated(), { scopeWhere })).toEqual(["e4"])
      })

      test("combines with the other filters", async () => {
        expect(await names(updated({ kind: "comment" }))).toEqual(["e5c"])
        // e5c never had a contact message; e9 neither
        expect(await names(updated({ replyState: "unreplied" }))).toEqual([
          "e3",
          "e4",
          "e5",
          "e6",
        ])
      })
    })

    describe("cursor walks under each order with the new filters", () => {
      test("recentActivity pages through an updated range once, with no gaps", async () => {
        const filters: InboxListRequestFilters = {
          dateField: "updated",
          from: DAY,
          to: iso("2026-03-11T00:00:00.000Z"),
        }
        const paged = await walk(filters, 2)

        expect(new Set(paged).size).toBe(paged.length)
        expect([...paged].sort()).toEqual(await names(filters))
        expect(paged).toEqual(await walk(filters, 500))
      })

      test("waitingLongest pages through an updated range of unreplied rows once", async () => {
        const filters: InboxListRequestFilters = {
          dateField: "updated",
          from: DAY,
          to: iso("2026-03-11T00:00:00.000Z"),
          replyState: "unreplied",
          order: "waitingLongest",
        }
        const paged = await walk(filters, 1)

        expect(paged).toEqual(await walk(filters, 500))
        // oldest unanswered message first: e3 (02:00Z), e4, e5, e6 (05:00Z)
        expect(paged).toEqual(["e3", "e4", "e5", "e6"])
      })

      test("recentActivity pages through a marker filter once", async () => {
        const filters: InboxListRequestFilters = { aiState: "handedOver" }
        const paged = await walk(filters, 3)

        expect(new Set(paged).size).toBe(paged.length)
        expect([...paged].sort()).toEqual(await names(filters))
      })
    })
  },
)
