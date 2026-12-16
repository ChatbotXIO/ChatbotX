import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({ deleteFile: vi.fn(), warn: vi.fn() }))

vi.mock("../src/media-library/service", () => ({
  mediaLibraryService: { deleteFileUnlessUsedByPosts: state.deleteFile },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: state.warn },
}))

const { deleteAiMediaJobFiles, filesMadeByAiMediaJob } = await import(
  "../src/ai-media-job/files"
)

beforeEach(() => vi.resetAllMocks())

describe("deleteAiMediaJobFiles", () => {
  test("deletes each file of the workspace, keeping the ones a post uses (the library decides)", async () => {
    await deleteAiMediaJobFiles({ fileIds: ["a", "b"], workspaceId: "ws-1" })

    expect(state.deleteFile).toHaveBeenCalledTimes(2)
    expect(state.deleteFile).toHaveBeenCalledWith({
      fileId: "a",
      shouldDeleteObject: expect.any(Function),
      workspaceId: "ws-1",
    })
  })

  test("a file that cannot be deleted is logged and the others still go", async () => {
    state.deleteFile.mockRejectedValueOnce(new Error("gone"))

    await deleteAiMediaJobFiles({ fileIds: ["a", "b"], workspaceId: "ws-1" })

    expect(state.deleteFile).toHaveBeenCalledTimes(2)
    expect(state.warn).toHaveBeenCalledTimes(1)
  })
})

describe("filesMadeByAiMediaJob", () => {
  test("the voice-overs and the recorded scene pictures, without the scenes not drawn yet", () => {
    expect(
      filesMadeByAiMediaJob({
        input: {},
        progress: { done: 1, total: 3, sceneImageFileIds: [null, "s2", null] },
        resultFileIds: ["v1"],
      }),
    ).toEqual(["v1", "s2"])
    expect(
      filesMadeByAiMediaJob({
        input: {},
        progress: { done: 0, total: 1 },
        resultFileIds: ["a"],
      }),
    ).toEqual(["a"])
  })

  test("the pictures imported from scene urls are the job's too, so they go with it", () => {
    expect(
      filesMadeByAiMediaJob({
        input: { importedFileIds: ["i1", "i2"], scenes: [] },
        progress: { done: 0, total: 3 },
        resultFileIds: [],
      }),
    ).toEqual(["i1", "i2"])
    expect(
      filesMadeByAiMediaJob({
        input: { voice: false },
        progress: { done: 0, total: 3 },
        resultFileIds: [],
      }),
    ).toEqual([])
  })
})
