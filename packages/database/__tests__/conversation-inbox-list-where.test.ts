// @vitest-environment node
import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type {
  ChannelType,
  InboxAiState,
  InboxProviderAiState,
} from "../src/partials"

vi.mock("../src/queries", async () => ({
  ...(await vi.importActual<typeof import("../src/queries/conversation")>(
    "../src/queries/conversation",
  )),
  buildContactInfoPresenceWhere: (
    await vi.importActual<
      typeof import("../src/queries/contact-filter/predicates")
    >("../src/queries/contact-filter/predicates")
  ).buildContactInfoPresenceWhere,
  buildContactActivityExistsSql: (
    await vi.importActual<
      typeof import("../src/queries/contact-filter/contact-activity")
    >("../src/queries/contact-filter/contact-activity")
  ).buildContactActivityExistsSql,
  applyContactFilter: vi.fn(() => ({})),
  buildSmartKeywordWhere: vi.fn(
    (keyword: string, options?: { includeEmailAndPhone?: boolean }) => ({
      OR: [
        { firstName: { ilike: `%${keyword}%` } },
        { lastName: { ilike: `%${keyword}%` } },
        ...(options?.includeEmailAndPhone === false
          ? []
          : [{ email: { ilike: `%${keyword}%` } }]),
      ],
    }),
  ),
  conversationUnreadWhere: { sharedUnreadPredicate: true },
  conversationUnrepliedWhere: { sharedUnrepliedPredicate: true },
  parseConversationAssigneeValues: vi.fn((values: string[]) => ({
    hasUnassigned: values.includes("unassigned"),
    inboxTeamIds: values
      .filter((value) => value.startsWith("t_"))
      .map((value) => value.slice(2)),
    userIds: values
      .filter((value) => value.startsWith("u_"))
      .map((value) => value.slice(2)),
  })),
  pruneEmailPhoneFilterConditions: (
    contactFilter:
      | { operator: "and" | "or"; conditions: unknown[] }
      | undefined,
    canViewEmailAndPhone: boolean,
  ) =>
    canViewEmailAndPhone || !contactFilter
      ? contactFilter
      : {
          operator: contactFilter.operator,
          conditions: contactFilter.conditions.filter((condition) => {
            const field =
              typeof condition === "object" && condition !== null
                ? (condition as { field?: unknown }).field
                : undefined
            return ![
              "email",
              "phone",
              "hasContactInfo",
              "emailWasVerified",
              "optedInForEmail",
              "existingContact",
            ].includes(String(field))
          }),
        },
  UNASSIGNED_ASSIGNEE_VALUE: "unassigned",
}))

const { contactModel, conversationModel } = await import("../src/schema")
const { BOT_HANDOVER_PAUSE_REASONS } = await import("../src/partials")
const {
  buildInboxListWhere,
  buildInboxMembershipWhere,
  inboxListOrderStrategies,
} = await import("../src/repositories/conversation/inbox-list")
const {
  applyContactFilter,
  buildSmartKeywordWhere,
  conversationUnreadWhere,
  conversationUnrepliedWhere,
} = await import("../src/queries")

const access = { includeEmailAndPhone: true }

describe("buildInboxListWhere — workspace and archive defaults", () => {
  test("scopes to the workspace and hides archived conversations and blocked contacts", () => {
    expect(buildInboxListWhere("ws-1", {}, null, access)).toEqual({
      workspaceId: "ws-1",
      archivedAt: { isNull: true },
      contact: { blockedAt: { isNull: true } },
    })
  })

  test("the archived tag shows only archived conversations", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["archived"] },
      null,
      access,
    )

    expect(where.archivedAt).toEqual({ isNotNull: true })
  })

  test("the blocked tag shows only blocked contacts", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["blocked"] },
      null,
      access,
    )

    expect(where.contact).toEqual({ blockedAt: { isNotNull: true } })
  })

  test("the followUp tag restricts to followed conversations", () => {
    expect(
      buildInboxListWhere("ws-1", { tags: ["followUp"] }, null, access)
        .followed,
    ).toBe(true)
  })
})

describe("buildInboxListWhere — keyset cursor", () => {
  test("tie-breaker compares lastActivityAt with an explicit eq operator", () => {
    // Drizzle's relational filter treats a bare Date as an (empty) operator
    // object and drops it, which collapsed the tie-breaker to `id < cursor.id`
    // and made later pages repeat newer conversations — the inbox stopped
    // loading once a whole page came back as duplicates.
    const lastActivityAt = new Date("2026-11-08T04:19:40.433Z")
    const where = buildInboxListWhere(
      "ws-1",
      {},
      { order: "recentActivity", sortAt: lastActivityAt, id: "100" },
      access,
    )

    expect(where.OR).toEqual([
      { lastActivityAt: { lt: lastActivityAt } },
      { lastActivityAt: { isNull: true } },
      { lastActivityAt: { eq: lastActivityAt }, id: { lt: "100" } },
    ])
  })

  test("null-activity cursor only pages through null-activity rows", () => {
    const where = buildInboxListWhere(
      "ws-1",
      {},
      { order: "recentActivity", sortAt: null, id: "100" },
      access,
    )

    expect(where.OR).toEqual([
      { lastActivityAt: { isNull: true }, id: { lt: "100" } },
    ])
  })

  test("no cursor adds no OR clause", () => {
    expect(buildInboxListWhere("ws-1", {}, null, access).OR).toBeUndefined()
  })

  test("keeps the cursor OR separate from the unread predicate", () => {
    const cursor = {
      order: "recentActivity" as const,
      id: "100",
      sortAt: new Date("2026-09-23T10:00:00Z"),
    }
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["unread"] },
      cursor,
      access,
    )

    expect(where.OR).toEqual([
      { lastActivityAt: { lt: cursor.sortAt } },
      { lastActivityAt: { isNull: true } },
      { lastActivityAt: { eq: cursor.sortAt }, id: { lt: cursor.id } },
    ])
    expect(where.AND).toEqual([conversationUnreadWhere])
  })
})

describe("inboxListOrderStrategies", () => {
  test("recentActivity orders newest activity first, null activity last, id descending", () => {
    const orderSql = (strings: TemplateStringsArray, ...values: unknown[]) => ({
      text: strings.join("?"),
      values,
    })
    const desc = vi.fn((column: unknown) => ({ desc: column }))
    const table = { lastActivityAt: "lastActivityAt", id: "id" }

    const order = (
      inboxListOrderStrategies.recentActivity.orderBy as unknown as (
        table: unknown,
        helpers: { sql: unknown; desc: unknown },
      ) => unknown[]
    )(table, { sql: orderSql, desc })

    // Spelled as the `(workspaceId, lastActivityAt DESC NULLS LAST, id DESC
    // NULLS LAST)` indexes are, so the planner walks them and stops at LIMIT.
    expect(order).toEqual([
      { text: "? DESC NULLS LAST", values: ["lastActivityAt"] },
      { text: "? DESC NULLS LAST", values: ["id"] },
    ])
  })
})

describe("buildInboxListWhere — response SLA tags", () => {
  test("slaBreached = deadline already passed", () => {
    const before = Date.now()
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["slaBreached"] },
      null,
      access,
    )

    expect(where.AND).toEqual([{ responseDueAt: { lte: expect.any(Date) } }])
    const bound = (where.AND as { responseDueAt: { lte: Date } }[])[0]
      .responseDueAt.lte
    expect(bound.getTime()).toBeGreaterThanOrEqual(before)
  })

  test("slaBreaching = past the breaching instant but not yet due", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["slaBreaching"] },
      null,
      access,
    )

    expect(where.AND).toEqual([
      { responseSlaBreachingAt: { lte: expect.any(Date) } },
      { responseDueAt: { gt: expect.any(Date) } },
    ])
  })

  test("both bounds use the same instant so the two states never overlap", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["slaBreaching"] },
      null,
      access,
    )
    const [breaching, due] = where.AND as [
      { responseSlaBreachingAt: { lte: Date } },
      { responseDueAt: { gt: Date } },
    ]

    expect(breaching.responseSlaBreachingAt.lte.getTime()).toBe(
      due.responseDueAt.gt.getTime(),
    )
  })

  test("composes with the unread predicate instead of replacing it", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["unread", "slaBreached"] },
      null,
      access,
    )

    expect(where.AND).toEqual([
      conversationUnreadWhere,
      { responseDueAt: { lte: expect.any(Date) } },
    ])
  })

  test("no SLA tag adds no SLA clause", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["followUp"] },
      null,
      access,
    )

    expect(where.AND).toBeUndefined()
  })
})

describe("buildInboxListWhere — unread and unreplied tags", () => {
  test("unread filters on the shared unread predicate", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["unread"] },
      null,
      access,
    )

    expect(where.AND).toEqual([conversationUnreadWhere])
  })

  test("noAdminReply filters on the shared unreplied predicate", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["noAdminReply"] },
      null,
      access,
    )

    expect(where.AND).toEqual([conversationUnrepliedWhere])
    expect(where.contactRepliedAt).toBeUndefined()
  })

  test("unread composes with noAdminReply without overwriting it", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { tags: ["unread", "noAdminReply"] },
      null,
      access,
    )

    expect(where.AND).toEqual([
      conversationUnreadWhere,
      conversationUnrepliedWhere,
    ])
  })

  test("no tag adds no AND clause", () => {
    expect(
      buildInboxListWhere("ws-1", { tags: [] }, null, access).AND,
    ).toBeUndefined()
  })
})

describe("buildInboxListWhere — bot and assignee filters", () => {
  test("botCategory maps to botEnabled, and `all` does not restrict", () => {
    expect(
      buildInboxListWhere("ws-1", { botCategory: "bot" }, null, access)
        .botEnabled,
    ).toBe(true)
    expect(
      buildInboxListWhere("ws-1", { botCategory: "human" }, null, access)
        .botEnabled,
    ).toBe(false)
    expect(
      buildInboxListWhere("ws-1", { botCategory: "all" }, null, access),
    ).not.toHaveProperty("botEnabled")
  })

  test("an explicit botEnabled overrides the category", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { botCategory: "bot", botEnabled: false },
      null,
      access,
    )

    expect(where.botEnabled).toBe(false)
  })

  test("assignedId resolves a user, a team and the unassigned sentinel", () => {
    const assigned = (assignedId: string) =>
      buildInboxListWhere("ws-1", { assignedId }, null, access)

    expect(assigned("u_7").assignedUserId).toBe("7")
    expect(assigned("t_9").assignedInboxTeamId).toBe("9")
    expect(assigned("unassigned")).toMatchObject({
      assignedUserId: { isNull: true },
      assignedInboxTeamId: { isNull: true },
    })
  })
})

describe("buildInboxListWhere — channel filter", () => {
  test("does not restrict by contactInboxes when channel is the omnichannel sentinel", () => {
    const where = buildInboxListWhere(
      "1",
      { channel: "omnichannel" },
      null,
      access,
    )

    expect(where.contactInboxes).toBeUndefined()
  })

  test("restricts by contactInboxes when a real channel is selected", () => {
    const where = buildInboxListWhere(
      "1",
      { channel: "messenger" },
      null,
      access,
    )

    expect(where.contactInboxes).toEqual({ channel: "messenger" })
  })

  test("restricts by contactInboxes to the chosen inboxes under every channel", () => {
    const where = buildInboxListWhere(
      "1",
      { channel: "omnichannel", inboxIds: ["7", "8"] },
      null,
      access,
    )

    expect(where.contactInboxes).toEqual({ inboxId: { in: ["7", "8"] } })
  })

  test("tests the channel and the inboxes on one contact inbox", () => {
    const where = buildInboxListWhere(
      "1",
      { channel: "messenger", inboxIds: ["7"] },
      null,
      access,
    )

    expect(where.contactInboxes).toEqual({
      channel: "messenger",
      inboxId: { in: ["7"] },
    })
  })
})

describe("buildInboxListWhere — contact scope", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("composes keyword and contact filter OR branches without overwriting either", () => {
    vi.mocked(applyContactFilter).mockReturnValueOnce({
      OR: [{ email: { ilike: "%ada%" } }],
    })

    const where = buildInboxListWhere(
      "1",
      {
        keyword: "ada",
        contactFilter: { operator: "or", conditions: [] },
      },
      null,
      access,
    )

    expect(where.contact).toEqual({
      AND: [
        { blockedAt: { isNull: true } },
        {
          OR: [
            { firstName: { ilike: "%ada%" } },
            { lastName: { ilike: "%ada%" } },
            { email: { ilike: "%ada%" } },
          ],
        },
        { OR: [{ email: { ilike: "%ada%" } }] },
      ],
    })
  })

  // The inbox hides blocked contacts by default. A contact filter that names
  // `blocked` is the user overriding that default, so the hidden predicate must
  // step aside instead of AND-ing into `IS NULL AND IS NOT NULL` (zero rows).
  test("drops the hidden blocked-contact default when the contact filter targets blocked", () => {
    vi.mocked(applyContactFilter).mockReturnValueOnce({
      AND: [{ blockedAt: { isNotNull: true } }],
    })

    const where = buildInboxListWhere(
      "1",
      {
        contactFilter: {
          operator: "and",
          conditions: [{ field: "blocked", operator: "eq", value: "true" }],
        },
      },
      null,
      access,
    )

    expect(where.contact).toEqual({
      AND: [{ blockedAt: { isNotNull: true } }],
    })
  })

  test("keeps hiding blocked contacts when the contact filter does not mention blocked", () => {
    vi.mocked(applyContactFilter).mockReturnValueOnce({
      AND: [{ fullName: { ilike: "%ada%" } }],
    })

    const where = buildInboxListWhere(
      "1",
      {
        contactFilter: {
          operator: "and",
          conditions: [
            { field: "fullName", operator: "contains", value: "ada" },
          ],
        },
      },
      null,
      access,
    )

    expect(where.contact).toEqual({
      AND: [{ blockedAt: { isNull: true } }, { fullName: { ilike: "%ada%" } }],
    })
  })

  test("lifts the hidden default for an `or` filter too, so the inbox matches the contacts page", () => {
    vi.mocked(applyContactFilter).mockReturnValueOnce({
      OR: [
        { blockedAt: { isNotNull: true } },
        { fullName: { ilike: "%ada%" } },
      ],
    })

    const where = buildInboxListWhere(
      "1",
      {
        contactFilter: {
          operator: "or",
          conditions: [
            { field: "blocked", operator: "eq", value: "true" },
            { field: "fullName", operator: "contains", value: "ada" },
          ],
        },
      },
      null,
      access,
    )

    expect(where.contact).toEqual({
      OR: [
        { blockedAt: { isNotNull: true } },
        { fullName: { ilike: "%ada%" } },
      ],
    })
  })

  test("lifts the hidden default for a single-condition `or` filter on blocked", () => {
    vi.mocked(applyContactFilter).mockReturnValueOnce({
      OR: [{ blockedAt: { isNotNull: true } }],
    })

    const where = buildInboxListWhere(
      "1",
      {
        contactFilter: {
          operator: "or",
          conditions: [{ field: "blocked", operator: "eq", value: "true" }],
        },
      },
      null,
      access,
    )

    expect(where.contact).toEqual({
      OR: [{ blockedAt: { isNotNull: true } }],
    })
  })

  test("forwards a restricted email/phone scope to the smart keyword search", () => {
    buildInboxListWhere("1", { keyword: "ada@x.com" }, null, {
      includeEmailAndPhone: false,
    })

    expect(vi.mocked(buildSmartKeywordWhere)).toHaveBeenCalledWith(
      "ada@x.com",
      { workspaceId: "1", includeEmailAndPhone: false },
    )
  })

  test("prunes email/phone contact-filter conditions when emailAndPhone is denied", () => {
    const contactFilter = {
      operator: "and" as const,
      conditions: [
        { field: "email", operator: "eq", value: "ada@example.com" },
        { field: "hasContactInfo", operator: "in", value: ["phone"] },
        { field: "fullName", operator: "contains", value: "Ada" },
      ],
    }

    buildInboxListWhere("1", { contactFilter }, null, {
      includeEmailAndPhone: false,
    })

    expect(vi.mocked(applyContactFilter)).toHaveBeenCalledWith(
      {
        operator: "and",
        conditions: [{ field: "fullName", operator: "contains", value: "Ada" }],
      },
      "1",
    )
  })

  test("forwards includeEmailAndPhone: true to the smart keyword search", () => {
    buildInboxListWhere("1", { keyword: "ada" }, null, access)

    expect(vi.mocked(buildSmartKeywordWhere)).toHaveBeenCalledWith("ada", {
      workspaceId: "1",
      includeEmailAndPhone: true,
    })
  })
})

describe("buildInboxListWhere — member scope", () => {
  test("appends the scope last, after every filter, so no filter can widen it", () => {
    const scopeWhere = { assignedUserId: "u-1" }
    const where = buildInboxListWhere("ws-1", { tags: ["unread"] }, null, {
      includeEmailAndPhone: true,
      scopeWhere,
    })

    expect(where.AND).toEqual([conversationUnreadWhere, scopeWhere])
  })

  test("adds nothing without a scope", () => {
    expect(buildInboxListWhere("ws-1", {}, null, access).AND).toBeUndefined()
  })
})

// ── Inbox filters (kind, reply state, tags, assignees, orders, posts) ───────

const dialect = new PgDialect()

/** The SQL text of the raw (`RAW`) clauses a where produced, rendered with real drizzle. */
const renderRaw = (where: Record<string, unknown>): string[] => {
  const clauses = Array.isArray(where.AND) ? where.AND : []
  return clauses.flatMap((clause: { RAW?: (table: unknown) => unknown }) =>
    clause.RAW
      ? [
          dialect.sqlToQuery(
            clause.RAW(conversationModel) as Parameters<
              typeof dialect.sqlToQuery
            >[0],
          ).sql,
        ]
      : [],
  )
}

const andOf = (filters: Parameters<typeof buildInboxListWhere>[1]) =>
  buildInboxListWhere("ws-1", filters, null, access).AND as unknown[]

describe("buildInboxListWhere — resolution", () => {
  test.each([
    ["omitted", undefined, { isNull: true }],
    ["open", "open" as const, { isNull: true }],
    ["closed", "closed" as const, { isNotNull: true }],
    ["all", "all" as const, undefined],
  ])("resolution %s", (_label, resolution, archivedAt) => {
    expect(
      buildInboxListWhere("ws-1", { resolution }, null, access).archivedAt,
    ).toEqual(archivedAt)
  })

  test("the legacy archived tag means closed unless a resolution says otherwise", () => {
    expect(
      buildInboxListWhere("ws-1", { tags: ["archived"] }, null, access)
        .archivedAt,
    ).toEqual({ isNotNull: true })
    expect(
      buildInboxListWhere(
        "ws-1",
        { tags: ["archived"], resolution: "closed" },
        null,
        access,
      ).archivedAt,
    ).toEqual({ isNotNull: true })
  })
})

describe("buildInboxListWhere — kind", () => {
  test("comment excludes direct and review threads", () => {
    const [direct] = renderRaw(
      buildInboxListWhere("ws-1", { kind: "direct" }, null, access),
    )
    const [comment] = renderRaw(
      buildInboxListWhere("ws-1", { kind: "comment" }, null, access),
    )

    expect(direct).toBe(
      '("Conversation"."sourceId" IS NULL OR "Conversation"."sourceId" LIKE \'email:%\')',
    )
    expect(comment).toContain(`"sourceId" NOT LIKE 'email:%'`)
    expect(comment).toContain(`"sourceId" NOT LIKE 'review:%'`)
  })

  const posts = [{ externalPostId: "ext-1", inboxId: "i1" }]

  test.each([
    ["postSourceMode", { postSourceMode: "commentThread" as const }],
    ["posts", { posts }],
    ["excludePosts", { excludePosts: posts }],
  ])("%s alone limits the list to comment threads", (_label, filters) => {
    const [kind] = renderRaw(buildInboxListWhere("ws-1", filters, null, access))

    expect(kind).toContain(`NOT LIKE 'review:%'`)
  })

  test("an explicit kind wins over the one a post filter implies", () => {
    const [kind] = renderRaw(
      buildInboxListWhere("ws-1", { kind: "direct", posts }, null, access),
    )

    expect(kind.startsWith("(")).toBe(true)
  })

  test("no kind adds no clause", () => {
    expect(buildInboxListWhere("ws-1", {}, null, access).AND).toBeUndefined()
  })
})

describe("buildInboxListWhere — reply state", () => {
  test("unreplied is the shared predicate, also for the legacy noAdminReply tag", () => {
    expect(andOf({ replyState: "unreplied" })).toEqual([
      conversationUnrepliedWhere,
    ])
    expect(andOf({ tags: ["noAdminReply"] })).toEqual([
      conversationUnrepliedWhere,
    ])
  })

  test("both spellings together apply the predicate once", () => {
    expect(andOf({ replyState: "unreplied", tags: ["noAdminReply"] })).toEqual([
      conversationUnrepliedWhere,
    ])
  })

  test("readNoReply adds 'a member read it at or after the contact's last message'", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { replyState: "readNoReply" },
      null,
      access,
    )

    expect(where.AND).toHaveLength(2)
    expect((where.AND as unknown[])[0]).toBe(conversationUnrepliedWhere)
    expect(renderRaw(where)).toEqual([
      '"Conversation"."agentLastReadAt" >= "Conversation"."contactRepliedAt"',
    ])
  })
})

describe("buildInboxListWhere — contact tags", () => {
  const rendered = (filters: Parameters<typeof buildInboxListWhere>[1]) =>
    renderRaw(buildInboxListWhere("ws-1", filters, null, access))

  test("any tag is an EXISTS over the contact's tag rows", () => {
    const [sql] = rendered({ tagIds: ["1", "2"], tagMatch: "any" })

    expect(sql.startsWith('EXISTS (SELECT 1 FROM "ContactToTag"')).toBe(true)
    expect(sql).toContain('"ContactToTag"."tagId" in ($1, $2)')
  })

  test("all tags counts the distinct matching tags against the requested count", () => {
    const [sql] = rendered({ tagIds: ["1", "2", "2"] })

    expect(sql).toContain('count(DISTINCT "ContactToTag"."tagId")')
    expect(sql.endsWith(") = $3")).toBe(true)
  })

  test("a single tag needs no count, whichever match mode", () => {
    expect(rendered({ tagIds: ["1"] })[0]?.startsWith("EXISTS")).toBe(true)
  })

  test("exclude and untagged are NOT EXISTS", () => {
    expect(
      rendered({ excludeTagIds: ["3"] })[0]?.startsWith("NOT EXISTS"),
    ).toBe(true)
    const [untagged] = rendered({ untagged: true })
    expect(untagged.startsWith("NOT EXISTS")).toBe(true)
    expect(untagged).not.toContain("tagId")
  })

  test("untagged false and empty arrays add nothing", () => {
    expect(
      rendered({ untagged: false, tagIds: [], excludeTagIds: [] }),
    ).toEqual([])
  })
})

describe("buildInboxListWhere — assignees", () => {
  test("users, teams and unassigned are alternatives of one OR", () => {
    expect(
      andOf({
        assignees: {
          userIds: ["1", "1", "2"],
          inboxTeamIds: ["9"],
          hasUnassigned: true,
        },
      }),
    ).toEqual([
      {
        OR: [
          { assignedUserId: { in: ["1", "2"] } },
          { assignedInboxTeamId: { in: ["9"] } },
          {
            assignedUserId: { isNull: true },
            assignedInboxTeamId: { isNull: true },
          },
        ],
      },
    ])
  })

  test("an empty selection adds nothing", () => {
    expect(
      buildInboxListWhere(
        "ws-1",
        {
          assignees: { userIds: [], inboxTeamIds: [], hasUnassigned: false },
        },
        null,
        access,
      ).AND,
    ).toBeUndefined()
  })
})

describe("buildInboxListWhere — linked orders", () => {
  const rendered = (filters: Parameters<typeof buildInboxListWhere>[1]) =>
    renderRaw(buildInboxListWhere("ws-1", filters, null, access))

  test("has and no order, both bounded to the workspace", () => {
    const [has] = rendered({ hasOrder: true })
    const [none] = rendered({ hasOrder: false })

    expect(has).toBe(
      'EXISTS (SELECT 1 FROM "Order" WHERE "Order"."workspaceId" = "Conversation"."workspaceId" AND "Order"."conversationId" = "Conversation"."id")',
    )
    expect(none).toBe(has.replace("EXISTS", "NOT EXISTS"))
  })

  test("status include is an EXISTS filtered on status", () => {
    const [sql] = rendered({ orderStatuses: ["pending", "shipped"] })

    expect(sql.startsWith("EXISTS")).toBe(true)
    expect(sql).toContain('"Order"."status" in ($1, $2)')
  })

  test("include wins over hasOrder=true, which it implies", () => {
    expect(
      rendered({ hasOrder: true, orderStatuses: ["pending"] }),
    ).toHaveLength(1)
  })

  test("exclude alone is NOT EXISTS, so conversations with no order still match", () => {
    const [sql] = rendered({ excludeOrderStatuses: ["cancelled"] })

    expect(sql.startsWith("NOT EXISTS")).toBe(true)
    expect(sql).toContain('"Order"."status" in ($1)')
  })
})

describe("buildInboxListWhere — posts", () => {
  const posts = [
    { externalPostId: "ext-1", inboxId: "i1" },
    { externalPostId: "ext-1", inboxId: "i2" },
  ]
  const rendered = (filters: Parameters<typeof buildInboxListWhere>[1]) =>
    renderRaw(buildInboxListWhere("ws-1", filters, null, access))

  test("include matches the post's external id AND the contact in the post's inbox, per post", () => {
    const [, sql] = rendered({ posts })

    expect(sql).toContain('"Conversation"."sourceId" in ($1)')
    expect(sql.split("EXISTS")).toHaveLength(3)
    expect(sql).toContain('"ContactInbox"."inboxId" = $')
  })

  test("exclude is a plain NOT of the post match; the implied kind keeps it to comment threads", () => {
    const [kind, exclude] = rendered({ excludePosts: posts })

    expect(kind).toContain(`NOT LIKE 'review:%'`)
    expect(exclude.startsWith("NOT (")).toBe(true)
    expect(exclude).toContain('"Conversation"."sourceId" = $1')
    expect(exclude.split("EXISTS")).toHaveLength(3)
  })

  test("include and exclude together render both clauses after one kind clause", () => {
    expect(
      rendered({ posts: [posts[0]], excludePosts: [posts[1]] }),
    ).toHaveLength(3)
  })
})

describe("waitingLongest order and cursor", () => {
  const at = new Date("2026-11-08T04:19:40.433Z")

  test("pages forward on contactRepliedAt then id, both ascending", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { replyState: "unreplied", order: "waitingLongest" },
      { order: "waitingLongest", sortAt: at, id: "5" },
      access,
    )

    expect(where.OR).toEqual([
      { contactRepliedAt: { gt: at } },
      { contactRepliedAt: { eq: at }, id: { gt: "5" } },
    ])
  })

  test("sorts oldest unanswered message first, id ascending", () => {
    const asc = vi.fn((c: unknown) => ({ asc: c }))
    const order = (
      inboxListOrderStrategies.waitingLongest.orderBy as unknown as (
        table: unknown,
        helpers: { asc: unknown },
      ) => unknown[]
    )({ contactRepliedAt: "c", id: "id" }, { asc })

    expect(order).toEqual([{ asc: "c" }, { asc: "id" }])
  })

  test("a cursor is built from the sort column of its order", () => {
    const row = { id: "7", lastActivityAt: at, contactRepliedAt: null }

    expect(inboxListOrderStrategies.recentActivity.cursorOf(row)).toEqual({
      order: "recentActivity",
      sortAt: at,
      id: "7",
    })
    expect(
      inboxListOrderStrategies.waitingLongest.cursorOf({
        ...row,
        contactRepliedAt: at,
      }),
    ).toEqual({ order: "waitingLongest", sortAt: at, id: "7" })
  })

  test("a waitingLongest cursor without a time matches nothing instead of widening the page", () => {
    const where = buildInboxListWhere(
      "ws-1",
      {},
      { order: "waitingLongest", sortAt: null, id: "5" },
      access,
    )

    expect(where.OR).toHaveLength(1)
  })
})

describe("buildInboxMembershipWhere", () => {
  test("is the list's own where narrowed to the asked ids, with no cursor", () => {
    const where = buildInboxMembershipWhere(
      "ws-1",
      { tags: ["followUp"] },
      access,
      ["5", "6", "5"],
    )

    expect(where).toMatchObject({
      workspaceId: "ws-1",
      archivedAt: { isNull: true },
      followed: true,
    })
    expect(where.OR).toBeUndefined()
    expect(where.AND).toEqual([{ id: { in: ["5", "6"] } }])
  })

  test("keeps the member scope as an AND next to the ids", () => {
    const scopeWhere = { assignedUserId: "u1" }
    const where = buildInboxMembershipWhere(
      "ws-1",
      {},
      { ...access, scopeWhere },
      ["5"],
    )

    expect(where.AND).toHaveLength(2)
    expect(where.AND).toContainEqual({ id: { in: ["5"] } })
    expect(where.AND).toContainEqual(scopeWhere)
  })

  test("asks about at most 50 ids", () => {
    const ids = Array.from({ length: 70 }, (_, index) => String(index))
    const where = buildInboxMembershipWhere("ws-1", {}, access, ids)

    expect(where.AND).toEqual([{ id: { in: ids.slice(0, 50) } }])
  })

  test("no ids matches nothing", () => {
    expect(buildInboxMembershipWhere("ws-1", {}, access, [])).toHaveProperty(
      "RAW",
    )
  })
})

// ── Markers, AI state and dates ─────────────────────────────────────────────

/** The SQL and parameters of the raw clauses of a where, rendered with real drizzle. */
const renderRawQueries = (where: Record<string, unknown>) =>
  (Array.isArray(where.AND) ? where.AND : []).flatMap(
    (clause: { RAW?: (table: unknown) => unknown }) =>
      clause.RAW
        ? [
            dialect.sqlToQuery(
              clause.RAW(conversationModel) as Parameters<
                typeof dialect.sqlToQuery
              >[0],
            ),
          ]
        : [],
  )

describe("buildInboxListWhere — hasPhone / hasEmail", () => {
  type ContactClause = {
    RAW?: (table: unknown) => unknown
  } & Record<string, unknown>

  /** The contact relation as a flat list of AND parts. */
  const contactParts = (where: Record<string, unknown>): ContactClause[] => {
    const contact = where.contact as ContactClause & { AND?: ContactClause[] }
    return contact.AND ?? [contact]
  }

  /** The presence clauses of the contact relation, rendered with real drizzle. */
  const presenceSql = (
    filters: Parameters<typeof buildInboxListWhere>[1],
    callerAccess: { includeEmailAndPhone: boolean } = access,
  ): string[] =>
    contactParts(buildInboxListWhere("ws-1", filters, null, callerAccess))
      .filter((part) => part.RAW)
      .map(
        (part) =>
          dialect.sqlToQuery(
            part.RAW?.(contactModel) as Parameters<
              typeof dialect.sqlToQuery
            >[0],
          ).sql,
      )

  test.each([
    ["hasPhone", true, '"phoneNumber" IS NOT NULL AND', false],
    ["hasPhone", false, 'NOT ("Contact"."phoneNumber" IS NOT NULL', true],
    ["hasEmail", true, '"email" IS NOT NULL AND', false],
    ["hasEmail", false, 'NOT ("Contact"."email" IS NOT NULL', true],
  ] as const)("%s %s tests the contact's own column", (field, value, fragment, negated) => {
    const [rendered] = presenceSql({ [field]: value })

    expect(rendered).toContain(fragment)
    expect(rendered.startsWith("NOT")).toBe(negated)
    expect(rendered).toContain("<> ''")
  })

  test("never touches the conversation columns, a kind or the row's age", () => {
    const where = buildInboxListWhere(
      "ws-1",
      { hasPhone: false, hasEmail: true },
      null,
      access,
    )

    expect(where.AND).toBeUndefined()
    expect(where.createdAt).toBeUndefined()
  })

  test("uses the contact filter's presence rule, not isEmpty", () => {
    const [rendered] = presenceSql({ hasPhone: false })

    expect(rendered).not.toContain('"email"')
  })

  test("keeps the default blocked condition and both shortcuts as sibling AND parts", () => {
    const parts = contactParts(
      buildInboxListWhere(
        "ws-1",
        { hasPhone: true, hasEmail: false },
        null,
        access,
      ),
    )

    expect(parts).toHaveLength(3)
    expect(parts[0]).toEqual({ blockedAt: { isNull: true } })
    expect(parts.slice(1).every((part) => typeof part.RAW === "function")).toBe(
      true,
    )
  })

  test("is AND-ed with a keyword, never merged into its OR group", () => {
    const parts = contactParts(
      buildInboxListWhere(
        "ws-1",
        { keyword: "ada", hasPhone: true },
        null,
        access,
      ),
    )

    expect(parts).toHaveLength(3)
    expect(parts[1]).toHaveProperty("OR")
    expect(parts[2]).toHaveProperty("RAW")
  })

  test("stays a sibling AND part next to an OR advanced contact filter group, never inside it", () => {
    const group = { OR: [{ firstName: "Ada" }, { firstName: "Bob" }] }
    vi.mocked(applyContactFilter).mockReturnValueOnce(group)

    const parts = contactParts(
      buildInboxListWhere(
        "ws-1",
        {
          hasEmail: true,
          contactFilter: {
            operator: "or",
            conditions: [{ field: "fullName", operator: "eq", value: "x" }],
          },
        },
        null,
        access,
      ),
    )

    expect(parts).toHaveLength(3)
    expect(parts[1]).toHaveProperty("RAW")
    expect(parts[2]).toBe(group)
  })

  test("is skipped, true or false, for a caller who may not see email and phone", () => {
    const restricted = { includeEmailAndPhone: false }
    const plain = buildInboxListWhere("ws-1", {}, null, restricted)

    for (const filters of [
      { hasPhone: true },
      { hasPhone: false },
      { hasEmail: true },
      { hasEmail: false },
      { hasPhone: false, hasEmail: true },
    ]) {
      expect(buildInboxListWhere("ws-1", filters, null, restricted)).toEqual(
        plain,
      )
      expect(
        buildInboxMembershipWhere("ws-1", filters, restricted, ["5"]),
      ).toEqual(buildInboxMembershipWhere("ws-1", {}, restricted, ["5"]))
    }
  })

  test("the membership check carries the same contact predicate as the list", () => {
    const filters = { hasPhone: true, hasEmail: false }
    const membership = buildInboxMembershipWhere("ws-1", filters, access, ["5"])
    const membershipSql = contactParts(membership)
      .filter((part) => part.RAW)
      .map(
        (part) =>
          dialect.sqlToQuery(
            part.RAW?.(contactModel) as Parameters<
              typeof dialect.sqlToQuery
            >[0],
          ).sql,
      )

    expect(membershipSql).toHaveLength(2)
    expect(membershipSql).toEqual(presenceSql(filters))
  })

  test("sending neither leaves the default where untouched", () => {
    expect(
      buildInboxListWhere(
        "ws-1",
        { hasPhone: undefined, hasEmail: undefined },
        null,
        access,
      ),
    ).toEqual({
      workspaceId: "ws-1",
      archivedAt: { isNull: true },
      contact: { blockedAt: { isNull: true } },
    })
  })
})

describe("buildInboxListWhere — comment markers", () => {
  test("privateReplyStatus sent is the marker being set", () => {
    expect(
      andOf({ kind: "comment", privateReplyStatus: "sent" }),
    ).toContainEqual({
      privateReplyAt: { isNotNull: true },
    })
  })

  test("privateReplyStatus notSent is the marker being unset, with no creation cutoff", () => {
    expect(
      andOf({ kind: "comment", privateReplyStatus: "notSent" }),
    ).toContainEqual({
      privateReplyAt: { isNull: true },
    })
  })

  test("postLiveState compares the stored state, so an unknown (null) row matches neither value", () => {
    expect(andOf({ kind: "comment", postLiveState: "live" })).toContainEqual({
      sourcePostLiveState: "live",
    })
    expect(andOf({ kind: "comment", postLiveState: "notLive" })).toContainEqual(
      {
        sourcePostLiveState: "notLive",
      },
    )
  })

  test("orderMarked is set / unset on orderMarkedAt", () => {
    expect(andOf({ kind: "comment", orderMarked: true })).toContainEqual({
      orderMarkedAt: { isNotNull: true },
    })
    expect(andOf({ kind: "comment", orderMarked: false })).toContainEqual({
      orderMarkedAt: { isNull: true },
    })
  })

  test.each([
    ["privateReplyStatus", { privateReplyStatus: "sent" as const }],
    ["postLiveState", { postLiveState: "live" as const }],
    ["orderMarked", { orderMarked: false }],
  ])("%s alone limits the list to comment threads", (_label, filters) => {
    const [kind] = renderRaw(buildInboxListWhere("ws-1", filters, null, access))

    expect(kind).toContain(`NOT LIKE 'review:%'`)
  })
})

describe("buildInboxListWhere — aiState", () => {
  const handover = [...BOT_HANDOVER_PAUSE_REASONS]
  const aiClause = (aiState: InboxAiState) => {
    const queries = renderRawQueries(
      buildInboxListWhere("ws-1", { aiState }, null, access),
    )
    return queries[1]
  }

  test("handling is the bot on or a pause that has lapsed", () => {
    expect(aiClause("handling").sql).toBe(
      'NOT ("Conversation"."botEnabled" = false AND ("Conversation"."botResumeAt" IS NULL OR "Conversation"."botResumeAt" > NOW()))',
    )
  })

  test("paused is the effective pause alone: any reason, no parameters", () => {
    const { sql, params } = aiClause("paused")

    expect(sql).toBe(
      '("Conversation"."botEnabled" = false AND ("Conversation"."botResumeAt" IS NULL OR "Conversation"."botResumeAt" > NOW()))',
    )
    expect(params).toEqual([])
  })

  test("turnedOff is an effective pause with no reason or a reason that is not a hand-over", () => {
    const { sql, params } = aiClause("turnedOff")

    expect(sql).toContain(
      '("Conversation"."botEnabled" = false AND ("Conversation"."botResumeAt" IS NULL OR "Conversation"."botResumeAt" > NOW()))',
    )
    expect(sql).toContain('"Conversation"."botPauseReason" IS NULL OR')
    expect(sql).toContain('"botPauseReason" NOT IN')
    expect(params).toEqual(handover)
  })

  test("handedOver is an effective pause for an automatic hand-over reason only", () => {
    const { sql, params } = aiClause("handedOver")

    expect(sql).toContain('"Conversation"."botResumeAt" > NOW()')
    expect(sql).toContain('"Conversation"."botPauseReason" IN')
    expect(params).toEqual(handover)
    expect(handover).toEqual(["flow", "trigger", "aiHandoff", "threadControl"])
  })

  test("limits the list to direct conversations", () => {
    const [kind] = renderRaw(
      buildInboxListWhere("ws-1", { aiState: "handling" }, null, access),
    )

    expect(kind.startsWith("(")).toBe(true)
  })
})

describe("buildInboxListWhere — providerAiState", () => {
  const providerClause = (
    providerAiState: InboxProviderAiState,
    channel?: ChannelType,
  ) => {
    const queries = renderRawQueries(
      buildInboxListWhere(
        "ws-1",
        { providerAiState, ...(channel ? { channel } : {}) },
        null,
        access,
      ),
    )
    return queries[1]
  }

  test("limits the list to direct conversations", () => {
    const [kind] = renderRaw(
      buildInboxListWhere(
        "ws-1",
        { providerAiState: "handling" },
        null,
        access,
      ),
    )

    expect(kind.startsWith("(")).toBe(true)
  })

  test("is one EXISTS over the contact's routing inboxes of the workspace, on the canonical direct chat only", () => {
    const { sql, params } = providerClause("handling")

    expect(sql).toContain('CASE WHEN "Conversation"."sourceId" IS NULL THEN 0')
    expect(sql).toContain('END = 0 AND EXISTS (SELECT 1 FROM "ContactInbox"')
    expect(sql).toContain('INNER JOIN "Inbox"')
    expect(sql).toContain(
      '"ContactInbox"."contactId" = "Conversation"."contactId"',
    )
    expect(sql).toContain('"Inbox"."workspaceId" =')
    expect(params).toEqual(
      expect.arrayContaining(["ws-1", "whatsapp", "messenger"]),
    )
  })

  test("a requested channel is tested inside the same EXISTS as the AI predicate", () => {
    const { sql, params } = providerClause("handedOver", "messenger")

    const exists = sql.slice(sql.indexOf("EXISTS ("))
    expect(exists).toContain('"ContactInbox"."channel" = $')
    expect(exists).toContain('"ContactInbox"."threadAiExitReason"')
    expect(params).toContain("messenger")
  })

  test("omnichannel restricts no channel", () => {
    const { sql } = providerClause("handling", "omnichannel")

    expect(sql).not.toContain('"ContactInbox"."channel" = $')
  })

  test("handling is an active standby held by an AI role Meta or we named, never an inferred label", () => {
    const { sql } = providerClause("handling")

    expect(sql).toContain('"ContactInbox"."threadControlState" = \'standby\'')
    expect(sql).toContain('"ContactInbox"."threadOwnerRole" = $')
    expect(sql).toContain(
      "\"ContactInbox\".\"threadOwnerRoleSource\" IN ('metaEvent', 'ourAction')",
    )
    // Evidence must be fresh against the current episode, not merely present.
    expect(sql).toContain(
      '"ContactInbox"."threadOwnerRoleObservedAt" IS NOT NULL',
    )
    expect(sql).toContain(
      '"ContactInbox"."threadOwnerRoleObservedAt" >= COALESCE(GREATEST("ContactInbox"."lastIncomingMessageAt", "ContactInbox"."threadControlUpdatedAt")',
    )
    expect(sql).toContain('"ContactInbox"."threadOwnerExpiresAt" IS NOT NULL')
  })

  test.each([
    "turnedOff",
    "handedOver",
  ] as const)("%s is an active owned thread with that exit reason", (state) => {
    const { sql } = providerClause(state)

    expect(sql).toContain('"ContactInbox"."threadControlState" = \'owned\'')
    expect(sql).toContain(`"ContactInbox"."threadAiExitReason" = '${state}'`)
    expect(sql).toContain('"ContactInbox"."threadOwnerExpiresAt" IS NOT NULL')
  })

  test("membership is the same predicate as the list", () => {
    const filters = { providerAiState: "handling" as const }
    const list = renderRawQueries(
      buildInboxListWhere("ws-1", filters, null, access),
    )
    const membership = renderRawQueries(
      buildInboxMembershipWhere("ws-1", filters, access, ["1"]),
    )

    expect(membership.map((query) => query.sql)).toEqual(
      list.map((query) => query.sql),
    )
  })
})

describe("buildInboxListWhere — date range", () => {
  const from = new Date("2026-03-01T00:00:00.000Z")
  const to = new Date("2026-03-08T00:00:00.000Z")
  const one = (filters: Parameters<typeof buildInboxListWhere>[1]) => {
    const [query] = renderRawQueries(
      buildInboxListWhere("ws-1", filters, null, access),
    )
    return query
  }

  test("created is firstCustomerMessageAt in [from, to); a null never matches a range", () => {
    const query = one({ dateRange: { field: "created", from, to } })

    expect(query.sql).toBe(
      '"Conversation"."firstCustomerMessageAt" >= $1::timestamptz AND "Conversation"."firstCustomerMessageAt" < $2::timestamptz',
    )
    expect(query.params).toEqual([from.toISOString(), to.toISOString()])
  })

  test("created with an hour window reads the hour in the timezone and ends before hourTo", () => {
    const query = one({
      dateRange: {
        field: "created",
        from,
        to,
        hours: { from: 9, to: 17, timezone: "Asia/Ho_Chi_Minh" },
      },
    })

    expect(query.sql).toContain(
      'EXTRACT(HOUR FROM "Conversation"."firstCustomerMessageAt" AT TIME ZONE COALESCE((SELECT name FROM pg_timezone_names',
    )
    // one zoned hour tested against a half-open range, one zone lookup
    expect(query.sql).toContain("::int <@ int4range($")
    expect(query.sql.match(/pg_timezone_names/g)).toHaveLength(1)
    expect(query.params).toContain("Asia/Ho_Chi_Minh")
    // [9, 17): 17 is the exclusive end
    expect(query.params.slice(-2)).toEqual([9, 17])
  })

  test("updated is the union of three scans: activity, state change and the contact's tag change", () => {
    const { sql } = one({ dateRange: { field: "updated", from, to } })

    expect(sql.match(/\bUNION\b/g)).toHaveLength(2)
    expect(sql).toContain('"Conversation"."lastActivityAt" >= $2::timestamptz')
    expect(sql).toContain('"Conversation"."inboxStateChangedAt" >=')
    expect(sql).toContain('"Contact"."tagsChangedAt" >=')
    expect(sql).toContain(
      'INNER JOIN "Conversation" ON "Conversation"."contactId" = "Contact"."id"',
    )
    expect(sql.startsWith('"Conversation"."id" IN (SELECT')).toBe(true)
  })

  test("updated binds the workspace in every scan, so the candidates are uncorrelated", () => {
    const { params } = one({ dateRange: { field: "updated", from, to } })

    expect(params.filter((value) => value === "ws-1")).toHaveLength(4)
  })

  test("updated applies the hour window to each of its three dates", () => {
    const { sql } = one({
      dateRange: {
        field: "updated",
        from,
        to,
        hours: { from: 0, to: 6, timezone: "UTC" },
      },
    })

    for (const column of [
      '"Conversation"."lastActivityAt"',
      '"Conversation"."inboxStateChangedAt"',
      '"Contact"."tagsChangedAt"',
    ]) {
      expect(sql).toContain(`EXTRACT(HOUR FROM ${column} AT TIME ZONE`)
    }
    // the timezone is resolved once, in a CTE the three scans read
    expect(sql.match(/pg_timezone_names/g)).toHaveLength(1)
    expect(sql.match(/\(SELECT name FROM inbox_zone\)/g)).toHaveLength(3)
  })

  test("no range adds no clause", () => {
    expect(buildInboxListWhere("ws-1", {}, null, access).AND).toBeUndefined()
  })
})

describe("buildInboxListWhere — sources", () => {
  const reference = (referenceId: string) => ({
    parentReferenceId: "0",
    referenceId,
  })
  const clauses = (filters: Parameters<typeof buildInboxListWhere>[1]) =>
    renderRawQueries(buildInboxListWhere("ws-1", filters, null, access))

  test("limit the list to the contact's direct chat, never a comment or email thread", () => {
    const [kind, dmOnly, source] = clauses({
      sources: [
        {
          match: "any",
          clauses: [{ field: "clickedAd", references: [reference("7")] }],
        },
      ],
    })

    expect(kind?.sql.startsWith("(")).toBe(true)
    expect(dmOnly?.sql).toBe('"Conversation"."sourceId" IS NULL')
    expect(source?.sql).toContain('a."contactId" = "Conversation"."contactId"')
  })

  test("a source filter needs the activity of the registry field it names", () => {
    const params = (field: "clickedAd" | "originatedFromAd") =>
      clauses({
        sources: [
          {
            match: "any",
            clauses: [{ field, references: [reference("7")] }],
          },
        ],
      })[2]?.params

    expect(params("clickedAd")).toEqual(["ws-1", "adClicked", "ad", "0", "7"])
    expect(params("originatedFromAd")).toEqual([
      "ws-1",
      "originatedFrom",
      "ad",
      "0",
      "7",
    ])
  })

  test("any is one EXISTS, all is one EXISTS per reference", () => {
    const sourceSql = (match: "any" | "all") =>
      clauses({
        sources: [
          {
            match,
            clauses: [
              {
                field: "clickedAd",
                references: [reference("7"), reference("8")],
              },
            ],
          },
        ],
      })[2]?.sql ?? ""

    expect(sourceSql("any").match(/EXISTS \(/g)).toHaveLength(1)
    expect(sourceSql("all").match(/EXISTS \(/g)).toHaveLength(2)
  })

  test("clauses of one filter are one EXISTS for any and one per reference for all", () => {
    const pageAndParam = (match: "any" | "all") =>
      clauses({
        sources: [
          {
            match,
            clauses: [
              { field: "visitedWebPage", references: [reference("1")] },
              { field: "visitedWebParam", references: [reference("2")] },
            ],
          },
        ],
      })[2]

    const any = pageAndParam("any")
    expect(any?.sql.match(/EXISTS \(/g)).toHaveLength(1)
    expect(any?.sql).toContain(") OR (")
    expect(any?.params).toEqual([
      "ws-1",
      "webPageVisited",
      "webPage",
      "0",
      "1",
      "webParam",
      "0",
      "2",
    ])
    const all = pageAndParam("all")
    expect(all?.sql.match(/EXISTS \(/g)).toHaveLength(2)
    expect(all?.sql).toContain(" AND EXISTS (")
  })

  test("separate source filters are separate AND-ed clauses", () => {
    const rendered = clauses({
      sources: [
        {
          match: "any",
          clauses: [{ field: "clickedAd", references: [reference("7")] }],
        },
        {
          match: "any",
          clauses: [
            { field: "privateReplyReceived", references: [reference("5")] },
          ],
        },
      ],
    })

    // direct kind, sourceId IS NULL, one clause per source filter
    expect(rendered).toHaveLength(4)
  })

  test("a clause without references matches nothing", () => {
    const [, , source] = clauses({
      sources: [
        { match: "all", clauses: [{ field: "clickedAd", references: [] }] },
      ],
    })

    expect(source?.sql).toBe("FALSE")
  })

  test("a filter without any clause matches nothing, never every direct chat", () => {
    const [, , source] = clauses({ sources: [{ match: "any", clauses: [] }] })

    expect(source?.sql).toBe("FALSE")
  })

  test("the private-reply mode reads sources and is not a comment thread filter", () => {
    const [kind] = clauses({
      postSourceMode: "privateReplyDm",
      sources: [
        {
          match: "any",
          clauses: [
            { field: "privateReplyReceived", references: [reference("5")] },
          ],
        },
      ],
    })

    expect(kind?.sql.startsWith("(")).toBe(true)
  })

  test("no source filter adds no clause", () => {
    expect(clauses({ sources: [] })).toEqual([])
  })
})
