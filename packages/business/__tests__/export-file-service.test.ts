import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteById: vi.fn(),
  deleteObject: vi.fn(),
  drain: vi.fn(),
  listBatch: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  fileRepository: {
    deleteById: mocks.deleteById,
    listWorkspaceExportsBatch: mocks.listBatch,
  },
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: { deleteObject: mocks.deleteObject },
}))

vi.mock("../src/workspace-lifecycle/purge-batch", () => ({
  drainStoredObjects: mocks.drain,
}))

const { exportFileService } = await import("../src/export-file/service")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.drain.mockResolvedValue({ complete: true, deleted: 0 })
})

describe("exportFileService.purgeWorkspace", () => {
  test("drains the workspace's export files through the shared stored-object drain", async () => {
    const tx = { tx: true }

    await expect(
      exportFileService.purgeWorkspace({
        batchSize: 5,
        deadlineAt: 99,
        workspaceId: "ws-1",
      }),
    ).resolves.toEqual({ complete: true, deleted: 0 })

    const props = mocks.drain.mock.calls[0]?.[0]
    expect(props).toMatchObject({
      batchSize: 5,
      deadlineAt: 99,
      table: "File",
      workspaceId: "ws-1",
    })
    await props.listBatch(7, tx)
    expect(props.objectPath({ id: "1", path: "exports/1.csv" })).toBe(
      "exports/1.csv",
    )
    await props.deleteObject("exports/1.csv")
    await props.deleteRow("1", tx)
    expect(mocks.listBatch).toHaveBeenCalledWith(
      { limit: 7, workspaceId: "ws-1" },
      tx,
    )
    expect(mocks.deleteObject).toHaveBeenCalledWith("exports/1.csv")
    expect(mocks.deleteById).toHaveBeenCalledWith({ id: "1" }, tx)
  })
})
