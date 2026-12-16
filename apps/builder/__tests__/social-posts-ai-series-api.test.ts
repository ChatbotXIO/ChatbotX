// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: unknown) => Promise<unknown>
type Captured = {
  errors?: Record<string, unknown>
  handler?: Handler
  input?: { safeParse: (value: unknown) => SafeParse }
  method: string
  path: string
  scope?: string
  use: unknown[]
}
type SafeParse = {
  error?: { issues: { message: string }[] }
  success: boolean
}

const mocks = vi.hoisted(() => {
  const publicRoutes: Captured[] = []
  const privateRoutes: Captured[] = []
  return {
    assertNotBlocked: vi.fn(),
    privateRoutes,
    publicRoutes,
    resolveDestinations: vi.fn(),
    resolvePostAiModel: vi.fn(),
    scopes: [] as string[],
    series: {
      create: vi.fn(),
      end: vi.fn(),
      get: vi.fn(),
      list: vi.fn(),
      listRuns: vi.fn(),
      pause: vi.fn(),
      replayOf: vi.fn(),
      resume: vi.fn(),
      update: vi.fn(),
    },
  }
})

vi.mock("@chatbotx.io/business", () => ({
  aiSeriesService: mocks.series,
  resolveDestinations: mocks.resolveDestinations,
  resolvePostAiModel: mocks.resolvePostAiModel,
}))
vi.mock("@/lib/workspace-quota", () => ({
  assertWorkspaceNotBlocked: mocks.assertNotBlocked,
}))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: { kind: "authorized" },
  workspacePermissionMiddleware: (key: string) => ({ key, kind: "permission" }),
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnChangingAiSeries: { aiSeries: true },
  possibleErrorsOnFindingResource: {},
  possibleErrorsOnListingResource: {},
}))
vi.mock("@/orpc", () => {
  const makeProcedure = (
    config: { method: string; path: string },
    into: Captured[],
    scope?: string,
  ) => {
    const entry: Captured = {
      method: config.method,
      path: config.path,
      scope,
      use: [],
    }
    const chain = {
      errors: vi.fn((map: Record<string, unknown>) => {
        entry.errors = map
        return chain
      }),
      handler: vi.fn((handler: Handler) => {
        entry.handler = handler
        return { handler }
      }),
      input: vi.fn((schema: Captured["input"]) => {
        entry.input = schema
        return chain
      }),
      output: vi.fn(() => chain),
      use: vi.fn((middleware: unknown) => {
        entry.use.push(middleware)
        return chain
      }),
    }
    into.push(entry)
    return chain
  }
  return {
    authorizedAPI: {
      route: (config: { method: string; path: string }) =>
        makeProcedure(config, mocks.privateRoutes),
    },
    workspaceTokenAuthAPIForScope: (scope: string) => ({
      route: (config: { method: string; path: string }) =>
        makeProcedure(config, mocks.publicRoutes, scope),
    }),
  }
})

const { socialPostsAiSeriesPublicRouter } = await import(
  "@/features/social-posts/api/ai-series-public"
)
const { socialPostsAiSeriesAPIs } = await import(
  "@/features/social-posts/api/ai-series-private"
)

const workspace = { id: "w1", ownerId: "o1", timezone: "Asia/Ho_Chi_Minh" }
const call = async (path: string, method: string, args: object) => {
  const route = mocks.publicRoutes.find(
    (entry) => entry.path === path && entry.method === method,
  )
  if (!route?.handler) {
    throw new Error(`no route ${method} ${path}`)
  }
  return await route.handler({ context: { workspace }, ...args })
}
const parse = (path: string, method: string, value: unknown): SafeParse => {
  const route = mocks.publicRoutes.find(
    (entry) => entry.path === path && entry.method === method,
  )
  if (!route?.input) {
    throw new Error(`no input ${method} ${path}`)
  }
  return route.input.safeParse(value)
}
const messages = (result: SafeParse) =>
  (result.error?.issues ?? []).map((issue) => issue.message).join(" | ")

const SERIES = "/v1/posts/ai/series"
const schedule = { kind: "daily", time: "09:00" }
const valid = { schedule, topic: "weekly coffee tips" }

beforeEach(() => {
  for (const mock of [
    mocks.assertNotBlocked,
    mocks.resolveDestinations,
    mocks.resolvePostAiModel,
    ...Object.values(mocks.series),
  ]) {
    mock.mockReset()
  }
  mocks.resolveDestinations.mockResolvedValue(["d1"])
  mocks.series.replayOf.mockResolvedValue(null)
})

describe("createAiSeries", () => {
  test("with only topic and schedule it uses the workspace zone, resolves destinations and returns the next runs", async () => {
    const slots = [1, 2, 3].map((day) => new Date(`2026-12-0${day}T02:00:00Z`))
    mocks.series.create.mockResolvedValue({ id: "s1", upcoming: slots })

    const result = await call(SERIES, "POST", { input: valid })

    expect(mocks.resolveDestinations).toHaveBeenCalledWith({
      destinations: undefined,
      workspaceId: "w1",
    })
    expect(mocks.series.create).toHaveBeenCalledWith({
      createdById: null,
      createdVia: "api",
      destinationIds: ["d1"],
      idempotencyKey: undefined,
      schedule,
      timezone: "Asia/Ho_Chi_Minh",
      topic: "weekly coffee tips",
      workspaceId: "w1",
    })
    expect(result).toEqual({
      id: "s1",
      nextRuns: slots.map((slot) => slot.toISOString()),
    })
  })

  test.each([
    ["an empty topic", { ...valid, topic: "  " }, "Fix: send a topic"],
    [
      "a topic over 300 characters",
      { ...valid, topic: "x".repeat(301) },
      "Fix: shorten the topic",
    ],
    [
      "a monthly schedule",
      { ...valid, schedule: { kind: "monthly", monthDay: 1, time: "09:00" } },
      "Fix: use kind daily, weekdays or dates; for monthly, list the dates",
    ],
    [
      "empty weekdays",
      { ...valid, schedule: { kind: "weekdays", time: "09:00", weekdays: [] } },
      "Fix: pick at least one weekday (0 = Sunday)",
    ],
    [
      "duplicate dates",
      {
        ...valid,
        schedule: {
          dates: ["2026-12-24", "2026-12-24"],
          kind: "dates",
          time: "09:00",
        },
      },
      "Fix: remove the repeated date",
    ],
    [
      "more than 60 dates",
      {
        ...valid,
        schedule: {
          dates: Array.from(
            { length: 61 },
            (_, index) =>
              `2027-${String(1 + Math.floor(index / 28)).padStart(2, "0")}-${String(1 + (index % 28)).padStart(2, "0")}`,
          ),
          kind: "dates",
          time: "09:00",
        },
      },
      "Fix: list at most 60 dates",
    ],
    [
      "a weekday twice",
      {
        ...valid,
        schedule: { kind: "weekdays", time: "09:00", weekdays: [1, 1] },
      },
      "Fix: list each weekday once",
    ],
    [
      "a weekday outside 0 to 6",
      {
        ...valid,
        schedule: { kind: "weekdays", time: "09:00", weekdays: [7] },
      },
      "Fix: weekdays are numbers from 0 (Sunday) to 6 (Saturday)",
    ],
    [
      "an empty destinations list",
      { ...valid, destinations: [] },
      "Fix: send at least one destination",
    ],
  ])("refuses %s with a 422 shaped input error", (_name, body, hint) => {
    const result = parse(SERIES, "POST", body)

    expect(result.success).toBe(false)
    expect(messages(result)).toContain(hint)
  })

  test("a destination of another workspace stops before anything is made", async () => {
    mocks.resolveDestinations.mockRejectedValue(new Error("notFound"))

    await expect(
      call(SERIES, "POST", { input: { ...valid, destinations: ["999"] } }),
    ).rejects.toThrow("notFound")
    expect(mocks.series.create).not.toHaveBeenCalled()
  })

  test("no writing AI connected stops before anything is made", async () => {
    mocks.resolvePostAiModel.mockRejectedValue(new Error("aiNotConnected"))

    await expect(call(SERIES, "POST", { input: valid })).rejects.toThrow(
      "aiNotConnected",
    )
    expect(mocks.series.create).not.toHaveBeenCalled()
  })

  test("a repeated key is answered first: no destinations are resolved and no AI is needed", async () => {
    const slot = new Date("2026-12-02T02:00:00Z")
    mocks.series.replayOf.mockResolvedValue({ id: "s1", upcoming: [slot] })
    mocks.resolveDestinations.mockRejectedValue(new Error("noDestinationReady"))
    mocks.resolvePostAiModel.mockRejectedValue(new Error("aiNotConnected"))

    const result = await call(SERIES, "POST", {
      input: { ...valid, idempotencyKey: "k1" },
    })

    expect(mocks.series.replayOf).toHaveBeenCalledWith({
      idempotencyKey: "k1",
      schedule,
      timezone: "Asia/Ho_Chi_Minh",
      topic: "weekly coffee tips",
      workspaceId: "w1",
    })
    expect(result).toEqual({ id: "s1", nextRuns: [slot.toISOString()] })
    expect(mocks.resolveDestinations).not.toHaveBeenCalled()
    expect(mocks.series.create).not.toHaveBeenCalled()
  })

  test("named destinations reach the replay check as they were sent, unresolved, so a page renamed since still replays", async () => {
    mocks.series.replayOf.mockResolvedValue({ id: "s1", upcoming: [] })
    mocks.resolveDestinations.mockRejectedValue(
      new Error("destinationUnmatched"),
    )

    await call(SERIES, "POST", {
      input: { ...valid, destinations: ["page"], idempotencyKey: "k1" },
    })
    await call(SERIES, "POST", {
      input: { ...valid, idempotencyKey: "k1" },
    })

    expect(mocks.series.replayOf.mock.calls[0]?.[0]).toMatchObject({
      destinations: ["page"],
    })
    expect(
      mocks.series.replayOf.mock.calls[1]?.[0].destinations,
    ).toBeUndefined()
    expect(mocks.resolveDestinations).not.toHaveBeenCalled()
  })

  test("the same key with another request is a conflict and nothing is made", async () => {
    mocks.series.replayOf.mockRejectedValue(new Error("socialPostKeyConflict"))

    await expect(
      call(SERIES, "POST", { input: { ...valid, idempotencyKey: "k1" } }),
    ).rejects.toThrow("socialPostKeyConflict")
    expect(mocks.series.create).not.toHaveBeenCalled()
  })

  test("a new key goes the whole way and is passed on", async () => {
    mocks.series.create.mockResolvedValue({ id: "s2", upcoming: [] })

    await call(SERIES, "POST", { input: { ...valid, idempotencyKey: "k2" } })

    expect(mocks.series.create).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "k2" }),
    )
  })

  test("a blocked workspace is refused before the AI is looked at", async () => {
    mocks.assertNotBlocked.mockRejectedValue(new Error("workspaceBlocked"))

    await expect(call(SERIES, "POST", { input: valid })).rejects.toThrow(
      "workspaceBlocked",
    )
    expect(mocks.resolvePostAiModel).not.toHaveBeenCalled()
  })
})

describe("the other procedures", () => {
  test("every public procedure needs the posts scope", () => {
    expect(mocks.publicRoutes.length).toBe(
      Object.keys(socialPostsAiSeriesPublicRouter).length,
    )
    expect(new Set(mocks.publicRoutes.map((route) => route.scope))).toEqual(
      new Set(["posts"]),
    )
  })

  test("end passes the call on, so ending an ended series answers with its state", async () => {
    mocks.series.end.mockResolvedValue({ id: "s1", state: "ended" })

    const result = await call(`${SERIES}/{id}`, "DELETE", {
      input: { id: "s1" },
    })

    expect(mocks.series.end).toHaveBeenCalledWith({
      id: "s1",
      workspaceId: "w1",
    })
    expect(mocks.assertNotBlocked).not.toHaveBeenCalled()
    expect(result).toEqual({ id: "s1", state: "ended" })
  })

  test("pause and end stay open in an expired workspace; update and resume are refused", async () => {
    mocks.assertNotBlocked.mockRejectedValue(new Error("blocked"))
    mocks.series.pause.mockResolvedValue({})
    mocks.series.end.mockResolvedValue({})

    await call(`${SERIES}/{id}/pause`, "POST", { input: { id: "s1" } })
    await call(`${SERIES}/{id}`, "DELETE", { input: { id: "s1" } })
    await expect(
      call(`${SERIES}/{id}/resume`, "POST", { input: { id: "s1" } }),
    ).rejects.toThrow("blocked")
    await expect(
      call(`${SERIES}/{id}`, "PATCH", { input: { id: "s1", topic: "new" } }),
    ).rejects.toThrow("blocked")
  })

  test("update resolves new destinations and sends only what changed", async () => {
    mocks.series.update.mockResolvedValue({})

    await call(`${SERIES}/{id}`, "PATCH", {
      input: { destinations: ["page"], id: "s1" },
    })

    expect(mocks.series.update).toHaveBeenCalledWith({
      destinationIds: ["d1"],
      id: "s1",
      schedule: undefined,
      topic: undefined,
      workspaceId: "w1",
    })
  })

  test("runs and list pass the cursor and the limit on", async () => {
    mocks.series.listRuns.mockResolvedValue({ items: [] })
    mocks.series.list.mockResolvedValue({ items: [] })
    const cursor = { id: "9", occurrenceAt: "2026-12-01T02:00:00.000Z" }

    await call(`${SERIES}/{id}/runs`, "GET", {
      input: { cursor, id: "s1", limit: 5 },
    })
    await call(SERIES, "GET", { input: { cursor: "7", limit: 2 } })

    expect(mocks.series.listRuns).toHaveBeenCalledWith({
      cursor,
      id: "s1",
      limit: 5,
      workspaceId: "w1",
    })
    expect(mocks.series.list).toHaveBeenCalledWith({
      cursor: "7",
      limit: 2,
      workspaceId: "w1",
    })
  })

  test("a list cursor that is not an id is a 422, not a database error", () => {
    expect(parse(SERIES, "GET", { cursor: "not-an-id" }).success).toBe(false)
    expect(parse(SERIES, "GET", { cursor: "123456789" }).success).toBe(true)
  })

  test("an update that names nothing to change is refused with a fix", () => {
    const result = parse(`${SERIES}/{id}`, "PATCH", { id: "1" })

    expect(result.success).toBe(false)
    expect(messages(result)).toContain(
      "Fix: send topic, schedule, destinations or language",
    )
    expect(
      parse(`${SERIES}/{id}`, "PATCH", { id: "1", topic: "new" }).success,
    ).toBe(true)
  })

  test("the runs page size is bounded", () => {
    expect(
      parse(`${SERIES}/{id}/runs`, "GET", { id: "1", limit: 101 }).success,
    ).toBe(false)
    expect(parse(SERIES, "GET", { limit: 51 }).success).toBe(false)
  })
})

describe("the private procedures", () => {
  test("create records the member and calls the same operation", async () => {
    mocks.series.create.mockResolvedValue({ id: "s1", upcoming: [] })
    const route = mocks.privateRoutes.find(
      (entry) => entry.method === "POST" && entry.path.endsWith("/series"),
    )

    await route?.handler?.({
      context: { user: { id: "u1" }, workspace },
      input: { ...valid, workspaceId: "w1" },
    })

    expect(mocks.series.create).toHaveBeenCalledWith(
      expect.objectContaining({ createdById: "u1", createdVia: "ui" }),
    )
    expect(route?.use).toContainEqual({ key: "broadcast", kind: "permission" })
  })

  test("there is one private procedure for each public one", () => {
    expect(Object.keys(socialPostsAiSeriesAPIs)).toHaveLength(
      Object.keys(socialPostsAiSeriesPublicRouter).length,
    )
  })
})

describe("the error contract", () => {
  test("the limit and the missing AI answer with a fix, and the data reaches the caller", async () => {
    const helper = await vi.importActual<
      typeof import("@/lib/orpc/orpc-error-helper")
    >("@/lib/orpc/orpc-error-helper")

    expect(helper.STRUCTURED_ERROR_CODES.has("aiSeriesLimitReached")).toBe(true)
    expect(helper.STRUCTURED_ERROR_CODES.has("aiNotConnected")).toBe(true)
    expect(helper.possibleErrorsOnChangingAiSeries).toMatchObject({
      aiNotConnected: { status: 409 },
      aiSeriesEnded: { status: 409 },
      aiSeriesLimitReached: { status: 409 },
      notFound: expect.anything(),
    })
  })
})
