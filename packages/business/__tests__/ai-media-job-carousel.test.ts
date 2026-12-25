import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  redisStore: new Map<string, string>(),
  createWithinLimit: vi.fn(),
  emit: vi.fn(),
  enqueue: vi.fn(),
  findByIds: vi.fn(),
  findReplayable: vi.fn(),
  importCleanup: vi.fn(),
  importResolve: vi.fn(),
  imported: [] as string[],
}))

vi.mock("../src/ai-platform/workspace-service", () => ({
  aiPlatformWorkspaceService: { getStatus: vi.fn() },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () =>
  (await import("./helpers/post-ai-redis")).fakePostAiRedis(state.redisStore),
)
vi.mock("@chatbotx.io/database/repositories", () => ({
  aiMediaJobRepository: {
    createWithinLimit: state.createWithinLimit,
    findReplayable: state.findReplayable,
  },
  mediaLibraryFileRepository: { findByIds: state.findByIds },
  socialPostRepository: { findForWorkspace: vi.fn() },
}))
vi.mock("../src/social-post/media", () => ({
  MAX_SOCIAL_MEDIA_PER_POST: 20,
  MediaImportSession: class {
    cleanup = state.importCleanup
    resolve = state.importResolve
    get importedFileIds() {
      return state.imported
    }
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueuePostStudioJob: state.enqueue,
  postStudioActionByMediaKind: { carousel: "renderCarousel" },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/media-library/service", () => ({
  mediaLibraryService: { findFiles: vi.fn() },
}))
vi.mock("../src/ai-media-job/notify", () => ({
  emitAiMediaJobChanged: state.emit,
}))

const HASH = /^[0-9a-f]{64}$/

const { aiMediaJobService } = await import("../src/ai-media-job/service")

const slide = (mediaFileId: string | null = null) => ({
  body: null,
  headline: "Salted coffee",
  mediaFileId,
})
const carousel = (slides = [slide(), slide(), slide(), slide()]) => ({
  actorId: "u1" as string | null,
  caller: "user:u1",
  kind: "carousel" as const,
  slides,
  workspaceId: "ws-1",
})

beforeEach(() => {
  vi.resetAllMocks()
  state.imported = []
  state.createWithinLimit.mockResolvedValue({
    job: { id: "job-1" },
    outcome: "created",
  })
  state.findByIds.mockResolvedValue([])
})

describe("aiMediaJobService.create: carousel", () => {
  test("queues the job for the carousel action with one progress unit per slide, one carousel at a time", async () => {
    await expect(aiMediaJobService.create(carousel())).resolves.toEqual({
      id: "job-1",
    })

    expect(state.createWithinLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "carousel",
        maxActive: 1,
        origin: "posts",
        total: 4,
        workspaceId: "ws-1",
      }),
    )
    expect(state.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: "renderCarousel", jobId: "job-1" }),
    )
  })

  test("the stored request holds the slides and no caller data", async () => {
    await aiMediaJobService.create(carousel())

    const { input } = state.createWithinLimit.mock.calls[0][0]
    expect(input.slides).toHaveLength(4)
    expect(JSON.stringify(input)).not.toContain("user:u1")
  })

  test("the library backgrounds are checked with one query", async () => {
    state.findByIds.mockResolvedValue([
      { id: "f1", mimeType: "image/png" },
      { id: "f2", mimeType: "image/jpeg" },
    ])

    await aiMediaJobService.create(
      carousel([slide("f1"), slide("f2"), slide("f1"), slide()]),
    )

    expect(state.findByIds).toHaveBeenCalledTimes(1)
    expect(state.findByIds).toHaveBeenCalledWith({
      ids: ["f1", "f2"],
      workspaceId: "ws-1",
    })
  })

  test("a background of another workspace is 404 and no job is created", async () => {
    state.findByIds.mockResolvedValue([])

    await expect(
      aiMediaJobService.create(carousel([slide("other"), slide(), slide()])),
    ).rejects.toMatchObject({ httpStatusCode: 404 })

    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a background that is not an image is refused", async () => {
    state.findByIds.mockResolvedValue([{ id: "f1", mimeType: "video/mp4" }])

    await expect(
      aiMediaJobService.create(carousel([slide("f1"), slide(), slide()])),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
  })

  test("a second carousel while one runs is 409 mediaJobInProgress", async () => {
    state.createWithinLimit.mockResolvedValue({ outcome: "limitReached" })

    await expect(aiMediaJobService.create(carousel())).rejects.toMatchObject({
      code: "mediaJobInProgress",
      httpStatusCode: 409,
    })
    expect(state.enqueue).not.toHaveBeenCalled()
  })

  describe("a slide with a public picture url", () => {
    const withUrl = () =>
      carousel([
        { ...slide(), url: "https://shop.example/a.jpg" },
        slide("f2"),
        slide(),
      ])

    test("the picture is imported for free before the job exists and stored as a library id, never as the url", async () => {
      state.importResolve.mockResolvedValue([
        { kind: "image", mediaLibraryFileId: "imported-1" },
      ])
      state.imported = ["imported-1"]
      state.findReplayable.mockResolvedValue(null)
      state.findByIds.mockResolvedValue([
        { id: "f2", mimeType: "image/png" },
        { id: "imported-1", mimeType: "image/jpeg" },
      ])

      await aiMediaJobService.create(withUrl())

      expect(state.importResolve).toHaveBeenCalledWith([
        { url: "https://shop.example/a.jpg" },
      ])
      const stored = state.createWithinLimit.mock.calls[0][0].input
      expect(
        stored.slides.map((item: { mediaFileId: string }) => item.mediaFileId),
      ).toEqual(["imported-1", "f2", null])
      expect(JSON.stringify(stored)).not.toContain("shop.example")
      expect(stored.importedFileIds).toEqual(["imported-1"])
      expect(stored.askedHash).toMatch(HASH)
      expect(state.importCleanup).not.toHaveBeenCalled()
    })

    test("the same key and request downloads nothing and returns the first job", async () => {
      state.findReplayable.mockResolvedValue(null)
      state.importResolve.mockResolvedValue([
        { kind: "image", mediaLibraryFileId: "imported-1" },
      ])
      state.findByIds.mockResolvedValue([
        { id: "f2", mimeType: "image/png" },
        { id: "imported-1", mimeType: "image/jpeg" },
      ])
      await aiMediaJobService.create({ ...withUrl(), idempotencyKey: "k1" })
      const { askedHash } = state.createWithinLimit.mock.calls[0][0].input
      state.importResolve.mockClear()
      state.findReplayable.mockResolvedValue({
        id: "job-9",
        input: { askedHash },
      })

      await expect(
        aiMediaJobService.create({ ...withUrl(), idempotencyKey: "k1" }),
      ).resolves.toEqual({ id: "job-9" })

      expect(state.importResolve).not.toHaveBeenCalled()
    })

    test("the same key with other urls is 422 idempotencyKeyReused", async () => {
      state.findReplayable.mockResolvedValue({
        id: "job-9",
        input: { askedHash: "something-else" },
      })

      await expect(
        aiMediaJobService.create({ ...withUrl(), idempotencyKey: "k1" }),
      ).rejects.toMatchObject({
        code: "idempotencyKeyReused",
        httpStatusCode: 422,
      })
      expect(state.importResolve).not.toHaveBeenCalled()
    })

    test("a url that is not an image is refused and what was imported is removed", async () => {
      state.findReplayable.mockResolvedValue(null)
      state.importResolve.mockResolvedValue([
        { kind: "video", mediaLibraryFileId: "v1" },
      ])

      await expect(aiMediaJobService.create(withUrl())).rejects.toMatchObject({
        httpStatusCode: 422,
      })

      expect(state.importCleanup).toHaveBeenCalled()
      expect(state.createWithinLimit).not.toHaveBeenCalled()
    })
  })
})
