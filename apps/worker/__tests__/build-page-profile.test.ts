import { UnrecoverableError } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => {
  class ProviderError extends Error {
    code: string
    constructor(code: string) {
      super(code)
      this.code = code
    }
  }
  class IntegrationUnavailable extends Error {}
  class OutputError extends Error {}
  class ProviderFailure extends Error {
    code: string
    constructor(code: string) {
      super(code)
      this.code = code
    }
  }
  class HttpError extends Error {
    code: string
    httpStatusCode: number
    constructor(httpStatusCode: number, code = "x") {
      super("http")
      this.code = code
      this.httpStatusCode = httpStatusCode
    }
  }
  return {
    HttpError,
    IntegrationUnavailable,
    OutputError,
    ProviderError,
    ProviderFailure,
    runGuardedAiCall: vi.fn(),
    build: vi.fn(),
    loggerError: vi.fn(),
    loggerWarn: vi.fn(),
    markBuildFailed: vi.fn(),
    summarise: vi.fn(),
  }
})

vi.mock("@chatbotx.io/ai/post-studio", () => ({
  asProviderFailure: async (call: () => Promise<unknown>) => await call(),
  PostStudioOutputError: state.OutputError,
  reportingPaidCalls: (model: unknown) => model,
  summarisePageProfile: state.summarise,
}))
vi.mock("@chatbotx.io/ai/post-writer", () => ({
  PostWriterProviderError: state.ProviderError,
}))
vi.mock("@chatbotx.io/ai/translation", () => ({
  resolveTranslationModel: vi.fn(),
  TranslationIntegrationUnavailableError: state.IntegrationUnavailable,
}))
vi.mock("@chatbotx.io/business", () => ({
  AI_NOT_CONNECTED_CODE: "aiNotConnected",
  AI_RATE_LIMITED_CODE: "aiRateLimited",
  AI_REQUEST_IN_PROGRESS_CODE: "aiRequestInProgress",
  PostAiProviderFailure: state.ProviderFailure,
  resolvePostAiModel: vi.fn(),
  runGuardedAiCall: state.runGuardedAiCall,
  publishDestinationProfileService: {
    build: state.build,
    markBuildFailed: state.markBuildFailed,
  },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: state.HttpError,
}))
vi.mock("@chatbotx.io/channel-registry/publish-profile-ops", () => ({
  createPublishProfileOps: () => ({ read: vi.fn() }),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: state.loggerError, info: vi.fn(), warn: state.loggerWarn },
}))

const { failureHandlerOf } = await import("../src/post-studio/handlers")
const { onPageProfileJobFailed, PageProfileBuildFailed, runBuildPageProfile } =
  await import("../src/post-studio/handlers/build-page-profile")

const PAGE_PROFILE_KEY = /^pageProfile:d1:0:[0-9a-f]{64}$/
const PAGE_PROFILE_KEY_RETRY = /^pageProfile:d1:1:[0-9a-f]{64}$/
const DATA = { jobId: "d1", workspaceId: "w1" }
const REF = { publishDestinationId: "d1", workspaceId: "w1" }
const deps = { ops: { read: vi.fn() }, resolveModel: vi.fn(async () => ({})) }

const remove = vi.fn()
const job = (attemptsMade: number, attempts = 2) =>
  ({
    remove,
    attemptsMade,
    data: { data: DATA, type: "buildPageProfile" },
    id: "page-profile-d1",
    opts: { attempts },
  }) as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe("runBuildPageProfile", () => {
  test("builds the destination's profile for the job's workspace", async () => {
    state.build.mockResolvedValue("ready")

    await runBuildPageProfile(DATA, deps as never, 0)

    expect(state.build).toHaveBeenCalledWith(REF, expect.anything())
  })

  test("a temporary error is rethrown as itself so BullMQ tries again", async () => {
    const error = new state.ProviderError("rateLimited")
    state.build.mockRejectedValue(error)

    await expect(runBuildPageProfile(DATA, deps as never, 0)).rejects.toBe(
      error,
    )
  })

  test.each([
    [
      "an AI integration that is not connected",
      new state.IntegrationUnavailable(),
      "aiNotConnected",
    ],
    [
      "a provider that rejects the credentials",
      new state.ProviderError("integrationUnavailable"),
      "aiNotConnected",
    ],
    [
      "a destination that is gone",
      new state.HttpError(404),
      "destinationNotFound",
    ],
  ])("%s is unrecoverable", async (_name, error, reason) => {
    state.build.mockRejectedValue(error)

    const thrown = await runBuildPageProfile(DATA, deps as never, 0).catch(
      (caught: unknown) => caught,
    )

    expect(thrown).toBeInstanceOf(UnrecoverableError)
    expect(thrown).toMatchObject({ reason })
  })
})

describe("runBuildPageProfile guard", () => {
  test("the summary is one guarded call: the model is counted and the guard's limits apply", async () => {
    const model = { id: "model" }
    const sources = { recentPosts: [] }
    const summary = { sells: "coffee" }
    state.summarise.mockResolvedValue(summary)
    state.runGuardedAiCall.mockImplementation(
      async (run: {
        prepare: (context: { paid: () => void }) => Promise<unknown>
        produce: (prepared: unknown, signal: AbortSignal) => Promise<unknown>
      }) =>
        await run.produce(
          await run.prepare({ paid: vi.fn() }),
          new AbortController().signal,
        ),
    )
    state.build.mockImplementation(
      async (
        _ref: unknown,
        buildDeps: { summarise: (s: unknown) => unknown },
      ) => await buildDeps.summarise(sources),
    )

    await runBuildPageProfile(
      DATA,
      { ...deps, resolveModel: async () => model } as never,
      0,
    )

    expect(state.runGuardedAiCall).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "pageProfile:d1",
        idempotencyKey: expect.stringMatching(PAGE_PROFILE_KEY),
        workspaceId: "w1",
      }),
    )
    expect(state.summarise).toHaveBeenCalledWith(
      expect.objectContaining({ model, sources }),
    )
  })

  test("a retry asks the guard with a key of its own attempt, so a remembered failure is not replayed", async () => {
    state.runGuardedAiCall.mockResolvedValue({})
    state.build.mockImplementation(
      async (
        _ref: unknown,
        buildDeps: { summarise: (s: unknown) => unknown },
      ) => await buildDeps.summarise({ recentPosts: [] }),
    )

    await runBuildPageProfile(DATA, deps as never, 0)
    await runBuildPageProfile(DATA, deps as never, 1)

    const keys = state.runGuardedAiCall.mock.calls.map(
      ([run]: [{ idempotencyKey: string }]) => run.idempotencyKey,
    )
    expect(keys[0]).toMatch(PAGE_PROFILE_KEY)
    expect(keys[1]).toMatch(PAGE_PROFILE_KEY_RETRY)
  })

  test("a guard refusal for the day is a plain error: the job ends without the AI-not-connected reason", async () => {
    const refused = new state.HttpError(429, "aiDailyLimitReached")
    state.build.mockRejectedValue(refused)

    await expect(runBuildPageProfile(DATA, deps as never, 0)).rejects.toBe(
      refused,
    )
  })
})

describe("runBuildPageProfile order", () => {
  test("the model is resolved before anything is read: no AI means no channel call", async () => {
    const noAi = new state.HttpError(409, "aiNotConnected")
    const resolveModel = vi.fn(() => Promise.reject(noAi))

    await expect(
      runBuildPageProfile(DATA, { ops: deps.ops, resolveModel } as never, 0),
    ).rejects.toBeInstanceOf(UnrecoverableError)

    expect(state.build).not.toHaveBeenCalled()
  })
})

describe("onPageProfileJobFailed", () => {
  test("a failed first try writes nothing: the retry may pass", async () => {
    await onPageProfileJobFailed(job(1), new state.ProviderError("timeout"))

    expect(state.markBuildFailed).not.toHaveBeenCalled()
  })

  test("the last try writes failed and logs an expected error at warn", async () => {
    await onPageProfileJobFailed(job(2), new state.ProviderError("timeout"))

    expect(state.markBuildFailed).toHaveBeenCalledWith(REF)
    expect(state.loggerWarn).toHaveBeenCalled()
    expect(state.loggerError).not.toHaveBeenCalled()
  })

  test("an unrecoverable error writes failed at once, even on the first try", async () => {
    await onPageProfileJobFailed(
      job(1),
      new PageProfileBuildFailed("aiNotConnected", new Error("x")),
    )

    expect(state.markBuildFailed).toHaveBeenCalledWith(REF)
  })

  test.each([
    [
      "a destination that is gone",
      new PageProfileBuildFailed("destinationNotFound", new Error("x")),
      1,
    ],
    ["a failure that may pass", new state.ProviderError("rateLimited"), 2],
    [
      "no AI connected",
      new PageProfileBuildFailed("aiNotConnected", new Error("x")),
      1,
    ],
  ])("%s keeps the failed job as the dedupe marker: reads retry at most once per marker age", async (_name, error, attemptsMade) => {
    await onPageProfileJobFailed(job(attemptsMade), error)

    expect(remove).not.toHaveBeenCalled()
  })

  test("a stall is an expected failure: failed written, logged at warn", async () => {
    await onPageProfileJobFailed(
      job(1),
      new UnrecoverableError("job stalled more than allowable limit"),
    )

    expect(state.markBuildFailed).toHaveBeenCalledWith(REF)
    expect(state.loggerWarn).toHaveBeenCalled()
    expect(state.loggerError).not.toHaveBeenCalled()
  })

  test("a bug on the last try is written as failed and logged at error", async () => {
    await onPageProfileJobFailed(job(2), new TypeError("bug"))

    expect(state.markBuildFailed).toHaveBeenCalledWith(REF)
    expect(state.loggerError).toHaveBeenCalled()
  })
})

describe("failure handlers by action", () => {
  test("the page profile action settles its own failures; an unknown action has none", () => {
    expect(failureHandlerOf("buildPageProfile")).toBe(onPageProfileJobFailed)
    expect(failureHandlerOf("generateImage")).toBeUndefined()
    expect(failureHandlerOf("toString")).toBeUndefined()
  })
})
