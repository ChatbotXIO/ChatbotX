import { conversationModel } from "@chatbotx.io/database/schema"
import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"

const snapshots = vi.hoisted(() => ({
  latest: vi.fn().mockResolvedValue([]),
  activation: vi.fn(),
  getSettings: vi.fn(),
}))
vi.mock("../src/conversation-intelligence/service", () => ({
  conversationIntelligenceService: snapshots,
}))
const {
  channelPostFindByIds,
  findManyQuery,
  findSortKeysQuery,
  inboxListLabelsByIds,
  listExistingTeamIds,
  listExistingUserIds,
  tagFindManyByIds,
} = vi.hoisted(() => ({
  channelPostFindByIds: vi.fn(),
  findManyQuery: vi.fn(),
  findSortKeysQuery: vi.fn(),
  inboxListLabelsByIds: vi.fn(),
  listExistingTeamIds: vi.fn(),
  listExistingUserIds: vi.fn(),
  tagFindManyByIds: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  intelligenceSnapshotRepository: snapshots,
  channelPostRepository: { findByIds: channelPostFindByIds },
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findManyQuery, findSortKeysQuery },
}))
vi.mock("../src/tag/service", () => ({
  tagService: { findManyByIds: tagFindManyByIds },
}))
vi.mock("../src/workspace-member/service", () => ({
  workspaceMemberService: { listExistingUserIds },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { listLabelsByIds: inboxListLabelsByIds },
}))
vi.mock("../src/enterprise/inbox-team/service", () => ({
  inboxTeamService: { listExistingIds: listExistingTeamIds },
}))

const { listInboxMembership, listInboxPage } = await import(
  "../src/conversation/inbox-list"
)

const input = {
  workspaceId: "ws-1",
  access: { includeEmailAndPhone: true },
  with: {},
  cursor: null,
  limit: 2,
}

const row = (id: string, lastActivityAt: Date | null) => ({
  id,
  lastActivityAt,
  contactRepliedAt: lastActivityAt,
})

const whereOf = () => findManyQuery.mock.calls[0]?.[0]?.where

beforeEach(() => {
  vi.clearAllMocks()
  findManyQuery.mockResolvedValue([])
  findSortKeysQuery.mockResolvedValue([])
  tagFindManyByIds.mockResolvedValue([])
  channelPostFindByIds.mockResolvedValue([])
  listExistingUserIds.mockResolvedValue([])
  listExistingTeamIds.mockResolvedValue([])
  inboxListLabelsByIds.mockResolvedValue([])
  snapshots.activation.mockResolvedValue({ enabled: false, enabledAt: null })
})

describe("listInboxPage paging", () => {
  test("reads one row more than the page to learn whether another page exists", async () => {
    await listInboxPage({ ...input, filters: {} })

    expect(findManyQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 3,
        where: expect.objectContaining({ workspaceId: "ws-1" }),
      }),
    )
  })

  test("returns the page and the cursor after its last row when more rows exist", async () => {
    const at = new Date("2026-10-18T09:00:00.000Z")
    findManyQuery.mockResolvedValue([
      row("30", new Date("2026-10-18T10:00:00.000Z")),
      row("20", at),
      row("10", null),
    ])

    const page = await listInboxPage({ ...input, filters: {} })

    expect(page.rows.map((r) => r.id)).toEqual(["30", "20"])
    expect(page.nextCursor).toEqual({
      order: "recentActivity",
      sortAt: at,
      id: "20",
    })
  })

  test("the waitingLongest cursor carries contactRepliedAt", async () => {
    const at = new Date("2026-10-18T09:00:00.000Z")
    findManyQuery.mockResolvedValue([row("1", at), row("2", at), row("3", at)])

    const page = await listInboxPage({
      ...input,
      filters: { order: "waitingLongest", replyState: "unreplied" },
    })

    expect(page.nextCursor).toEqual({
      order: "waitingLongest",
      sortAt: at,
      id: "2",
    })
    expect(page.firstCursor).toEqual({
      order: "waitingLongest",
      sortAt: at,
      id: "1",
    })
  })

  test("has no next cursor on the last page, and none for an empty list", async () => {
    findManyQuery.mockResolvedValue([row("30", new Date())])
    const last = await listInboxPage({ ...input, filters: {} })
    findManyQuery.mockResolvedValue([])
    const empty = await listInboxPage({ ...input, filters: {} })

    expect(last.nextCursor).toBeNull()
    expect(empty.rows).toEqual([])
    expect(empty.nextCursor).toBeNull()
    expect(empty.firstCursor).toBeNull()
  })
})

describe("listInboxPage id resolution", () => {
  test("makes no lookup when the request carries no ids", async () => {
    await listInboxPage({ ...input, filters: { kind: "direct" } })

    expect(tagFindManyByIds).not.toHaveBeenCalled()
    expect(channelPostFindByIds).not.toHaveBeenCalled()
    expect(listExistingUserIds).not.toHaveBeenCalled()
    expect(listExistingTeamIds).not.toHaveBeenCalled()
    expect(inboxListLabelsByIds).not.toHaveBeenCalled()
  })

  test("rejects an inbox id outside the workspace without running the list", async () => {
    inboxListLabelsByIds.mockResolvedValue([{ id: "7", label: "Shop" }])

    await expect(
      listInboxPage({ ...input, filters: { inboxIds: ["7", "9"] } }),
    ).rejects.toMatchObject({
      httpStatusCode: 422,
      field: "inboxIds",
      message: "inboxIds: unknown inbox ids in this workspace: 9",
    })
    expect(inboxListLabelsByIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["7", "9"],
    })
    expect(findManyQuery).not.toHaveBeenCalled()
  })

  test("passes the workspace's inbox ids to the list", async () => {
    inboxListLabelsByIds.mockResolvedValue([{ id: "7", label: "Shop" }])

    await listInboxPage({ ...input, filters: { inboxIds: ["7"] } })

    expect(whereOf().contactInboxes).toEqual({ inboxId: { in: ["7"] } })
  })

  test("looks tags up once for include and exclude together, scoped to the workspace", async () => {
    tagFindManyByIds.mockResolvedValue([{ id: "1" }, { id: "2" }])

    await listInboxPage({
      ...input,
      filters: { tagIds: ["1"], excludeTagIds: ["2"] },
    })

    expect(tagFindManyByIds).toHaveBeenCalledTimes(1)
    expect(tagFindManyByIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["1", "2"],
    })
  })

  test.each([
    ["tagIds", { tagIds: ["1", "9"] }, "9"],
    ["excludeTagIds", { excludeTagIds: ["9"] }, "9"],
  ])("rejects a tag id outside the workspace on %s", async (field, filters, missing) => {
    tagFindManyByIds.mockResolvedValue([{ id: "1" }])

    await expect(listInboxPage({ ...input, filters })).rejects.toMatchObject({
      code: "validation",
      httpStatusCode: 422,
      field,
      message: `${field}: unknown tag ids in this workspace: ${missing}`,
    })
    expect(findManyQuery).not.toHaveBeenCalled()
  })

  test("rejects a post id outside the workspace without running the list", async () => {
    channelPostFindByIds.mockResolvedValue([])

    await expect(
      listInboxPage({ ...input, filters: { postIds: ["5"] } }),
    ).rejects.toMatchObject({
      httpStatusCode: 422,
      message: "postIds: unknown post ids in this workspace: 5",
    })
    expect(findManyQuery).not.toHaveBeenCalled()
  })

  test("rejects a user or team assignee outside the workspace", async () => {
    listExistingUserIds.mockResolvedValue([{ userId: "1" }])
    listExistingTeamIds.mockResolvedValue([])

    await expect(
      listInboxPage({ ...input, filters: { assignedIds: ["u_1", "t_7"] } }),
    ).rejects.toMatchObject({
      httpStatusCode: 422,
      message: "assignedIds: unknown assignee ids in this workspace: 7",
    })
  })

  test("`unassigned` needs no lookup", async () => {
    await listInboxPage({ ...input, filters: { assignedIds: ["unassigned"] } })

    expect(listExistingUserIds).not.toHaveBeenCalled()
    expect(listExistingTeamIds).not.toHaveBeenCalled()
    expect(whereOf().AND).toBeDefined()
  })

  test("turns post ids into the external post id and inbox of each post, once per id", async () => {
    channelPostFindByIds.mockResolvedValue([
      { id: "5", externalPostId: "ext-a", inboxId: "i1" },
      { id: "6", externalPostId: "ext-a", inboxId: "i2" },
    ])

    await listInboxPage({
      ...input,
      filters: { postIds: ["5", "5"], excludePostIds: ["6"] },
    })

    expect(channelPostFindByIds).toHaveBeenCalledTimes(1)
    expect(channelPostFindByIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["5", "6"],
    })
    expect(whereOf().AND).toHaveLength(3)
  })
})

describe("listInboxMembership", () => {
  test("resolves ids in the workspace, reads one bounded page of the asked rows and returns the sort keys", async () => {
    tagFindManyByIds.mockResolvedValue([{ id: "7" }])
    const at = new Date("2026-10-18T09:00:00.000Z")
    findSortKeysQuery.mockResolvedValue([row("30", at)])

    const result = await listInboxMembership({
      workspaceId: "ws-1",
      filters: { tagIds: ["7"] },
      access: { includeEmailAndPhone: true },
      conversationIds: ["30", "31"],
    })

    expect(tagFindManyByIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["7"],
    })
    expect(findSortKeysQuery.mock.calls[0]?.[0]?.where.AND).toContainEqual({
      id: { in: ["30", "31"] },
    })
    expect(findSortKeysQuery.mock.calls[0]?.[0]?.limit).toBe(50)
    expect(findManyQuery).not.toHaveBeenCalled()
    expect(result).toEqual([
      { id: "30", lastActivityAt: at, contactRepliedAt: at },
    ])
  })

  test("an id outside the workspace is a 422 on its own field, like in the list", async () => {
    tagFindManyByIds.mockResolvedValue([])

    await expect(
      listInboxMembership({
        workspaceId: "ws-1",
        filters: { tagIds: ["9"] },
        access: { includeEmailAndPhone: true },
        conversationIds: ["30"],
      }),
    ).rejects.toMatchObject({ field: "tagIds" })
    expect(findSortKeysQuery).not.toHaveBeenCalled()
  })
})

describe("listInboxPage date range", () => {
  const from = new Date("2026-03-10T00:00:00.000Z")
  const to = new Date("2026-03-11T00:00:00.000Z")

  /** The SQL and parameters of the raw clauses the list's `where` carries. */
  const rawClauses = (where: {
    AND?: { RAW?: (table: unknown) => unknown }[]
  }) =>
    (where.AND ?? []).flatMap((clause) =>
      clause.RAW
        ? [
            new PgDialect().sqlToQuery(
              clause.RAW(conversationModel) as Parameters<
                PgDialect["sqlToQuery"]
              >[0],
            ),
          ]
        : [],
    )

  test("the flat request fields become one range on the chosen date, without an hour window", async () => {
    await listInboxPage({
      ...input,
      filters: { dateField: "created", from, to },
    })

    const [clause] = rawClauses(whereOf())
    expect(clause?.params).toEqual([from.toISOString(), to.toISOString()])
    expect(clause?.sql).toContain('"firstCustomerMessageAt"')
    expect(clause?.sql).not.toContain("EXTRACT")
  })

  test("both hours and the timezone make the window", async () => {
    await listInboxPage({
      ...input,
      filters: {
        dateField: "created",
        from,
        to,
        hourFrom: 9,
        hourTo: 17,
        timezone: "Asia/Ho_Chi_Minh",
      },
    })

    const [clause] = rawClauses(whereOf())
    expect(clause?.sql).toContain("EXTRACT(HOUR FROM")
    expect(clause?.params.slice(-2)).toEqual([9, 17])
  })

  test("the realtime membership read applies the same range", async () => {
    await listInboxMembership({
      workspaceId: "ws-1",
      access: { includeEmailAndPhone: true },
      conversationIds: ["1"],
      filters: { dateField: "updated", from, to },
    })

    const where = findSortKeysQuery.mock.calls[0]?.[0]?.where
    expect(rawClauses(where)[0]?.sql).toContain("UNION")
  })

  test("no date fields add no clause", async () => {
    await listInboxPage({ ...input, filters: { orderMarked: true } })

    expect(rawClauses(whereOf())).toHaveLength(1) // only the implied `comment` kind
  })
})

const intelligenceClauses = (where: {
  AND?: { RAW?: (table: unknown) => unknown }[]
}) =>
  (where.AND ?? []).flatMap((clause) => {
    if (!clause.RAW) {
      return []
    }
    const query = new PgDialect().sqlToQuery(
      clause.RAW(conversationModel) as Parameters<PgDialect["sqlToQuery"]>[0],
    )
    return query.sql.includes('"ConversationEpisode"') ? [query] : []
  })

test("intelligence filters run as one SQL clause, never as an id list", async () => {
  snapshots.activation.mockResolvedValue({
    enabled: true,
    enabledAt: new Date(0),
  })
  await listInboxPage({
    ...input,
    filters: { needsAttention: true, intelligenceOutcomes: ["UNRESOLVED"] },
  })
  const [clause] = intelligenceClauses(whereOf())
  expect(clause?.sql).toContain("EXISTS")
  expect(clause?.params).toEqual(expect.arrayContaining(["ws-1", "UNRESOLVED"]))
  // Needs Attention reads the column written with the analysis, the same one
  // the badge count's partial index covers, so list and badge agree.
  expect(clause?.sql).toContain('"attentionPriority" is not null')
  expect(whereOf()).not.toHaveProperty("id")
})

test("badges read the latest snapshot in SQL and mark it stale by both revisions", async () => {
  const snapshot = {
    episode: { conversationId: "30", sourceRevision: 2 },
    analysis: {
      output: { priority: "HIGH", outcome: "RESOLVED" },
      sourceRevision: 1,
      settingsVersion: 1,
    },
  }
  snapshots.activation.mockResolvedValue({
    enabled: false,
    enabledAt: new Date(0),
  })
  snapshots.latest.mockResolvedValue([snapshot])
  snapshots.getSettings.mockResolvedValue({ version: 1 })
  findManyQuery.mockResolvedValue([row("30", null), row("31", null)])
  const page = await listInboxPage({ ...input, filters: {} })
  expect(snapshots.latest).toHaveBeenCalledWith("ws-1", ["30", "31"])
  expect(page.rows[0]?.intelligence).toEqual({
    outcome: "RESOLVED",
    priority: "HIGH",
    stale: true,
  })
  expect(page.rows[1]?.intelligence).toBeNull()
  snapshot.analysis.sourceRevision = 2
  expect(
    (await listInboxPage({ ...input, filters: {} })).rows[0]?.intelligence
      ?.stale,
  ).toBe(false)
  snapshots.getSettings.mockResolvedValue({ version: 2 })
  expect(
    (await listInboxPage({ ...input, filters: {} })).rows[0]?.intelligence
      ?.stale,
  ).toBe(true)
})

test("a workspace that never turned intelligence on reads no snapshot", async () => {
  snapshots.activation.mockResolvedValue({ enabled: false, enabledAt: null })
  findManyQuery.mockResolvedValue([row("30", null)])
  const page = await listInboxPage({ ...input, filters: {} })
  expect(snapshots.latest).not.toHaveBeenCalled()
  expect(page.rows[0]?.intelligence).toBeNull()
})

test("membership applies the same intelligence clause", async () => {
  await listInboxMembership({
    workspaceId: "ws-1",
    access: { includeEmailAndPhone: true },
    conversationIds: ["1", "2"],
    filters: { needsAttention: true },
  })
  const where = findSortKeysQuery.mock.calls[0]?.[0]?.where
  expect(intelligenceClauses(where)).toHaveLength(1)
})
