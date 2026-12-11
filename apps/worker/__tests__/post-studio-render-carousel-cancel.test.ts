import { Readable } from "node:stream"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  claim: vi.fn(),
  deleteFile: vi.fn(),
  deleteUnusedFiles: vi.fn(),
  fail: vi.fn(),
  finish: vi.fn(),
  save: vi.fn(),
  setProgress: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  aiMediaJobService: {
    claim: state.claim,
    deleteUnusedFiles: state.deleteUnusedFiles,
    fail: state.fail,
    finish: state.finish,
    renewLease: vi.fn().mockResolvedValue(true),
    setProgress: state.setProgress,
  },
  attachFinishedMediaToDraft: vi.fn(),
  filesMadeByAiMediaJob: () => [],
  mediaLibraryFileService: {
    findById: async ({ id }: { id: string }) => ({
      aiGenerated: false,
      id,
      mimeType: "image/jpeg",
      path: `p/${id}`,
      size: 10,
      status: "ready",
    }),
  },
  mediaLibraryService: { findFiles: vi.fn().mockResolvedValue([]) },
}))
vi.mock("@chatbotx.io/business/dynamic-image/post-frames", () => ({
  renderSlide: async () => {
    const { default: sharp } = await import("sharp")
    return await sharp({
      create: { background: "#c85028", channels: 3, height: 5, width: 4 },
    })
      .png()
      .toBuffer()
  },
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    getObjectStream: async () => ({
      stream: Readable.from([Buffer.from("bytes")]),
    }),
    headObject: async () => ({ ContentLength: 5 }),
  },
}))
vi.mock("../src/post-studio/draw-post-image", () => ({
  drawPostImage: vi.fn(),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/post-studio/save-library-file", () => ({
  saveGeneratedLibraryFile: state.save,
}))

const { renderCarouselHandler } = await import(
  "../src/post-studio/handlers/render-carousel"
)

beforeEach(() => {
  vi.resetAllMocks()
  let made = 0
  state.save.mockImplementation(async () => `file-${++made}`)
  // The row was canceled: nothing it made is used any more.
  state.deleteUnusedFiles.mockImplementation(
    ({ trackedFileIds }: { trackedFileIds: ReadonlySet<string> }) => {
      for (const fileId of trackedFileIds) {
        state.deleteFile(fileId)
      }
      return Promise.resolve()
    },
  )
  state.finish.mockResolvedValue(false)
  state.claim.mockResolvedValue({
    attempt: 1,
    job: {
      id: "job-1",
      input: {
        kind: "carousel",
        slides: [0, 1, 2, 3].map((index) => ({
          body: null,
          headline: `Slide ${index}`,
          mediaFileId: `img-${index}`,
        })),
      },
      progress: { done: 0, total: 4 },
      resultFileIds: [],
      workspaceId: "ws-1",
    },
  })
})

describe("a canceled carousel job, through the real claim helper", () => {
  test("every slide file made before the cancel is deleted and none is the result", async () => {
    // The first progress write lands; the cancel makes the second one refuse.
    state.setProgress.mockResolvedValueOnce(true).mockResolvedValue(false)

    await renderCarouselHandler({ jobId: "job-1", workspaceId: "ws-1" })

    expect(state.save).toHaveBeenCalledTimes(2)
    expect(state.finish).toHaveBeenCalledWith(
      expect.objectContaining({ resultFileIds: [] }),
    )
    expect(state.deleteFile.mock.calls.map((call) => call[0])).toEqual([
      "file-1",
      "file-2",
    ])
    expect(state.fail).not.toHaveBeenCalled()
  })
})
