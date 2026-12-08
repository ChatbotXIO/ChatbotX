import { beforeEach, describe, expect, test, vi } from "vitest"
import { WorkspacePurgeIncompleteError } from "../../errors"

const { mockExecute, mockTransaction } = vi.hoisted(() => {
  const execute = vi.fn()
  return {
    mockExecute: execute,
    mockTransaction: vi.fn((callback: (tx: unknown) => unknown) =>
      callback({ execute }),
    ),
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mockTransaction },
  sql: Object.assign(
    vi.fn(() => ({})),
    { raw: vi.fn(() => "") },
  ),
}))
const { mockWarn } = vi.hoisted(() => ({ mockWarn: vi.fn() }))
vi.mock("../../logger", () => ({ logger: { info: vi.fn(), warn: mockWarn } }))

const { drainInBatches, drainStoredObjects, withPurgeTimeouts } = await import(
  "../purge-batch"
)

const props = {
  batchSize: 2,
  deadlineAt: Date.now() + 60_000,
  maxBatches: 2,
  table: "Example",
  workspaceId: "workspace-1",
}

describe("purge batch helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockExecute.mockResolvedValue(undefined)
  })

  test("throws incomplete before starting a batch when the deadline has elapsed", async () => {
    await expect(
      drainInBatches({
        ...props,
        deadlineAt: Date.now(),
        runBatch: vi.fn(),
      }),
    ).rejects.toBeInstanceOf(WorkspacePurgeIncompleteError)
  })

  test("throws incomplete when every permitted batch is full", async () => {
    await expect(
      drainInBatches({
        ...props,
        runBatch: async () => ({ count: 2, value: undefined }),
      }),
    ).rejects.toBeInstanceOf(WorkspacePurgeIncompleteError)
  })

  test.each([
    "55P03",
    "57014",
  ])("maps PostgreSQL %s timeout errors to incomplete", async (code) => {
    mockTransaction.mockRejectedValueOnce({ code })

    await expect(
      withPurgeTimeouts({
        fn: async () => undefined,
        table: "Example",
        workspaceId: "workspace-1",
      }),
    ).rejects.toBeInstanceOf(WorkspacePurgeIncompleteError)
  })

  test("rethrows non-timeout failures", async () => {
    const error = new Error("database unavailable")
    mockTransaction.mockRejectedValueOnce(error)

    await expect(
      withPurgeTimeouts({
        fn: async () => undefined,
        table: "Example",
        workspaceId: "workspace-1",
      }),
    ).rejects.toBe(error)
  })
})

describe("drainStoredObjects", () => {
  const row = (id: string) => ({ id })
  const drain = {
    deleteObject: vi.fn(),
    deleteRow: vi.fn(),
    listBatch: vi.fn(),
    logLabel: "example.purgeWorkspace",
    objectPath: (item: { id: string }) => `objects/${item.id}`,
    table: "Example",
    workspaceId: "workspace-1",
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockExecute.mockResolvedValue(undefined)
    drain.deleteObject.mockResolvedValue(undefined)
    drain.deleteRow.mockResolvedValue(undefined)
  })

  test("deletes each object before its row and ends on a short batch", async () => {
    drain.listBatch.mockResolvedValueOnce([row("1"), row("2")])

    await expect(
      drainStoredObjects({ ...drain, batchSize: 5 }),
    ).resolves.toEqual({ complete: true, deleted: 2 })

    expect(drain.listBatch).toHaveBeenCalledWith(5, { execute: mockExecute })
    expect(drain.deleteObject.mock.invocationCallOrder[0]).toBeLessThan(
      drain.deleteRow.mock.invocationCallOrder[0] ?? 0,
    )
    expect(drain.deleteRow).toHaveBeenCalledWith("2", { execute: mockExecute })
    // List and row deletes each run under the purge timeouts.
    expect(mockTransaction).toHaveBeenCalledTimes(3)
  })

  test("an empty workspace is complete at once", async () => {
    drain.listBatch.mockResolvedValueOnce([])

    await expect(drainStoredObjects(drain)).resolves.toEqual({
      complete: true,
      deleted: 0,
    })
    expect(drain.deleteObject).not.toHaveBeenCalled()
  })

  test("keeps going while batches come back full", async () => {
    drain.listBatch
      .mockResolvedValueOnce([row("1"), row("2")])
      .mockResolvedValueOnce([row("3")])

    await expect(
      drainStoredObjects({ ...drain, batchSize: 2 }),
    ).resolves.toEqual({ complete: true, deleted: 3 })
    expect(drain.listBatch).toHaveBeenCalledTimes(2)
  })

  test("a failed object delete keeps its row and leaves the pass incomplete", async () => {
    drain.listBatch.mockResolvedValueOnce([row("1"), row("2")])
    drain.deleteObject
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("storage down"))

    await expect(
      drainStoredObjects({ ...drain, batchSize: 5 }),
    ).resolves.toEqual({ complete: false, deleted: 1 })

    expect(drain.deleteRow).toHaveBeenCalledTimes(1)
    expect(mockWarn).toHaveBeenCalledTimes(1)
  })

  test("stops after the batch limit and reports the rest as incomplete", async () => {
    drain.listBatch.mockResolvedValue([row("1"), row("2")])

    await expect(
      drainStoredObjects({ ...drain, batchSize: 2, maxBatches: 3 }),
    ).resolves.toEqual({ complete: false, deleted: 6 })
    expect(drain.listBatch).toHaveBeenCalledTimes(3)
  })

  test("a deadline already passed stops before any statement", async () => {
    await expect(
      drainStoredObjects({ ...drain, deadlineAt: Date.now() - 1 }),
    ).resolves.toEqual({ complete: false, deleted: 0 })
    expect(drain.listBatch).not.toHaveBeenCalled()
  })

  test("a deadline that passes mid-batch stops before the next object", async () => {
    const now = vi.spyOn(Date, "now")
    now.mockReturnValueOnce(0) // before the batch
    now.mockReturnValueOnce(0) // before the first object
    now.mockReturnValue(10_000) // before the second
    drain.listBatch.mockResolvedValueOnce([row("1"), row("2")])

    await expect(
      drainStoredObjects({ ...drain, batchSize: 5, deadlineAt: 5000 }),
    ).resolves.toEqual({ complete: false, deleted: 1 })

    expect(drain.deleteObject).toHaveBeenCalledTimes(1)
    now.mockRestore()
  })
})
