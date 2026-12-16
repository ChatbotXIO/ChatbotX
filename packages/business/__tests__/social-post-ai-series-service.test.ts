import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  claimDue: vi.fn(),
  countLive: vi.fn(),
  createInTx: vi.fn(),
  findById: vi.fn(),
  findByPost: vi.fn(),
  insert: vi.fn(),
  insertLedgerRow: vi.fn(),
  lockById: vi.fn(),
  lockPost: vi.fn(),
  releaseClaim: vi.fn(),
  lockWorkspaceSeries: vi.fn(),
  selectDbNow: vi.fn(),
  listTargets: vi.fn(),
  update: vi.fn(),
  updatePost: vi.fn(),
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
    claimDue: mocks.claimDue,
    countLive: mocks.countLive,
    findById: (input: { lock?: boolean }) =>
      input.lock ? mocks.lockById(input) : mocks.findById(input),
    insert: mocks.insert,
    lockWorkspaceSeries: mocks.lockWorkspaceSeries,
    releaseClaim: mocks.releaseClaim,
  },
  socialPostPublishRepository: { lockPost: mocks.lockPost },
  socialPostRepository: { listTargets: mocks.listTargets },
  socialPostRecurrenceRepository: {
    findByPost: mocks.findByPost,
    insertLedgerRow: mocks.insertLedgerRow,
    selectDbNow: mocks.selectDbNow,
    update: mocks.update,
  },
}))
vi.mock("../src/social-post/service", () => ({
  IDEMPOTENCY_KEY_CONFLICT_CODE: "socialPostKeyConflict",
  socialPostService: {
    createInTx: mocks.createInTx,
    updateTemplateDestinations: mocks.updatePost,
  },
}))

const { aiSeriesService } = await import("../src/social-post/ai-series.service")
const { AI_SERIES_LIMIT_REACHED_CODE } = await import(
  "../src/social-post/ai-series-types"
)

const NOW = new Date("2026-12-01T10:00:00Z")
const VN = "Asia/Ho_Chi_Minh"
const input = {
  createdById: "u1",
  createdVia: "api" as const,
  destinationIds: ["d1", "d2"],
  schedule: { kind: "daily", time: "09:00" },
  timezone: VN,
  topic: "Weekly coffee tips",
  workspaceId: "w1",
}

const seriesRow = (overrides: Record<string, unknown> = {}) => ({
  accountedThroughAt: NOW,
  aiMemory: null,
  aiPrepareAttempts: 1,
  aiPrepareFence: 5,
  aiSchedule: { kind: "daily", time: "09:00" },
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

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  mocks.selectDbNow.mockResolvedValue(NOW)
  mocks.createInTx.mockResolvedValue({ created: true, id: "p1" })
  mocks.countLive.mockResolvedValue(0)
  mocks.insert.mockResolvedValue(seriesRow())
  mocks.findById.mockResolvedValue(seriesRow())
  mocks.listTargets.mockResolvedValue([
    { destinationId: "d1", socialPostId: "p1" },
    { destinationId: "d2", socialPostId: "p1" },
  ])
  mocks.update.mockResolvedValue(true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const mock of Object.values(mocks)) {
    mock.mockReset()
  }
})

describe("aiSeriesService.create", () => {
  test("needs no post content, only destinations and a topic, and stores the first slot after now", async () => {
    const created = await aiSeriesService.create(input)

    expect(mocks.createInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        targets: [{ destinationId: "d1" }, { destinationId: "d2" }],
        workspaceId: "w1",
      }),
    )
    const createInput = mocks.createInTx.mock.calls[0]?.[1]
    expect(createInput.text).toBeUndefined()
    // 09:00 Vietnam on 2026-12-01 is 02:00Z, already past at 10:00Z: tomorrow's.
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        accountedThroughAt: NOW,
        aiTopic: "Weekly coffee tips",
        nextRunAt: new Date("2026-12-02T02:00:00Z"),
        socialPostId: "p1",
        workspaceId: "w1",
      }),
      tx,
    )
    expect(created.id).toBe("s1")
    expect(created.destinationIds).toEqual(["d1", "d2"])
  })

  test.each([
    ["an empty topic", { topic: "   " }, "topic"],
    ["a topic over 300 characters", { topic: "x".repeat(301) }, "topic"],
    ["no destination", { destinationIds: [] }, "destinations"],
    ["an unknown time zone", { timezone: "Mars/Base" }, "timezone"],
    [
      "a monthly schedule",
      { schedule: { kind: "monthly", monthDay: 1, time: "09:00" } },
      "schedule.kind",
    ],
    [
      "repeated dates",
      {
        schedule: {
          dates: ["2026-12-20", "2026-12-20"],
          kind: "dates",
          time: "09:00",
        },
      },
      "schedule.dates",
    ],
    [
      "dates that are all past",
      {
        schedule: { dates: ["2026-11-01"], kind: "dates", time: "09:00" },
      },
      "schedule",
    ],
  ])("refuses %s before storing anything", async (_name, patch, field) => {
    await expect(
      aiSeriesService.create({ ...input, ...patch }),
    ).rejects.toMatchObject({ field })
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("a workspace at its limit of live series gets a 409 and no series", async () => {
    mocks.countLive.mockResolvedValue(10)

    await expect(aiSeriesService.create(input)).rejects.toMatchObject({
      code: AI_SERIES_LIMIT_REACHED_CODE,
      httpStatusCode: 409,
    })
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.lockWorkspaceSeries).toHaveBeenCalledWith("w1", tx)
  })

  test("the limit follows POST_AI_SERIES_MAX", async () => {
    vi.stubEnv("POST_AI_SERIES_MAX", "2")
    mocks.countLive.mockResolvedValue(2)
    await expect(aiSeriesService.create(input)).rejects.toMatchObject({
      code: AI_SERIES_LIMIT_REACHED_CODE,
    })

    mocks.countLive.mockResolvedValue(1)
    await expect(aiSeriesService.create(input)).resolves.toBeDefined()
  })

  test("a repeated idempotency key returns the series it made, even at the limit", async () => {
    mocks.createInTx.mockResolvedValue({ created: false, id: "p1" })
    mocks.findByPost.mockResolvedValue(seriesRow())
    mocks.countLive.mockResolvedValue(10)

    const created = await aiSeriesService.create({
      ...input,
      idempotencyKey: "k1",
    })

    expect(created.id).toBe("s1")
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("an idempotency key that belongs to an ordinary post is a conflict", async () => {
    mocks.createInTx.mockResolvedValue({ created: false, id: "p9" })
    mocks.findByPost.mockResolvedValue(null)

    await expect(
      aiSeriesService.create({ ...input, idempotencyKey: "k1" }),
    ).rejects.toMatchObject({ code: "socialPostKeyConflict" })
  })
})

describe("aiSeriesService.update", () => {
  beforeEach(() => {
    mocks.lockPost.mockResolvedValue({ status: "draft" })
    mocks.lockById.mockResolvedValue(seriesRow())
    // The post service runs the series' writes inside its own transaction.
    mocks.updatePost.mockImplementation(
      async (edit: {
        afterWrite: (client: typeof tx, postId: string) => Promise<void>
        id: string
      }) => {
        await edit.afterWrite(tx, edit.id)
      },
    )
  })

  test("a new schedule moves the next run and drops the claim on the old one", async () => {
    await aiSeriesService.update({
      id: "s1",
      schedule: { kind: "weekdays", time: "20:00", weekdays: [1] },
      workspaceId: "w1",
    })

    // 2026-12-07 is the first Monday after the fake now (a Tuesday).
    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: expect.objectContaining({
          aiPrepareAttempts: 0,
          aiPrepareFence: 6,
          aiPrepareLeaseExpiresAt: null,
          nextRunAt: new Date("2026-12-07T13:00:00Z"),
        }),
      },
      tx,
    )
  })

  test("a new schedule looks for its next run after the last slot already prepared, and never moves that mark back", async () => {
    // Tomorrow's run was prepared a day ahead: accounted through 2026-12-02T02:00Z.
    const prepared = new Date("2026-12-02T02:00:00Z")
    mocks.findById.mockResolvedValue(
      seriesRow({ accountedThroughAt: prepared }),
    )
    mocks.lockById.mockResolvedValue(
      seriesRow({ accountedThroughAt: prepared }),
    )

    await aiSeriesService.update({
      id: "s1",
      schedule: { kind: "weekdays", time: "09:00", weekdays: [2, 3] },
      workspaceId: "w1",
    })

    // Wednesday 12-02 02:00Z is that very slot, so the next run is Tuesday 12-08.
    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: expect.objectContaining({
          accountedThroughAt: prepared,
          nextRunAt: new Date("2026-12-08T02:00:00Z"),
        }),
      },
      tx,
    )
  })

  test.each([
    ["the topic", { topic: "New topic" }],
    ["the destinations", { destinationIds: ["d3"] }],
    // 09:00 Vietnam daily is the series' own schedule: the next run stays 12-02 02:00Z.
    [
      "a schedule that keeps the slot",
      {
        schedule: {
          kind: "weekdays",
          time: "09:00",
          weekdays: [0, 1, 2, 3, 4, 5, 6],
        },
      },
    ],
  ])("editing %s adds one to the fence and leaves the claim and the retry count alone", async (_name, edit) => {
    await aiSeriesService.update({ id: "s1", workspaceId: "w1", ...edit })

    const [{ patch }] = mocks.update.mock.calls[0]
    expect(patch.aiPrepareFence).toBe(6)
    expect(patch).not.toHaveProperty("aiPrepareAttempts")
    expect(patch).not.toHaveProperty("aiPrepareLeaseExpiresAt")
  })

  test("an edit that moves the slot clears the claim and starts the retries over", async () => {
    await aiSeriesService.update({
      id: "s1",
      schedule: { kind: "daily", time: "21:00" },
      workspaceId: "w1",
    })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: expect.objectContaining({
          aiPrepareAttempts: 0,
          aiPrepareFence: 6,
          aiPrepareLeaseExpiresAt: null,
        }),
      },
      tx,
    )
  })

  test("repeated topic edits never bring the retry count back to 0", async () => {
    for (const topic of ["one", "two", "three"]) {
      await aiSeriesService.update({ id: "s1", topic, workspaceId: "w1" })
    }

    expect(mocks.update).toHaveBeenCalledTimes(3)
    for (const [call] of mocks.update.mock.calls) {
      expect(call.patch).not.toHaveProperty("aiPrepareAttempts")
      expect(call.patch).not.toHaveProperty("aiPrepareLeaseExpiresAt")
    }
  })

  test("a refused edit writes nothing, not even the destinations", async () => {
    await expect(
      aiSeriesService.update({
        destinationIds: ["d3"],
        id: "s1",
        schedule: { dates: ["2026-11-01"], kind: "dates", time: "09:00" },
        workspaceId: "w1",
      }),
    ).rejects.toMatchObject({ field: "schedule" })

    expect(mocks.updatePost).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("changing only the topic leaves the run alone", async () => {
    await aiSeriesService.update({
      id: "s1",
      topic: "New topic",
      workspaceId: "w1",
    })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: { aiPrepareFence: 6, aiTopic: "New topic" },
      },
      tx,
    )
  })

  test("an ended series cannot be edited", async () => {
    mocks.findById.mockResolvedValue(seriesRow({ endedAt: NOW }))

    await expect(
      aiSeriesService.update({ id: "s1", topic: "x", workspaceId: "w1" }),
    ).rejects.toMatchObject({ code: "aiSeriesEnded" })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("new destinations and the series' fence are written in the post's one transaction", async () => {
    await aiSeriesService.update({
      destinationIds: ["d3"],
      id: "s1",
      workspaceId: "w1",
    })

    expect(mocks.updatePost).toHaveBeenCalledWith({
      afterWrite: expect.any(Function),
      destinationIds: ["d3"],
      id: "p1",
      workspaceId: "w1",
    })
    expect(mocks.update).toHaveBeenCalledWith(
      { id: "s1", patch: { aiPrepareFence: 6 } },
      tx,
    )
  })

  test("a series that ended before the lock was taken refuses the edit inside the destinations' transaction", async () => {
    mocks.lockById.mockResolvedValue(seriesRow({ endedAt: NOW }))

    await expect(
      aiSeriesService.update({
        destinationIds: ["d3"],
        id: "s1",
        workspaceId: "w1",
      }),
    ).rejects.toMatchObject({ code: "aiSeriesEnded" })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

describe("pause, resume and end", () => {
  beforeEach(() => {
    mocks.lockPost.mockResolvedValue({ status: "draft" })
  })

  test("pause stops the series; pausing a paused one writes nothing", async () => {
    mocks.lockById.mockResolvedValue(seriesRow())
    await aiSeriesService.pause({ id: "s1", workspaceId: "w1" })
    expect(mocks.update).toHaveBeenCalledWith(
      { id: "s1", patch: { aiPrepareFence: 6, pausedAt: NOW } },
      tx,
    )

    mocks.update.mockClear()
    mocks.lockById.mockResolvedValue(seriesRow({ pausedAt: NOW }))
    await aiSeriesService.pause({ id: "s1", workspaceId: "w1" })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("resume starts from the first slot after now and forgets any old claim", async () => {
    mocks.lockById.mockResolvedValue(seriesRow({ pausedAt: NOW }))

    await aiSeriesService.resume({ id: "s1", workspaceId: "w1" })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: expect.objectContaining({
          aiPrepareAttempts: 0,
          aiPrepareLeaseExpiresAt: null,
          endedAt: null,
          nextRunAt: new Date("2026-12-02T02:00:00Z"),
          pausedAt: null,
        }),
      },
      tx,
    )
  })

  test("resume does not make a run that was already prepared due again", async () => {
    // The run of 12-02 02:00Z was prepared before the pause; it lies ahead.
    const prepared = new Date("2026-12-02T02:00:00Z")
    mocks.lockById.mockResolvedValue(
      seriesRow({ accountedThroughAt: prepared, pausedAt: NOW }),
    )

    await aiSeriesService.resume({ id: "s1", workspaceId: "w1" })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: expect.objectContaining({
          accountedThroughAt: prepared,
          aiPrepareFence: 6,
          nextRunAt: new Date("2026-12-03T02:00:00Z"),
        }),
      },
      tx,
    )
  })

  test("resume of a dates schedule that has run out ends the series", async () => {
    mocks.lockById.mockResolvedValue(
      seriesRow({
        aiSchedule: { dates: ["2026-11-01"], kind: "dates", time: "09:00" },
        pausedAt: NOW,
      }),
    )

    await aiSeriesService.resume({ id: "s1", workspaceId: "w1" })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: expect.objectContaining({ endedAt: NOW, nextRunAt: null }),
      },
      tx,
    )
  })

  test("pause and resume of an ended series are refused, ending it again is not", async () => {
    mocks.lockById.mockResolvedValue(seriesRow({ endedAt: NOW }))

    await expect(
      aiSeriesService.pause({ id: "s1", workspaceId: "w1" }),
    ).rejects.toMatchObject({ code: "aiSeriesEnded" })
    await expect(
      aiSeriesService.resume({ id: "s1", workspaceId: "w1" }),
    ).rejects.toMatchObject({ code: "aiSeriesEnded" })
    await expect(
      aiSeriesService.end({ id: "s1", workspaceId: "w1" }),
    ).resolves.toBeDefined()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("end clears the run and the claim", async () => {
    mocks.lockById.mockResolvedValue(seriesRow())

    await aiSeriesService.end({ id: "s1", workspaceId: "w1" })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "s1",
        patch: expect.objectContaining({
          aiPrepareLeaseExpiresAt: null,
          endedAt: NOW,
          nextRunAt: null,
        }),
      },
      tx,
    )
  })

  test("a series of another workspace, or a copy series, is not found", async () => {
    mocks.findById.mockResolvedValue(null)

    await expect(
      aiSeriesService.pause({ id: "s1", workspaceId: "w2" }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })
})

describe("claimDuePreparations", () => {
  const claimed = (overrides: Record<string, unknown> = {}) => ({
    aiPrepareAttempts: 2,
    aiPrepareFence: 7,
    aiSchedule: { kind: "daily", time: "09:00" },
    id: "s1",
    leaseToken: "lease-1",
    nextRunAt: new Date("2026-12-02T02:00:00Z"),
    rule: { timezone: VN },
    workspaceId: "w1",
    ...overrides,
  })

  test("returns the run with its retry count and its fence", async () => {
    mocks.claimDue.mockResolvedValue([claimed()])

    await expect(aiSeriesService.claimDuePreparations(10)).resolves.toEqual([
      {
        attempt: 2,
        fence: 7,
        leaseToken: "lease-1",
        recurrenceId: "s1",
        slot: new Date("2026-12-02T02:00:00Z"),
        workspaceId: "w1",
      },
    ])
    expect(mocks.claimDue).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 10 }),
      tx,
    )
  })

  test("a run whose slot already passed is recorded as missed, never returned, and the series moves on", async () => {
    const slot = new Date("2026-12-01T02:00:00Z")
    mocks.claimDue.mockResolvedValue([claimed({ nextRunAt: slot })])
    mocks.findById.mockResolvedValue(seriesRow({ nextRunAt: slot }))
    mocks.lockPost.mockResolvedValue({ status: "draft" })
    mocks.lockById.mockResolvedValue(
      seriesRow({ aiPrepareFence: 7, nextRunAt: slot }),
    )
    mocks.insertLedgerRow.mockResolvedValue({ id: "l1" })

    await expect(aiSeriesService.claimDuePreparations(10)).resolves.toEqual([])

    expect(mocks.insertLedgerRow).toHaveBeenCalledWith(
      expect.objectContaining({
        occurrenceAt: slot,
        outcome: "missed",
        socialPostId: null,
      }),
      tx,
    )
    expect(mocks.update).toHaveBeenCalledWith(
      {
        expectedNextRunAt: slot,
        id: "s1",
        patch: expect.objectContaining({
          nextRunAt: new Date("2026-12-02T02:00:00Z"),
        }),
      },
      tx,
    )
  })

  test("nothing due claims nothing", async () => {
    mocks.claimDue.mockResolvedValue([])

    await expect(aiSeriesService.claimDuePreparations(10)).resolves.toEqual([])
    expect(mocks.selectDbNow).not.toHaveBeenCalled()
  })
})

describe("settleRunInTx", () => {
  const slot = new Date("2026-12-02T02:00:00Z")
  const settle = (overrides: Record<string, unknown> = {}) =>
    aiSeriesService.settleRunInTx(tx as never, {
      errorCode: null,
      fence: 5,
      outcome: "prepared",
      recurrenceId: "s1",
      slot,
      socialPostId: "p9",
      workspaceId: "w1",
      ...overrides,
    })

  beforeEach(() => {
    mocks.findById.mockResolvedValue(seriesRow({ nextRunAt: slot }))
    mocks.lockPost.mockResolvedValue({ status: "draft" })
    mocks.lockById.mockResolvedValue(seriesRow({ nextRunAt: slot }))
    mocks.insertLedgerRow.mockResolvedValue({ id: "l1" })
  })

  test("locks the template post before the series, like every other series path", async () => {
    const order: string[] = []
    mocks.lockPost.mockImplementation(() => {
      order.push("post")
      return Promise.resolve({ status: "draft" })
    })
    mocks.lockById.mockImplementation(() => {
      order.push("series")
      return Promise.resolve(seriesRow({ nextRunAt: slot }))
    })

    await settle()

    expect(order).toEqual(["post", "series"])
  })

  test("writes the ledger row and advances to the next slot in the same transaction", async () => {
    await expect(settle()).resolves.toBe(true)

    expect(mocks.insertLedgerRow).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "prepared", socialPostId: "p9" }),
      tx,
    )
    expect(mocks.update).toHaveBeenCalledWith(
      {
        expectedNextRunAt: slot,
        id: "s1",
        patch: expect.objectContaining({
          accountedThroughAt: slot,
          aiPrepareAttempts: 0,
          aiPrepareLeaseExpiresAt: null,
          nextRunAt: new Date("2026-12-03T02:00:00Z"),
          occurrenceCount: 1,
        }),
      },
      tx,
    )
  })

  test.each([
    [
      "another fence holds the claim (a claim or an edit came since)",
      { fence: 4 },
    ],
    [
      "the run is not the series' next run any more",
      { slot: new Date("2026-12-09T02:00:00Z") },
    ],
  ])("writes nothing when %s", async (_name, overrides) => {
    await expect(settle(overrides)).resolves.toBe(false)
    expect(mocks.insertLedgerRow).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("writes nothing when the series ended meanwhile", async () => {
    mocks.lockById.mockResolvedValue(
      seriesRow({ endedAt: NOW, nextRunAt: null }),
    )

    await expect(settle()).resolves.toBe(false)
    expect(mocks.insertLedgerRow).not.toHaveBeenCalled()
  })

  test("a run already in the ledger is not settled twice, but the series still moves past its slot", async () => {
    mocks.insertLedgerRow.mockResolvedValue(null)

    await expect(settle()).resolves.toBe(false)

    expect(mocks.update).toHaveBeenCalledWith(
      {
        expectedNextRunAt: slot,
        id: "s1",
        patch: expect.objectContaining({
          nextRunAt: new Date("2026-12-03T02:00:00Z"),
          occurrenceCount: 0,
        }),
      },
      tx,
    )
  })

  test("a failed preparation keeps its error code and counts no occurrence", async () => {
    await settle({
      errorCode: "aiNotConnected",
      outcome: "prepareFailed",
      socialPostId: null,
    })

    expect(mocks.insertLedgerRow).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "aiNotConnected",
        outcome: "prepareFailed",
      }),
      tx,
    )
    expect(mocks.update).toHaveBeenCalledWith(
      {
        expectedNextRunAt: slot,
        id: "s1",
        patch: expect.objectContaining({ occurrenceCount: 0 }),
      },
      tx,
    )
  })

  test("the last date of a dates schedule ends the series", async () => {
    mocks.lockById.mockResolvedValue(
      seriesRow({
        aiSchedule: { dates: ["2026-12-02"], kind: "dates", time: "09:00" },
        nextRunAt: slot,
      }),
    )

    await settle()

    expect(mocks.update).toHaveBeenCalledWith(
      {
        expectedNextRunAt: slot,
        id: "s1",
        patch: expect.objectContaining({ endedAt: NOW, nextRunAt: null }),
      },
      tx,
    )
  })
})

describe("releaseClaim", () => {
  test("hands the claim's own lease token to the repository", async () => {
    mocks.releaseClaim.mockResolvedValue(true)

    await expect(
      aiSeriesService.releaseClaim({
        leaseToken: "2026-12-05 10:10:00.123456+00",
        recurrenceId: "s1",
        workspaceId: "w1",
      }),
    ).resolves.toBe(true)
    expect(mocks.releaseClaim).toHaveBeenCalledWith({
      id: "s1",
      leaseToken: "2026-12-05 10:10:00.123456+00",
      workspaceId: "w1",
    })
  })
})

describe("get", () => {
  test("lists the next runs from the series' own next run, and none while paused", async () => {
    const active = await aiSeriesService.get({ id: "s1", workspaceId: "w1" })
    expect(active.upcoming.map((slot) => slot.toISOString())).toEqual([
      "2026-12-02T02:00:00.000Z",
      "2026-12-03T02:00:00.000Z",
      "2026-12-04T02:00:00.000Z",
    ])

    mocks.findById.mockResolvedValue(seriesRow({ pausedAt: NOW }))
    const paused = await aiSeriesService.get({ id: "s1", workspaceId: "w1" })
    expect(paused.state).toBe("paused")
    expect(paused.upcoming).toEqual([])
  })
})
