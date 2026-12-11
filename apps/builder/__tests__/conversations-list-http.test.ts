// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * `GET /v1/conversations` through the REAL oRPC OpenAPI handler: the raw query
 * string (bracket arrays, a JSON `tags`, an offset date-time) is decoded by the
 * handler and the route's Zod input schema, and the decoded request reaches
 * `listConversations` (the query function that calls `listInboxPage`). The two
 * unit files next to it only see the schema (`conversations-list-query-params`)
 * or a mocked router (`conversations-public-api`); the chain tests in
 * `apps/worker/__tests__/integration/inbox-filters-*` start at `listInboxPage`.
 */

const mocks = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  listConversations: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workspaceApiTokenService: {
    findWorkspaceByTokenHash: mocks.findWorkspaceByTokenHash,
  },
  isWorkspaceScheduledForDeletion: mocks.isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState: mocks.getAccessState },
  quotaEnforcementService: { isAtLimit: mocks.isAtLimit },
}))

vi.mock(
  "../src/features/conversations/queries/list-conversations.query",
  () => ({
    findConversation: vi.fn(),
    listConversations: mocks.listConversations,
  }),
)

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withCache: vi.fn((_key: string, loader: () => unknown) => loader()),
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: mocks.assertApiNotRateLimited,
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))

vi.mock("@/env", () => ({ isCloud: () => true }))

vi.mock("next-intl/server", async () => {
  const { default: messages } = await import("../messages/en.json")
  return {
    getTranslations: ({ namespace }: { namespace: string }) => {
      const table = namespace
        .split(".")
        .reduce<Record<string, unknown>>(
          (node, key) => node[key] as Record<string, unknown>,
          messages,
        )
      return Promise.resolve((key: string) => String(table[key]))
    },
  }
})

vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const { createOpenAPIHandler } = await import("@/lib/orpc/handlers")
const { conversationsPublicRouter } = await import(
  "../src/features/conversations/api/public"
)

const TOKEN = "cbx_ws_fixture"

const handler = createOpenAPIHandler(
  { conversations: conversationsPublicRouter },
  { title: "test", logLabel: "test" },
)

const get = async (query: string) => {
  const request = new Request(
    `http://localhost/api/v1/conversations?${query}`,
    {
      headers: { Authorization: `Bearer ${TOKEN}` },
    },
  )
  const { matched, response } = await handler.handle(request, {
    prefix: "/api",
    context: { headers: request.headers, url: request.url },
  })
  return {
    matched,
    status: response?.status,
    body: await response?.clone().text(),
  }
}

/** The field names of the validation issues in a 422 body (`data.issues[].path`). */
const issuePaths = (body = ""): string[] => {
  const parsed = JSON.parse(body) as {
    data?: { issues?: { path?: unknown[] }[] }
  }
  return (parsed.data?.issues ?? []).flatMap((issue) =>
    (issue.path ?? []).map(String),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWorkspaceScheduledForDeletion.mockReturnValue(false)
  mocks.getAccessState.mockResolvedValue({ blocked: false })
  mocks.isAtLimit.mockResolvedValue(false)
  mocks.assertApiNotRateLimited.mockResolvedValue(undefined)
  mocks.findWorkspaceByTokenHash.mockResolvedValue({
    workspace: { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" },
    apiToken: { id: "token-1", permission: "full", scopes: null },
  })
  mocks.listConversations.mockResolvedValue({
    data: [],
    nextCursor: null,
    prevCursor: null,
  })
})

describe("GET /v1/conversations, raw query string", () => {
  test("decodes bracket arrays, a JSON tags value, an offset date range and the other filters", async () => {
    const query = [
      "tagIds[0]=1",
      "tagIds[1]=2",
      "tagMatch=any",
      `tags=${encodeURIComponent('["unread"]')}`,
      "dateField=updated",
      `from=${encodeURIComponent("2026-12-01T00:00:00+07:00")}`,
      `to=${encodeURIComponent("2026-12-02T00:00:00+07:00")}`,
      "hourFrom=9",
      "hourTo=17",
      "timezone=Asia%2FHo_Chi_Minh",
      "replyState=unreplied",
      "order=waitingLongest",
      "assignedIds[0]=unassigned",
      "hasPhone=true",
    ].join("&")

    const result = await get(query)

    expect(result).toMatchObject({ matched: true, status: 200 })
    const [request, access] = mocks.listConversations.mock.calls[0] ?? []
    // A workspace token: email and phone visible, no member chat scope.
    expect(access).toMatchObject({
      includeEmailAndPhone: true,
      scopeWhere: undefined,
    })
    expect(request).toMatchObject({
      assignedIds: ["unassigned"],
      dateField: "updated",
      hasPhone: true,
      hourFrom: 9,
      hourTo: 17,
      order: "waitingLongest",
      replyState: "unreplied",
      tagIds: ["1", "2"],
      tagMatch: "any",
      tags: ["unread"],
      timezone: "Asia/Ho_Chi_Minh",
      workspaceId: "ws-1",
    })
    expect(new Date(request.from).toISOString()).toBe(
      "2026-11-30T17:00:00.000Z",
    )
    expect(new Date(request.to).toISOString()).toBe("2026-12-01T17:00:00.000Z")
  })

  test("422 for order=waitingLongest without replyState; nothing reaches the list query", async () => {
    const result = await get("order=waitingLongest")

    expect(result.status).toBe(422)
    expect(issuePaths(result.body)).toContain("order")
    expect(mocks.listConversations).not.toHaveBeenCalled()
  })

  test("422 for a date without an offset (it would be read in the server's timezone)", async () => {
    const result = await get(
      `dateField=created&from=${encodeURIComponent("2026-12-01")}&to=${encodeURIComponent("2026-12-02")}`,
    )

    expect(result.status).toBe(422)
    expect(issuePaths(result.body)).toContain("from")
    expect(mocks.listConversations).not.toHaveBeenCalled()
  })

  test("kind=review and recommendation reach the list query as sent", async () => {
    const result = await get(
      "kind=review&recommendation=unknown&replyState=unreplied",
    )

    expect(result.status).toBe(200)
    expect(mocks.listConversations.mock.calls[0]?.[0]).toMatchObject({
      kind: "review",
      recommendation: "unknown",
      replyState: "unreplied",
    })
  })

  test("422 for a recommendation with kind=comment; nothing reaches the list query", async () => {
    const result = await get("kind=comment&recommendation=positive")

    expect(result.status).toBe(422)
    expect(issuePaths(result.body)).toContain("kind")
    expect(mocks.listConversations).not.toHaveBeenCalled()
  })
})

const encodeList = (name: string, values: string[]): string =>
  values.map((value, index) => `${name}[${index}]=${value}`).join("&")
const nIds = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => String(index + 1))
const FROM_Q = encodeURIComponent("2026-03-01T00:00:00Z")
const TO_Q = encodeURIComponent("2026-03-02T00:00:00Z")

describe("GET /v1/conversations, boundary matrix over real query decoding", () => {
  test.each([
    ["perPage=0", "perPage=0", "perPage"],
    ["a negative perPage", "perPage=-1", "perPage"],
    ["a fractional perPage", "perPage=1.5", "perPage"],
    ["a text perPage", "perPage=abc", "perPage"],
    ["an empty perPage", "perPage=", "perPage"],
    ["19-digit tag id", `tagIds[0]=${"1".repeat(19)}`, "tagIds"],
    [
      "19-digit excluded tag id",
      `excludeTagIds[0]=${"1".repeat(19)}`,
      "excludeTagIds",
    ],
    ["19-digit post id", `postIds[0]=${"1".repeat(19)}`, "postIds"],
    ["a negative tag id", "tagIds[0]=-1", "tagIds"],
    ["a non-numeric tag id", "tagIds=abc", "tagIds"],
    ["51 tag ids", encodeList("tagIds", nIds(51)), "tagIds"],
    [
      "51 excluded tag ids",
      encodeList("excludeTagIds", nIds(51)),
      "excludeTagIds",
    ],
    ["21 post ids", encodeList("postIds", nIds(21)), "postIds"],
    [
      "21 excluded post ids",
      encodeList("excludePostIds", nIds(21)),
      "excludePostIds",
    ],
    ["51 ad ids", encodeList("adIds", nIds(51)), "adIds"],
    [
      "51 assignees",
      encodeList(
        "assignedIds",
        nIds(51).map((n) => `u_${n}`),
      ),
      "assignedIds",
    ],
    ["an upper-case assignee", "assignedIds[0]=U_1", "assignedIds"],
    ["untagged=1", "untagged=1", "untagged"],
    ["an empty untagged", "untagged=", "untagged"],
    ["a wrong-case kind", "kind=Direct", "kind"],
    ["an empty kind", "kind=", "kind"],
    ["a wrong-case channel", "channel=Messenger", "channel"],
    ["201-character keyword", `keyword=${"k".repeat(201)}`, "keyword"],
    [
      "hourFrom=25",
      `dateField=updated&from=${FROM_Q}&to=${TO_Q}&hourFrom=25&hourTo=26&timezone=UTC`,
      "hourFrom",
    ],
    [
      "hourTo below hourFrom",
      `dateField=updated&from=${FROM_Q}&to=${TO_Q}&hourFrom=24&hourTo=0&timezone=UTC`,
      "hourTo",
    ],
    [
      "an hour window without a timezone",
      `dateField=updated&from=${FROM_Q}&to=${TO_Q}&hourFrom=1&hourTo=2`,
      "hourFrom",
    ],
    ["dateField without a range", "dateField=created", "dateField"],
    ["from alone", `from=${FROM_Q}`, "dateField"],
    [
      "a 93-day updated range",
      `dateField=updated&from=${FROM_Q}&to=${encodeURIComponent("2026-06-02T00:00:01Z")}`,
      "to",
    ],
    ["ad id 0", "adIds[0]=0", "adIds"],
    ["ad id above the bigint range", "adIds[0]=9223372036854775808", "adIds"],
    [
      "an unknown campaign parameter name",
      "websiteParams[0]=utm_x%3D1",
      "websiteParams",
    ],
    [
      "an empty campaign parameter value",
      "websiteParams[0]=ref%3D",
      "websiteParams",
    ],
    ["a non-http page", "websiteUrls[0]=ftp%3A%2F%2Fa.test", "websiteUrls"],
    [
      "an unknown status in tags",
      `tags=${encodeURIComponent('["nope"]')}`,
      "tags",
    ],
    ["a bare word in tags", "tags=unread", "tags"],
    ["tagMatch without tagIds", "tagMatch=any", "tagMatch"],
    [
      "a tag in include and exclude",
      "tagIds[0]=1&excludeTagIds[0]=1",
      "excludeTagIds",
    ],
    [
      "adMatch=all with 11 ads",
      `${encodeList("adIds", nIds(11))}&adMatch=all`,
      "adMatch",
    ],
    [
      "aiState with botCategory=bot",
      "aiState=handling&botCategory=bot",
      "aiState",
    ],
    [
      "aiState with botEnabled=false",
      "aiState=handling&botEnabled=false",
      "aiState",
    ],
    [
      "a comment filter with kind=direct",
      "orderMarked=false&kind=direct",
      "kind",
    ],
  ])("422 on %s, field-specific, and nothing reaches the list query", async (_label, query, field) => {
    const result = await get(query)

    expect(result.status).toBe(422)
    expect(issuePaths(result.body)).toContain(field)
    expect(mocks.listConversations).not.toHaveBeenCalled()
  })

  test.each([
    ["perPage=1", "perPage=1", { perPage: 1 }],
    ["perPage=100", "perPage=100", { perPage: 100 }],
    ["perPage=101 (no maximum is declared)", "perPage=101", { perPage: 101 }],
    ["a single tagIds value", "tagIds=7", { tagIds: ["7"] }],
    [
      "50 distinct tag ids",
      encodeList("tagIds", nIds(50)),
      { tagIds: nIds(50) },
    ],
    [
      "18-digit ids",
      `tagIds[0]=${"9".repeat(18)}`,
      { tagIds: ["9".repeat(18)] },
    ],
    [
      "a duplicated tag id counted once",
      "tagIds[0]=1&tagIds[1]=1",
      { tagIds: ["1"] },
    ],
    [
      "an unassigned alternative",
      "assignedIds=unassigned",
      { assignedIds: ["unassigned"] },
    ],
    ["untagged=false", "untagged=false", { untagged: false }],
    ["hasOrder=false", "hasOrder=false", { hasOrder: false }],
    ["botEnabled=false", "botEnabled=false", { botEnabled: false }],
    [
      "a unicode keyword",
      `keyword=${encodeURIComponent("Nguyễn é")}`,
      { keyword: "Nguyễn é" },
    ],
    [
      "a literal percent in keyword",
      "keyword=50%25_off",
      { keyword: "50%_off" },
    ],
    [
      "a plus in keyword reads as a space (form decoding)",
      "keyword=a+b",
      { keyword: "a b" },
    ],
    ["a malformed sort is ignored", "sort=%7Bnot-json", {}],
    [
      "websiteParams keep a literal plus and escape",
      `websiteParams[0]=${encodeURIComponent("ref=a+b%20c")}`,
      { websiteParams: ["ref=a+b%20c"] },
    ],
    [
      "a 92-day updated range",
      `dateField=updated&from=${FROM_Q}&to=${encodeURIComponent("2026-06-01T00:00:00Z")}`,
      { dateField: "updated" },
    ],
    [
      "a created range far above 92 days",
      `dateField=created&from=${FROM_Q}&to=${encodeURIComponent("2028-03-01T00:00:00Z")}`,
      { dateField: "created" },
    ],
    [
      "hours 23 to 24",
      `dateField=updated&from=${FROM_Q}&to=${TO_Q}&hourFrom=23&hourTo=24&timezone=UTC`,
      { hourFrom: 23, hourTo: 24 },
    ],
    [
      "hours 0 to 24",
      `dateField=updated&from=${FROM_Q}&to=${TO_Q}&hourFrom=0&hourTo=24&timezone=UTC`,
      { hourFrom: 0, hourTo: 24 },
    ],
  ])("200 on %s, and the list query gets exactly the decoded value", async (_label, query, expected) => {
    const result = await get(query)

    expect(result.status).toBe(200)
    expect(mocks.listConversations.mock.calls[0]?.[0]).toMatchObject(expected)
  })

  test.each([
    ["tagIds="],
    ["excludeTagIds="],
    ["assignedIds="],
    ["adIds="],
    ["websiteUrls="],
    ["cursor="],
  ])("%s (empty) is no restriction and reaches the list query without it", async (query) => {
    const result = await get(query)

    expect(result.status).toBe(200)
    const request = mocks.listConversations.mock.calls[0]?.[0] ?? {}
    const field = query.replace("=", "")
    expect(request[field] === undefined || request[field] === "").toBe(true)
  })

  test.each([
    ["untagged=TRUE", { untagged: true }],
    ["untagged=on", { untagged: true }],
    ["hasPhone=OFF", { hasPhone: false }],
  ])("the transport's boolean coercion reads %s (a wider spelling than the schema)", async (query, expected) => {
    const result = await get(query)

    expect(result.status).toBe(200)
    expect(mocks.listConversations.mock.calls[0]?.[0]).toMatchObject(expected)
  })

  test("a repeated scalar the schema does not take as an array is refused, not widened", async () => {
    const result = await get("kind=direct&kind=comment")

    expect(result.status).toBe(422)
    expect(mocks.listConversations).not.toHaveBeenCalled()
  })

  test("a URL-encoded JSON status array is validated and ignored", async () => {
    const result = await get(`status=${encodeURIComponent('["archived"]')}`)

    expect(result.status).toBe(200)
  })
})
