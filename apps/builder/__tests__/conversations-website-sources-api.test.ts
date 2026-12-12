// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
  listDictionary,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  listDictionary: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationMemberScope: {
    resolve: vi.fn(),
    allows: () => true,
    where: () => undefined,
  },
  conversationService: {},
  contactActivityTextReferenceService: { list: listDictionary },
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
  resolveTenantSettings: vi
    .fn()
    .mockResolvedValue({ storageUrl: "https://storage.example.com" }),
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({ assertApiNotRateLimited }))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/lib/workspace-quota", () => ({ assertWorkspaceNotBlocked: vi.fn() }))
vi.mock("@/env", () => ({ isCloud: () => true }))
// `@/orpc` also exports `authorizedAPI`, which pulls in the full better-auth
// stack: irrelevant here and unsafe to initialize in a unit test.
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUserId: vi.fn() }))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))

const { call } = await import("@orpc/server")
const { conversationsPublicRouter } = await import(
  "../src/features/conversations/api/public"
)

const TOKEN = "cbx_ws_fixture"

const authResult = (scopes: string[] | null) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission: "full" as const, scopes },
})

const invoke = (input: Record<string, unknown>) =>
  call(conversationsPublicRouter.listWebsiteSources, input as never, {
    context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
  })

/** The dictionary as the repository serves it: id order, keyset by `afterId`, bounded by `limit`. */
const serveDictionary = (rows: { id: string; value: string }[]) =>
  listDictionary.mockImplementation(
    async ({ afterId, limit }: { afterId?: string; limit: number }) =>
      rows
        .filter((row) => !afterId || BigInt(row.id) > BigInt(afterId))
        .slice(0, limit)
        .map((row) => ({ ...row, referenceType: "webPage" })),
  )

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
  findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
  listDictionary.mockResolvedValue([])
})

describe("conversations.listWebsiteSources", () => {
  test("a token without the inbox scope is denied and nothing is read", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(invoke({ referenceType: "webPage" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'inbox' scope",
    })
    expect(listDictionary).not.toHaveBeenCalled()
  })

  test.each([
    ["an inbox-scoped token", ["inbox"]],
    ["an unrestricted token", null],
  ])("%s lists the dictionary", async (_name, scopes) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(scopes))

    await expect(invoke({ referenceType: "webPage" })).resolves.toEqual({
      data: [],
      nextCursor: null,
    })
  })

  test("reads the token's own workspace, whatever the input names", async () => {
    await invoke({ referenceType: "webParam", workspaceId: "ws-other" })

    expect(listDictionary).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        referenceType: "webParam",
      }),
    )
  })

  test("the search reaches the dictionary as typed, wildcards included", async () => {
    await invoke({ referenceType: "webPage", search: "50%_off\\" })

    expect(listDictionary).toHaveBeenCalledWith(
      expect.objectContaining({ search: "50%_off\\" }),
    )
  })

  test("a page is cut at perPage and a cursor walks to the end without a repeat", async () => {
    serveDictionary(
      Array.from({ length: 5 }, (_, index) => ({
        id: String(100 + index),
        value: `https://a.test/${index}`,
      })),
    )

    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = (await invoke({
        referenceType: "webPage",
        perPage: 2,
        cursor,
      })) as { data: { value: string }[]; nextCursor: string | null }
      seen.push(...page.data.map((row) => row.value))
      cursor = page.nextCursor ?? undefined
      pages += 1
    } while (cursor && pages < 10)

    expect(seen).toEqual(
      [0, 1, 2, 3, 4].map((index) => `https://a.test/${index}`),
    )
    expect(pages).toBe(3)
  })

  test("the last full page has no next cursor", async () => {
    serveDictionary([
      { id: "1", value: "https://a.test/1" },
      { id: "2", value: "https://a.test/2" },
    ])

    await expect(
      invoke({ referenceType: "webPage", perPage: 2 }),
    ).resolves.toMatchObject({ nextCursor: null })
  })

  test("asks for one row more than the page, at the default and at the most", async () => {
    await invoke({ referenceType: "webPage" })
    await invoke({ referenceType: "webPage", perPage: 100 })

    expect(listDictionary.mock.calls.map(([request]) => request.limit)).toEqual(
      [51, 101],
    )
  })

  test.each([
    ["more than the most per page", { perPage: 101 }],
    ["no per-page below one", { perPage: 0 }],
    ["a reference type that is not stored", { referenceType: "flow" }],
    ["a search longer than any stored page", { search: "x".repeat(401) }],
  ])("rejects %s before reading", async (_name, extra) => {
    await expect(
      invoke({ referenceType: "webPage", ...extra }),
    ).rejects.toThrow()
    expect(listDictionary).not.toHaveBeenCalled()
  })

  test("a reference type is required", async () => {
    await expect(invoke({})).rejects.toThrow()
    expect(listDictionary).not.toHaveBeenCalled()
  })

  test.each([
    ["not base64 json", "%%%"],
    ["json without an id", Buffer.from("{}").toString("base64")],
    [
      "an id that is not a number",
      Buffer.from('{"id":"x"}').toString("base64"),
    ],
  ])("a cursor that is %s is an invalid cursor and reads nothing", async (_name, cursor) => {
    await expect(
      invoke({ referenceType: "webPage", cursor }),
    ).rejects.toMatchObject({ code: "invalidCursor", status: 400 })
    expect(listDictionary).not.toHaveBeenCalled()
  })
})

describe("conversations.listWebsiteSources boundaries", () => {
  const cursorOf = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString("base64")

  test.each([
    [1, 2],
    [2, 3],
    [99, 100],
    [100, 101],
    ["100", 101],
    [null, 51],
    [undefined, 51],
  ])("perPage %j asks the dictionary for %i rows (one more than the page)", async (perPage, asked) => {
    await invoke({ referenceType: "webPage", perPage })

    expect(listDictionary.mock.calls[0]?.[0].limit).toBe(asked)
  })

  test.each([
    [-1],
    [1.5],
    ["1.5"],
    [""],
    ["abc"],
    ["Infinity"],
    [Number.MAX_SAFE_INTEGER + 1],
    [{}],
  ])("perPage %j is refused before any read", async (perPage) => {
    await expect(
      invoke({ referenceType: "webPage", perPage }),
    ).rejects.toThrow()
    expect(listDictionary).not.toHaveBeenCalled()
  })

  test.each([
    [""],
    [null],
    ["WebPage"],
    ["web_page"],
    ["page"],
    [1],
    [{}],
  ])("referenceType %j is refused before any read", async (referenceType) => {
    await expect(invoke({ referenceType })).rejects.toThrow()
    expect(listDictionary).not.toHaveBeenCalled()
  })

  test.each([
    ["webPage"],
    ["webParam"],
  ])("referenceType %s reaches the dictionary as asked", async (referenceType) => {
    await invoke({ referenceType })

    expect(listDictionary).toHaveBeenCalledWith(
      expect.objectContaining({ referenceType }),
    )
  })

  test.each([
    ["400 characters", "x".repeat(400)],
    ["a blank search", "   "],
    ["an empty search", ""],
    ["a unicode host", "https://bücher.de/x"],
    ["escaped wildcards", "50\\%_%"],
    ["mixed case", "HTTPS://A.Test/Path"],
  ])("a search of %s passes the schema and is forwarded as typed", async (_label, search) => {
    await invoke({ referenceType: "webPage", search })

    expect(listDictionary).toHaveBeenCalledWith(
      expect.objectContaining({ search }),
    )
  })

  test("a search of 401 characters is refused; 400 multi-byte characters are not", async () => {
    await expect(
      invoke({ referenceType: "webPage", search: "x".repeat(401) }),
    ).rejects.toThrow()
    await expect(
      invoke({ referenceType: "webPage", search: "é".repeat(400) }),
    ).resolves.toBeDefined()
  })

  test.each([
    ["an id above the 18-digit bound", cursorOf({ id: "9".repeat(19) })],
    ["a negative id", cursorOf({ id: "-1" })],
    ["a decimal id", cursorOf({ id: "1.5" })],
    ["a numeric id (not text)", cursorOf({ id: 5 })],
    ["null", cursorOf(null)],
    ["an array", cursorOf([1])],
  ])("a cursor with %s is an invalid cursor and reads nothing", async (_label, cursor) => {
    await expect(
      invoke({ referenceType: "webPage", cursor }),
    ).rejects.toMatchObject({ code: "invalidCursor", status: 400 })
    expect(listDictionary).not.toHaveBeenCalled()
  })

  test("an empty cursor starts at the first page", async () => {
    await invoke({ referenceType: "webPage", cursor: "" })

    expect(listDictionary.mock.calls[0]?.[0].afterId).toBeUndefined()
  })

  test("a cursor of a deleted or foreign row still reads on from its id", async () => {
    serveDictionary([
      { id: "10", value: "https://a.test/10" },
      { id: "30", value: "https://a.test/30" },
    ])

    const page = (await invoke({
      referenceType: "webPage",
      cursor: cursorOf({ id: "20" }),
    })) as { data: { id: string }[] }

    expect(page.data.map((row) => row.id)).toEqual(["30"])
  })

  test("a page of the maximum size with exactly one row more has a next cursor, with none more it has not", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({
      id: String(index + 1),
      value: `https://a.test/${index}`,
    }))
    serveDictionary(rows)
    const full = (await invoke({
      referenceType: "webPage",
      perPage: 100,
    })) as { data: unknown[]; nextCursor: string | null }
    serveDictionary(rows.slice(0, 100))
    const last = (await invoke({
      referenceType: "webPage",
      perPage: 100,
    })) as { data: unknown[]; nextCursor: string | null }

    expect(full.data).toHaveLength(100)
    expect(full.nextCursor).not.toBeNull()
    expect(last.data).toHaveLength(100)
    expect(last.nextCursor).toBeNull()
  })
})
