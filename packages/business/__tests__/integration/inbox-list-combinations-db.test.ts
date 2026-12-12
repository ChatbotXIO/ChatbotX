// @vitest-environment node

/**
 * Filter combinations of the inbox list on real rows. Each block seeds a
 * disposable workspace with the full cross product of the conditions it
 * combines, so every matching row has near-misses that differ in exactly one
 * condition. Each request is checked through the list, the membership read and
 * cursor walks at several page sizes in every order that applies
 * (`expectMatches`). The expectations come from the hand-written predicates in
 * each block, never from the code under test.
 *
 * Run it with
 * `pnpm --filter @chatbotx.io/business test:db:parallel inbox-list-combinations-db.test.ts`.
 */

import { db, eq } from "@chatbotx.io/database/client"
import type { OrderStatus } from "@chatbotx.io/database/partials"
import {
  contactModel,
  conversationModel,
  orderModel,
  reviewModel,
} from "@chatbotx.io/database/schema"
import { reviewConversationSourceId } from "@chatbotx.io/utils/conversation"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  addConversation,
  at,
  createWorld,
  type InboxListRequestFilters,
  inspect,
  memberScopeOf,
  realDatabaseUrl,
  removeWorlds,
  type World,
} from "./support/inbox-list-world"

afterAll(removeWorlds)

describe.skipIf(!realDatabaseUrl())("resolution x reply state x order", () => {
  let world: World
  let list: ReturnType<typeof inspect>

  // Name, spec. a*: open, b*: archived. a1/a2/b1 tie on every sort key.
  type Seed = {
    la: number | null
    cr?: number
    ar?: number
    rd?: number
    archived?: boolean
  }
  const SEEDS: Record<string, Seed> = {
    a1: { la: 10, cr: 10 },
    a2: { la: 10, cr: 10 },
    a3: { la: 25, cr: 20, ar: 5, rd: 25 },
    // answered, and a reply exactly at the contact's last message is an answer
    a4: { la: 40, cr: 30, ar: 40 },
    a5: { la: 35, cr: 35, ar: 35 },
    // the contact never wrote
    a6: { la: null },
    // read exactly at the contact's last message: still readNoReply
    a7: { la: 45, cr: 45, rd: 45 },
    // read one minute before the contact wrote
    a8: { la: 46, cr: 46, rd: 45 },
    b1: { la: 10, cr: 10, archived: true },
    b2: { la: 21, cr: 20, rd: 21, archived: true },
    b3: { la: 50, cr: 30, ar: 50, archived: true },
    b4: { la: null, archived: true },
  }

  beforeAll(async () => {
    world = await createWorld("reply")
    list = inspect(world)
    for (const [name, seed] of Object.entries(SEEDS)) {
      const s = seed
      await addConversation(world, name, {
        lastActivityAt: s.la === null ? null : at(s.la),
        contactRepliedAt: s.cr === undefined ? null : at(s.cr),
        adminRepliedAt: s.ar === undefined ? null : at(s.ar),
        agentLastReadAt: s.rd === undefined ? null : at(s.rd),
        archived: s.archived,
      })
    }
  })

  const OPEN = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]
  const CLOSED = ["b1", "b2", "b3", "b4"]
  const MATRIX = [
    ["open", undefined, OPEN],
    ["open", "unreplied", ["a1", "a2", "a3", "a7", "a8"]],
    ["open", "readNoReply", ["a3", "a7"]],
    ["closed", undefined, CLOSED],
    ["closed", "unreplied", ["b1", "b2"]],
    ["closed", "readNoReply", ["b2"]],
    ["all", undefined, [...OPEN, ...CLOSED]],
    ["all", "unreplied", ["a1", "a2", "a3", "a7", "a8", "b1", "b2"]],
    ["all", "readNoReply", ["a3", "a7", "b2"]],
  ] as const

  test.each(
    MATRIX,
  )("resolution %s with replyState %s", async (resolution, replyState, expected) => {
    await list.expectMatches({ resolution, replyState }, [...expected], {
      // a1, a2 and b1 share every key: a page of 3 ends inside the tie
      pageSizes: [3, 4],
    })
  })

  test("the legacy archived and noAdminReply tags are the same filters", async () => {
    await list.expectMatches({ tags: ["archived"] }, CLOSED)
    await list.expectMatches({ tags: ["noAdminReply"] }, [
      "a1",
      "a2",
      "a3",
      "a7",
      "a8",
    ])
  })

  test("waitingLongest lists the oldest unanswered message first and ties by id", async () => {
    const rows = await list.walk(
      {
        resolution: "all",
        replyState: "unreplied",
        order: "waitingLongest",
      },
      500,
    )
    const keys = rows.map((row) => list.nameOf(row.id))
    // b1, a1, a2 wrote at minute 10 (ascending id); then 20 (a3, b2), 45, 46
    expect(keys.slice(0, 3).sort()).toEqual(["a1", "a2", "b1"])
    expect(keys.slice(3, 5).sort()).toEqual(["a3", "b2"])
    expect(keys.slice(5)).toEqual(["a7", "a8"])
  })

  test("recentActivity puts rows without activity last", async () => {
    const rows = await list.walk({ resolution: "all" }, 500)
    const tail = rows.slice(-2).map((row) => list.nameOf(row.id))

    expect(tail.sort()).toEqual(["a6", "b4"])
  })

  test("a row archived or reopened between two pages leaves the walk consistent", async () => {
    const filters: InboxListRequestFilters = { resolution: "open" }
    const first = await list.page(filters, { limit: 3 })
    if (!first.nextCursor) {
      throw new Error("expected a second page")
    }
    const reopened = world.idByName.get("b3") ?? ""
    // b3 (activity at 50) was the newest row; reopening it after the first
    // page was read must not repeat or skip any row of the remainder
    await db
      .update(conversationModel)
      .set({ archivedAt: null })
      .where(eq(conversationModel.id, reopened))
    try {
      const rest = await list.page(filters, {
        limit: 500,
        cursor: first.nextCursor,
      })
      const seen = [...first.rows, ...rest.rows].map((row) => row.id)

      expect(new Set(seen).size).toBe(seen.length)
      // everything ordered after the cursor is still returned exactly once
      for (const name of OPEN) {
        const id = world.idByName.get(name) ?? ""
        const before = first.rows.some((row) => row.id === id)
        const after = rest.rows.some((row) => row.id === id)
        expect(before || after).toBe(true)
      }
    } finally {
      await db
        .update(conversationModel)
        .set({ archivedAt: at(1) })
        .where(eq(conversationModel.id, reopened))
    }
  })
})

describe.skipIf(!realDatabaseUrl())("tag modes x assignee alternatives", () => {
  type TagSet = ("t1" | "t2")[]
  type Owner = "u" | "other" | "team" | "none"
  const ASSIGNED_USER: Record<Owner, (w: World) => string | null> = {
    none: () => null,
    other: (w) => w.userB,
    team: () => null,
    u: (w) => w.userA,
  }
  const TAG_SETS: TagSet[] = [[], ["t1"], ["t2"], ["t1", "t2"]]
  const OWNERS: Owner[] = ["u", "other", "team", "none"]

  let world: World
  let list: ReturnType<typeof inspect>
  const seeded: { name: string; tags: TagSet; owner: Owner }[] = []

  beforeAll(async () => {
    world = await createWorld("tags")
    list = inspect(world)
    let minute = 10
    for (const tags of TAG_SETS) {
      for (const owner of OWNERS) {
        const name = `${tags.join("+") || "untagged"}:${owner}`
        seeded.push({ name, tags, owner })
        minute += 1
        await addConversation(world, name, {
          // pairs share their activity time: ties across page boundaries
          lastActivityAt: at(Math.floor(minute / 2)),
          contact: { tagIds: tags.map((tag) => world.tag[tag]) },
          assignedUserId: ASSIGNED_USER[owner](world),
          assignedInboxTeamId: owner === "team" ? world.team : null,
        })
      }
    }
  })

  type TagMode = {
    label: string
    filters: (w: World) => InboxListRequestFilters
    holds: (tags: TagSet) => boolean
  }
  const TAG_MODES: TagMode[] = [
    {
      label: "all of t1 and t2",
      filters: (w) => ({ tagIds: [w.tag.t1, w.tag.t2], tagMatch: "all" }),
      holds: (tags) => tags.includes("t1") && tags.includes("t2"),
    },
    {
      label: "any of t1 and t2",
      filters: (w) => ({ tagIds: [w.tag.t1, w.tag.t2], tagMatch: "any" }),
      holds: (tags) => tags.length > 0,
    },
    {
      label: "any of t1 and a tag nobody has",
      filters: (w) => ({ tagIds: [w.tag.t1, w.tag.t3], tagMatch: "any" }),
      holds: (tags) => tags.includes("t1"),
    },
    {
      label: "all of t1 and a tag nobody has",
      filters: (w) => ({ tagIds: [w.tag.t1, w.tag.t3], tagMatch: "all" }),
      holds: () => false,
    },
    {
      label: "excluding t1",
      filters: (w) => ({ excludeTagIds: [w.tag.t1] }),
      holds: (tags) => !tags.includes("t1"),
    },
    {
      label: "t1 but not t2",
      filters: (w) => ({ tagIds: [w.tag.t1], excludeTagIds: [w.tag.t2] }),
      holds: (tags) => tags.includes("t1") && !tags.includes("t2"),
    },
    {
      label: "untagged",
      filters: () => ({ untagged: true }),
      holds: (tags) => tags.length === 0,
    },
    {
      label: "untagged and excluding t1",
      filters: (w) => ({ untagged: true, excludeTagIds: [w.tag.t1] }),
      holds: (tags) => tags.length === 0,
    },
  ]

  type Alternative = {
    label: string
    ids: (w: World) => string[] | undefined
    holds: (owner: Owner) => boolean
  }
  const ALTERNATIVES: Alternative[] = [
    { label: "no assignee filter", ids: () => undefined, holds: () => true },
    {
      label: "a user",
      ids: (w) => [`u_${w.userA}`],
      holds: (owner) => owner === "u",
    },
    {
      label: "a team",
      ids: (w) => [`t_${w.team}`],
      holds: (owner) => owner === "team",
    },
    {
      label: "unassigned",
      ids: () => ["unassigned"],
      holds: (owner) => owner === "none",
    },
    {
      label: "a user or a team",
      ids: (w) => [`u_${w.userA}`, `t_${w.team}`],
      holds: (owner) => owner === "u" || owner === "team",
    },
    {
      label: "a user or unassigned",
      ids: (w) => [`u_${w.userA}`, "unassigned"],
      holds: (owner) => owner === "u" || owner === "none",
    },
    {
      label: "both users, the team and unassigned",
      ids: (w) => [`u_${w.userA}`, `u_${w.userB}`, `t_${w.team}`, "unassigned"],
      holds: () => true,
    },
  ]

  const CASES = TAG_MODES.flatMap((mode) =>
    ALTERNATIVES.flatMap((alternative) =>
      [false, true].map((scoped) => ({ mode, alternative, scoped })),
    ),
  )

  test.each(
    CASES,
  )("tags $mode.label with $alternative.label (member scope: $scoped)", async ({
    mode,
    alternative,
    scoped,
  }) => {
    const assignedIds = alternative.ids(world)
    const filters: InboxListRequestFilters = {
      ...mode.filters(world),
      ...(assignedIds ? { assignedIds } : {}),
    }
    const expected = seeded
      .filter(
        ({ tags, owner }) =>
          mode.holds(tags) &&
          alternative.holds(owner) &&
          // the member sees what is assigned to them or to their team
          (!scoped || owner === "u" || owner === "team"),
      )
      .map(({ name }) => name)

    await list.expectMatches(filters, expected, {
      scopeWhere: scoped ? memberScopeOf(world) : undefined,
    })
  })

  test("the matrix has matching rows and near-misses, not just empty results", () => {
    const sizes = CASES.map(
      ({ mode, alternative }) =>
        seeded.filter(
          ({ tags, owner }) => mode.holds(tags) && alternative.holds(owner),
        ).length,
    )

    expect(sizes.some((size) => size > 0)).toBe(true)
    expect(sizes.some((size) => size === 0)).toBe(true)
  })
})

describe.skipIf(!realDatabaseUrl())("linked orders x statuses", () => {
  let world: World
  let foreign: World
  let list: ReturnType<typeof inspect>

  const SEEDS: Record<string, OrderStatus[]> = {
    none: [],
    pending: ["pending"],
    shipped: ["shipped"],
    both: ["pending", "shipped"],
    cancelled: ["cancelled"],
    concluded: ["concluded"],
    accepted: ["accepted", "cancelled"],
    twoPending: ["pending", "pending"],
  }

  beforeAll(async () => {
    world = await createWorld("orders")
    foreign = await createWorld("orders-foreign")
    list = inspect(world)
    let minute = 0
    for (const [name, orders] of Object.entries(SEEDS)) {
      minute += 1
      await addConversation(world, name, {
        lastActivityAt: at(minute),
        orders,
      })
    }
    // A pending order of another workspace that points at this conversation
    // never counts for it.
    await db.insert(orderModel).values({
      workspaceId: foreign.id,
      conversationId: world.idByName.get("none") ?? "",
      number: 99,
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
  })

  const ALL: OrderStatus[] = [
    "pending",
    "accepted",
    "shipped",
    "concluded",
    "cancelled",
  ]
  const has = (name: string, statuses: OrderStatus[]) =>
    SEEDS[name].some((status) => statuses.includes(status))
  const names = Object.keys(SEEDS)

  const CASES: {
    label: string
    filters: InboxListRequestFilters
    expected: string[]
  }[] = [
    {
      label: "hasOrder true",
      filters: { hasOrder: true },
      expected: names.filter((n) => SEEDS[n].length > 0),
    },
    {
      label: "hasOrder false",
      filters: { hasOrder: false },
      expected: ["none"],
    },
    {
      label: "include pending",
      filters: { orderStatuses: ["pending"] },
      expected: names.filter((n) => has(n, ["pending"])),
    },
    {
      label: "include pending twice",
      filters: { orderStatuses: ["pending", "pending"] },
      expected: names.filter((n) => has(n, ["pending"])),
    },
    {
      label: "include pending and shipped",
      filters: { orderStatuses: ["pending", "shipped"] },
      expected: names.filter((n) => has(n, ["pending", "shipped"])),
    },
    {
      label: "include every status",
      filters: { orderStatuses: ALL },
      expected: names.filter((n) => SEEDS[n].length > 0),
    },
    {
      label: "exclude pending keeps the rows with no order",
      filters: { excludeOrderStatuses: ["pending"] },
      expected: names.filter((n) => !has(n, ["pending"])),
    },
    {
      label: "exclude every status keeps only the rows with no order",
      filters: { excludeOrderStatuses: ALL },
      expected: ["none"],
    },
    {
      label: "include pending, exclude shipped",
      filters: {
        orderStatuses: ["pending"],
        excludeOrderStatuses: ["shipped"],
      },
      expected: names.filter(
        (n) => has(n, ["pending"]) && !has(n, ["shipped"]),
      ),
    },
    {
      label: "include pending and shipped, exclude pending",
      filters: {
        orderStatuses: ["pending", "shipped"],
        excludeOrderStatuses: ["pending"],
      },
      expected: ["shipped"],
    },
    {
      label: "hasOrder true, exclude cancelled",
      filters: { hasOrder: true, excludeOrderStatuses: ["cancelled"] },
      expected: names.filter(
        (n) => SEEDS[n].length > 0 && !has(n, ["cancelled"]),
      ),
    },
    {
      label: "hasOrder false, exclude pending",
      filters: { hasOrder: false, excludeOrderStatuses: ["pending"] },
      expected: ["none"],
    },
  ]

  test.each(CASES)("$label", async ({ filters, expected }) => {
    await list.expectMatches(filters, expected)
  })

  test("a status change moves the conversation between the filters", async () => {
    const id = world.idByName.get("shipped") ?? ""
    await db
      .update(orderModel)
      .set({ status: "pending" })
      .where(eq(orderModel.conversationId, id))
    try {
      expect(await list.names({ orderStatuses: ["shipped"] })).toEqual(["both"])
      expect(await list.names({ orderStatuses: ["pending"] })).toContain(
        "shipped",
      )
    } finally {
      await db
        .update(orderModel)
        .set({ status: "shipped" })
        .where(eq(orderModel.conversationId, id))
    }
  })
})

describe.skipIf(!realDatabaseUrl())("recommendation x general filters", () => {
  type Kind = "positive" | "negative" | "unknown" | "deletedPositive"
  const KINDS: Kind[] = ["positive", "negative", "unknown", "deletedPositive"]
  const RECOMMENDATION_OF = {
    deletedPositive: "positive",
    negative: "negative",
    positive: "positive",
    unknown: null,
  } as const satisfies Record<Kind, "positive" | "negative" | null>
  type Row = {
    name: string
    kind: Kind
    tagged: boolean
    archived: boolean
    unreplied: boolean
    mine: boolean
    minute: number
  }
  let world: World
  let foreign: World
  let list: ReturnType<typeof inspect>
  const rows: Row[] = []
  const others: string[] = []

  beforeAll(async () => {
    world = await createWorld("review")
    foreign = await createWorld("review-foreign")
    list = inspect(world)
    const [positive, negative, unknown, deletedPositive] = await db
      .insert(reviewModel)
      .values(
        KINDS.map((kind) => ({
          workspaceId: world.id,
          inboxId: world.inbox.comment,
          provider: "facebook" as const,
          providerReviewKey: `rv-${kind}`,
          recommendation: RECOMMENDATION_OF[kind],
          deletedAt: kind === "deletedPositive" ? new Date() : null,
        })),
      )
      .returning({ id: reviewModel.id })
    const reviewIds: Record<Kind, string> = {
      positive: positive.id,
      negative: negative.id,
      unknown: unknown.id,
      deletedPositive: deletedPositive.id,
    }
    // A review of another workspace; a thread of this one that names it
    // finds nothing.
    const [foreignReview] = await db
      .insert(reviewModel)
      .values({
        workspaceId: foreign.id,
        inboxId: foreign.inbox.comment,
        provider: "facebook",
        providerReviewKey: "rv-foreign",
        recommendation: "positive",
      })
      .returning({ id: reviewModel.id })

    let minute = 0
    for (const kind of KINDS) {
      for (const tagged of [false, true]) {
        for (const archived of [false, true]) {
          for (const unreplied of [false, true]) {
            for (const mine of [false, true]) {
              minute += 1
              const name = `${kind}|${tagged ? "tag" : "-"}|${archived ? "closed" : "open"}|${unreplied ? "unreplied" : "answered"}|${mine ? "mine" : "-"}`
              rows.push({
                name,
                kind,
                tagged,
                archived,
                unreplied,
                mine,
                minute,
              })
              await addConversation(world, name, {
                sourceId: reviewConversationSourceId(reviewIds[kind]),
                // pairs tie on activity and on the contact's message time
                lastActivityAt: at(Math.ceil(minute / 2)),
                contactRepliedAt: at(Math.ceil(minute / 2)),
                adminRepliedAt: unreplied ? null : at(1000),
                archived,
                assignedUserId: mine ? world.userA : null,
                contact: { tagIds: tagged ? [world.tag.t1] : [] },
              })
            }
          }
        }
      }
    }
    // Threads that are not review threads of this workspace.
    for (const [name, spec] of Object.entries({
      direct: { sourceId: null },
      comment: { sourceId: "ext-post" },
      missingAnchor: {
        sourceId: reviewConversationSourceId("9000000000000000001"),
      },
      foreignAnchor: { sourceId: reviewConversationSourceId(foreignReview.id) },
    })) {
      others.push(name)
      await addConversation(world, name, {
        ...spec,
        lastActivityAt: at(5),
        contactRepliedAt: at(5),
      })
    }
  })

  const RECOMMENDATIONS = [
    [
      "positive",
      (kind: Kind) => kind === "positive" || kind === "deletedPositive",
    ],
    ["negative", (kind: Kind) => kind === "negative"],
    ["unknown", (kind: Kind) => kind === "unknown"],
  ] as const

  const GENERAL: {
    label: string
    filters: () => InboxListRequestFilters
    holds: (row: Row) => boolean
  }[] = [
    {
      label: "no other filter",
      filters: () => ({}),
      holds: (r) => !r.archived,
    },
    {
      label: "resolution all",
      filters: () => ({ resolution: "all" }),
      holds: () => true,
    },
    {
      label: "resolution closed",
      filters: () => ({ resolution: "closed" }),
      holds: (r) => r.archived,
    },
    {
      label: "tag t1",
      filters: () => ({ tagIds: [world.tag.t1] }),
      holds: (r) => r.tagged && !r.archived,
    },
    {
      label: "excluding t1",
      filters: () => ({ excludeTagIds: [world.tag.t1] }),
      holds: (r) => !(r.tagged || r.archived),
    },
    {
      label: "assigned to the owner",
      filters: () => ({ assignedIds: [`u_${world.userA}`] }),
      holds: (r) => r.mine && !r.archived,
    },
    {
      label: "unassigned and resolution all",
      filters: () => ({ assignedIds: ["unassigned"], resolution: "all" }),
      holds: (r) => !r.mine,
    },
    {
      label: "unreplied",
      filters: () => ({ replyState: "unreplied" }),
      holds: (r) => r.unreplied && !r.archived,
    },
    {
      label: "unreplied, resolution all",
      filters: () => ({ replyState: "unreplied", resolution: "all" }),
      holds: (r) => r.unreplied,
    },
    {
      label: "updated range over the first half",
      filters: () => ({
        dateField: "updated",
        from: at(0),
        to: at(16),
        resolution: "all",
      }),
      holds: (r) => Math.ceil(r.minute / 2) < 16,
    },
    {
      label: "kind review",
      filters: () => ({ kind: "review" }),
      holds: (r) => !r.archived,
    },
  ]

  const CASES = RECOMMENDATIONS.flatMap(([recommendation, matches]) =>
    GENERAL.map((general) => ({ recommendation, matches, general })),
  )

  test.each(
    CASES,
  )("recommendation $recommendation with $general.label", async ({
    recommendation,
    matches,
    general,
  }) => {
    const expected = rows
      .filter((row) => matches(row.kind) && general.holds(row))
      .map((row) => row.name)

    await list.expectMatches(
      { ...general.filters(), recommendation },
      expected,
      { pageSizes: [3, 5] },
    )
  })

  test("threads without a review of this workspace never match a recommendation", async () => {
    for (const recommendation of ["positive", "negative", "unknown"] as const) {
      const matched = await list.names({ recommendation, resolution: "all" })

      for (const other of others) {
        expect(matched).not.toContain(other)
      }
    }
  })

  test("a deleted review keeps its threads under its recommendation", async () => {
    const matched = await list.names({
      recommendation: "positive",
      resolution: "all",
    })

    expect(
      matched.filter((name) => name.startsWith("deletedPositive")),
    ).toHaveLength(16)
  })

  test("a recommendation that arrives later moves the threads", async () => {
    const key = "rv-unknown"
    await db
      .update(reviewModel)
      .set({ recommendation: "negative" })
      .where(eq(reviewModel.providerReviewKey, key))
    try {
      expect(
        await list.names({ recommendation: "unknown", resolution: "all" }),
      ).toEqual([])
      expect(
        (await list.names({ recommendation: "negative", resolution: "all" }))
          .length,
      ).toBe(32)
    } finally {
      await db
        .update(reviewModel)
        .set({ recommendation: null })
        .where(eq(reviewModel.providerReviewKey, key))
    }
  })
})

describe.skipIf(!realDatabaseUrl())("date x hour x timezone", () => {
  let world: World
  let list: ReturnType<typeof inspect>

  type Branch = "created" | "activity" | "state" | "tags"
  const BRANCHES: Branch[] = ["created", "activity", "state", "tags"]

  /** One conversation whose only date is `instant`, in the given branch. */
  const timed = async (branch: Branch, label: string, instant: Date) => {
    const name = `${branch}:${label}`
    await addConversation(world, name, {
      firstCustomerMessageAt: branch === "created" ? instant : null,
      lastActivityAt: branch === "activity" ? instant : null,
      inboxStateChangedAt: branch === "state" ? instant : null,
      contact: { tagsChangedAt: branch === "tags" ? instant : null },
    })
    return name
  }

  type Zone = {
    timezone: string
    range: { from: string; to: string }
    instants: Record<string, string>
    /** [hourFrom, hourTo) -> the instants whose local hour is inside. */
    windows: [number, number, string[]][]
  }

  const ZONES: Record<string, Zone> = {
    // New York, 8 March 2026: 02:00 does not exist (clocks go 02:00 -> 03:00 at 07:00Z)
    springForward: {
      timezone: "America/New_York",
      range: { from: "2026-03-08T00:00:00Z", to: "2026-03-09T00:00:00Z" },
      instants: {
        h0: "2026-03-08T05:30:00Z",
        h1a: "2026-03-08T06:30:00Z",
        h1b: "2026-03-08T06:59:59.999Z",
        h3a: "2026-03-08T07:00:00Z",
        h3b: "2026-03-08T07:30:00Z",
        h4: "2026-03-08T08:30:00Z",
      },
      windows: [
        [0, 24, ["h0", "h1a", "h1b", "h3a", "h3b", "h4"]],
        [0, 1, ["h0"]],
        [1, 2, ["h1a", "h1b"]],
        [2, 3, []],
        [3, 4, ["h3a", "h3b"]],
        [2, 4, ["h3a", "h3b"]],
        [1, 4, ["h1a", "h1b", "h3a", "h3b"]],
      ],
    },
    // New York, 1 November 2026: 01:00-02:00 happens twice (EDT, then EST at 06:00Z)
    fallBack: {
      timezone: "America/New_York",
      range: { from: "2026-11-01T00:00:00Z", to: "2026-11-02T00:00:00Z" },
      instants: {
        h0: "2026-11-01T04:30:00Z",
        h1Edt: "2026-11-01T05:30:00Z",
        h1EdtLast: "2026-11-01T05:59:59.999Z",
        h1EstFirst: "2026-11-01T06:00:00Z",
        h1Est: "2026-11-01T06:30:00Z",
        h2: "2026-11-01T07:00:00Z",
      },
      windows: [
        [1, 2, ["h1Edt", "h1EdtLast", "h1EstFirst", "h1Est"]],
        [0, 1, ["h0"]],
        [2, 3, ["h2"]],
        [1, 3, ["h1Edt", "h1EdtLast", "h1EstFirst", "h1Est", "h2"]],
        [0, 24, ["h0", "h1Edt", "h1EdtLast", "h1EstFirst", "h1Est", "h2"]],
      ],
    },
    // Berlin, 29 March 2026: 02:00 -> 03:00 at 01:00Z
    berlinSpring: {
      timezone: "Europe/Berlin",
      range: { from: "2026-03-29T00:00:00Z", to: "2026-03-30T00:00:00Z" },
      instants: {
        h1: "2026-03-29T00:30:00Z",
        h1Last: "2026-03-29T00:59:59.999Z",
        h3: "2026-03-29T01:00:00Z",
      },
      windows: [
        [2, 3, []],
        [0, 2, ["h1", "h1Last"]],
        [3, 4, ["h3"]],
      ],
    },
  }

  const nameFor = new Map<string, string>()

  beforeAll(async () => {
    world = await createWorld("dates")
    list = inspect(world)
    for (const [zoneName, zone] of Object.entries(ZONES)) {
      for (const [label, iso] of Object.entries(zone.instants)) {
        for (const branch of BRANCHES) {
          nameFor.set(
            `${zoneName}:${branch}:${label}`,
            await timed(branch, `${zoneName}:${label}`, new Date(iso)),
          )
        }
      }
    }
  })

  const CASES = Object.entries(ZONES).flatMap(([zoneName, zone]) =>
    zone.windows.flatMap(([hourFrom, hourTo, inside]) =>
      (["created", "updated"] as const).map((dateField) => ({
        zoneName,
        zone,
        hourFrom,
        hourTo,
        inside,
        dateField,
      })),
    ),
  )

  test.each(
    CASES,
  )("$zoneName $dateField, hours [$hourFrom, $hourTo) read each instant by itself", async ({
    zoneName,
    zone,
    hourFrom,
    hourTo,
    inside,
    dateField,
  }) => {
    const branches: Branch[] =
      dateField === "created" ? ["created"] : ["activity", "state", "tags"]
    const expected = branches.flatMap((branch) =>
      inside.map(
        (label) => nameFor.get(`${zoneName}:${branch}:${label}`) ?? "",
      ),
    )

    await list.expectMatches(
      {
        dateField,
        from: new Date(zone.range.from),
        to: new Date(zone.range.to),
        hourFrom,
        hourTo,
        timezone: zone.timezone,
        resolution: "all",
      },
      expected,
      { pageSizes: [3] },
    )
  })

  test("without an hour window the whole range matches, to exclusive", async () => {
    const zone = ZONES.fallBack
    const labels = Object.keys(zone.instants)
    const request = {
      dateField: "created" as const,
      from: new Date(zone.range.from),
      to: new Date(zone.range.to),
      resolution: "all" as const,
    }

    await list.expectMatches(
      request,
      labels.map((label) => nameFor.get(`fallBack:created:${label}`) ?? ""),
    )
    // `to` exactly on an instant leaves it out; `from` exactly on it keeps it
    await list.expectMatches(
      { ...request, to: new Date("2026-11-01T06:00:00Z") },
      ["h0", "h1Edt", "h1EdtLast"].map(
        (label) => nameFor.get(`fallBack:created:${label}`) ?? "",
      ),
    )
    await list.expectMatches(
      { ...request, from: new Date("2026-11-01T06:00:00Z") },
      ["h1EstFirst", "h1Est", "h2"].map(
        (label) => nameFor.get(`fallBack:created:${label}`) ?? "",
      ),
    )
  })

  describe("a range and an hour window must hold for the same timestamp", () => {
    // New York, Tuesday 10 March 2026 (EDT, UTC-4), hour window 09:00-10:00.
    const request = {
      dateField: "updated" as const,
      from: new Date("2026-03-10T04:00:00Z"),
      to: new Date("2026-03-11T04:00:00Z"),
      hourFrom: 9,
      hourTo: 10,
      timezone: "America/New_York",
      resolution: "all" as const,
    }
    const IN_RANGE_IN_HOUR = new Date("2026-03-10T13:30:00Z")
    const IN_RANGE_OUT_OF_HOUR = new Date("2026-03-10T16:00:00Z")
    const OUT_OF_RANGE_IN_HOUR = new Date("2026-03-12T13:30:00Z")

    beforeAll(async () => {
      const one = async (
        name: string,
        spec: Parameters<typeof addConversation>[2],
      ) => await addConversation(world, name, spec)
      await one("atomic:match", { lastActivityAt: IN_RANGE_IN_HOUR })
      await one("atomic:matchByState", {
        inboxStateChangedAt: IN_RANGE_IN_HOUR,
      })
      await one("atomic:matchByTags", {
        contact: { tagsChangedAt: IN_RANGE_IN_HOUR },
      })
      // two different dates, one satisfying the range and the other the window
      await one("atomic:splitActivityState", {
        lastActivityAt: IN_RANGE_OUT_OF_HOUR,
        inboxStateChangedAt: OUT_OF_RANGE_IN_HOUR,
      })
      await one("atomic:splitStateTags", {
        inboxStateChangedAt: IN_RANGE_OUT_OF_HOUR,
        contact: { tagsChangedAt: OUT_OF_RANGE_IN_HOUR },
      })
      await one("atomic:splitTagsActivity", {
        contact: { tagsChangedAt: IN_RANGE_OUT_OF_HOUR },
        lastActivityAt: OUT_OF_RANGE_IN_HOUR,
      })
      await one("atomic:splitCreated", {
        firstCustomerMessageAt: OUT_OF_RANGE_IN_HOUR,
        lastActivityAt: IN_RANGE_OUT_OF_HOUR,
      })
    })

    test("a date inside both the range and the window matches", async () => {
      const matched = await list.names(request)

      expect(matched).toEqual(
        expect.arrayContaining([
          "atomic:match",
          "atomic:matchByState",
          "atomic:matchByTags",
        ]),
      )
    })

    test("two dates that each satisfy only one of them never combine", async () => {
      const matched = await list.names(request)

      for (const split of [
        "atomic:splitActivityState",
        "atomic:splitStateTags",
        "atomic:splitTagsActivity",
        "atomic:splitCreated",
      ]) {
        expect(matched).not.toContain(split)
      }
    })

    test("the list, the membership read and the cursor walks agree", async () => {
      await list.expectMatches(request, [
        "atomic:match",
        "atomic:matchByState",
        "atomic:matchByTags",
      ])
    })
  })

  test("a contact's tag change reaches every conversation of the contact", async () => {
    const contactId = world.contactByName.get("tags:berlinSpring:h1") ?? ""
    const request = {
      dateField: "updated" as const,
      from: new Date("2026-05-01T00:00:00Z"),
      to: new Date("2026-05-02T00:00:00Z"),
      resolution: "all" as const,
    }
    await addConversation(world, "extra-thread", {
      contactOf: "tags:berlinSpring:h1",
      sourceId: "ext-post-extra",
    })
    await db
      .update(contactModel)
      .set({ tagsChangedAt: new Date("2026-05-01T10:00:00Z") })
      .where(eq(contactModel.id, contactId))

    expect(await list.names(request)).toEqual(
      ["extra-thread", "tags:berlinSpring:h1"].sort(),
    )
  })
})
