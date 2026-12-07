import { beforeEach, describe, expect, test, vi } from "vitest"

// importService.recoverStalledConversionEventImports: the sweep queues one run
// job per stalled period and survives a failed enqueue.

const mocks = vi.hoisted(() => ({
  listStalled: vi.fn(),
  touchStalled: vi.fn(),
  queueAdd: vi.fn(),
  queueGetJob: vi.fn(),
  freezeReason: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {},
  and: vi.fn(),
  eq: vi.fn(),
}))
vi.mock("@chatbotx.io/database/partials", () => ({
  fileContextTypes: { enum: {} },
  fileStatuses: { enum: {} },
  importStatuses: { enum: {} },
  importTypes: { enum: {} },
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  fileModel: {},
  importModel: {},
}))
vi.mock("@chatbotx.io/database/utils", () => ({
  getPaginationWithDefaults: vi.fn(),
  likeContains: vi.fn(),
  parseOrderBy: vi.fn(),
}))
vi.mock("@chatbotx.io/imports", () => ({ inferImportFormat: vi.fn() }))
vi.mock("@chatbotx.io/imports/file-validation", () => ({
  resolveImportFileFormat: vi.fn(),
}))
vi.mock("@chatbotx.io/imports/registry", () => ({ getImportEntry: vi.fn() }))
vi.mock("@chatbotx.io/utils", () => ({ createId: () => "import-1" }))
vi.mock("@chatbotx.io/worker-config", () => ({
  DefaultJobAction: { runImport: "runImport" },
  defaultQueue: {
    add: (...args: unknown[]) => mocks.queueAdd(...args),
    getJob: (...args: unknown[]) => mocks.queueGetJob(...args),
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  importRepository: {
    listStalledConversionEvents: (...args: unknown[]) =>
      mocks.listStalled(...args),
    touchStalled: (...args: unknown[]) => mocks.touchStalled(...args),
  },
}))
vi.mock("../src/meta-conversions/send-queue", () => ({
  isLiveJobState: (state: string) => state === "waiting" || state === "active",
}))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/meta-conversions/destination", () => ({
  selectConnectedDestination: vi.fn(),
}))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: (...args: unknown[]) =>
    mocks.freezeReason(...args),
}))
vi.mock("../src/inbox/service", () => ({ inboxService: {} }))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { importService } = await import("../src/import/service")

const stalled = (id: string, updatedAt: Date) => ({
  id,
  workspaceId: "ws-1",
  updatedAt,
})
const FIRST_STALL = new Date("2026-08-01T10:00:00.000Z")

const jobIdOf = (call: unknown[]): string | undefined =>
  (call[2] as { jobId?: string } | undefined)?.jobId

beforeEach(() => {
  vi.clearAllMocks()
  mocks.freezeReason.mockResolvedValue({ freezeReason: null })
  mocks.queueAdd.mockResolvedValue(undefined)
  mocks.queueGetJob.mockResolvedValue(undefined)
  mocks.touchStalled.mockResolvedValue(undefined)
})

describe("importService.recoverStalledConversionEventImports", () => {
  test("two sweeps of the same stalled import use the same job id, so the queue keeps one job", async () => {
    mocks.listStalled.mockResolvedValue([stalled("imp-1", FIRST_STALL)])

    await importService.recoverStalledConversionEventImports()
    await importService.recoverStalledConversionEventImports()

    const ids = mocks.queueAdd.mock.calls.map(jobIdOf)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBeDefined()
    expect(ids[1]).toBe(ids[0])
  })

  test("a job still queued or running under the id is left alone", async () => {
    mocks.listStalled.mockResolvedValue([stalled("imp-1", FIRST_STALL)])
    const remove = vi.fn()
    mocks.queueGetJob.mockResolvedValue({
      getState: async () => "waiting",
      remove,
    })

    const queued = await importService.recoverStalledConversionEventImports()

    expect(queued).toBe(0)
    expect(remove).not.toHaveBeenCalled()
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })

  test("a finished job the queue still retains under the id is removed so the recovery is queued", async () => {
    mocks.listStalled.mockResolvedValue([stalled("imp-1", FIRST_STALL)])
    const remove = vi.fn().mockResolvedValue(undefined)
    mocks.queueGetJob.mockResolvedValue({
      getState: async () => "completed",
      remove,
    })

    const queued = await importService.recoverStalledConversionEventImports()

    expect(remove).toHaveBeenCalledOnce()
    expect(mocks.queueAdd).toHaveBeenCalledOnce()
    expect(queued).toBe(1)
  })

  test("a later stall of the same import (its row was touched since) gets a new job id", async () => {
    mocks.listStalled.mockResolvedValueOnce([stalled("imp-1", FIRST_STALL)])
    await importService.recoverStalledConversionEventImports()
    mocks.listStalled.mockResolvedValueOnce([
      stalled("imp-1", new Date(FIRST_STALL.getTime() + 3_600_000)),
    ])
    await importService.recoverStalledConversionEventImports()

    const [first, second] = mocks.queueAdd.mock.calls.map(jobIdOf)
    expect(second).not.toBe(first)
  })

  test("one failed enqueue does not stop the sweep, and only queued imports are counted", async () => {
    mocks.listStalled.mockResolvedValue([
      stalled("imp-1", FIRST_STALL),
      stalled("imp-2", FIRST_STALL),
    ])
    mocks.queueAdd
      .mockRejectedValueOnce(new Error("redis down"))
      .mockResolvedValueOnce(undefined)

    const queued = await importService.recoverStalledConversionEventImports()

    expect(mocks.queueAdd).toHaveBeenCalledTimes(2)
    expect(queued).toBe(1)
    expect(mocks.touchStalled).toHaveBeenCalledWith([])
  })
})
