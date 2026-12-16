import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  blocked: vi.fn(),
  claimDuePreparations: vi.fn(),
  enqueueLater: vi.fn(),
  enqueuePrepare: vi.fn(),
  fail: vi.fn(),
  prepare: vi.fn(),
  releaseClaim: vi.fn(),
  renewClaim: vi.fn(),
  waiting: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => {
  const actual = await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )
  return {
    ...actual,
    aiSeriesService: {
      claimDuePreparations: state.claimDuePreparations,
      releaseClaim: state.releaseClaim,
      renewClaim: state.renewClaim,
    },
    socialPostAiSeriesRunService: {
      fail: state.fail,
      prepare: state.prepare,
    },
  }
})
vi.mock("@chatbotx.io/worker-config", async () => {
  const actual = await vi.importActual<
    typeof import("@chatbotx.io/worker-config")
  >("@chatbotx.io/worker-config")
  return {
    ...actual,
    countWaitingPostStudioJobs: state.waiting,
    enqueuePrepareAiSeriesRun: state.enqueuePrepare,
  }
})
vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: state.blocked,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

const { PostAiProviderFailure } = await import("@chatbotx.io/business")
const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { prepareAiSeriesRunJobId } = await import("@chatbotx.io/worker-config")
const { PREPARE_ATTEMPTS_EXHAUSTED_CODE, runPrepareAiSeriesRun } = await import(
  "../src/post-studio/handlers/prepare-ai-series-run"
)
const { scanAiSeriesRuns } = await import(
  "../src/schedule/handlers/scan-ai-series-runs"
)

const SLOT = "2026-12-10T02:00:00.000Z"
const job = (attempt = 1, waits?: number) => ({
  claim: { attempt, fence: 7, leaseToken: "lease", slot: SLOT },
  jobId: "series-1",
  ...(waits ? { waits } : {}),
  workspaceId: "ws-1",
})
const deps = { enqueueLater: state.enqueueLater, prepare: vi.fn() }
const failure = (code: string) => new ChatbotXException("x", code, 429)

beforeEach(() => {
  vi.resetAllMocks()
  state.blocked.mockResolvedValue(false)
  state.waiting.mockResolvedValue(0)
  state.renewClaim.mockImplementation((claim: unknown) =>
    Promise.resolve(claim),
  )
  state.prepare.mockResolvedValue(true)
  state.fail.mockResolvedValue(true)
  state.releaseClaim.mockResolvedValue(true)
  state.enqueueLater.mockResolvedValue(undefined)
  state.enqueuePrepare.mockResolvedValue(undefined)
})

describe("runPrepareAiSeriesRun", () => {
  test("prepares the claimed run once and ends", async () => {
    await runPrepareAiSeriesRun(job(), deps)

    expect(state.prepare).toHaveBeenCalledOnce()
    const { claim, run } = state.prepare.mock.calls[0][0]
    expect(claim).toMatchObject({
      attempt: 1,
      fence: 7,
      recurrenceId: "series-1",
      slot: new Date(SLOT),
      workspaceId: "ws-1",
    })
    expect(run.idempotencyKey).toBe(`series:series-1:${SLOT}:1`)
    expect(state.fail).not.toHaveBeenCalled()
  })

  test("a job without its claim does nothing", async () => {
    await runPrepareAiSeriesRun(
      { jobId: "series-1", workspaceId: "ws-1" },
      deps,
    )

    expect(state.prepare).not.toHaveBeenCalled()
  })

  test("attempts used up: prepareFailed without a model call, and not blamed on the AI", async () => {
    await runPrepareAiSeriesRun(job(4), deps)

    expect(state.prepare).not.toHaveBeenCalled()
    expect(state.fail).toHaveBeenCalledWith({
      claim: expect.objectContaining({ attempt: 4 }),
      errorCode: PREPARE_ATTEMPTS_EXHAUSTED_CODE,
    })
    expect(PREPARE_ATTEMPTS_EXHAUSTED_CODE.toLowerCase()).not.toContain("ai")
  })

  test("the per-minute limit queues the same claim later, never sleeps", async () => {
    state.prepare.mockRejectedValue(failure("aiRateLimited"))

    await runPrepareAiSeriesRun(job(1, 2), deps)

    expect(state.enqueueLater).toHaveBeenCalledWith({
      claim: { attempt: 1, fence: 7, leaseToken: "lease", slot: SLOT },
      delayMs: 15_000,
      recurrenceId: "series-1",
      waits: 3,
      workspaceId: "ws-1",
    })
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.releaseClaim).not.toHaveBeenCalled()
  })

  test("after the full window of waits the claim is given up with its attempt given back, whatever attempt it is", async () => {
    state.prepare.mockRejectedValue(failure("aiRateLimited"))

    await runPrepareAiSeriesRun(job(3, 4), deps)

    expect(state.enqueueLater).not.toHaveBeenCalled()
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.releaseClaim).toHaveBeenCalledWith(
      expect.objectContaining({ refundAttempt: true }),
    )
  })

  test("the attempt is counted when the job starts, and only then", async () => {
    await runPrepareAiSeriesRun(job(1), deps)
    await runPrepareAiSeriesRun(job(1, 2), deps)

    expect(state.renewClaim.mock.calls[0][1]).toEqual({ countAttempt: true })
    expect(state.renewClaim.mock.calls[1][1]).toEqual({ countAttempt: false })
  })

  test("a claim that was superseded while the job waited stops before any model call", async () => {
    state.renewClaim.mockResolvedValue(null)

    await runPrepareAiSeriesRun(job(1), deps)

    expect(state.prepare).not.toHaveBeenCalled()
    expect(state.fail).not.toHaveBeenCalled()
  })

  test("the attempt the start counted is the one the run is judged by", async () => {
    state.renewClaim.mockImplementation((claim: { attempt: number }) =>
      Promise.resolve({ ...claim, attempt: 4, leaseToken: "renewed" }),
    )

    await runPrepareAiSeriesRun(job(1), deps)

    expect(state.prepare).not.toHaveBeenCalled()
    expect(state.fail).toHaveBeenCalledWith({
      claim: expect.objectContaining({ attempt: 4, leaseToken: "renewed" }),
      errorCode: PREPARE_ATTEMPTS_EXHAUSTED_CODE,
    })
  })

  test.each([
    ["the day's cap", failure("aiDailyLimitReached")],
    [
      "a provider that refuses the connection",
      new PostAiProviderFailure("integrationUnavailable"),
    ],
  ])("%s is fixable: the claim is held a while with its attempt back, even on the last try", async (_name, error) => {
    state.prepare.mockRejectedValue(error)

    await runPrepareAiSeriesRun(job(3), deps)

    expect(state.releaseClaim).toHaveBeenCalledWith(
      expect.objectContaining({ hold: "aiBlocked", refundAttempt: true }),
    )
    expect(state.fail).not.toHaveBeenCalled()
  })

  test("no AI connected is permanent: no retry", async () => {
    state.prepare.mockRejectedValue(failure("aiNotConnected"))

    await runPrepareAiSeriesRun(job(1), deps)

    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "aiNotConnected" }),
    )
  })

  test("a provider failure on a first try is given up for a retry", async () => {
    state.prepare.mockRejectedValue(new PostAiProviderFailure("timeout"))

    await runPrepareAiSeriesRun(job(2), deps)

    expect(state.releaseClaim).toHaveBeenCalledOnce()
    expect(state.fail).not.toHaveBeenCalled()
  })

  test("the same failure on the last try stops the run with the provider's code", async () => {
    state.prepare.mockRejectedValue(new PostAiProviderFailure("timeout"))

    await runPrepareAiSeriesRun(job(3), deps)

    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "timeout" }),
    )
    expect(state.releaseClaim).not.toHaveBeenCalled()
  })

  test("a failure with no code is marked with a general one", async () => {
    state.prepare.mockRejectedValue(new Error("boom"))

    await runPrepareAiSeriesRun(job(3), deps)

    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "prepareFailed" }),
    )
  })
})

describe("scanAiSeriesRuns", () => {
  const claim = (recurrenceId: string) => ({
    attempt: 1,
    fence: 3,
    leaseToken: "lease",
    recurrenceId,
    slot: new Date(SLOT),
    workspaceId: "ws-1",
  })

  test("queues one job per claim", async () => {
    state.claimDuePreparations.mockResolvedValue([claim("a"), claim("b")])

    await expect(scanAiSeriesRuns()).resolves.toBe(2)

    expect(state.enqueuePrepare).toHaveBeenCalledTimes(2)
    expect(state.enqueuePrepare).toHaveBeenCalledWith({
      claim: { attempt: 1, fence: 3, leaseToken: "lease", slot: SLOT },
      recurrenceId: "a",
      workspaceId: "ws-1",
    })
  })

  test("claims no more than the queue has room for", async () => {
    state.waiting.mockResolvedValue(15)
    state.claimDuePreparations.mockResolvedValue([])

    await scanAiSeriesRuns()

    expect(state.claimDuePreparations).toHaveBeenCalledWith(5)
  })

  test("a full queue claims nothing at all", async () => {
    state.waiting.mockResolvedValue(20)

    await expect(scanAiSeriesRuns()).resolves.toBe(0)

    expect(state.claimDuePreparations).not.toHaveBeenCalled()
  })

  test("a claim that could not be queued is given up so the next scan takes it, with nothing counted", async () => {
    state.claimDuePreparations.mockResolvedValue([claim("a"), claim("b")])
    state.enqueuePrepare.mockRejectedValueOnce(new Error("redis down"))

    await scanAiSeriesRuns()

    expect(state.releaseClaim).toHaveBeenCalledOnce()
    expect(state.enqueuePrepare).toHaveBeenCalledTimes(2)
  })
})

describe("scanAiSeriesRuns: frozen workspaces", () => {
  const claim = (recurrenceId: string, workspaceId: string) => ({
    attempt: 1,
    fence: 3,
    leaseToken: "lease",
    recurrenceId,
    slot: new Date(SLOT),
    workspaceId,
  })

  test("a frozen workspace's claim is handed back with its attempt and nothing is queued", async () => {
    state.claimDuePreparations.mockResolvedValue([claim("a", "frozen")])
    state.blocked.mockResolvedValue(true)

    await scanAiSeriesRuns()

    expect(state.releaseClaim).toHaveBeenCalledWith(
      expect.objectContaining({ hold: "frozen", recurrenceId: "a" }),
    )
    expect(state.enqueuePrepare).not.toHaveBeenCalled()
  })

  test("the freeze is asked once per workspace, and a live workspace is still queued", async () => {
    state.claimDuePreparations.mockResolvedValue([
      claim("a", "frozen"),
      claim("b", "frozen"),
      claim("c", "live"),
    ])
    state.blocked.mockImplementation((id: string) =>
      Promise.resolve(id === "frozen"),
    )

    await scanAiSeriesRuns()

    expect(state.blocked).toHaveBeenCalledTimes(2)
    expect(state.releaseClaim).toHaveBeenCalledTimes(2)
    expect(state.enqueuePrepare).toHaveBeenCalledOnce()
  })

  test("once the workspace is unfrozen the same claim is queued and prepared", async () => {
    state.claimDuePreparations.mockResolvedValue([claim("a", "ws")])
    state.blocked.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await scanAiSeriesRuns()
    await scanAiSeriesRuns()

    expect(state.releaseClaim).toHaveBeenCalledOnce()
    expect(state.enqueuePrepare).toHaveBeenCalledOnce()
    await runPrepareAiSeriesRun(job(1), deps)
    expect(state.prepare).toHaveBeenCalledOnce()
  })
})

describe("job ids", () => {
  test("have no colon and differ per claim and per wait", () => {
    const ids = [
      prepareAiSeriesRunJobId({ fence: 1, recurrenceId: "9" }),
      prepareAiSeriesRunJobId({ fence: 2, recurrenceId: "9" }),
      prepareAiSeriesRunJobId({ fence: 1, recurrenceId: "9", waits: 1 }),
    ]

    expect(new Set(ids).size).toBe(3)
    for (const id of ids) {
      expect(id).not.toContain(":")
    }
  })
})
