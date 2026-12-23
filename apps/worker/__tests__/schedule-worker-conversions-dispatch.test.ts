import "../src/schedule/worker"
import { describe, expect, test, vi } from "vitest"

type ScheduleWorkerProcessor = (job: {
  data: { type: string; data: Record<string, unknown> }
}) => Promise<void>

const state = vi.hoisted(() => ({
  processor: undefined as ScheduleWorkerProcessor | undefined,
  conversionsMaintenance: vi.fn(async () => undefined),
  dispatchConversionSchedule: vi.fn(async () => undefined),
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

// Partial mock keeps worker-config's unrelated runtime exports that handler imports need.
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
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

vi.mock("../src/schedule/handlers/conversions", () => ({
  isConversionScheduleJob: (job: { type: string }) =>
    [
      "conversionStatsRollup",
      "conversionHousekeeping",
      "conversionHistoryBackfill",
      "adsConversionPendingRedrive",
      "adsAttributionFactRetention",
    ].includes(job.type),
  dispatchConversionSchedule: state.dispatchConversionSchedule,
  conversionsMaintenance: state.conversionsMaintenance,
}))

describe("schedule worker conversions dispatch", () => {
  test.each([
    ["conversionStatsRollup", state.dispatchConversionSchedule],
    ["conversionHousekeeping", state.dispatchConversionSchedule],
    ["conversionHistoryBackfill", state.dispatchConversionSchedule],
    ["adsConversionPendingRedrive", state.dispatchConversionSchedule],
    ["adsAttributionFactRetention", state.dispatchConversionSchedule],
    ["metaCapiHousekeeping", state.conversionsMaintenance],
  ])("dispatches %s jobs to their handler only", async (type, handler) => {
    await vi.waitFor(() => expect(state.processor).toBeDefined())
    if (!state.processor) {
      throw new Error("Schedule worker processor was not initialized")
    }

    await state.processor({ data: { type, data: {} } })

    expect(handler).toHaveBeenCalledOnce()
    for (const other of [
      state.dispatchConversionSchedule,
      state.conversionsMaintenance,
    ].filter((candidate) => candidate !== handler)) {
      expect(other).not.toHaveBeenCalled()
    }
    if (handler === state.dispatchConversionSchedule) {
      expect(handler).toHaveBeenCalledWith(type)
    }
  })
})
