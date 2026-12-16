import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  countLive: vi.fn(),
  createInTx: vi.fn(),
  findById: vi.fn(),
  findByIdempotencyKey: vi.fn(),
  findByPost: vi.fn(),
  insert: vi.fn(),
  listTargets: vi.fn(),
  lockById: vi.fn(),
  lockPost: vi.fn(),
  lockWorkspaceSeries: vi.fn(),
  selectDbNow: vi.fn(),
  update: vi.fn(),
  resolveDestinations: vi.fn(),
  updateTemplateDestinations: vi.fn(),
}))

const tx = { kind: "tx" }

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: async (run: (client: typeof tx) => Promise<unknown>) =>
      await run(tx),
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostAiSeriesRepository: {
    countLive: mocks.countLive,
    findById: (input: { lock?: boolean }) =>
      input.lock ? mocks.lockById(input) : mocks.findById(input),
    insert: mocks.insert,
    lockWorkspaceSeries: mocks.lockWorkspaceSeries,
  },
  socialPostPublishRepository: { lockPost: mocks.lockPost },
  socialPostRecurrenceRepository: {
    findByPost: mocks.findByPost,
    selectDbNow: mocks.selectDbNow,
    update: mocks.update,
  },
  socialPostRepository: {
    findByIdempotencyKey: mocks.findByIdempotencyKey,
    listTargets: mocks.listTargets,
  },
}))
vi.mock("../src/social-post-ai/destinations", () => ({
  resolveDestinations: mocks.resolveDestinations,
}))
vi.mock("../src/social-post/service", () => ({
  IDEMPOTENCY_KEY_CONFLICT_CODE: "socialPostKeyConflict",
  socialPostService: {
    createInTx: mocks.createInTx,
    updateTemplateDestinations: mocks.updateTemplateDestinations,
  },
}))

const { aiSeriesService } = await import("../src/social-post/ai-series.service")

const NOW = new Date("2026-12-01T10:00:00Z")
const VN = "Asia/Ho_Chi_Minh"

const row = (overrides: Record<string, unknown> = {}) => ({
  accountedThroughAt: NOW,
  aiMemory: null,
  aiPrepareAttempts: 0,
  aiPrepareFence: 5,
  aiSchedule: { kind: "weekdays", time: "09:00", weekdays: [1, 3] },
  aiTopic: "Weekly coffee tips",
  endedAt: null,
  id: "s1",
  language: null,
  mode: "ai",
  nextRunAt: new Date("2026-12-02T02:00:00Z"),
  occurrenceCount: 0,
  pausedAt: null,
  rule: { timezone: VN },
  socialPostId: "p1",
  workspaceId: "w1",
  ...overrides,
})

const request = {
  idempotencyKey: "k1",
  schedule: { kind: "weekdays", time: "09:00", weekdays: [1, 3] },
  timezone: VN,
  topic: "Weekly coffee tips",
  workspaceId: "w1",
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  mocks.selectDbNow.mockResolvedValue(NOW)
  mocks.findById.mockResolvedValue(row())
  mocks.lockById.mockResolvedValue(row())
  mocks.lockPost.mockResolvedValue({ id: "p1" })
  mocks.listTargets.mockResolvedValue([
    { destinationId: "d1", socialPostId: "p1" },
    { destinationId: "d2", socialPostId: "p1" },
  ])
  mocks.findByIdempotencyKey.mockResolvedValue({
    id: "p1",
    idempotencyRequestHash: "h",
  })
  mocks.findByPost.mockResolvedValue(row())
})

afterEach(() => {
  vi.useRealTimers()
  for (const mock of Object.values(mocks)) {
    mock.mockReset()
  }
})

describe("aiSeriesService.update: an edit that changes nothing writes nothing", () => {
  const ref = { id: "s1", workspaceId: "w1" }

  test.each([
    ["no field", {}],
    ["the same topic", { topic: "Weekly coffee tips" }],
    [
      "the stored schedule as it is",
      { schedule: { kind: "weekdays", time: "09:00", weekdays: [1, 3] } },
    ],
    [
      "the same schedule written in another key order",
      { schedule: { weekdays: [1, 3], time: "09:00", kind: "weekdays" } },
    ],
    [
      "the same destinations in another order",
      { destinationIds: ["d2", "d1"] },
    ],
  ])("%s does not bump the fence", async (_name, change) => {
    const dto = await aiSeriesService.update({ ...ref, ...change })

    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.updateTemplateDestinations).not.toHaveBeenCalled()
    expect(dto.id).toBe("s1")
  })

  test("a changed topic with the same destinations writes the topic only", async () => {
    await aiSeriesService.update({
      ...ref,
      destinationIds: ["d1", "d2"],
      topic: "New topic",
    })

    expect(mocks.updateTemplateDestinations).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(
      { id: "s1", patch: { aiPrepareFence: 6, aiTopic: "New topic" } },
      tx,
    )
  })

  test("a changed destination set is saved", async () => {
    await aiSeriesService.update({ ...ref, destinationIds: ["d1", "d3"] })

    expect(mocks.updateTemplateDestinations).toHaveBeenCalledWith({
      afterWrite: expect.any(Function),
      destinationIds: ["d1", "d3"],
      id: "p1",
      workspaceId: "w1",
    })
  })
})

describe("aiSeriesService.replayOf", () => {
  test("returns the series the key made when topic, schedule and zone match, without looking at destinations", async () => {
    const dto = await aiSeriesService.replayOf(request)

    expect(dto?.id).toBe("s1")
    expect(dto?.destinationIds).toEqual(["d1", "d2"])
  })

  test.each([
    ["topic", { topic: "Another topic" }],
    ["schedule", { schedule: { kind: "daily", time: "09:00" } }],
    ["time zone", { timezone: "UTC" }],
  ])("a different %s is a 409 key conflict", async (_name, change) => {
    await expect(
      aiSeriesService.replayOf({ ...request, ...change }),
    ).rejects.toMatchObject({
      code: "socialPostKeyConflict",
      httpStatusCode: 409,
    })
  })

  test("the stored schedule is compared however the database ordered its keys", async () => {
    mocks.findByPost.mockResolvedValue(
      row({
        aiSchedule: { weekdays: [1, 3], time: "09:00", kind: "weekdays" },
      }),
    )

    await expect(aiSeriesService.replayOf(request)).resolves.toBeDefined()
  })

  test("named destinations are resolved and compared with the stored ones, in any order", async () => {
    mocks.resolveDestinations.mockImplementation(
      async (input: { destinations: string[] }) => input.destinations,
    )

    await expect(
      aiSeriesService.replayOf({ ...request, destinations: ["d2", "d1"] }),
    ).resolves.toBeDefined()
    await expect(
      aiSeriesService.replayOf({ ...request, destinations: ["d1"] }),
    ).rejects.toMatchObject({ code: "socialPostKeyConflict" })
    await expect(
      aiSeriesService.replayOf({
        ...request,
        destinations: ["d1", "d2", "d3"],
      }),
    ).rejects.toMatchObject({ code: "socialPostKeyConflict" })
  })

  test("a named page renamed or disconnected since still replays the series the key made", async () => {
    const { DestinationChoiceError } = await import("../src/errors")
    mocks.resolveDestinations.mockRejectedValue(
      new DestinationChoiceError({
        code: "destinationUnmatched",
        fix: "Send another name.",
        message: "No destination matches",
        options: [],
      }),
    )

    const dto = await aiSeriesService.replayOf({
      ...request,
      destinations: ["Old page name"],
    })

    expect(dto?.id).toBe("s1")
  })

  test("a failure other than an unresolvable name is not hidden", async () => {
    mocks.resolveDestinations.mockRejectedValue(new Error("db down"))

    await expect(
      aiSeriesService.replayOf({ ...request, destinations: ["d1"] }),
    ).rejects.toThrow("db down")
  })

  test("is null for a key nobody used, and for a key of an ordinary post", async () => {
    mocks.findByIdempotencyKey.mockResolvedValueOnce(null)
    await expect(aiSeriesService.replayOf(request)).resolves.toBeNull()

    mocks.findByPost.mockResolvedValueOnce(row({ mode: "copy" }))
    await expect(aiSeriesService.replayOf(request)).resolves.toBeNull()
    mocks.findByPost.mockResolvedValueOnce(null)
    await expect(aiSeriesService.replayOf(request)).resolves.toBeNull()
  })
})

describe("aiSeriesService.create replay inside the transaction", () => {
  const input = {
    createdById: null,
    createdVia: "api" as const,
    destinationIds: ["d1"],
    idempotencyKey: "k1",
    schedule: request.schedule,
    timezone: VN,
    topic: "Weekly coffee tips",
    workspaceId: "w1",
  }

  test("a concurrent twin with the same request gets the first series", async () => {
    mocks.createInTx.mockResolvedValue({ created: false, id: "p1" })

    const dto = await aiSeriesService.create(input)

    expect(dto.id).toBe("s1")
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("a concurrent twin with another topic is a 409, not the first series", async () => {
    mocks.createInTx.mockResolvedValue({ created: false, id: "p1" })

    await expect(
      aiSeriesService.create({ ...input, topic: "Another topic" }),
    ).rejects.toMatchObject({ code: "socialPostKeyConflict" })
  })
})
