import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  captured: [] as {
    queue: unknown
    processor: unknown
    options: Record<string, unknown>
  }[],
  listeners: new Map<string, (...args: never[]) => unknown>(),
  withOperation: vi.fn((_context: unknown, run: () => Promise<unknown>) =>
    run(),
  ),
  close: vi.fn(async () => undefined),
  onShutdown: vi.fn(),
  requestShutdown: vi.fn(),
  loggerError: vi.fn(),
  isShutdownRequested: vi.fn(() => false),
}))

vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  withPlatformOperation: state.withOperation,
}))

vi.mock("bullmq", () => ({
  Worker: class {
    close = state.close
    constructor(
      queue: unknown,
      processor: unknown,
      options: Record<string, unknown>,
    ) {
      state.captured.push({ queue, processor, options })
    }
    on(event: string, listener: (...args: never[]) => unknown) {
      state.listeners.set(event, listener)
    }
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  defaultWorkerOptions: {
    concurrency: 5,
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  },
  getQueueConnection: vi.fn((queue: string) => ({ conn: queue })),
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: state.loggerError },
}))

vi.mock("../src/lib/shutdown", () => ({
  isShutdownRequested: state.isShutdownRequested,
  onShutdown: state.onShutdown,
  requestShutdown: state.requestShutdown,
}))

const { createQueueWorker } = await import("../src/lib/create-queue-worker")

describe("createQueueWorker", () => {
  beforeEach(() => {
    state.captured.length = 0
    state.listeners.clear()
    vi.clearAllMocks()
    state.isShutdownRequested.mockReturnValue(false)
  })

  test("merges the queue connection and defaults, with caller options winning", () => {
    createQueueWorker("chat" as never, vi.fn(), { concurrency: 30 })

    expect(state.captured[0]?.queue).toBe("chat")
    expect(state.captured[0]?.options).toEqual({
      connection: { conn: "chat" },
      concurrency: 30,
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 5000 },
    })
  })

  test("correlates BullMQ redelivery and retries without storing chat content", async () => {
    const process = vi.fn(async () => "done")
    createQueueWorker("aiAgent", process)
    const dispatch = state.captured[0]?.processor as (
      job: unknown,
      token: string,
      signal: AbortSignal,
    ) => Promise<string>
    const signal = new AbortController().signal
    const job = {
      id: "7",
      timestamp: 123,
      attemptsMade: 0,
      data: {
        type: "processAutomatedResponse",
        data: { conversationId: "33", message: "private" },
      },
    }
    await expect(dispatch(job, "token", signal)).resolves.toBe("done")
    expect(process).toHaveBeenCalledWith(job, "token", signal)
    await dispatch({ ...job, attemptsStarted: 2 }, "token2", signal)
    await dispatch({ ...job, attemptsMade: 1 }, "token3", signal)
    await dispatch(
      { ...job, timestamp: 456, data: { type: "processPendingEmbedding" } },
      "token4",
      signal,
    )
    const context = {
      operationId: "bullmq:aiAgent:7:123",
      feature: "processAutomatedResponse",
      conversationId: "33",
      jobId: "7",
      background: false,
      attempt: 1,
    }
    expect(state.withOperation.mock.calls.map(([op]) => op)).toEqual([
      context,
      context,
      { ...context, attempt: 2 },
      {
        operationId: "bullmq:aiAgent:7:456",
        feature: "processPendingEmbedding",
        jobId: "7",
        background: true,
        attempt: 1,
      },
    ])
  })

  test("keeps unrelated queues on their original processor", () => {
    const process = vi.fn()
    createQueueWorker("notification", process)
    expect(state.captured[0]?.processor).toBe(process)
  })

  test("uses only the internal id of a legacy conversation object", async () => {
    createQueueWorker("integration", vi.fn())
    const dispatch = state.captured[0]?.processor as (
      job: unknown,
    ) => Promise<unknown>
    await dispatch({
      id: "job1",
      timestamp: 123,
      attemptsMade: 0,
      data: {
        type: "sendFlow",
        data: { conversationId: { id: "321", message: "private" } },
      },
    })
    expect(state.withOperation.mock.calls[0]?.[0]).toEqual({
      operationId: "bullmq:integration:job1:123",
      jobId: "job1",
      feature: "sendFlow",
      conversationId: "321",
      background: false,
      attempt: 1,
    })
  })

  test("attaches error and failed listeners", () => {
    createQueueWorker("chat" as never, vi.fn())

    expect([...state.listeners.keys()].sort()).toEqual(["error", "failed"])
  })

  test("logs a failed job with its queue and id", () => {
    createQueueWorker("chat" as never, vi.fn())

    state.listeners.get("failed")?.(
      { id: "7" } as never,
      new Error("boom") as never,
    )

    expect(state.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ queue: "chat", jobId: "7" }),
      "Job has failed",
    )
  })

  test("a custom onFailed replaces the default logger", async () => {
    const onFailed = vi.fn()
    createQueueWorker("chat" as never, vi.fn(), { onFailed })

    state.listeners.get("failed")?.(
      { id: "7" } as never,
      new Error("boom") as never,
    )

    await Promise.resolve()

    expect(onFailed).toHaveBeenCalledOnce()
    expect(state.loggerError).not.toHaveBeenCalled()
    expect(state.captured[0]?.options).not.toHaveProperty("onFailed")
  })

  test("a rejecting onFailed is logged and never becomes an unhandled rejection", async () => {
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      const onFailed = vi.fn(() => Promise.reject(new Error("db down")))
      createQueueWorker("heavy" as never, vi.fn(), { onFailed })

      state.listeners.get("failed")?.(
        { id: "9" } as never,
        new Error("boom") as never,
      )
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(state.loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ queue: "heavy", jobId: "9" }),
        "Failed-job handler threw",
      )
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off("unhandledRejection", unhandled)
    }
  })

  test("does not construct a worker once shutdown has begun", () => {
    state.isShutdownRequested.mockReturnValue(true)

    expect(() => createQueueWorker("chat" as never, vi.fn())).toThrow(
      "shutdown already requested",
    )
    expect(state.captured).toHaveLength(0)
    expect(state.onShutdown).not.toHaveBeenCalled()
  })

  test("registers a closer named after the queue that closes the worker", async () => {
    createQueueWorker("heavy" as never, vi.fn())

    expect(state.onShutdown).toHaveBeenCalledWith("heavy", expect.any(Function))
    await state.onShutdown.mock.calls[0]?.[1]()
    expect(state.close).toHaveBeenCalledOnce()
  })

  test("an error event is logged and does not trigger shutdown", () => {
    createQueueWorker("chat" as never, vi.fn())

    state.listeners.get("error")?.(new Error("ECONNRESET") as never)

    expect(state.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ queue: "chat" }),
      "Queue worker error",
    )
    expect(state.requestShutdown).not.toHaveBeenCalled()
  })
})
