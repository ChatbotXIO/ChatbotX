// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type CapturedProcedure = {
  route: { method: string; path: string }
  handler?: (...args: any[]) => any
}

const { orpcMock, capturedProcedures, scopes } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []
  const scopes: string[] = []
  const api = {
    route: (config: CapturedProcedure["route"]) => {
      const record: CapturedProcedure = { route: config }
      capturedProcedures.push(record)
      const chain: Record<string, unknown> = {}
      for (const name of ["input", "output", "errors"]) {
        chain[name] = () => chain
      }
      chain.handler = (fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }
      return chain
    },
  }
  return {
    capturedProcedures,
    scopes,
    orpcMock: {
      workspaceTokenAuthAPIForScope: (scope: string) => {
        scopes.push(scope)
        return api
      },
    },
  }
})
vi.mock("@/orpc", () => orpcMock)

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  prepareReply: vi.fn(),
  sendOutgoing: vi.fn(),
  scopeForCaller: vi.fn(),
  senderForCaller: vi.fn(),
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reviewService: {
    list: mocks.list,
    get: mocks.get,
    prepareReply: mocks.prepareReply,
  },
}))
vi.mock("@/features/translation/lib/send-outgoing", () => ({
  sendOutgoing: mocks.sendOutgoing,
}))
vi.mock("@/lib/public-api/member-scope", () => ({
  conversationScopeForCaller: mocks.scopeForCaller,
  resolveSenderForCaller: mocks.senderForCaller,
}))

await import("@/features/reviews/api/public")
const { listReviewsRequest, replyToReviewRequest } = await import(
  "@/features/reviews/schema/public"
)

const cursorOf = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64")

const find = (method: string, path: string) =>
  capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )?.handler
const context = { workspace: { id: "ws-1" } }
const CREATED = new Date("2026-12-01T10:00:00.000Z")

const item = (overrides: Record<string, unknown> = {}) => ({
  id: "11",
  provider: "facebook",
  inboxId: "5",
  inboxConnected: true,
  workspaceId: "ws-1",
  providerReviewKey: "key",
  reviewerExternalId: "psid-1",
  reviewerName: "Ann",
  recommendation: "positive",
  rating: null,
  text: "Great",
  providerCreatedAt: CREATED,
  deletedAt: null,
  createdAt: CREATED,
  createdAtCursor: "2026-12-01T10:00:00.123456Z",
  updatedAt: CREATED,
  conversationCount: 3,
  reviewerContactId: "7",
  reviewerContactInboxId: "8",
  reviewerConversationId: "9",
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.scopeForCaller.mockResolvedValue(undefined)
  mocks.senderForCaller.mockReturnValue(undefined)
})

describe("review routes", () => {
  test("use the inbox scope", () => {
    expect(new Set(scopes)).toEqual(new Set(["inbox"]))
  })

  test("list passes the workspace, the filters and the caller's scope, and shapes the resource", async () => {
    const scope = { chatScope: "assigned", teamIds: ["1"], userId: "2" }
    mocks.scopeForCaller.mockResolvedValue(scope)
    mocks.list.mockResolvedValue({
      data: [item()],
      nextCursor: { createdAt: "2026-12-01T10:00:00.123456Z", id: "11" },
    })

    const result = await find(
      "GET",
      "/v1/reviews",
    )?.({
      context,
      input: {
        inboxIds: ["5"],
        recommendation: "unknown",
        includeDeleted: true,
        limit: 20,
      },
    })

    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        inboxIds: ["5"],
        recommendation: "unknown",
        includeDeleted: true,
        limit: 20,
        scope,
      }),
    )
    expect(result.data[0]).toMatchObject({
      id: "11",
      reviewer: { name: "Ann", contactId: "7" },
      conversationId: "9",
      conversationCount: 3,
      detailsReceived: true,
    })
    expect(JSON.stringify(result.data[0])).not.toContain("workspaceId")
    expect(JSON.stringify(result.data[0])).not.toContain("providerReviewKey")
    expect(typeof result.nextCursor).toBe("string")
  })

  test("a cursor round-trips with microsecond precision", async () => {
    mocks.list.mockResolvedValueOnce({
      data: [],
      nextCursor: { createdAt: "2026-12-01T10:00:00.123456Z", id: "11" },
    })
    const first = await find(
      "GET",
      "/v1/reviews",
    )?.({
      context,
      input: { includeDeleted: false, limit: 1 },
    })
    mocks.list.mockResolvedValueOnce({ data: [], nextCursor: null })

    await find(
      "GET",
      "/v1/reviews",
    )?.({
      context,
      input: { includeDeleted: false, limit: 1, cursor: first.nextCursor },
    })

    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: { createdAt: "2026-12-01T10:00:00.123456Z", id: "11" },
      }),
    )
  })

  test("a tampered cursor is a 400, not page one", async () => {
    await expect(
      find(
        "GET",
        "/v1/reviews",
      )?.({
        context,
        input: { includeDeleted: false, limit: 20, cursor: "garbage" },
      }),
    ).rejects.toMatchObject({ code: "invalidCursor", httpStatusCode: 400 })
    expect(mocks.list).not.toHaveBeenCalled()
  })

  test.each([
    ["not base64 json", "garbage"],
    [
      "a createdAt that is not the repository's text",
      cursorOf({ createdAt: "1", id: "11" }),
    ],
    [
      "a createdAt without microseconds",
      cursorOf({ createdAt: "2026-12-01T10:00:00Z", id: "11" }),
    ],
    [
      "year 0, which PostgreSQL rejects",
      cursorOf({ createdAt: "0000-01-01T00:00:00.000000Z", id: "11" }),
    ],
    [
      "a calendar date that does not exist",
      cursorOf({ createdAt: "2026-13-45T10:00:00.123456Z", id: "11" }),
    ],
    [
      "an id above the bigint range",
      cursorOf({
        createdAt: "2026-12-01T10:00:00.123456Z",
        id: "9999999999999999999",
      }),
    ],
    [
      "an id that is not a number",
      cursorOf({ createdAt: "2026-12-01T10:00:00.123456Z", id: "x" }),
    ],
  ])("a forged cursor (%s) is a 400 before any query", async (_name, cursor) => {
    await expect(
      find(
        "GET",
        "/v1/reviews",
      )?.({
        context,
        input: { includeDeleted: false, limit: 20, cursor },
      }),
    ).rejects.toMatchObject({ code: "invalidCursor", httpStatusCode: 400 })
    expect(mocks.list).not.toHaveBeenCalled()
  })

  test("a review that comment events created reports detailsReceived false", async () => {
    mocks.get.mockResolvedValue(
      item({
        reviewerName: null,
        recommendation: null,
        text: null,
        providerCreatedAt: null,
        reviewerContactId: null,
        reviewerConversationId: null,
      }),
    )

    const result = await find(
      "GET",
      "/v1/reviews/{id}",
    )?.({
      context,
      input: { id: "11" },
    })

    expect(result).toMatchObject({
      detailsReceived: false,
      conversationId: null,
      reviewer: { name: null, contactId: null },
    })
  })

  test("get is a 404 for a review of another workspace or outside the member's scope", async () => {
    mocks.get.mockResolvedValue(null)

    await expect(
      find("GET", "/v1/reviews/{id}")?.({ context, input: { id: "99" } }),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
    expect(mocks.get).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "99",
      scope: undefined,
    })
  })
})

describe("reviews.reply", () => {
  const rootCreatedAt = new Date("2026-12-01T09:00:00.000Z")
  const target = {
    review: item(),
    conversation: { id: "9", workspaceId: "ws-1" },
    contactInbox: { id: "8", inboxId: "5" },
    root: { id: "500", createdAt: rootCreatedAt },
  }

  beforeEach(() => {
    mocks.prepareReply.mockResolvedValue(target)
    mocks.sendOutgoing.mockResolvedValue({ id: "600" })
  })

  test("queues a comment reply to the review message through the reviewer's contact inbox", async () => {
    const result = await find(
      "POST",
      "/v1/reviews/{id}/reply",
    )?.({
      context,
      input: { id: "11", text: "Thank you", mediaLibraryFileId: "42" },
    })

    expect(mocks.prepareReply).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "11",
      scope: undefined,
    })
    expect(mocks.sendOutgoing).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversation: { id: "9", workspaceId: "ws-1" },
      contactInbox: { id: "8", inboxId: "5" },
      input: {
        text: "Thank you",
        mediaFileId: "42",
        replyToMessageId: "500",
        replyToMessageCreatedAt: rootCreatedAt,
        translate: false,
      },
      sendFrom: "api",
    })
    expect(result).toEqual({ id: "600" })
  })

  test("a text-only reply sends no media key, and a member's reply is attributed to them", async () => {
    mocks.senderForCaller.mockReturnValue({ id: "user-1" })

    await find(
      "POST",
      "/v1/reviews/{id}/reply",
    )?.({
      context,
      input: { id: "11", text: "Thanks" },
    })

    const sent = mocks.sendOutgoing.mock.calls[0]?.[0]
    expect(sent.input).not.toHaveProperty("mediaFileId")
    expect(sent.user).toEqual({ id: "user-1" })
  })

  test("a review that cannot be replied to queues nothing", async () => {
    mocks.prepareReply.mockRejectedValue(
      Object.assign(new Error("gone"), {
        code: "reviewUnavailable",
        httpStatusCode: 409,
      }),
    )

    await expect(
      find(
        "POST",
        "/v1/reviews/{id}/reply",
      )?.({
        context,
        input: { id: "11", text: "Thanks" },
      }),
    ).rejects.toMatchObject({ code: "reviewUnavailable" })
    expect(mocks.sendOutgoing).not.toHaveBeenCalled()
  })
})

describe("review request schemas", () => {
  test("a reply needs text or an image", () => {
    expect(replyToReviewRequest.safeParse({ id: "1" }).success).toBe(false)
    expect(replyToReviewRequest.safeParse({ id: "1", text: "" }).success).toBe(
      false,
    )
    expect(
      replyToReviewRequest.safeParse({ id: "1", text: "x".repeat(8001) })
        .success,
    ).toBe(false)
    expect(
      replyToReviewRequest.safeParse({ id: "1", text: "ok" }).success,
    ).toBe(true)
    expect(
      replyToReviewRequest.safeParse({ id: "1", mediaLibraryFileId: "3" })
        .success,
    ).toBe(true)
  })

  test("list reads query strings: booleans, a single inbox id, bounded limit and offset-bearing instants", () => {
    const parsed = listReviewsRequest.parse({
      includeDeleted: "false",
      inboxIds: "5",
      limit: "50",
      from: "2026-12-01T00:00:00+07:00",
    })
    expect(parsed.includeDeleted).toBe(false)
    expect(parsed.inboxIds).toEqual(["5"])
    expect(parsed.limit).toBe(50)
    expect(parsed.from).toEqual(new Date("2026-11-30T17:00:00.000Z"))
    expect(listReviewsRequest.parse({}).limit).toBe(20)
  })

  test.each([
    { limit: 0 },
    { limit: 101 },
    { recommendation: "neutral" },
    { from: "2026-12-01T00:00:00" },
    { from: "2026-12-02T00:00:00Z", to: "2026-12-01T00:00:00Z" },
    { from: "2026-12-01T00:00:00Z", to: "2026-12-01T00:00:00Z" },
    { inboxIds: Array.from({ length: 51 }, (_, i) => String(i + 1)) },
    { inboxIds: ["abc"] },
  ])("list refuses %j", (input) => {
    expect(listReviewsRequest.safeParse(input).success).toBe(false)
  })
})

describe("review list boundaries", () => {
  const inboxIdsOf = (count: number): string[] =>
    Array.from({ length: count }, (_, index) => String(index + 1))
  const FROM = "2026-03-01T00:00:00Z"

  test.each([
    [1, 1],
    [20, 20],
    [99, 99],
    [100, 100],
    ["1", 1],
    ["100", 100],
    [undefined, 20],
  ])("limit %j is accepted as %j", (limit, expected) => {
    expect(listReviewsRequest.parse({ limit }).limit).toBe(expected)
  })

  test.each([
    [0],
    [-1],
    [101],
    [1.5],
    ["1.5"],
    [""],
    [null],
    ["abc"],
    ["Infinity"],
    [Number.MAX_SAFE_INTEGER + 1],
  ])("limit %j is refused", (limit) => {
    expect(listReviewsRequest.safeParse({ limit }).success).toBe(false)
  })

  test("inboxIds: none, one, fifty and fifty-one", () => {
    expect(listReviewsRequest.parse({}).inboxIds).toBeUndefined()
    expect(listReviewsRequest.parse({ inboxIds: [] }).inboxIds).toBeUndefined()
    expect(listReviewsRequest.parse({ inboxIds: "" }).inboxIds).toBeUndefined()
    expect(listReviewsRequest.parse({ inboxIds: "5" }).inboxIds).toEqual(["5"])
    expect(
      listReviewsRequest.parse({ inboxIds: inboxIdsOf(50) }).inboxIds,
    ).toHaveLength(50)
    expect(
      listReviewsRequest.safeParse({ inboxIds: inboxIdsOf(51) }).success,
    ).toBe(false)
  })

  test("inboxIds counts distinct values: duplicates collapse before the cap", () => {
    const parsed = listReviewsRequest.parse({
      inboxIds: [...inboxIdsOf(50), "1", "1"],
    })

    expect(parsed.inboxIds).toHaveLength(50)
  })

  test.each([
    [""],
    ["-1"],
    ["1.5"],
    [" 1"],
    ["abc"],
    [1],
    [null],
  ])("an inbox id of %j is refused", (id) => {
    expect(listReviewsRequest.safeParse({ inboxIds: [id] }).success).toBe(false)
  })

  test.each([
    ["0"],
    ["007"],
    ["9".repeat(18)],
  ])("an inbox id of %j is accepted (unknown and foreign ids are not a validation matter)", (id) => {
    expect(listReviewsRequest.safeParse({ inboxIds: [id] }).success).toBe(true)
  })

  // The column is a bigint and the repository passes the id straight to it, so
  // a value past the bigint range is a database error, not an empty page.
  // `conversations.list` bounds the same ids at 18 digits (`zodBigintIdAsString`).
  test.each([
    ["9".repeat(19)],
    ["9".repeat(20)],
  ])("an inbox id of %j past the bigint range is refused before the query", (id) => {
    expect(listReviewsRequest.safeParse({ inboxIds: [id] }).success).toBe(false)
  })

  test.each([
    ["positive"],
    ["negative"],
    ["unknown"],
  ])("recommendation %s is accepted", (recommendation) => {
    expect(listReviewsRequest.parse({ recommendation }).recommendation).toBe(
      recommendation,
    )
  })

  test.each([
    [""],
    ["Positive"],
    ["neutral"],
    [null],
    [1],
  ])("recommendation %j is refused", (recommendation) => {
    expect(listReviewsRequest.safeParse({ recommendation }).success).toBe(false)
  })

  test.each([
    [true, true],
    [false, false],
    ["true", true],
    ["false", false],
    [undefined, false],
  ])("includeDeleted %j reads as %j", (includeDeleted, expected) => {
    expect(listReviewsRequest.parse({ includeDeleted }).includeDeleted).toBe(
      expected,
    )
  })

  test.each([
    ["1"],
    ["0"],
    ["TRUE"],
    [""],
    [null],
    [1],
    ["yes"],
  ])("includeDeleted %j is refused", (includeDeleted) => {
    expect(listReviewsRequest.safeParse({ includeDeleted }).success).toBe(false)
  })

  test("from and to are independent, and neither has a length limit", () => {
    expect(listReviewsRequest.safeParse({ from: FROM }).success).toBe(true)
    expect(
      listReviewsRequest.safeParse({ to: "2026-03-02T00:00:00Z" }).success,
    ).toBe(true)
    expect(
      listReviewsRequest.safeParse({ from: FROM, to: "2028-03-01T00:00:00Z" })
        .success,
    ).toBe(true)
  })

  test("the range is half open on the instant: equal instants in different offsets are empty", () => {
    const result = listReviewsRequest.safeParse({
      from: "2026-03-01T01:00:00+01:00",
      to: "2026-03-01T00:00:00Z",
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(["from"])
  })

  test("a one-millisecond range is allowed", () => {
    expect(
      listReviewsRequest.safeParse({
        from: "2026-03-01T00:00:00.000Z",
        to: "2026-03-01T00:00:00.001Z",
      }).success,
    ).toBe(true)
  })

  test.each([
    ["no offset", "2026-03-01T00:00:00"],
    ["a date only", "2026-03-01"],
    ["a non-existent day", "2026-02-30T00:00:00Z"],
    ["a non-leap Feb 29", "2026-02-29T00:00:00Z"],
    ["an empty string", ""],
    ["null", null],
    ["a number", 1_772_323_200_000],
  ])("from with %s is refused", (_label, from) => {
    expect(listReviewsRequest.safeParse({ from }).success).toBe(false)
  })

  test("a leap day is accepted", () => {
    expect(
      listReviewsRequest.safeParse({ from: "2028-02-29T00:00:00Z" }).success,
    ).toBe(true)
  })

  test.each([
    ["an empty string", ""],
    ["an opaque string (decoded by the handler)", "x"],
  ])("cursor %s passes the schema; the handler decides", (_label, cursor) => {
    expect(listReviewsRequest.safeParse({ cursor }).success).toBe(true)
  })

  test("an empty cursor starts at the first page and reads no cursor", async () => {
    mocks.list.mockResolvedValueOnce({ data: [], nextCursor: null })

    await find(
      "GET",
      "/v1/reviews",
    )?.({ context, input: { includeDeleted: false, limit: 20, cursor: "" } })

    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: undefined }),
    )
  })

  test.each([
    ["the largest bigint id", "9223372036854775807", true],
    ["one above the largest bigint id", "9223372036854775808", false],
    ["id zero", "0", false],
    ["an id with a leading zero", "007", false],
    ["a negative id", "-1", false],
    ["a decimal id", "1.5", false],
  ])("a cursor with %s: accepted is %s", async (_label, id, accepted) => {
    mocks.list.mockResolvedValueOnce({ data: [], nextCursor: null })
    const cursor = cursorOf({ createdAt: "2026-12-01T10:00:00.123456Z", id })

    const call = find(
      "GET",
      "/v1/reviews",
    )?.({ context, input: { includeDeleted: false, limit: 20, cursor } })

    if (accepted) {
      await expect(call).resolves.toBeDefined()
    } else {
      await expect(call).rejects.toMatchObject({ code: "invalidCursor" })
      expect(mocks.list).not.toHaveBeenCalled()
    }
  })

  test("a cursor with extra fields is read for the two it needs", async () => {
    mocks.list.mockResolvedValueOnce({ data: [], nextCursor: null })
    const cursor = cursorOf({
      createdAt: "2026-12-01T10:00:00.123456Z",
      id: "11",
      extra: "ignored",
    })

    await find(
      "GET",
      "/v1/reviews",
    )?.({ context, input: { includeDeleted: false, limit: 20, cursor } })

    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: { createdAt: "2026-12-01T10:00:00.123456Z", id: "11" },
      }),
    )
  })

  test("the filters reach the service as parsed, in the caller's workspace", async () => {
    mocks.list.mockResolvedValueOnce({ data: [], nextCursor: null })
    const input = listReviewsRequest.parse({
      inboxIds: ["5", "5", "6"],
      recommendation: "negative",
      includeDeleted: "true",
      from: "2026-03-01T00:00:00+07:00",
      to: "2026-03-02T00:00:00+07:00",
      limit: "100",
    })

    await find("GET", "/v1/reviews")?.({ context, input })

    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        inboxIds: ["5", "6"],
        recommendation: "negative",
        includeDeleted: true,
        from: new Date("2026-02-28T17:00:00.000Z"),
        to: new Date("2026-03-01T17:00:00.000Z"),
        limit: 100,
      }),
    )
  })
})
