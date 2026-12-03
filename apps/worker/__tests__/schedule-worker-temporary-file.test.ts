import "../src/schedule/worker"
import { beforeEach, describe, expect, test, vi } from "vitest"

type ScheduleWorkerProcessor = (job: {
  data: { type: string; data: Record<string, unknown> }
}) => Promise<void>

const state = vi.hoisted(() => ({
  processor: undefined as ScheduleWorkerProcessor | undefined,
  recoverTemporaryFiles: vi.fn(async () => undefined),
  purgeTemporaryFiles: vi.fn(async () => undefined),
  recoverStaleReplyWatches: vi.fn(async () => undefined),
  clearExpiredReplyWatchOutcomes: vi.fn(async () => undefined),
}))

vi.mock("bullmq", () => {
  class Queue {}

  class Worker {
    close = vi.fn(async () => undefined)
    on = vi.fn()

    constructor(
      _queueName: string,
      processor: ScheduleWorkerProcessor,
      _options: unknown,
    ) {
      state.processor = processor
    }
  }

  return { Queue, Worker }
})

// A partial mock keeps worker-config's unrelated runtime exports needed by
// handler imports; Vitest's importOriginal is required for that test seam.
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    defaultWorkerOptions: {},
    getQueueConnection: () => ({}),
    queueNames: { enum: { schedule: "schedule" } },
    scheduleQueue: {},
  }
})

vi.mock("../src/lib/bootstrap", () => ({
  ensureBootstrapped: async () => undefined,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

vi.mock("../src/lib/run-job-with-audit-context", () => ({
  runJobWithAuditContext: async (_context: unknown, run: () => Promise<void>) =>
    await run(),
}))

vi.mock("../src/temporary-file/recovery", () => ({
  recoverTemporaryFiles: state.recoverTemporaryFiles,
}))

vi.mock("../src/temporary-file/retention", () => ({
  purgeTemporaryFiles: state.purgeTemporaryFiles,
}))

vi.mock("../src/meta-business-agent/reply-watch-sweeps", () => ({
  recoverStaleReplyWatches: state.recoverStaleReplyWatches,
  clearExpiredReplyWatchOutcomes: state.clearExpiredReplyWatchOutcomes,
}))

const dispatch = async (type: string) => {
  await vi.waitFor(() => expect(state.processor).toBeDefined())
  if (!state.processor) {
    throw new Error("Schedule worker processor was not initialized")
  }
  await state.processor({ data: { type, data: {} } })
}

describe("schedule worker dispatch of the temporary-file and reply-watch sweeps", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test.each([
    ["recoverTemporaryFiles"],
    ["purgeTemporaryFiles"],
    ["recoverStaleReplyWatches"],
    ["clearExpiredReplyWatchOutcomes"],
  ] as const)("%s runs its own sweep and no other", async (type) => {
    await dispatch(type)

    const sweeps = {
      recoverTemporaryFiles: state.recoverTemporaryFiles,
      purgeTemporaryFiles: state.purgeTemporaryFiles,
      recoverStaleReplyWatches: state.recoverStaleReplyWatches,
      clearExpiredReplyWatchOutcomes: state.clearExpiredReplyWatchOutcomes,
    }
    for (const [name, sweep] of Object.entries(sweeps)) {
      expect(sweep).toHaveBeenCalledTimes(name === type ? 1 : 0)
    }
  })

  test("a failing temporary-file sweep surfaces its error", async () => {
    state.recoverTemporaryFiles.mockRejectedValueOnce(new Error("storage down"))

    await expect(dispatch("recoverTemporaryFiles")).rejects.toThrow(
      "storage down",
    )
  })
})
