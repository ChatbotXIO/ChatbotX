import { describe, expect, test, vi } from "vitest"
import type { ZodType } from "zod"

type CapturedList = {
  input?: ZodType
  errors?: Record<string, unknown>
}

const { workspaceTokenAuthAPIForScope, listRoute } = vi.hoisted(() => {
  const listRoute: { input?: unknown; errors?: Record<string, unknown> } = {}

  const makeProcedure = (path: string) => {
    const isList = path === "/v1/conversations"
    const chain = {
      input: vi.fn((schema: unknown) => {
        if (isList) {
          listRoute.input = schema
        }
        return chain
      }),
      output: vi.fn(() => chain),
      errors: vi.fn((errors: Record<string, unknown>) => {
        if (isList) {
          listRoute.errors = errors
        }
        return chain
      }),
      handler: vi.fn((fn: unknown) => ({ handler: fn })),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: { path: string }) => makeProcedure(config.path)),
  }
  return {
    workspaceTokenAuthAPIForScope: vi.fn(() => workspaceTokenAuthAPI),
    listRoute,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))
vi.mock("@chatbotx.io/business", () => ({
  conversationMemberScope: {},
  conversationService: {},
  ThreadControlUnsupportedError: class extends Error {},
}))
vi.mock("@chatbotx.io/channel-registry/thread-control", () => ({
  requestConversationThreadControl: vi.fn(),
  syncConversationThreadOwner: vi.fn(),
}))
vi.mock("@chatbotx.io/channel-registry/coexist/contact-resync", () => ({
  resyncConversationMessages: vi.fn(),
}))
vi.mock(
  "../src/features/conversations/queries/list-conversations.query",
  () => ({ findConversation: vi.fn(), listConversations: vi.fn() }),
)
vi.mock("@/lib/workspace-quota", () => ({ assertWorkspaceNotBlocked: vi.fn() }))

await import("@/features/conversations/api/public")
const { listConversationsRequest } = await import(
  "@/features/conversations/schema/query"
)

const captured = listRoute as CapturedList
const parse = (query: Record<string, unknown>) => {
  if (!captured.input) {
    throw new Error("GET /v1/conversations registered no input schema")
  }
  return captured.input.safeParse(query)
}

const contactFilter = { operator: "and", conditions: [] }

describe("GET /v1/conversations query parameters", () => {
  test.each([
    [
      "an already-decoded array (the MCP server's tags[0]=..&tags[1]=..)",
      ["unread", "followUp"],
    ],
    ["a JSON string", '["unread","followUp"]'],
    ["a URL-encoded JSON string", encodeURIComponent('["unread","followUp"]')],
    [
      'one JSON string in an array (the CLI\'s --tags \'["unread","followUp"]\')',
      ['["unread","followUp"]'],
    ],
  ])("tags accepts %s", (_label, tags) => {
    const result = parse({ tags })

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ tags: ["unread", "followUp"] })
  })

  test.each([
    ["an already-decoded object", contactFilter],
    ["a JSON string", JSON.stringify(contactFilter)],
  ])("contactFilter accepts %s", (_label, value) => {
    const result = parse({ contactFilter: value })

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ contactFilter })
  })

  test("tags accepts a single value in the array form", () => {
    const result = parse({ tags: ["slaBreaching"] })

    expect(result.data).toMatchObject({ tags: ["slaBreaching"] })
  })

  test("status accepts the CLI's one JSON string in an array", () => {
    expect(parse({ status: ['["unread"]'] }).success).toBe(true)
  })

  test("a value with a literal % survives, since the query is already URL-decoded", () => {
    const filter = {
      operator: "and",
      conditions: [{ field: "fullName", operator: "contains", value: "50%" }],
    }

    const result = parse({ contactFilter: JSON.stringify(filter) })

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ contactFilter: filter })
  })

  test.each([
    ["tags", ["unread", '["followUp"]']],
    ["tags", ['["notAStatus"]']],
    ["tags", ["[unread"]],
    ["tags", ["unread", "nope"]],
  ])("rejects a malformed %s array (%j)", (name, value) => {
    expect(parse({ [name]: value }).success).toBe(false)
  })

  test.each([
    ["tags", "[unread"],
    ["tags", '["notAStatus"]'],
    ["tags", "unread"],
    ["status", "not json"],
    ["status", '["notAStatus"]'],
    ["contactFilter", "{bad"],
    ["contactFilter", '{"operator":"and"}'],
    ["contactFilter", "[]"],
  ])("rejects a malformed %s (%s) instead of ignoring it", (name, value) => {
    expect(parse({ [name]: value }).success).toBe(false)
  })

  test("an absent or empty filter is not an error", () => {
    expect(parse({}).success).toBe(true)
    expect(parse({ tags: "", status: "", contactFilter: "" }).success).toBe(
      true,
    )
  })

  test("status stays accepted", () => {
    expect(parse({ status: '["unread"]' }).success).toBe(true)
  })

  test("declares invalidCursor for a cursor that does not decode", () => {
    expect(captured.errors).toHaveProperty("invalidCursor")
  })
})

describe("GET /v1/conversations inbox filters", () => {
  test("every new filter is optional: no parameter changes nothing", () => {
    const result = parse({})

    expect(result.success).toBe(true)
    expect(result.data).not.toHaveProperty("kind")
    expect(result.data).not.toHaveProperty("order")
    expect(result.data).not.toHaveProperty("resolution")
  })

  test.each([
    ["bracket arrays (tagIds[0]=..)", ["1", "2"]],
    ["a single value", "1"],
  ])("array filters accept %s", (_label, tagIds) => {
    const result = parse({ tagIds })

    expect(result.success).toBe(true)
    expect((result.data as Record<string, unknown>).tagIds).toEqual(
      Array.isArray(tagIds) ? tagIds : [tagIds],
    )
  })

  test("duplicates are dropped before any all-of count and an empty array is absent", () => {
    const result = parse({
      tagIds: ["1", "1", "2"],
      excludeTagIds: [],
      assignedIds: [],
    })

    expect((result.data as Record<string, unknown>).tagIds).toEqual(["1", "2"])
    expect(
      (result.data as Record<string, unknown>).excludeTagIds,
    ).toBeUndefined()
    expect((result.data as Record<string, unknown>).assignedIds).toBeUndefined()
  })

  test("booleans accept the query-string form", () => {
    const result = parse({ untagged: "true", hasOrder: "false" })

    expect(result.data).toMatchObject({ untagged: true, hasOrder: false })
  })

  test.each([
    ["a non-numeric tag id", { tagIds: ["abc"] }],
    [
      "an assignee that is neither u_, t_ nor unassigned",
      { assignedIds: ["7"] },
    ],
    ["an unknown kind", { kind: "thread" }],
    ["an unknown recommendation", { recommendation: "neutral" }],
    ["an unknown postSourceMode", { postSourceMode: "dm" }],
    ["an unknown order status", { orderStatuses: ["lost"] }],
  ])("rejects %s", (_label, query) => {
    expect(parse(query).success).toBe(false)
  })

  test.each([
    [
      "a tag in both include and exclude",
      { tagIds: ["1"], excludeTagIds: ["1"] },
      "excludeTagIds",
    ],
    [
      "a post in both include and exclude",
      { postIds: ["1"], excludePostIds: ["1"] },
      "excludePostIds",
    ],
    [
      "an order status in both include and exclude",
      { orderStatuses: ["pending"], excludeOrderStatuses: ["pending"] },
      "excludeOrderStatuses",
    ],
    ["untagged with tagIds", { untagged: true, tagIds: ["1"] }, "untagged"],
    ["tagMatch without tagIds", { tagMatch: "any" }, "tagMatch"],
    [
      "tagMatch with only an empty tagIds",
      { tagMatch: "all", tagIds: [] },
      "tagMatch",
    ],
    [
      "hasOrder=false with orderStatuses",
      { hasOrder: false, orderStatuses: ["pending"] },
      "hasOrder",
    ],
    [
      "kind=review with a post filter",
      { kind: "review", postIds: ["1"] },
      "kind",
    ],
    [
      "kind=review with a comment marker",
      { kind: "review", orderMarked: true },
      "kind",
    ],
    [
      "kind=review with aiState",
      { kind: "review", aiState: "handedOver" },
      "kind",
    ],
    [
      "kind=review with a source filter",
      { kind: "review", websiteUrls: ["https://shop.example.com/"] },
      "kind",
    ],
    [
      "recommendation with kind=comment",
      { kind: "comment", recommendation: "positive" },
      "kind",
    ],
    [
      "recommendation with kind=direct",
      { kind: "direct", recommendation: "negative" },
      "kind",
    ],
    [
      "recommendation with a post filter",
      { recommendation: "positive", postIds: ["1"] },
      "recommendation",
    ],
    [
      "recommendation with a comment marker",
      { recommendation: "unknown", privateReplyStatus: "sent" },
      "recommendation",
    ],
    [
      "recommendation with aiState",
      { recommendation: "positive", aiState: "handling" },
      "recommendation",
    ],
    [
      "recommendation with a source filter",
      { recommendation: "positive", adProviders: ["meta"] },
      "recommendation",
    ],
    [
      "kind=direct with a post filter",
      { kind: "direct", postIds: ["1"] },
      "kind",
    ],
    [
      "kind=direct with postSourceMode",
      { kind: "direct", postSourceMode: "commentThread" },
      "kind",
    ],
    [
      "resolution=open with the archived tag",
      { resolution: "open", tags: ["archived"] },
      "resolution",
    ],
    [
      "resolution=all with the archived tag",
      { resolution: "all", tags: ["archived"] },
      "resolution",
    ],
    [
      "assignedId with assignedIds",
      { assignedId: "u_1", assignedIds: ["u_2"] },
      "assignedIds",
    ],
    [
      "order=waitingLongest without replyState",
      { order: "waitingLongest" },
      "order",
    ],
  ])("rejects %s with a 422 on the field", (_label, query, path) => {
    const result = parse(query)

    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path[0])).toContain(path)
  })

  test.each([
    [
      "hasOrder=true with orderStatuses",
      { hasOrder: true, orderStatuses: ["pending"] },
    ],
    ["excludeOrderStatuses alone", { excludeOrderStatuses: ["cancelled"] }],
    ["untagged with excludeTagIds", { untagged: true, excludeTagIds: ["1"] }],
    [
      "resolution=closed with the archived tag",
      { resolution: "closed", tags: ["archived"] },
    ],
    [
      "the legacy noAdminReply tag with replyState",
      { replyState: "unreplied", tags: ["noAdminReply"] },
    ],
    [
      "waitingLongest with readNoReply",
      { order: "waitingLongest", replyState: "readNoReply" },
    ],
    [
      "kind=comment with post filters",
      { kind: "comment", postIds: ["1"], excludePostIds: ["2"] },
    ],
    ["kind=review alone", { kind: "review" }],
    [
      "kind=review with a recommendation and a reply state",
      { kind: "review", recommendation: "unknown", replyState: "unreplied" },
    ],
    ["a recommendation alone", { recommendation: "positive" }],
  ])("accepts %s", (_label, query) => {
    expect(parse(query).success).toBe(true)
  })
})

const RANGE = {
  dateField: "created",
  from: "2026-01-01T00:00:00.000Z",
  to: "2026-01-02T00:00:00.000Z",
}
const HOURS = { hourFrom: 9, hourTo: 17, timezone: "Asia/Ho_Chi_Minh" }
const DAY_MS = 24 * 60 * 60 * 1000
const isoAfter = (from: string, days: number): string =>
  new Date(new Date(from).getTime() + days * DAY_MS).toISOString()

describe("GET /v1/conversations marker and date filters", () => {
  test("hasPhone and hasEmail coerce query strings and keep false", () => {
    expect(parse({ hasPhone: "true", hasEmail: "false" }).data).toMatchObject({
      hasPhone: true,
      hasEmail: false,
    })
    expect(parse({ hasPhone: false, hasEmail: true }).data).toMatchObject({
      hasPhone: false,
      hasEmail: true,
    })
    expect(parse({ hasEmail: "maybe" }).success).toBe(false)
  })

  test("string query values become booleans, whole hours and dates", () => {
    const result = parse({
      hasPhone: "false",
      orderMarked: "true",
      ...RANGE,
      hourFrom: "9",
      hourTo: "17",
      timezone: HOURS.timezone,
    })

    expect(result.data).toMatchObject({
      hasPhone: false,
      orderMarked: true,
      dateField: "created",
      from: new Date(RANGE.from),
      to: new Date(RANGE.to),
      hourFrom: 9,
      hourTo: 17,
    })
  })

  test.each([
    ["an unknown aiState", { aiState: "away" }],
    ["an unknown privateReplyStatus", { privateReplyStatus: "failed" }],
    ["an unknown postLiveState", { postLiveState: "unknown" }],
    ["an unknown dateField", { ...RANGE, dateField: "closed" }],
    ["a from that is not a date", { ...RANGE, from: "yesterday-ish" }],
    [
      "a from without a UTC offset, which the server would read in its own timezone",
      { ...RANGE, from: "2026-01-01T00:00:00" },
    ],
    ["a from that is a bare number", { ...RANGE, from: "1" }],
    ["a to that is a date only", { ...RANGE, to: "2026-01-02" }],
    ["a to in a free-form date format", { ...RANGE, to: "Jan 2 2026" }],
    ["an hour above 24", { ...RANGE, ...HOURS, hourTo: 25 }],
    ["a negative hour", { ...RANGE, ...HOURS, hourFrom: -1 }],
    ["a fractional hour", { ...RANGE, ...HOURS, hourFrom: "9.5" }],
    [
      "a timezone that does not exist",
      { ...RANGE, ...HOURS, timezone: "Mars/Base" },
    ],
    ["a UTC offset as timezone", { ...RANGE, ...HOURS, timezone: "+07:00" }],
  ])("rejects %s", (_label, query) => {
    expect(parse(query).success).toBe(false)
  })

  test.each([
    [
      "a comment-only field with a direct-only field",
      { orderMarked: true, aiState: "handling" },
      "aiState",
    ],
    [
      "a post filter with aiState",
      { postIds: ["1"], aiState: "handling" },
      "aiState",
    ],
    [
      "kind=direct with orderMarked",
      { kind: "direct", orderMarked: true },
      "kind",
    ],
    [
      "kind=direct with privateReplyStatus",
      { kind: "direct", privateReplyStatus: "sent" },
      "kind",
    ],
    [
      "kind=direct with postLiveState",
      { kind: "direct", postLiveState: "live" },
      "kind",
    ],
    [
      "kind=comment with aiState",
      { kind: "comment", aiState: "handedOver" },
      "kind",
    ],
    [
      "aiState with botCategory",
      { aiState: "turnedOff", botCategory: "human" },
      "aiState",
    ],
    [
      "aiState with botEnabled",
      { aiState: "handling", botEnabled: "true" },
      "aiState",
    ],
    [
      "kind=comment with providerAiState",
      { kind: "comment", providerAiState: "handling" },
      "kind",
    ],
    [
      "kind=review with providerAiState",
      { kind: "review", providerAiState: "handedOver" },
      "kind",
    ],
    [
      "providerAiState with a comment-only filter",
      { providerAiState: "handling", orderMarked: true },
      "providerAiState",
    ],
    [
      "providerAiState with a post filter",
      { providerAiState: "handling", postIds: ["1"] },
      "providerAiState",
    ],
    [
      "a review recommendation with providerAiState",
      { recommendation: "positive", providerAiState: "handling" },
      "recommendation",
    ],
    [
      "providerAiState on instagram, which has no conversation routing",
      { providerAiState: "handling", channel: "instagram" },
      "channel",
    ],
    [
      "providerAiState=turnedOff on messenger",
      { providerAiState: "turnedOff", channel: "messenger" },
      "providerAiState",
    ],
    [
      "an unknown providerAiState",
      { providerAiState: "paused" },
      "providerAiState",
    ],
    ["dateField without from and to", { dateField: "created" }, "dateField"],
    ["from without dateField and to", { from: RANGE.from }, "dateField"],
    [
      "dateField and from without to",
      { dateField: "updated", from: RANGE.from },
      "dateField",
    ],
    ["from equal to to", { ...RANGE, to: RANGE.from }, "from"],
    ["from after to", { ...RANGE, from: RANGE.to, to: RANGE.from }, "from"],
    [
      "hourFrom without hourTo",
      { ...RANGE, hourFrom: 9, timezone: HOURS.timezone },
      "hourFrom",
    ],
    [
      "hours without a timezone",
      { ...RANGE, hourFrom: 9, hourTo: 17 },
      "hourFrom",
    ],
    ["hours without a date range", HOURS, "hourFrom"],
    [
      "hourFrom equal to hourTo",
      { ...RANGE, ...HOURS, hourFrom: 9, hourTo: 9 },
      "hourTo",
    ],
    [
      "an overnight window (hourFrom after hourTo)",
      { ...RANGE, ...HOURS, hourFrom: 22, hourTo: 6 },
      "hourTo",
    ],
    [
      "a range over 92 days with an hour window",
      { ...RANGE, ...HOURS, to: isoAfter(RANGE.from, 93) },
      "to",
    ],
    [
      "a range over 92 days with dateField=updated and no hour window",
      { ...RANGE, dateField: "updated", to: isoAfter(RANGE.from, 93) },
      "to",
    ],
    [
      "a timezone alone with a date range",
      { ...RANGE, timezone: HOURS.timezone },
      "hourFrom",
    ],
  ])("rejects %s with a 422 on the field", (_label, query, path) => {
    const result = parse(query)

    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path[0])).toContain(path)
  })

  test.each([
    [
      "the comment fields together",
      {
        orderMarked: false,
        privateReplyStatus: "notSent",
        postLiveState: "notLive",
      },
    ],
    ["aiState with kind=direct", { kind: "direct", aiState: "turnedOff" }],
    [
      "kind=comment with the comment fields",
      { kind: "comment", orderMarked: true },
    ],
    ["hasPhone with either kind", { kind: "comment", hasPhone: true }],
    ["hasEmail with either kind", { kind: "direct", hasEmail: false }],
    [
      "botCategory=all, which restricts nothing, with aiState",
      { aiState: "handling", botCategory: "all" },
    ],
    [
      "a null botEnabled with aiState",
      { aiState: "handling", botEnabled: null },
    ],
    [
      "providerAiState with kind=direct",
      { kind: "direct", providerAiState: "handedOver" },
    ],
    [
      "providerAiState with botCategory and botEnabled (different systems)",
      {
        providerAiState: "handling",
        botCategory: "human",
        botEnabled: "false",
      },
    ],
    [
      "providerAiState with aiState",
      { providerAiState: "handling", aiState: "turnedOff" },
    ],
    [
      "providerAiState with a direct source filter",
      { providerAiState: "handling", adProviders: ["meta"] },
    ],
    [
      "providerAiState on each routing channel",
      { providerAiState: "handedOver", channel: "whatsapp" },
    ],
    [
      "providerAiState=handling on messenger",
      { providerAiState: "handling", channel: "messenger" },
    ],
    [
      "providerAiState=turnedOff on whatsapp",
      { providerAiState: "turnedOff", channel: "whatsapp" },
    ],
    [
      "providerAiState on omnichannel",
      { providerAiState: "handling", channel: "omnichannel" },
    ],
    ["a date range alone", RANGE],
    ["a full-day window", { ...RANGE, ...HOURS, hourFrom: 0, hourTo: 24 }],
    [
      "an hour window over exactly 92 days",
      { ...RANGE, ...HOURS, to: isoAfter(RANGE.from, 92) },
    ],
    [
      "a dateField=created range over 92 days without an hour window",
      { ...RANGE, to: isoAfter(RANGE.from, 400) },
    ],
    [
      "a dateField=updated range of exactly 92 days",
      { ...RANGE, dateField: "updated", to: isoAfter(RANGE.from, 92) },
    ],
    [
      "dates with a UTC offset",
      {
        ...RANGE,
        from: "2026-01-01T00:00:00+07:00",
        to: "2026-01-02T00:00:00-05:00",
      },
    ],
    [
      "a legacy timezone name browsers report",
      { ...RANGE, ...HOURS, timezone: "Asia/Saigon" },
    ],
  ])("accepts %s", (_label, query) => {
    expect(parse(query).success).toBe(true)
  })

  test("the private list body takes Date values, as the RPC sends them", () => {
    const result = listConversationsRequest.safeParse({
      workspaceId: "1",
      dateField: "created",
      from: new Date(RANGE.from),
      to: new Date(RANGE.to),
    })

    expect(result.data).toMatchObject({
      from: new Date(RANGE.from),
      to: new Date(RANGE.to),
    })
  })

  test("the private list body enforces the same rules", () => {
    const result = listConversationsRequest.safeParse({
      workspaceId: "1",
      aiState: "handling",
      orderMarked: true,
      dateField: "updated",
    })

    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual(
      expect.arrayContaining(["aiState", "dateField"]),
    )
  })
})

describe("the private list body shares the same rules", () => {
  test("a violating combination fails on the offending field", () => {
    const result = listConversationsRequest.safeParse({
      workspaceId: "1",
      tagIds: ["1"],
      excludeTagIds: ["1"],
      order: "waitingLongest",
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual(
      expect.arrayContaining(["excludeTagIds", "order"]),
    )
  })

  test("a valid body keeps its filters", () => {
    const result = listConversationsRequest.safeParse({
      workspaceId: "1",
      tagIds: ["1", "1"],
      replyState: "unreplied",
      order: "waitingLongest",
    })

    expect(result.data).toMatchObject({
      tagIds: ["1"],
      order: "waitingLongest",
    })
  })
})
