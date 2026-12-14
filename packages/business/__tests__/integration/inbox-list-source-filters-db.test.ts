// @vitest-environment node

/**
 * The source filters of the inbox list (`postSourceMode=privateReplyDm`,
 * `adIds`, `adProviders`, `websiteUrls`, `websiteParams` with their match and
 * relation modes) against real rows, through the one entry point both the
 * public and private lists use (`listInboxPage`). Contacts carry activity rows
 * in the real `ContactActivity` store and pages / parameters in the real text
 * dictionary; every expectation is written by hand. A second workspace proves
 * the same ad id there never matches. Fixtures are committed and removed in
 * `afterAll` (the activity and dictionary tables have no foreign keys, so
 * their rows are deleted explicitly).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run __tests__/integration/inbox-list-source-filters-db.test.ts`.
 */

import { db, eq, inArray } from "@chatbotx.io/database/client"
import { env } from "@chatbotx.io/database/keys"
import type {
  ContactActivityReferenceType,
  ContactActivityType,
} from "@chatbotx.io/database/partials"
import type { InboxListCursor } from "@chatbotx.io/database/repositories"
import {
  contactActivityRepository,
  contactActivityTextReferenceRepository,
} from "@chatbotx.io/database/repositories/contact-activity"
import {
  channelPostModel,
  contactActivityModel,
  contactActivityTextReferenceModel,
  contactModel,
  conversationModel,
  inboxModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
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

const AD_1 = "7001"
const AD_2 = "7002"
const META = "1"
const GOOGLE = "2"

const PAGE_PRICING = "https://example.com/pricing"
const PAGE_BLOG = "https://example.com/blog"
const PAGE_NOBODY = "https://example.com/nobody-visited"
const PAGE_NEVER_RECORDED = "https://example.com/never-recorded"
const PARAM_NEWSLETTER = "utm_source=newsletter"
const PARAM_SPRING = "utm_campaign=spring"

type Touch = {
  activityType: ContactActivityType
  referenceType: ContactActivityReferenceType
  referenceId: string
}

type Seed = {
  /** Conversation `sourceId` of the seeded row; null is the contact's direct chat. */
  sourceId?: string | null
  /** Reuse the contact of an earlier seed (a contact has a DM and threads). */
  contactOf?: string
  assignedUser?: "u1" | "u2"
  lastActivityAt: Date
  /** Activity rows of the seed's contact; `referenceId` of a page or parameter is a dictionary key resolved at seed time. */
  touches?: Touch[]
}

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000)

const ad = (
  activityType: "adClicked" | "originatedFrom",
  referenceId: string,
): Touch => ({ activityType, referenceType: "ad", referenceId })
const provider = (
  activityType: "adClicked" | "originatedFrom",
  referenceId: string,
): Touch => ({ activityType, referenceType: "adProvider", referenceId })
const page = (
  activityType: "webPageVisited" | "originatedFrom",
  value: string,
): Touch => ({ activityType, referenceType: "webPage", referenceId: value })
const param = (
  activityType: "webPageVisited" | "originatedFrom",
  value: string,
): Touch => ({ activityType, referenceType: "webParam", referenceId: value })
const privateReply = (post: "postA" | "postB"): Touch => ({
  activityType: "privateReplyReceived",
  referenceType: "channelPost",
  referenceId: post,
})

/**
 * Name -> seed. `d*` are direct chats, `c*` comment threads, `e*` email
 * threads; a thread named after a `d*` shares its contact.
 */
const SEEDS: Record<string, Seed> = {
  // touched everything: one ad, meta, a page, a parameter, a private reply
  d1: {
    lastActivityAt: at(60),
    assignedUser: "u1",
    touches: [
      ad("adClicked", AD_1),
      provider("adClicked", META),
      page("webPageVisited", PAGE_PRICING),
      param("webPageVisited", PARAM_NEWSLETTER),
      privateReply("postA"),
    ],
  },
  // two ads, google
  d2: {
    lastActivityAt: at(50),
    assignedUser: "u2",
    touches: [
      ad("adClicked", AD_1),
      ad("adClicked", AD_2),
      provider("adClicked", GOOGLE),
      page("webPageVisited", PAGE_BLOG),
    ],
  },
  // came from the ad, the page and the parameter (origin only, no touch)
  d3: {
    lastActivityAt: at(40),
    touches: [
      ad("originatedFrom", AD_1),
      provider("originatedFrom", META),
      page("originatedFrom", PAGE_PRICING),
      param("originatedFrom", PARAM_SPRING),
    ],
  },
  // meta and google both
  d4: {
    lastActivityAt: at(30),
    touches: [provider("adClicked", META), provider("adClicked", GOOGLE)],
  },
  // a DM with a private reply from the second post only
  d5: { lastActivityAt: at(20), touches: [privateReply("postB")] },
  // a DM, a comment thread and an email thread of one contact, one ad touch
  d6: { lastActivityAt: at(15), touches: [ad("adClicked", AD_1)] },
  d6c: { contactOf: "d6", sourceId: "ext-post", lastActivityAt: at(14) },
  d6e: { contactOf: "d6", sourceId: "email:thread-1", lastActivityAt: at(13) },
  // no activity at all
  d7: { lastActivityAt: at(10) },
  // a contact with comment and email threads and every touch, but no DM
  c8: {
    sourceId: "ext-post",
    lastActivityAt: at(70),
    touches: [
      ad("adClicked", AD_1),
      provider("adClicked", META),
      page("webPageVisited", PAGE_PRICING),
      param("webPageVisited", PARAM_NEWSLETTER),
      ad("originatedFrom", AD_1),
      privateReply("postA"),
    ],
  },
  e8: { contactOf: "c8", sourceId: "email:thread-8", lastActivityAt: at(69) },
}

/** The other workspace's DM: the same ad id and page text, never visible from the first. */
const OTHER_WORKSPACE_SEEDS: Record<string, Seed> = {
  x: {
    lastActivityAt: at(80),
    touches: [ad("adClicked", AD_1), page("webPageVisited", PAGE_PRICING)],
  },
}

const DIRECT_WITH_AD_1_TOUCH = ["d1", "d2", "d6"]

describe.skipIf(!realDatabaseUrl())("inbox source filters on real rows", () => {
  const workspaceIds: string[] = []
  const userIds: string[] = []
  let wsA: string
  let wsB: string
  const ref = { u1: "", u2: "", postA: "", postB: "", postInB: "" }
  const dictionaryId = new Map<string, string>()
  const idByName = new Map<string, string>()
  const nameById = new Map<string, string>()
  const contactByName = new Map<string, string>()

  const newUser = async (label: string): Promise<string> => {
    const [user] = await db
      .insert(userModel)
      .values({
        email: `ils-${label}-${Date.now()}-${Math.random()}@example.test`,
      })
      .returning({ id: userModel.id })
    userIds.push(user.id)
    return user.id
  }

  const newWorkspace = async (ownerId: string): Promise<string> => {
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "ils", ownerId })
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

  const newPost = async (
    workspaceId: string,
    externalPostId: string,
  ): Promise<string> => {
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: `ils-${externalPostId}`,
        channel: "messenger",
        sourceId: `ils-${externalPostId}-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    const [post] = await db
      .insert(channelPostModel)
      .values({
        workspaceId,
        inboxId: inbox.id,
        channel: "messenger",
        integrationId: "1",
        sourceAccountId: "acct",
        externalPostId,
      })
      .returning({ id: channelPostModel.id })
    return post.id
  }

  /** A page or parameter becomes its dictionary id; every other reference is already an id. */
  const referenceIdOf = (touch: Touch): string => {
    if (
      touch.referenceType === "webPage" ||
      touch.referenceType === "webParam"
    ) {
      return (
        dictionaryId.get(`${touch.referenceType}:${touch.referenceId}`) ?? ""
      )
    }
    if (touch.referenceType === "channelPost") {
      return ref[touch.referenceId as "postA" | "postB"]
    }
    return touch.referenceId
  }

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
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      contactId = contact.id
      if (seed.touches?.length) {
        await contactActivityRepository.upsertActivities(
          {
            workspaceId,
            records: seed.touches.map((touch) => ({
              activityType: touch.activityType,
              contactId: contact.id,
              occurredAt: T0,
              parentReferenceId: "0",
              referenceId: referenceIdOf(touch),
              referenceType: touch.referenceType,
            })),
          },
          db,
        )
      }
    }
    contactByName.set(name, contactId)
    const [conversation] = await db
      .insert(conversationModel)
      .values({
        workspaceId,
        contactId,
        sourceId: seed.sourceId ?? null,
        lastActivityAt: seed.lastActivityAt,
        assignedUserId: seed.assignedUser ? ref[seed.assignedUser] : null,
      })
      .returning({ id: conversationModel.id })
    idByName.set(name, conversation.id)
    nameById.set(conversation.id, name)
  }

  /** A seed of the second workspace: its pages resolve through that workspace's own dictionary rows. */
  const seedConversationInB = async (name: string, seed: Seed) => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId: wsB })
      .returning({ id: contactModel.id })
    await contactActivityRepository.upsertActivities(
      {
        workspaceId: wsB,
        records: (seed.touches ?? []).map((touch) => ({
          activityType: touch.activityType,
          contactId: contact.id,
          occurredAt: T0,
          parentReferenceId: "0",
          referenceId:
            touch.referenceType === "webPage"
              ? (dictionaryId.get(
                  `B:${touch.referenceType}:${touch.referenceId}`,
                ) ?? "")
              : touch.referenceId,
          referenceType: touch.referenceType,
        })),
      },
      db,
    )
    const [conversation] = await db
      .insert(conversationModel)
      .values({
        workspaceId: wsB,
        contactId: contact.id,
        lastActivityAt: seed.lastActivityAt,
      })
      .returning({ id: conversationModel.id })
    nameById.set(conversation.id, name)
  }

  beforeAll(async () => {
    const ownerA = await newUser("a")
    const ownerB = await newUser("b")
    ref.u1 = ownerA
    ref.u2 = await newUser("a2")
    wsA = await newWorkspace(ownerA)
    wsB = await newWorkspace(ownerB)
    await db.insert(workspaceMemberModel).values({
      id: createId(),
      workspaceId: wsA,
      userId: ref.u2,
      role: "agent",
    })
    ref.postA = await newPost(wsA, "ils-post-a")
    ref.postB = await newPost(wsA, "ils-post-b")
    ref.postInB = await newPost(wsB, "ils-post-b-ws")

    for (const workspaceId of [wsA, wsB]) {
      const rows =
        await contactActivityTextReferenceRepository.insertIgnoringConflicts({
          workspaceId,
          values: [
            { referenceType: "webPage", value: PAGE_PRICING },
            { referenceType: "webPage", value: PAGE_BLOG },
            { referenceType: "webPage", value: PAGE_NOBODY },
            { referenceType: "webParam", value: PARAM_NEWSLETTER },
            { referenceType: "webParam", value: PARAM_SPRING },
          ],
        })
      if (workspaceId === wsA) {
        for (const { id, referenceType, value } of rows) {
          dictionaryId.set(`${referenceType}:${value}`, id)
        }
      } else {
        for (const { id, referenceType, value } of rows) {
          dictionaryId.set(`B:${referenceType}:${value}`, id)
        }
      }
    }

    for (const [name, seed] of Object.entries(SEEDS)) {
      await seedConversation(wsA, name, seed)
    }
    for (const [name, seed] of Object.entries(OTHER_WORKSPACE_SEEDS)) {
      await seedConversationInB(name, seed)
    }
  })

  afterEach(() => {
    env.CONTACT_ACTIVITY_FILTERS_ENABLED = true
  })

  afterAll(async () => {
    // These two tables have no foreign keys: their rows go explicitly, each
    // statement on its own so one failure cannot skip the other. A failure
    // stops here, with the workspaces left in place, so the rows are not orphaned.
    const cleanup = await Promise.allSettled([
      db
        .delete(contactActivityModel)
        .where(inArray(contactActivityModel.workspaceId, workspaceIds)),
      db
        .delete(contactActivityTextReferenceModel)
        .where(
          inArray(contactActivityTextReferenceModel.workspaceId, workspaceIds),
        ),
    ])
    const failures = cleanup.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    )
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        `Could not delete the activity rows of the test workspaces ${workspaceIds.join(", ")}; they were left in place`,
      )
    }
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
      filters: { resolution: "all", ...filters },
      cursor: options.cursor ?? null,
      access: { includeEmailAndPhone: true, scopeWhere: options.scopeWhere },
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

  describe("ads", () => {
    test("an ad id matches the DMs of the contacts that touched it", async () => {
      expect(await names({ adIds: [AD_1] })).toEqual(DIRECT_WITH_AD_1_TOUCH)
    })

    test("an ad id nobody touched matches nothing, without an error", async () => {
      expect(await names({ adIds: ["999999"] })).toEqual([])
    })

    test("any needs one of the ads, all needs every one", async () => {
      expect(await names({ adIds: [AD_1, AD_2] })).toEqual(["d1", "d2", "d6"])
      expect(await names({ adIds: [AD_1, AD_2], adMatch: "all" })).toEqual([
        "d2",
      ])
    })

    test("an ad platform matches by the platform the contact came through", async () => {
      expect(await names({ adProviders: ["meta"] })).toEqual(["d1", "d4"])
      expect(await names({ adProviders: ["google"] })).toEqual(["d2", "d4"])
    })

    test("all platforms needs every platform", async () => {
      expect(
        await names({ adProviders: ["meta", "google"], adMatch: "all" }),
      ).toEqual(["d4"])
    })

    test("origin reads where the contact first came from, not what it touched", async () => {
      expect(await names({ adIds: [AD_1], adRelation: "origin" })).toEqual([
        "d3",
      ])
      expect(
        await names({ adProviders: ["meta"], adRelation: "origin" }),
      ).toEqual(["d3"])
    })
  })

  describe("website", () => {
    test("a page matches the DMs of the contacts that visited it", async () => {
      expect(await names({ websiteUrls: [PAGE_PRICING] })).toEqual(["d1"])
      expect(
        await names({ websiteUrls: [PAGE_PRICING], websiteRelation: "origin" }),
      ).toEqual(["d3"])
    })

    test("a campaign parameter matches by its stored name=value", async () => {
      expect(await names({ websiteParams: [PARAM_NEWSLETTER] })).toEqual(["d1"])
      expect(
        await names({
          websiteParams: [PARAM_SPRING],
          websiteRelation: "origin",
        }),
      ).toEqual(["d3"])
    })

    test("pages and parameters are one set: any matches either, all needs every one", async () => {
      const filters = {
        websiteUrls: [PAGE_PRICING, PAGE_BLOG],
        websiteParams: [PARAM_NEWSLETTER],
      }

      expect(await names(filters)).toEqual(["d1", "d2"])
      expect(await names({ ...filters, websiteMatch: "all" })).toEqual([])
      expect(
        await names({
          websiteUrls: [PAGE_PRICING],
          websiteParams: [PARAM_NEWSLETTER],
          websiteMatch: "all",
        }),
      ).toEqual(["d1"])
    })

    test("a page in the dictionary that nobody visited matches nothing", async () => {
      expect(await names({ websiteUrls: [PAGE_NOBODY] })).toEqual([])
    })

    test("a value missing from the dictionary matches nothing: any keeps the others, all matches nothing", async () => {
      expect(await names({ websiteUrls: [PAGE_NEVER_RECORDED] })).toEqual([])
      expect(
        await names({ websiteUrls: [PAGE_PRICING, PAGE_NEVER_RECORDED] }),
      ).toEqual(["d1"])
      expect(
        await names({
          websiteUrls: [PAGE_PRICING, PAGE_NEVER_RECORDED],
          websiteMatch: "all",
        }),
      ).toEqual([])
    })

    test("reading never writes to the dictionary", async () => {
      await names({ websiteUrls: [PAGE_NEVER_RECORDED] })

      const rows = await contactActivityTextReferenceRepository.findByValues({
        workspaceId: wsA,
        values: [{ referenceType: "webPage", value: PAGE_NEVER_RECORDED }],
      })
      expect(rows).toEqual([])
    })

    test("the same ad id and page text in another workspace stay in that workspace", async () => {
      const inB = async (filters: InboxListRequestFilters) =>
        (
          await listInboxPage({
            workspaceId: wsB,
            filters: { resolution: "all", ...filters },
            cursor: null,
            access: { includeEmailAndPhone: true },
            limit: 50,
            with: {},
          })
        ).rows.map((row) => nameById.get(row.id))

      expect(await inB({ adIds: [AD_1] })).toEqual(["x"])
      expect(await inB({ websiteUrls: [PAGE_PRICING] })).toEqual(["x"])
      expect(await names({ websiteUrls: [PAGE_PRICING] })).toEqual(["d1"])
    })
  })

  describe("private reply from a post", () => {
    test("matches the DMs of the contacts that received a private reply from any of the posts", async () => {
      expect(
        await names({ postSourceMode: "privateReplyDm", postIds: [ref.postA] }),
      ).toEqual(["d1"])
      expect(
        await names({
          postSourceMode: "privateReplyDm",
          postIds: [ref.postA, ref.postB],
        }),
      ).toEqual(["d1", "d5"])
    })

    test("a post id of another workspace or an unknown id is a 422, as for the comment-thread mode", async () => {
      for (const postIds of [[ref.postInB], ["1"]]) {
        await expect(
          run({ postSourceMode: "privateReplyDm", postIds }),
        ).rejects.toMatchObject({ message: expect.stringContaining("postIds") })
      }
    })

    test("the comment-thread mode still lists comment threads, not DMs", async () => {
      expect(
        await names({ postSourceMode: "commentThread", postIds: [ref.postA] }),
      ).toEqual([])
    })
  })

  describe("direct chat only", () => {
    test("a contact's comment and email threads never match, only its DM", async () => {
      const matched = await names({ adIds: [AD_1] })

      expect(matched).toContain("d6")
      expect(matched).not.toContain("d6c")
      expect(matched).not.toContain("d6e")
    })

    test("a contact without a DM matches nothing, whatever it touched", async () => {
      for (const filters of [
        { adIds: [AD_1] },
        { adProviders: ["meta" as const] },
        { adIds: [AD_1], adRelation: "origin" as const },
        { websiteUrls: [PAGE_PRICING] },
        { websiteParams: [PARAM_NEWSLETTER] },
        { postSourceMode: "privateReplyDm" as const, postIds: [ref.postA] },
      ]) {
        const matched = await names(filters)
        expect(matched).not.toContain("c8")
        expect(matched).not.toContain("e8")
      }
    })

    test("an explicit comment kind is refused by the schema; here it simply matches nothing", async () => {
      expect(await names({ adIds: [AD_1], kind: "comment" })).toEqual([])
    })
  })

  describe("combinations", () => {
    test("two source filters are AND-ed", async () => {
      expect(
        await names({ adIds: [AD_1], websiteUrls: [PAGE_PRICING] }),
      ).toEqual(["d1"])
      expect(
        await names({ adIds: [AD_1], websiteUrls: [PAGE_NOBODY] }),
      ).toEqual([])
    })

    test("a source filter combines with the existing filters", async () => {
      expect(
        await names({ adIds: [AD_1], assignedIds: [`u_${ref.u2}`] }),
      ).toEqual(["d2"])
      expect(await names({ adIds: [AD_1], aiState: "handling" })).toEqual([
        "d1",
        "d2",
        "d6",
      ])
    })

    test("a member's scope stays an outer AND", async () => {
      const scopeWhere = conversationMemberScope.where({
        chatScope: "assigned",
        teamIds: [],
        userId: ref.u1,
      })

      expect(await names({ adIds: [AD_1] }, scopeWhere)).toEqual(["d1"])
      expect(await names({ adIds: [AD_2] }, scopeWhere)).toEqual([])
    })

    describe("with the contact's phone and email, the archive state and the AI state", () => {
      const setContact = async (
        name: string,
        set: { phoneNumber?: string | null; email?: string | null },
      ) =>
        await db
          .update(contactModel)
          .set(set)
          .where(eq(contactModel.id, contactByName.get(name) ?? ""))
      const setConversation = async (
        name: string,
        set: Partial<typeof conversationModel.$inferInsert>,
      ) =>
        await db
          .update(conversationModel)
          .set(set)
          .where(eq(conversationModel.id, idByName.get(name) ?? ""))

      test("ads + website + hasPhone / hasEmail are all AND-ed", async () => {
        // d1: phone and email, d2: phone only, d3: neither
        try {
          await setContact("d1", {
            phoneNumber: "+84900000001",
            email: "d1@example.test",
          })
          await setContact("d2", { phoneNumber: "+84900000002" })
          const touched = { adIds: [AD_1], websiteUrls: [PAGE_PRICING] }
          const origin = {
            adIds: [AD_1],
            adRelation: "origin" as const,
            websiteUrls: [PAGE_PRICING],
            websiteRelation: "origin" as const,
          }

          expect(await names({ ...touched, hasPhone: true })).toEqual(["d1"])
          expect(await names({ ...touched, hasEmail: true })).toEqual(["d1"])
          expect(await names({ ...touched, hasPhone: false })).toEqual([])
          // ads alone reach d1, d2, d6; the phone narrows it, the email more
          expect(await names({ adIds: [AD_1], hasPhone: true })).toEqual([
            "d1",
            "d2",
          ])
          expect(
            await names({ adIds: [AD_1], hasPhone: true, hasEmail: false }),
          ).toEqual(["d2"])
          // origin: d3 came from the ad and the page and has no phone
          expect(await names(origin)).toEqual(["d3"])
          expect(await names({ ...origin, hasPhone: false })).toEqual(["d3"])
          expect(await names({ ...origin, hasPhone: true })).toEqual([])
        } finally {
          await setContact("d1", { phoneNumber: null, email: null })
          await setContact("d2", { phoneNumber: null })
        }
      })

      test("resolution closed / open / all with a source filter", async () => {
        try {
          await setConversation("d2", { archivedAt: at(1) })
          const ads = { adIds: [AD_1, AD_2] }

          expect(await names({ ...ads, resolution: "closed" })).toEqual(["d2"])
          expect(await names({ ...ads, resolution: "open" })).toEqual([
            "d1",
            "d6",
          ])
          expect(await names({ ...ads, resolution: "all" })).toEqual([
            "d1",
            "d2",
            "d6",
          ])
        } finally {
          await setConversation("d2", { archivedAt: null })
        }
      })

      test("a source filter with a marker filter (aiState) and an archived row", async () => {
        try {
          await setConversation("d1", {
            botEnabled: false,
            botPauseReason: "manual",
          })
          await setConversation("d6", { archivedAt: at(1) })
          expect(
            await names({
              adIds: [AD_1],
              aiState: "turnedOff",
              resolution: "open",
            }),
          ).toEqual(["d1"])
          expect(
            await names({
              adIds: [AD_1],
              aiState: "handling",
              resolution: "open",
            }),
          ).toEqual(["d2"])
          expect(
            await names({
              adIds: [AD_1],
              aiState: "handling",
              resolution: "closed",
            }),
          ).toEqual(["d6"])
        } finally {
          await setConversation("d1", {
            botEnabled: true,
            botPauseReason: null,
          })
          await setConversation("d6", { archivedAt: null })
        }
      })
    })

    test("the kill switch of the activity filters makes every source filter match nothing", async () => {
      env.CONTACT_ACTIVITY_FILTERS_ENABLED = false

      expect(await names({ adIds: [AD_1] })).toEqual([])
      expect(await names({ adIds: [AD_1], adMatch: "all" })).toEqual([])
    })
  })

  describe("paging and membership", () => {
    test("a cursor walk returns every match once", async () => {
      const seen: string[] = []
      let cursor: InboxListCursor | null = null
      for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
        const result = await run({ adIds: [AD_1, AD_2] }, { cursor, limit: 1 })
        seen.push(...result.rows.map((row) => nameById.get(row.id) ?? row.id))
        if (!result.nextCursor) {
          break
        }
        cursor = result.nextCursor
      }

      // newest activity first
      expect(seen).toEqual(["d1", "d2", "d6"])
    })

    test("the realtime membership read applies the same source filters", async () => {
      const rows = await listInboxMembership({
        workspaceId: wsA,
        filters: { resolution: "all", adIds: [AD_1] },
        access: { includeEmailAndPhone: true },
        conversationIds: [...idByName.values()],
      })

      expect(rows.map((row) => nameById.get(row.id) ?? row.id).sort()).toEqual(
        DIRECT_WITH_AD_1_TOUCH,
      )
    })
  })
})
