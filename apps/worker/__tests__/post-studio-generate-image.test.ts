import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  attachToDraft: vi.fn(),
  claim: vi.fn(),
  deleteUnusedFiles: vi.fn(),
  drawPostImage: vi.fn(),
  fail: vi.fn(),
  finish: vi.fn(),
  renewLease: vi.fn(),
  save: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => {
  const actual = await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )
  return {
    ...actual,
    attachFinishedMediaToDraft: state.attachToDraft,
    aiMediaJobService: {
      claim: state.claim,
      deleteUnusedFiles: state.deleteUnusedFiles,
      fail: state.fail,
      finish: state.finish,
      renewLease: state.renewLease,
    },
  }
})
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/post-studio/draw-post-image", () => ({
  drawPostImage: state.drawPostImage,
}))
vi.mock("../src/post-studio/save-library-file", () => ({
  saveGeneratedLibraryFile: state.save,
}))

const { generateImageHandler } = await import(
  "../src/post-studio/handlers/generate-image"
)

const ref = { jobId: "job-1", workspaceId: "ws-1" }
const job = {
  id: "job-1",
  input: {
    aspect: "4:5",
    attachToSocialPostId: "post-1",
    kind: "image",
    text: "Salted coffee",
  },
  progress: {},
  resultFileIds: [],
  status: "running",
  workspaceId: "ws-1",
}

beforeEach(() => {
  vi.resetAllMocks()
  state.claim.mockResolvedValue({ attempt: 1, job })
  state.drawPostImage.mockResolvedValue({
    bytes: Buffer.from("img"),
    mimeType: "image/jpeg",
  })
  state.save.mockResolvedValue("file-1")
})

describe("generateImageHandler", () => {
  test("a finished job has one library file made by AI, and it is attached to the draft", async () => {
    state.finish.mockResolvedValue(true)

    await generateImageHandler(ref)

    expect(state.drawPostImage).toHaveBeenCalledWith(
      expect.objectContaining({
        aspect: "4:5",
        text: "Salted coffee",
        workspaceId: "ws-1",
      }),
    )
    expect(state.save).toHaveBeenCalledTimes(1)
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        aiGenerated: true,
        mimeType: "image/jpeg",
        workspaceId: "ws-1",
      }),
    )
    expect(state.finish).toHaveBeenCalledWith(
      expect.objectContaining({ resultFileIds: ["file-1"] }),
    )
    expect(state.attachToDraft).toHaveBeenCalledWith(
      expect.objectContaining({ resultFileIds: ["file-1"] }),
    )
    expect(state.deleteUnusedFiles).toHaveBeenCalledWith({
      id: "job-1",
      trackedFileIds: new Set(["file-1"]),
      workspaceId: "ws-1",
    })
  })

  test("a job canceled before the file is saved: the file is deleted and not attached", async () => {
    state.finish.mockResolvedValue(false)

    await generateImageHandler(ref)

    expect(state.attachToDraft).not.toHaveBeenCalled()
    expect(state.deleteUnusedFiles).toHaveBeenCalledWith({
      id: "job-1",
      trackedFileIds: new Set(["file-1"]),
      workspaceId: "ws-1",
    })
  })

  test("no AI that can draw: the job fails with imageModelUnavailable and saves nothing", async () => {
    state.drawPostImage.mockResolvedValue({
      errorCode: "imageModelUnavailable",
    })
    state.fail.mockResolvedValue(true)
    state.finish.mockResolvedValue(false)

    await generateImageHandler(ref)

    expect(state.fail).toHaveBeenCalledWith({
      attempt: 1,
      errorCode: "imageModelUnavailable",
      id: "job-1",
      workspaceId: "ws-1",
    })
    expect(state.save).not.toHaveBeenCalled()
    expect(state.attachToDraft).not.toHaveBeenCalled()
  })

  test("a style stored with the job reaches the drawing", async () => {
    state.finish.mockResolvedValue(true)
    state.claim.mockResolvedValue({
      attempt: 1,
      job: { ...job, input: { ...job.input, style: "seasonal" } },
    })

    await generateImageHandler(ref)

    expect(state.drawPostImage).toHaveBeenCalledWith(
      expect.objectContaining({ style: "seasonal" }),
    )
  })

  test("a direction stored with the job reaches the drawing", async () => {
    state.finish.mockResolvedValue(true)
    state.claim.mockResolvedValue({
      attempt: 1,
      job: { ...job, input: { ...job.input, direction: "bright light" } },
    })

    await generateImageHandler(ref)

    expect(state.drawPostImage).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "bright light" }),
    )
  })

  test("a safety refusal fails the job with its code and the provider's categories", async () => {
    state.drawPostImage.mockResolvedValue({
      errorCode: "contentRejected",
      errorDetail: "HARM_CATEGORY_HARASSMENT",
    })
    state.fail.mockResolvedValue(true)
    state.finish.mockResolvedValue(false)

    await generateImageHandler(ref)

    expect(state.fail).toHaveBeenCalledWith({
      attempt: 1,
      errorCode: "contentRejected",
      errorDetail: "HARM_CATEGORY_HARASSMENT",
      id: "job-1",
      workspaceId: "ws-1",
    })
    expect(state.save).not.toHaveBeenCalled()
  })

  test("a prompt sent with the job is drawn as it is", async () => {
    state.finish.mockResolvedValue(true)
    state.claim.mockResolvedValue({
      attempt: 1,
      job: { ...job, input: { ...job.input, prompt: "A red cup" } },
    })

    await generateImageHandler(ref)

    expect(state.drawPostImage).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "A red cup" }),
    )
  })
})
