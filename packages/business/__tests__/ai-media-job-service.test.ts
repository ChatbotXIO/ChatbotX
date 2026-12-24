import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  redisStore: new Map<string, string>(),
  cancel: vi.fn(),
  claim: vi.fn(),
  fail: vi.fn(),
  failStale: vi.fn(),
  finish: vi.fn(),
  renewLease: vi.fn(),
  setProgress: vi.fn(),
  requeueStale: vi.fn(),
  deleteFiles: vi.fn(),
  createWithinLimit: vi.fn(),
  emit: vi.fn(),
  enqueue: vi.fn(),
  findByIds: vi.fn(),
  findById: vi.fn(),
  findFiles: vi.fn(),
  findPost: vi.fn(),
  assertVoiceName: vi.fn(),
  resolveVoice: vi.fn(),
  findReplayable: vi.fn(),
  importCleanup: vi.fn(),
  importResolve: vi.fn(),
  imported: [] as string[],
  // The action table of this build is empty; these tests register both kinds.
  actions: { image: "generateImage", video: "renderVideo" } as Record<
    string,
    string
  >,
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
    cancel: state.cancel,
    claim: state.claim,
    fail: state.fail,
    failStale: state.failStale,
    finish: state.finish,
    renewLease: state.renewLease,
    setProgress: state.setProgress,
    requeueStale: state.requeueStale,
    createWithinLimit: state.createWithinLimit,
    findById: state.findById,
    findReplayable: state.findReplayable,
  },
  mediaLibraryFileRepository: { findByIds: state.findByIds },
  socialPostRepository: { findForWorkspace: state.findPost },
}))
vi.mock("../src/social-post/media", () => ({
  MAX_SOCIAL_MEDIA_PER_POST: 20,
  MediaImportSession: class {
    resolve = state.importResolve
    cleanup = state.importCleanup
    get importedFileIds() {
      return state.imported
    }
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueuePostStudioJob: state.enqueue,
  get postStudioActionByMediaKind() {
    return state.actions
  },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/ai-media-job/files", async () => ({
  ...(await vi.importActual<typeof import("../src/ai-media-job/files")>(
    "../src/ai-media-job/files",
  )),
  deleteAiMediaJobFiles: state.deleteFiles,
}))
vi.mock("../src/media-library/service", () => ({
  mediaLibraryService: { findFiles: state.findFiles },
}))
vi.mock("../src/social-post-ai/ai-choice.service", () => ({
  assertVoiceName: state.assertVoiceName,
  postAiChoiceService: { resolve: state.resolveVoice },
}))
vi.mock("../src/ai-media-job/notify", () => ({
  emitAiMediaJobChanged: state.emit,
}))

const { aiMediaJobService } = await import("../src/ai-media-job/service")
const { aiCallsOf } = await import("../src/ai-media-job/resource")
const redis = await import("@chatbotx.io/redis")
const { postAiLimits } = await import("@chatbotx.io/utils/post-ai-limits")

const HASH = /^[0-9a-f]{64}$/
const keyOf = (): string =>
  state.createWithinLimit.mock.calls.at(-1)?.[0].idempotencyKey

const scene = (mediaFileId: string | null = null) => ({
  mediaFileId,
  text: "Cold and creamy",
})
const video = (scenes = [scene(), scene(), scene()]) => ({
  actorId: "u1" as string | null,
  caller: "user:u1",
  kind: "video" as const,
  scenes,
  voice: false,
  workspaceId: "ws-1",
})
const row = (overrides: Record<string, unknown> = {}) => ({
  attempt: 0,
  errorCode: null,
  id: "job-1",
  kind: "video",
  leaseExpiresAt: new Date(Date.now() + 60_000),
  progress: { done: 0, total: 3 },
  queuedAt: new Date(),
  resultFileIds: [],
  status: "queued",
  workspaceId: "ws-1",
  ...overrides,
})

beforeEach(() => {
  vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "true")
  vi.resetAllMocks()
  state.imported = []
  state.actions = { image: "generateImage", video: "renderVideo" }
  state.createWithinLimit.mockResolvedValue({
    job: row(),
    outcome: "created",
  })
  state.findByIds.mockResolvedValue([])
  state.findFiles.mockResolvedValue([])
})

describe("aiMediaJobService.create: scene urls and attaching to a draft", () => {
  const withUrl = () =>
    video([
      { mediaFileId: null, text: "One", url: "https://shop.example/a.jpg" },
      scene("f2"),
      scene(),
    ])

  test("a scene url is imported before the job exists and stored as a library id; the url is not stored", async () => {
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
      stored.scenes.map((item: { mediaFileId: string }) => item.mediaFileId),
    ).toEqual(["imported-1", "f2", null])
    expect(JSON.stringify(stored.scenes)).not.toContain("shop.example")
    expect(stored.importedFileIds).toEqual(["imported-1"])
    expect(stored.askedHash).toMatch(HASH)
    expect(state.importCleanup).not.toHaveBeenCalled()
  })

  test("a repeat of the same request downloads nothing and returns the first job", async () => {
    state.importResolve.mockResolvedValue([
      { kind: "image", mediaLibraryFileId: "imported-1" },
    ])
    state.findReplayable.mockResolvedValue(null)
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

  test("the same key with other urls is 422 idempotencyKeyReused and nothing is downloaded", async () => {
    state.findReplayable.mockResolvedValue({
      id: "job-9",
      input: { askedHash: "other" },
    })

    await expect(
      aiMediaJobService.create({ ...withUrl(), idempotencyKey: "k1" }),
    ).rejects.toMatchObject({ code: "idempotencyKeyReused" })
    expect(state.importResolve).not.toHaveBeenCalled()
  })

  test("a url that is not an image is refused and what was imported is removed", async () => {
    state.findReplayable.mockResolvedValue(null)
    state.importResolve.mockResolvedValue([
      { kind: "video", mediaLibraryFileId: "imported-1" },
    ])

    await expect(aiMediaJobService.create(withUrl())).rejects.toMatchObject({
      httpStatusCode: 422,
    })

    expect(state.importCleanup).toHaveBeenCalled()
    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a job that is not created (limit reached) removes the files this call imported", async () => {
    state.findReplayable.mockResolvedValue(null)
    state.importResolve.mockResolvedValue([
      { kind: "image", mediaLibraryFileId: "imported-1" },
    ])
    state.findByIds.mockResolvedValue([
      { id: "f2", mimeType: "image/png" },
      { id: "imported-1", mimeType: "image/jpeg" },
    ])
    state.createWithinLimit.mockResolvedValue({ outcome: "limitReached" })

    await expect(aiMediaJobService.create(withUrl())).rejects.toMatchObject({
      code: "mediaJobInProgress",
    })

    expect(state.importCleanup).toHaveBeenCalled()
  })

  test("a key the caller chose replays its job whatever its status; a derived key does not", async () => {
    await aiMediaJobService.create({ ...video(), idempotencyKey: "mine" })
    await aiMediaJobService.create(video())

    expect(
      state.createWithinLimit.mock.calls.map(([call]) => call.replayAnyStatus),
    ).toEqual([true, false])
  })

  test("a job for a draft needs the post to be a draft of this workspace", async () => {
    state.findPost.mockResolvedValue({ status: "scheduled" })
    await expect(
      aiMediaJobService.create({ ...video(), attachToSocialPostId: "p1" }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })

    state.findPost.mockResolvedValue(null)
    await expect(
      aiMediaJobService.create({ ...video(), attachToSocialPostId: "p1" }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(state.createWithinLimit).not.toHaveBeenCalled()

    state.findPost.mockResolvedValue({ status: "draft" })
    await aiMediaJobService.create({ ...video(), attachToSocialPostId: "p1" })
    expect(
      state.createWithinLimit.mock.calls[0][0].input.attachToSocialPostId,
    ).toBe("p1")
  })
})

describe("aiMediaJobService.create: the scene limit of the server", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test("a video with more scenes than POST_STUDIO_MAX_SCENES is 422 and nothing is queued", async () => {
    vi.stubEnv("POST_STUDIO_MAX_SCENES", "4")

    await expect(
      aiMediaJobService.create({
        ...video([scene(), scene(), scene(), scene(), scene()]),
      }),
    ).rejects.toMatchObject({ field: "scenes", httpStatusCode: 422 })
    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a video up to the limit is queued", async () => {
    vi.stubEnv("POST_STUDIO_MAX_SCENES", "4")
    state.findReplayable.mockResolvedValue(null)

    await aiMediaJobService.create({
      ...video([scene(), scene(), scene(), scene()]),
    })

    expect(state.createWithinLimit).toHaveBeenCalled()
  })
})

describe("aiMediaJobService.create", () => {
  test("inserts the queued row first, then enqueues attempt 0, and announces queued", async () => {
    const order: string[] = []
    state.createWithinLimit.mockImplementation(() => {
      order.push("insert")
      return Promise.resolve({ job: row(), outcome: "created" })
    })
    state.enqueue.mockImplementation(() => {
      order.push("enqueue")
      return Promise.resolve()
    })

    await expect(aiMediaJobService.create(video())).resolves.toEqual({
      id: "job-1",
    })

    expect(order).toEqual(["insert", "enqueue"])
    expect(state.enqueue).toHaveBeenCalledWith({
      action: "renderVideo",
      attempt: 0,
      jobId: "job-1",
      workspaceId: "ws-1",
    })
    expect(state.emit).toHaveBeenCalledWith({
      jobId: "job-1",
      status: "queued",
      workspaceId: "ws-1",
    })
  })

  test("the limit and kind go to the locked insert: one video, three images", async () => {
    await aiMediaJobService.create(video())
    await aiMediaJobService.create({
      actorId: "u1",
      caller: "user:u1",
      aspect: "1:1",
      kind: "image",
      text: "Salted coffee",
      workspaceId: "ws-1",
    })

    expect(state.createWithinLimit.mock.calls.map(([call]) => call)).toEqual([
      expect.objectContaining({ kind: "video", maxActive: 1, total: 3 }),
      expect.objectContaining({ kind: "image", maxActive: 3, total: 1 }),
    ])
  })

  test("the stored request holds what the worker needs and neither the actor nor the key", async () => {
    await aiMediaJobService.create({ ...video(), idempotencyKey: "k1" })

    const call = state.createWithinLimit.mock.calls[0][0]
    expect(call.idempotencyKey).toMatch(HASH)
    expect(call.input).toEqual({
      askedHash: expect.stringMatching(HASH),
      kind: "video",
      scenes: video().scenes,
      voice: false,
    })
    expect(call.createdBy).toBe("u1")
  })

  test("a voiced video stores the speech chosen now, and a voice asked for wins", async () => {
    const resolved = {
      choice: { integrationId: "elevenlabs", model: "eleven_v3", voice: "v1" },
    }
    state.resolveVoice.mockResolvedValue(resolved)

    await aiMediaJobService.create({ ...video(), voice: true })
    await aiMediaJobService.create({
      ...video(),
      voice: true,
      voiceName: "v2",
    })

    const inputs = state.createWithinLimit.mock.calls.map(([c]) => c.input)
    expect(inputs[0].speech).toEqual({
      model: "eleven_v3",
      provider: "elevenlabs",
      voice: "v1",
    })
    expect(inputs[1].speech.voice).toBe("v2")
    expect(state.assertVoiceName).toHaveBeenCalledWith({
      resolved,
      voiceName: "v2",
      workspaceId: "ws-1",
    })
    expect(state.resolveVoice).toHaveBeenCalledWith({
      task: "voice",
      workspaceId: "ws-1",
    })
  })

  test("a repeat after the default voice changed carries the same askedHash; another request does not", async () => {
    state.resolveVoice.mockResolvedValue({
      choice: { integrationId: "openai", model: "tts-1", voice: "alloy" },
    })
    await aiMediaJobService.create({
      ...video(),
      idempotencyKey: "k1",
      voice: true,
    })
    state.resolveVoice.mockResolvedValue({
      choice: { integrationId: "elevenlabs", model: "eleven_v3", voice: "v1" },
    })
    await aiMediaJobService.create({
      ...video(),
      idempotencyKey: "k1",
      voice: true,
    })
    await aiMediaJobService.create({
      ...video([scene(), scene()]),
      idempotencyKey: "k1",
      voice: true,
    })

    const [first, repeat, other] = state.createWithinLimit.mock.calls.map(
      ([c]) => c,
    )
    // The repository replays by `askedHash`, so the changed speech the server
    // added cannot turn the repeat into a 422.
    expect(repeat.input.speech).not.toEqual(first.input.speech)
    expect(repeat.idempotencyKey).toBe(first.idempotencyKey)
    expect(repeat.input.askedHash).toMatch(HASH)
    expect(repeat.input.askedHash).toBe(first.input.askedHash)
    expect(other.input.askedHash).not.toBe(first.input.askedHash)
  })

  test("a voiced video made when no provider can read stores speech null; a silent one stores none", async () => {
    state.resolveVoice.mockResolvedValue(null)

    await aiMediaJobService.create({ ...video(), voice: true })
    await aiMediaJobService.create(video())

    const inputs = state.createWithinLimit.mock.calls.map(([c]) => c.input)
    expect(inputs[0].speech).toBeNull()
    expect("speech" in inputs[1]).toBe(false)
  })

  test("without a key the same call repeated gets the same derived key, so the repository returns the first job", async () => {
    await aiMediaJobService.create(video())
    const first = keyOf()
    await aiMediaJobService.create(video())

    expect(keyOf()).toMatch(HASH)
    expect(keyOf()).toBe(first)
  })

  test("the derived key tells apart another request, another caller of the same workspace, and a sent key", async () => {
    await aiMediaJobService.create(video())
    const base = keyOf()
    await aiMediaJobService.create(video([scene(), scene(), scene(), scene()]))
    const otherRequest = keyOf()
    await aiMediaJobService.create({ ...video(), caller: "token:t9" })
    const otherCaller = keyOf()
    await aiMediaJobService.create({ ...video(), idempotencyKey: "k1" })
    const sentKey = keyOf()

    expect(new Set([base, otherRequest, otherCaller, sentKey]).size).toBe(4)
  })

  test("a token's job has no creator: createdBy is null", async () => {
    await aiMediaJobService.create({ ...video(), actorId: null })

    expect(state.createWithinLimit.mock.calls[0][0].createdBy).toBeNull()
  })

  test("a slideshow video while POST_STUDIO_SLIDESHOW_ENABLED is off is 501 mediaKindUnavailable and nothing is written", async () => {
    vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "false")

    await expect(aiMediaJobService.create(video())).rejects.toMatchObject({
      code: "mediaKindUnavailable",
      httpStatusCode: 501,
    })

    expect(state.createWithinLimit).not.toHaveBeenCalled()
    expect(state.enqueue).not.toHaveBeenCalled()
  })

  test("a kind with no handler in this build fails before anything is written", async () => {
    state.actions = {}

    await expect(aiMediaJobService.create(video())).rejects.toMatchObject({
      code: "mediaKindUnavailable",
      data: { fix: expect.any(String) },
      httpStatusCode: 501,
    })

    expect(state.createWithinLimit).not.toHaveBeenCalled()
    expect(state.findByIds).not.toHaveBeenCalled()
    expect(state.enqueue).not.toHaveBeenCalled()
  })

  test("a second video while the first is not finished is 409 mediaJobInProgress with a fix", async () => {
    state.createWithinLimit.mockResolvedValue({ outcome: "limitReached" })

    await expect(aiMediaJobService.create(video())).rejects.toMatchObject({
      code: "mediaJobInProgress",
      data: { fix: expect.any(String) },
      httpStatusCode: 409,
    })

    expect(state.enqueue).not.toHaveBeenCalled()
    expect(state.emit).not.toHaveBeenCalled()
  })

  test("checks the scene files of several scenes with ONE query, each id once", async () => {
    state.findByIds.mockResolvedValue([
      { id: "f1", mimeType: "image/png" },
      { id: "f2", mimeType: "image/jpeg" },
    ])

    await aiMediaJobService.create(
      video([scene("f1"), scene("f2"), scene("f1"), scene(null)]),
    )

    expect(state.findByIds).toHaveBeenCalledTimes(1)
    expect(state.findByIds).toHaveBeenCalledWith({
      ids: ["f1", "f2"],
      workspaceId: "ws-1",
    })
  })

  test("a scene file of another workspace is 404 and nothing is written", async () => {
    state.findByIds.mockResolvedValue([{ id: "f1", mimeType: "image/png" }])

    await expect(
      aiMediaJobService.create(video([scene("f1"), scene("other"), scene()])),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })

    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a scene file that is not an image is 422", async () => {
    state.findByIds.mockResolvedValue([{ id: "f1", mimeType: "video/mp4" }])

    await expect(
      aiMediaJobService.create(video([scene("f1"), scene(), scene()])),
    ).rejects.toMatchObject({ httpStatusCode: 422 })

    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a repeated key returns the job already made and enqueues nothing", async () => {
    state.createWithinLimit.mockResolvedValue({
      job: row({ id: "first" }),
      outcome: "replayed",
    })

    await expect(
      aiMediaJobService.create({ ...video(), idempotencyKey: "k1" }),
    ).resolves.toEqual({ id: "first" })

    expect(state.enqueue).not.toHaveBeenCalled()
    expect(state.emit).not.toHaveBeenCalled()
  })

  test("a key used with another request is 422 idempotencyKeyReused", async () => {
    state.createWithinLimit.mockResolvedValue({ outcome: "keyReused" })

    await expect(
      aiMediaJobService.create({ ...video(), idempotencyKey: "k1" }),
    ).rejects.toMatchObject({
      code: "idempotencyKeyReused",
      httpStatusCode: 422,
    })
  })

  test("a lost enqueue still returns the id: the queued row is the sweeper's to enqueue again", async () => {
    state.enqueue.mockRejectedValue(new Error("redis down"))

    await expect(aiMediaJobService.create(video())).resolves.toEqual({
      id: "job-1",
    })
  })
})

describe("aiMediaJobService.create: the AI pictures count against the day's AI calls", () => {
  const DAY = "postai:ws-1:rate:day"
  const fake = () =>
    redis as unknown as {
      __counterOf: (key: string) => number | undefined
      __resetCounters: () => void
      distributedStore: {
        setNumberIfNotExists: (key: string, value: number) => Promise<boolean>
      }
    }

  beforeEach(() => {
    fake().__resetCounters()
  })

  test("each scene without a picture of its own is one call; a scene with a library file or a url is none", async () => {
    state.findByIds.mockResolvedValue([{ id: "f1", mimeType: "image/png" }])

    await aiMediaJobService.create(video([scene(), scene("f1"), scene()]))

    expect(fake().__counterOf(DAY)).toBe(2)
  })

  test("a voiced video also counts one speech call per scene", () => {
    expect(aiCallsOf({ ...video([scene(), scene("f1")]), voice: true })).toBe(3)
  })

  test("past the day's limit it is 429 aiDailyLimitReached, before any job exists, and takes nothing", async () => {
    await fake().distributedStore.setNumberIfNotExists(
      DAY,
      postAiLimits().perDay - 1,
    )

    await expect(aiMediaJobService.create(video())).rejects.toMatchObject({
      code: "aiDailyLimitReached",
      httpStatusCode: 429,
    })

    expect(state.createWithinLimit).not.toHaveBeenCalled()
    expect(fake().__counterOf(DAY)).toBe(postAiLimits().perDay - 1)
  })

  test("the day's last call used, the same key again returns the job already made: no 429, no call taken", async () => {
    await fake().distributedStore.setNumberIfNotExists(
      DAY,
      postAiLimits().perDay,
    )
    state.findReplayable.mockResolvedValue(row({ id: "first" }))

    // Without a key of its own a call is known by its request alone.
    await expect(aiMediaJobService.create(video())).resolves.toEqual({
      id: "first",
    })

    expect(state.createWithinLimit).not.toHaveBeenCalled()
    expect(fake().__counterOf(DAY)).toBe(postAiLimits().perDay)
    expect(state.enqueue).not.toHaveBeenCalled()
  })

  test("a repeat with its key returns its job although the post it was for is no longer a draft", async () => {
    const ask = {
      ...video(),
      attachToSocialPostId: "post-1",
      idempotencyKey: "k1",
    }
    state.findPost.mockResolvedValue({ status: "draft" })
    state.findReplayable.mockResolvedValue(null)
    await aiMediaJobService.create(ask)
    const { askedHash } = state.createWithinLimit.mock.calls[0][0].input
    state.findPost.mockResolvedValue({ status: "scheduled" })
    state.findReplayable.mockResolvedValue(
      row({ id: "first", input: { askedHash } }),
    )

    await expect(aiMediaJobService.create(ask)).resolves.toEqual({
      id: "first",
    })
    expect(state.createWithinLimit).toHaveBeenCalledTimes(1)
  })

  test("a replay takes no slot: a job the repository replays gives back what was taken", async () => {
    state.createWithinLimit.mockResolvedValue({
      job: row({ id: "first" }),
      outcome: "replayed",
    })

    await aiMediaJobService.create({ ...video(), idempotencyKey: "k1" })

    expect(fake().__counterOf(DAY)).toBe(0)
  })
})

describe("aiMediaJobService.get", () => {
  const ref = { id: "job-1", workspaceId: "ws-1" }

  test("a job from another workspace is 404", async () => {
    state.findById.mockResolvedValue(null)

    await expect(aiMediaJobService.get(ref)).rejects.toMatchObject({
      code: "notFound",
    })
  })

  test("a running job whose lease ran out reads as failed workerUnavailable", async () => {
    state.findById.mockResolvedValue(
      row({
        leaseExpiresAt: new Date(Date.now() - 1000),
        resultFileIds: ["partial"],
        status: "running",
      }),
    )

    await expect(aiMediaJobService.get(ref)).resolves.toMatchObject({
      errorCode: "workerUnavailable",
      resultFileIds: [],
      status: "failed",
    })
  })

  test("a queued job nobody claimed in 15 minutes reads as failed workerUnavailable", async () => {
    state.findById.mockResolvedValue(
      row({ queuedAt: new Date(Date.now() - 16 * 60_000) }),
    )

    await expect(aiMediaJobService.get(ref)).resolves.toMatchObject({
      errorCode: "workerUnavailable",
      status: "failed",
    })
  })

  test("a running job does not return the files it made on the way", async () => {
    state.findById.mockResolvedValue(
      row({
        leaseExpiresAt: new Date(Date.now() + 60_000),
        resultFileIds: ["voice-1"],
        status: "running",
      }),
    )

    await expect(aiMediaJobService.get(ref)).resolves.toMatchObject({
      resultFileIds: [],
      status: "running",
    })
  })

  test("a ready job returns its finished files in the job's order, with one lookup scoped to the workspace", async () => {
    const file = (id: string) => ({
      aiGenerated: id === "a",
      id,
      mimeType: "image/png",
      name: `${id}.png`,
      url: `https://cdn/${id}.png`,
    })
    state.findById.mockResolvedValue(
      row({ leaseExpiresAt: null, resultFileIds: ["a", "b"], status: "ready" }),
    )
    state.findFiles.mockResolvedValue([file("b"), file("a")])

    const job = await aiMediaJobService.get(ref)

    expect(state.findFiles).toHaveBeenCalledTimes(1)
    expect(state.findFiles).toHaveBeenCalledWith({
      ids: ["a", "b"],
      workspaceId: "ws-1",
    })
    expect(job.resultFiles).toEqual([
      {
        aiGenerated: true,
        id: "a",
        mimeType: "image/png",
        name: "a.png",
        url: "https://cdn/a.png",
      },
      {
        aiGenerated: false,
        id: "b",
        mimeType: "image/png",
        name: "b.png",
        url: "https://cdn/b.png",
      },
    ])
  })

  test("a job that is not ready has no files and asks for none", async () => {
    state.findById.mockResolvedValue(
      row({ resultFileIds: ["voice-1"], status: "running" }),
    )

    await expect(aiMediaJobService.get(ref)).resolves.toMatchObject({
      resultFiles: [],
    })
    expect(state.findFiles).not.toHaveBeenCalled()
  })

  test("a ready job returns its files", async () => {
    state.findById.mockResolvedValue(
      row({ leaseExpiresAt: null, resultFileIds: ["a", "b"], status: "ready" }),
    )

    await expect(aiMediaJobService.get(ref)).resolves.toMatchObject({
      resultFileIds: ["a", "b"],
      status: "ready",
    })
  })
})

describe("aiMediaJobService.cancel", () => {
  const ref = { id: "job-1", workspaceId: "ws-1" }

  test("a canceled job is announced once", async () => {
    state.cancel.mockResolvedValue({
      canceled: true,
      job: row({ leaseExpiresAt: null, status: "canceled" }),
    })

    await expect(aiMediaJobService.cancel(ref)).resolves.toMatchObject({
      status: "canceled",
    })

    expect(state.emit).toHaveBeenCalledTimes(1)
    expect(state.emit).toHaveBeenCalledWith({
      jobId: "job-1",
      status: "canceled",
      workspaceId: "ws-1",
    })
  })

  test("a canceled job's files (voice-overs of a lost run) are deleted, and not returned", async () => {
    state.cancel.mockResolvedValue({
      canceled: true,
      job: row({
        leaseExpiresAt: null,
        resultFileIds: ["voice-1"],
        status: "canceled",
      }),
    })

    await expect(aiMediaJobService.cancel(ref)).resolves.toMatchObject({
      resultFileIds: [],
    })

    expect(state.deleteFiles).toHaveBeenCalledWith({
      fileIds: ["voice-1"],
      workspaceId: "ws-1",
    })
  })

  test("a job that is already ready keeps its status and announces nothing", async () => {
    state.cancel.mockResolvedValue({
      canceled: false,
      job: row({ leaseExpiresAt: null, resultFileIds: ["a"], status: "ready" }),
    })

    await expect(aiMediaJobService.cancel(ref)).resolves.toMatchObject({
      resultFileIds: ["a"],
      status: "ready",
    })

    expect(state.emit).not.toHaveBeenCalled()
    expect(state.deleteFiles).not.toHaveBeenCalled()
  })

  test("a job of another workspace is 404", async () => {
    state.cancel.mockResolvedValue(null)

    await expect(aiMediaJobService.cancel(ref)).rejects.toMatchObject({
      code: "notFound",
    })
  })
})

describe("aiMediaJobService worker writes", () => {
  const ref = { id: "job-1", workspaceId: "ws-1" }
  const fence = { ...ref, attempt: 2 }
  const changed = (status: string) => ({
    jobId: "job-1",
    status,
    workspaceId: "ws-1",
  })

  test("claim reads the row and announces running", async () => {
    const job = row({ status: "running" })
    state.claim.mockResolvedValue({ attempt: 2 })
    state.findById.mockResolvedValue(job)

    await expect(aiMediaJobService.claim(ref)).resolves.toEqual({
      attempt: 2,
      job,
    })

    expect(state.emit.mock.calls).toEqual([[changed("running")]])
  })

  test("claim of a job nobody can take announces nothing", async () => {
    state.claim.mockResolvedValue(null)

    await expect(aiMediaJobService.claim(ref)).resolves.toBeNull()

    expect(state.findById).not.toHaveBeenCalled()
    expect(state.emit).not.toHaveBeenCalled()
  })

  test("claim of a row that vanished announces nothing", async () => {
    state.claim.mockResolvedValue({ attempt: 1 })
    state.findById.mockResolvedValue(null)

    await expect(aiMediaJobService.claim(ref)).resolves.toBeNull()

    expect(state.emit).not.toHaveBeenCalled()
  })

  test("finish states the claim and announces ready only when its write landed", async () => {
    state.finish.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await expect(
      aiMediaJobService.finish({ ...fence, resultFileIds: ["f1"] }),
    ).resolves.toBe(true)
    await expect(
      aiMediaJobService.finish({ ...fence, resultFileIds: ["f1"] }),
    ).resolves.toBe(false)

    expect(state.finish).toHaveBeenCalledWith({
      attempt: 2,
      id: "job-1",
      resultFileIds: ["f1"],
    })
    expect(state.emit.mock.calls).toEqual([[changed("ready")]])
  })

  test("fail announces failed only when its write landed", async () => {
    state.fail.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await aiMediaJobService.fail({ ...fence, errorCode: "x" })
    await aiMediaJobService.fail({ ...fence, errorCode: "x" })

    expect(state.fail).toHaveBeenCalledWith({
      attempt: 2,
      errorCode: "x",
      id: "job-1",
    })
    expect(state.emit.mock.calls).toEqual([[changed("failed")]])
  })

  test("a step that landed is announced, so the counter moves; one of a lost claim is not", async () => {
    state.setProgress.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const step = {
      attempt: 1,
      id: "j1",
      progress: { done: 1, total: 2 },
      workspaceId: "ws-1",
    }

    await expect(aiMediaJobService.setProgress(step)).resolves.toBe(true)
    await expect(aiMediaJobService.setProgress(step)).resolves.toBe(false)

    expect(state.emit).toHaveBeenCalledOnce()
    expect(state.emit).toHaveBeenCalledWith({
      jobId: "j1",
      status: "running",
      workspaceId: "ws-1",
    })
  })

  describe("deleteUnusedFiles", () => {
    const tracked = (...ids: string[]) => ({
      ...ref,
      trackedFileIds: new Set(ids),
    })

    test("nothing tracked: the row is not even read", async () => {
      await aiMediaJobService.deleteUnusedFiles(tracked())

      expect(state.findById).not.toHaveBeenCalled()
      expect(state.deleteFiles).not.toHaveBeenCalled()
    })

    test("a ready row keeps its result and loses the other tracked files", async () => {
      state.findById.mockResolvedValue(
        row({ resultFileIds: ["video"], status: "ready" }),
      )

      await aiMediaJobService.deleteUnusedFiles(tracked("voice-1", "video"))

      expect(state.deleteFiles).toHaveBeenCalledWith({
        fileIds: ["voice-1"],
        workspaceId: "ws-1",
      })
    })

    test("a running row (a newer claim) keeps every file the job made", async () => {
      state.findById.mockResolvedValue(
        row({ resultFileIds: ["s1"], status: "running" }),
      )

      await aiMediaJobService.deleteUnusedFiles(tracked("s1", "s2"))

      expect(state.deleteFiles).toHaveBeenCalledWith({
        fileIds: ["s2"],
        workspaceId: "ws-1",
      })
    })

    test("a queued row (a newer claim is waiting) keeps what the job made", async () => {
      state.findById.mockResolvedValue(
        row({ resultFileIds: ["s1"], status: "queued" }),
      )

      await aiMediaJobService.deleteUnusedFiles(tracked("s1", "s2"))

      expect(state.deleteFiles).toHaveBeenCalledWith({
        fileIds: ["s2"],
        workspaceId: "ws-1",
      })
    })

    test("a running row keeps the scene pictures its progress lists", async () => {
      state.findById.mockResolvedValue(
        row({
          progress: { done: 0, sceneImageFileIds: ["pic"], total: 2 },
          status: "running",
        }),
      )

      await aiMediaJobService.deleteUnusedFiles(tracked("pic", "x"))

      expect(state.deleteFiles).toHaveBeenCalledWith({
        fileIds: ["x"],
        workspaceId: "ws-1",
      })
    })

    test("a failed or canceled row, or a missing one, uses none: every tracked file goes", async () => {
      state.findById
        .mockResolvedValueOnce(
          row({ resultFileIds: ["a"], status: "canceled" }),
        )
        .mockResolvedValueOnce(row({ status: "failed" }))
        .mockResolvedValueOnce(null)

      await aiMediaJobService.deleteUnusedFiles(tracked("a", "b"))
      await aiMediaJobService.deleteUnusedFiles(tracked("a", "b"))
      await aiMediaJobService.deleteUnusedFiles(tracked("a", "b"))

      expect(state.deleteFiles.mock.calls).toEqual([
        [{ fileIds: ["a", "b"], workspaceId: "ws-1" }],
        [{ fileIds: ["a", "b"], workspaceId: "ws-1" }],
        [{ fileIds: ["a", "b"], workspaceId: "ws-1" }],
      ])
    })

    test("a row that cannot be read keeps every file", async () => {
      state.findById.mockRejectedValue(new Error("db"))

      await aiMediaJobService.deleteUnusedFiles(tracked("a"))

      expect(state.deleteFiles).not.toHaveBeenCalled()
    })
  })

  describe("the sweeper's writes", () => {
    const now = new Date("2026-12-04T12:00:00.000Z")
    const stale = (overrides: Record<string, unknown> = {}) =>
      row({
        attempt: 1,
        resultFileIds: ["v1"],
        status: "running",
        ...overrides,
      })

    test("failStale for the winner announces failed and deletes what the lost runs made", async () => {
      state.failStale.mockResolvedValue(true)

      await expect(
        aiMediaJobService.failStale({
          errorCode: "workerUnavailable",
          job: stale(),
          now,
        }),
      ).resolves.toBe(true)

      expect(state.failStale).toHaveBeenCalledWith({
        attempt: 1,
        errorCode: "workerUnavailable",
        id: "job-1",
        now,
        status: "running",
      })
      expect(state.emit.mock.calls).toEqual([[changed("failed")]])
      expect(state.deleteFiles).toHaveBeenCalledWith({
        fileIds: ["v1"],
        workspaceId: "ws-1",
      })
    })

    test("failStale deletes the pictures the call imported for a job no worker claimed", async () => {
      state.failStale.mockResolvedValue(true)

      await aiMediaJobService.failStale({
        errorCode: "workerUnavailable",
        job: stale({
          input: { importedFileIds: ["i1"], scenes: [] },
          resultFileIds: [],
          status: "queued",
        }),
        now,
      })

      expect(state.deleteFiles).toHaveBeenCalledWith({
        fileIds: ["i1"],
        workspaceId: "ws-1",
      })
    })

    test("failStale for the loser announces and deletes nothing", async () => {
      state.failStale.mockResolvedValue(false)

      await expect(
        aiMediaJobService.failStale({
          errorCode: "workerUnavailable",
          job: stale({ status: "queued" }),
          now,
        }),
      ).resolves.toBe(false)

      expect(state.failStale).toHaveBeenCalledWith(
        expect.objectContaining({ status: "queued" }),
      )
      expect(state.emit).not.toHaveBeenCalled()
      expect(state.deleteFiles).not.toHaveBeenCalled()
    })

    test("requeueStale announces queued for a running row only, and only when its write landed", async () => {
      state.requeueStale.mockResolvedValue(true)

      await aiMediaJobService.requeueStale({ job: stale(), now })
      await aiMediaJobService.requeueStale({
        job: stale({ status: "queued" }),
        now,
      })
      state.requeueStale.mockResolvedValue(false)
      await expect(
        aiMediaJobService.requeueStale({ job: stale(), now }),
      ).resolves.toBe(false)

      expect(state.emit.mock.calls).toEqual([[changed("queued")]])
    })
  })
})

describe("aiMediaJobService.createImageInTx and queueStored", () => {
  const tx = { kind: "tx" }
  const image = {
    actorId: null,
    aspect: "1:1" as const,
    attachToSocialPostId: "p1",
    caller: "ai-series",
    idempotencyKey: "ai-series:s1:slot",
    kind: "image" as const,
    text: "Hello",
    workspaceId: "ws-1",
  }

  test("stores the job in the caller's transaction, without checking the draft (it is being written) and without queueing", async () => {
    await expect(
      aiMediaJobService.createImageInTx(tx as never, image),
    ).resolves.toEqual({ created: true, id: "job-1" })

    expect(state.createWithinLimit.mock.calls[0][1]).toBe(tx)
    expect(
      state.createWithinLimit.mock.calls[0][0].input.attachToSocialPostId,
    ).toBe("p1")
    expect(state.findPost).not.toHaveBeenCalled()
    expect(state.enqueue).not.toHaveBeenCalled()
    expect(state.emit).not.toHaveBeenCalled()
  })

  test("a limit that is reached, or a key reused, is null (the post has no picture on its way)", async () => {
    state.createWithinLimit.mockResolvedValue({ outcome: "limitReached" })
    await expect(
      aiMediaJobService.createImageInTx(tx as never, image),
    ).resolves.toBeNull()

    state.createWithinLimit.mockResolvedValue({ outcome: "keyReused" })
    await expect(
      aiMediaJobService.createImageInTx(tx as never, image),
    ).resolves.toBeNull()
  })

  test("a build with no image handler stores nothing", async () => {
    state.actions = {}

    await expect(
      aiMediaJobService.createImageInTx(tx as never, image),
    ).resolves.toBeNull()
    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a repeat returns the job already stored, not created", async () => {
    state.createWithinLimit.mockResolvedValue({
      job: row(),
      outcome: "replayed",
    })

    await expect(
      aiMediaJobService.createImageInTx(tx as never, image),
    ).resolves.toEqual({ created: false, id: "job-1" })
  })

  test("queueStored announces the stored job and enqueues it (attempt 0)", async () => {
    await aiMediaJobService.queueStored({ id: "job-1", workspaceId: "ws-1" })

    expect(state.emit).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "job-1", status: "queued" }),
    )
    expect(state.enqueue).toHaveBeenCalledWith({
      action: "generateImage",
      attempt: 0,
      jobId: "job-1",
      workspaceId: "ws-1",
    })
  })

  test("a lost enqueue is only logged: the row is queued, so the sweeper repairs it", async () => {
    state.enqueue.mockRejectedValue(new Error("redis down"))

    await expect(
      aiMediaJobService.queueStored({ id: "job-1", workspaceId: "ws-1" }),
    ).resolves.toBeUndefined()
  })
})
