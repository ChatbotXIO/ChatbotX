import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const HEX = /^[0-9a-f]+$/

const state = vi.hoisted(() => ({
  redisStore: new Map<string, string>(),
  createWithinLimit: vi.fn(),
  emit: vi.fn(),
  enqueue: vi.fn(),
  findById: vi.fn(),
  findByIds: vi.fn(),
  findReplayable: vi.fn(),
  importCleanup: vi.fn(),
  importResolve: vi.fn(),
  imported: [] as string[],
  findSeedance: vi.fn(),
  findTimezone: vi.fn(),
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
    findById: state.findById,
    findReplayable: state.findReplayable,
  },
  mediaLibraryFileRepository: { findByIds: state.findByIds },
  socialPostRepository: {},
  socialPostSchedulingRepository: { findWorkspaceTimezone: state.findTimezone },
}))
vi.mock("../src/social-post-ai/ai-choice.service", () => ({
  assertVoiceName: vi.fn(),
  postAiChoiceService: { resolve: state.findSeedance },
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
  postStudioActionByMediaKind: { aiVideo: "generateAiVideo" },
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

const { aiMediaJobService } = await import("../src/ai-media-job/service")

/** The "AI in use" video choice, as `postAiChoiceService.resolve` answers. */
const videoChoice = (choice: {
  model: string
  resolution: string
  watermark: boolean
}) => ({
  choice: { integrationId: "seedance", ...choice },
  source: "saved" as const,
})

const request = (overrides: Record<string, unknown> = {}) => ({
  actorId: "u1" as string | null,
  aspect: "9:16",
  audio: true,
  caller: "user:u1",
  confirmedCost: true,
  kind: "aiVideo" as const,
  prompt: "Steam rises from a cup.",
  seconds: 5,
  startMediaFileId: null as string | null,
  workspaceId: "ws-1",
  ...overrides,
})

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as { code: string; status?: number; statusCode?: number }
  }
  throw new Error("expected a failure")
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-05T18:00:00.000Z"))
  vi.stubEnv("POST_AI_VIDEOS_PER_DAY", "")
  state.findSeedance.mockResolvedValue(
    videoChoice({
      model: "dreamina-seedance-2-0-260128",
      resolution: "720p",
      watermark: false,
    }),
  )
  state.findTimezone.mockResolvedValue("Asia/Ho_Chi_Minh")
  state.findByIds.mockResolvedValue([])
  state.imported = []
  state.findReplayable.mockResolvedValue(null)
  state.createWithinLimit.mockResolvedValue({
    job: { id: "job-1" },
    outcome: "created",
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("aiMediaJobService.create: AI video", () => {
  test("a missing confirmedCost is 422 and nothing is stored", async () => {
    const error = await codeOf(
      aiMediaJobService.create(request({ confirmedCost: false })),
    )
    expect(error).toMatchObject({ code: "validation" })
    expect(state.createWithinLimit).not.toHaveBeenCalled()
    expect(state.enqueue).not.toHaveBeenCalled()
  })

  test("no connected provider is 409 aiVideoNotConnected", async () => {
    state.findSeedance.mockResolvedValue(undefined)
    expect(await codeOf(aiMediaJobService.create(request()))).toMatchObject({
      code: "aiVideoNotConnected",
    })
    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("POST_AI_VIDEOS_PER_DAY=0 turns AI video off (409 aiVideoDisabled)", async () => {
    vi.stubEnv("POST_AI_VIDEOS_PER_DAY", "0")
    expect(await codeOf(aiMediaJobService.create(request()))).toMatchObject({
      code: "aiVideoDisabled",
    })
  })

  test("seconds the model does not allow are refused before anything is stored", async () => {
    expect(
      await codeOf(aiMediaJobService.create(request({ seconds: 20 }))),
    ).toMatchObject({ code: "videoOptionUnsupported" })
    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a resolution the connected model does not make is refused before anything is stored", async () => {
    state.findSeedance.mockResolvedValue(
      videoChoice({
        model: "dreamina-seedance-2-5-flash-261115",
        resolution: "720p",
        watermark: false,
      }),
    )
    expect(
      await codeOf(aiMediaJobService.create(request({ resolution: "1080p" }))),
    ).toMatchObject({ code: "videoOptionUnsupported" })
    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a request without them stores the AI-in-use video choice's values; one with them stores its own", async () => {
    state.findSeedance.mockResolvedValue(
      videoChoice({
        model: "dreamina-seedance-2-0-260128",
        resolution: "480p",
        watermark: true,
      }),
    )
    await aiMediaJobService.create(request())
    expect(state.createWithinLimit.mock.calls[0]?.[0].input).toMatchObject({
      resolution: "480p",
      watermark: true,
    })

    await aiMediaJobService.create(
      request({ resolution: "1080p", watermark: true }),
    )
    expect(state.createWithinLimit.mock.calls[1]?.[0].input).toMatchObject({
      resolution: "1080p",
      watermark: true,
    })
  })

  test("the model the seller confirmed is stored with the job", async () => {
    await aiMediaJobService.create(request())
    expect(state.createWithinLimit.mock.calls[0]?.[0].input).toMatchObject({
      model: "dreamina-seedance-2-0-260128",
    })
  })

  test("reference images: with a start image 422, over the model's count 422, within it stored", async () => {
    const refs = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`)
    state.findByIds.mockImplementation(async ({ ids }: { ids: string[] }) =>
      ids.map((id) => ({ id, mimeType: "image/png" })),
    )
    expect(
      await codeOf(
        aiMediaJobService.create(
          request({ referenceMediaFileIds: refs(1), startMediaFileId: "s1" }),
        ),
      ),
    ).toMatchObject({ code: "videoOptionUnsupported" })
    expect(
      await codeOf(
        aiMediaJobService.create(request({ referenceMediaFileIds: refs(10) })),
      ),
    ).toMatchObject({ code: "videoOptionUnsupported" })
    expect(state.createWithinLimit).not.toHaveBeenCalled()

    await aiMediaJobService.create(request({ referenceMediaFileIds: refs(9) }))
    expect(
      state.createWithinLimit.mock.calls[0]?.[0].input.referenceMediaFileIds,
    ).toEqual(refs(9))
  })

  test("a start image must be an image of this workspace", async () => {
    state.findByIds.mockResolvedValue([{ id: "f1", mimeType: "video/mp4" }])
    expect(
      await codeOf(
        aiMediaJobService.create(request({ startMediaFileId: "f1" })),
      ),
    ).toMatchObject({ code: "validation" })
    state.findByIds.mockResolvedValue([])
    expect(
      await codeOf(
        aiMediaJobService.create(request({ startMediaFileId: "gone" })),
      ),
    ).toBeDefined()
  })

  test("the daily limit starts at midnight in the workspace time zone and is enforced by the locked insert", async () => {
    await aiMediaJobService.create(request())
    const input = state.createWithinLimit.mock.calls[0]?.[0]
    // 18:00 UTC on the 5th is 01:00 on the 6th in Ho Chi Minh City.
    expect(input.dailyLimit).toEqual({
      max: 10,
      since: new Date("2026-12-05T17:00:00.000Z"),
    })
    expect(input.maxActive).toBe(1)
    expect(input.kind).toBe("aiVideo")
  })

  test("a workspace over its day is 429 aiVideoDailyLimit", async () => {
    state.createWithinLimit.mockResolvedValue({ outcome: "dailyLimitReached" })
    const error = await codeOf(aiMediaJobService.create(request()))
    expect(error).toMatchObject({ code: "aiVideoDailyLimit" })
    expect(state.enqueue).not.toHaveBeenCalled()
  })

  test("another AI video already running is 409 mediaJobInProgress", async () => {
    state.createWithinLimit.mockResolvedValue({ outcome: "limitReached" })
    expect(await codeOf(aiMediaJobService.create(request()))).toMatchObject({
      code: "mediaJobInProgress",
    })
  })

  test("a created job is queued for the generateAiVideo action with the stored request", async () => {
    await expect(aiMediaJobService.create(request())).resolves.toEqual({
      id: "job-1",
    })
    expect(state.enqueue).toHaveBeenCalledWith({
      action: "generateAiVideo",
      attempt: 0,
      jobId: "job-1",
      workspaceId: "ws-1",
    })
    expect(state.createWithinLimit.mock.calls[0]?.[0].input).toMatchObject({
      confirmedCost: true,
      prompt: "Steam rises from a cup.",
      seconds: 5,
    })
  })
})

describe("aiMediaJobService.canceledProviderTaskId", () => {
  const ref = { id: "job-1", workspaceId: "ws-1" }

  test("a canceled job gives its provider task so the provider can be asked to stop it", async () => {
    state.findById.mockResolvedValue({
      providerTaskId: "task-1",
      status: "canceled",
    })
    await expect(aiMediaJobService.canceledProviderTaskId(ref)).resolves.toBe(
      "task-1",
    )
  })

  test("a running or missing job, or a canceled one that never submitted, gives nothing", async () => {
    state.findById.mockResolvedValue({
      providerTaskId: "task-1",
      status: "running",
    })
    await expect(
      aiMediaJobService.canceledProviderTaskId(ref),
    ).resolves.toBeNull()
    state.findById.mockResolvedValue(null)
    await expect(
      aiMediaJobService.canceledProviderTaskId(ref),
    ).resolves.toBeNull()
    state.findById.mockResolvedValue({
      providerTaskId: null,
      status: "canceled",
    })
    await expect(
      aiMediaJobService.canceledProviderTaskId(ref),
    ).resolves.toBeNull()
  })
})

describe("aiMediaJobService.create: AI video start image by url", () => {
  const withUrl = (overrides: Record<string, unknown> = {}) =>
    request({ startImageUrl: "https://shop.example/cup.jpg", ...overrides })

  beforeEach(() => {
    state.importResolve.mockResolvedValue([
      { kind: "image", mediaLibraryFileId: "imported-1" },
    ])
    state.imported = ["imported-1"]
    state.findByIds.mockResolvedValue([
      { id: "imported-1", mimeType: "image/jpeg" },
    ])
  })

  test("the picture is imported for free and stored as a library id, never as the url", async () => {
    await aiMediaJobService.create(withUrl())

    expect(state.importResolve).toHaveBeenCalledWith([
      { url: "https://shop.example/cup.jpg" },
    ])
    const stored = state.createWithinLimit.mock.calls[0][0].input
    expect(stored.startMediaFileId).toBe("imported-1")
    expect(stored.importedFileIds).toEqual(["imported-1"])
    expect(stored.askedHash).toMatch(HEX)
    expect(JSON.stringify(stored)).not.toContain("shop.example")
    expect(stored.startImageUrl).toBeUndefined()
  })

  test("a start image by url lets any frame through, like a library start image", async () => {
    await aiMediaJobService.create(withUrl({ aspect: "21:9" }))
    expect(state.createWithinLimit).toHaveBeenCalled()
  })

  test("the same key and request downloads nothing and returns the first job", async () => {
    await aiMediaJobService.create(withUrl({ idempotencyKey: "k1" }))
    const { askedHash } = state.createWithinLimit.mock.calls[0][0].input
    state.importResolve.mockClear()
    state.findReplayable.mockResolvedValue({
      id: "job-9",
      input: { askedHash },
    })

    await expect(
      aiMediaJobService.create(withUrl({ idempotencyKey: "k1" })),
    ).resolves.toEqual({ id: "job-9" })
    expect(state.importResolve).not.toHaveBeenCalled()
  })

  test("a url that is not an image is refused and what was imported is removed", async () => {
    state.importResolve.mockResolvedValue([
      { kind: "video", mediaLibraryFileId: "v1" },
    ])

    expect(await codeOf(aiMediaJobService.create(withUrl()))).toBeDefined()
    expect(state.importCleanup).toHaveBeenCalled()
    expect(state.createWithinLimit).not.toHaveBeenCalled()
  })

  test.each([
    ["limitReached", "mediaJobInProgress"],
    ["dailyLimitReached", "aiVideoDailyLimit"],
  ])("%s after the download removes the copy and creates nothing", async (outcome, code) => {
    state.createWithinLimit.mockResolvedValue({ outcome })

    expect(await codeOf(aiMediaJobService.create(withUrl()))).toMatchObject({
      code,
    })
    expect(state.importResolve).toHaveBeenCalledTimes(1)
    expect(state.importCleanup).toHaveBeenCalled()
    expect(state.enqueue).not.toHaveBeenCalled()
  })

  test("more reference pictures than a post holds are imported a post's worth at a time", async () => {
    state.importResolve.mockImplementation((items: { url: string }[]) =>
      Promise.resolve(
        items.map(({ url }) => ({ kind: "image", mediaLibraryFileId: url })),
      ),
    )
    state.findByIds.mockImplementation(({ ids }: { ids: string[] }) =>
      Promise.resolve(ids.map((id) => ({ id, mimeType: "image/png" }))),
    )
    state.findSeedance.mockResolvedValue(
      videoChoice({
        model: "dreamina-seedance-2-5-260628",
        resolution: "480p",
        watermark: false,
      }),
    )
    const referenceImageUrls = Array.from(
      { length: 25 },
      (_, index) => `https://shop.example/${index}.png`,
    )

    await aiMediaJobService.create(
      withUrl({
        referenceImageUrls,
        startImageUrl: undefined,
      }),
    )

    expect(
      state.importResolve.mock.calls.map(([items]) => items.length),
    ).toEqual([20, 5])
    expect(
      state.createWithinLimit.mock.calls[0][0].input.referenceMediaFileIds,
    ).toEqual(referenceImageUrls)
  })

  test("a confirmation is still required before anything is downloaded", async () => {
    await codeOf(aiMediaJobService.create(withUrl({ confirmedCost: false })))
    expect(state.importResolve).not.toHaveBeenCalled()
  })
})
