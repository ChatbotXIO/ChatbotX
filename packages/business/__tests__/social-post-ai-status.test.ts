import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  inUse: vi.fn(),
  getMany: vi.fn(),
  getProfile: vi.fn(),
  getForAiAction: vi.fn(),
  requestBuild: vi.fn(),
  list: vi.fn(),
  image: { current: undefined as string | undefined },
  video: { current: undefined as string | undefined },
  aiVideo: { current: undefined as string | undefined },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  get postStudioActionByMediaKind() {
    return {
      ...(mocks.image.current ? { image: mocks.image.current } : {}),
      ...(mocks.video.current ? { video: mocks.video.current } : {}),
      ...(mocks.aiVideo.current ? { aiVideo: mocks.aiVideo.current } : {}),
    }
  },
}))
vi.mock("../src/publish-destination/service", () => ({
  publishDestinationService: { list: mocks.list },
}))
vi.mock("../src/social-post-ai/ai-choice.service", () => ({
  postAiChoiceService: { inUse: mocks.inUse },
}))
vi.mock("../src/social-post-ai/page-profile.service", () => ({
  publishDestinationProfileService: {
    getMany: mocks.getMany,
    getForAiAction: mocks.getForAiAction,
    requestBuild: mocks.requestBuild,
  },
}))

const { socialPostAiStatusService } = await import(
  "../src/social-post-ai/status.service"
)

const SEEDANCE_HINT = /Seedance/
const TURNED_OFF_HINT = /turned off/
const W = "w1"
const destination = (
  id: string,
  name: string | null,
  state = "ready",
  provider = "facebook",
) => ({ id, name, provider, state })
const resolved = (
  integrationId: string,
  model: string,
  extra: { resolution?: string; watermark?: boolean } = {},
) => ({
  choice: { integrationId, model, ...extra },
  source: "default" as const,
})
const seedanceChoice = (
  model: string,
  settings: { resolution?: string; watermark?: boolean } = {},
) => resolved("seedance", model, settings)
const usedBy = (overrides: Record<string, unknown> = {}) => ({
  image: null,
  search: null,
  video: null,
  voice: null,
  write: resolved("openai", "m"),
  ...overrides,
})
const builtProfile = (
  status = "ready",
  data: { language: string | null; languages: string[] } = {
    language: null,
    languages: [],
  },
) => ({
  builtAt: new Date("2026-12-01T00:00:00Z"),
  data,
  status,
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "true")
  mocks.video.current = undefined
  mocks.image.current = undefined
  mocks.inUse.mockResolvedValue(usedBy())
  mocks.list.mockResolvedValue({
    destinations: [destination("1", "Cafe Muoi")],
    truncated: false,
  })
  // One profile per destination asked, from `getProfile`, in the order asked.
  mocks.getMany.mockImplementation(
    async ({ publishDestinationIds }: { publishDestinationIds: string[] }) =>
      await Promise.all(publishDestinationIds.map(() => mocks.getProfile())),
  )
  mocks.getProfile.mockResolvedValue(builtProfile())
})

describe("getStatus", () => {
  test("no destination at all: the first next step is to connect a page", async () => {
    mocks.list.mockResolvedValue({ destinations: [], truncated: false })

    const status = await socialPostAiStatusService.get(W)

    expect(status.destinations).toEqual([])
    expect(status.nextSteps[0]).toEqual({
      text: "Connect a page or account to post to.",
      url: "/space/w1/posts/connect",
    })
    expect(mocks.getProfile).not.toHaveBeenCalled()
  })

  test("no AI connected: not connected, cannot write, and the step names Settings > Integrations", async () => {
    mocks.inUse.mockResolvedValue(usedBy({ write: null }))

    const status = await socialPostAiStatusService.get(W)

    expect(status.ai).toMatchObject({ canWrite: false, connected: false })
    expect(status.nextSteps[0]?.url).toBe("/space/w1/settings/integrations")
  })

  test("canSearchWeb says whether a connected AI can search, so the option is not offered in vain", async () => {
    mocks.inUse.mockResolvedValue(usedBy())
    expect((await socialPostAiStatusService.get(W)).ai.canSearchWeb).toBe(false)

    mocks.inUse.mockResolvedValue(
      usedBy({ search: { integrationId: "openai", model: "m" } }),
    )
    expect((await socialPostAiStatusService.get(W)).ai.canSearchWeb).toBe(true)
  })

  test("canDrawImages needs an image handler in this build AND an AI that can draw", async () => {
    mocks.inUse.mockResolvedValue(
      usedBy({ image: resolved("openai", "gpt-image-2") }),
    )

    const without = await socialPostAiStatusService.get(W)
    expect(without.ai.canDrawImages).toBe(false)
    expect(
      without.nextSteps.some((step) =>
        step.text.includes("not available on this server yet"),
      ),
    ).toBe(true)

    mocks.image.current = "generateImage"
    expect((await socialPostAiStatusService.get(W)).ai.canDrawImages).toBe(true)

    mocks.inUse.mockResolvedValue(usedBy())
    const noAi = await socialPostAiStatusService.get(W)
    expect(noAi.ai.canDrawImages).toBe(false)
    expect(
      noAi.nextSteps.some((step) => step.text.includes("connect OpenAI")),
    ).toBe(true)
  })

  test("aiInUse names the AI each task uses, and says when the seller's choice was replaced", async () => {
    mocks.inUse.mockResolvedValue(
      usedBy({
        voice: {
          choice: { integrationId: "openai", model: "tts", voice: "nova" },
          replaced: { integrationId: "gone", model: "x" },
          source: "default",
        },
      }),
    )

    const { aiInUse } = await socialPostAiStatusService.get(W)

    expect(aiInUse.write).toEqual({
      integrationId: "openai",
      model: "m",
      replaced: false,
      source: "default",
      voice: null,
      voiceName: null,
    })
    expect(aiInUse.voice).toMatchObject({ replaced: true, voice: "nova" })
    expect(aiInUse.video).toBeNull()
  })

  test("limits are the server's settings, with their defaults", async () => {
    const status = await socialPostAiStatusService.get("ws-1")

    expect(status.limits).toEqual({
      aiVideosPerDay: 10,
      maxScenes: 6,
      maxVideoSeconds: 60,
      perDay: 500,
      perMinute: 30,
    })
  })

  test("canMakeVideo follows the build's video handler", async () => {
    expect((await socialPostAiStatusService.get(W)).ai.canMakeVideo).toBe(false)

    mocks.video.current = "renderVideo"

    expect((await socialPostAiStatusService.get(W)).ai.canMakeVideo).toBe(true)
  })

  test("canMakeVideo is false while POST_STUDIO_SLIDESHOW_ENABLED is off", async () => {
    mocks.video.current = "renderVideo"
    vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "false")

    expect((await socialPostAiStatusService.get(W)).ai.canMakeVideo).toBe(false)
  })

  test("canSpeak follows the voice AI in use", async () => {
    expect((await socialPostAiStatusService.get(W)).ai.canSpeak).toBe(false)

    mocks.inUse.mockResolvedValue(
      usedBy({
        voice: {
          choice: { integrationId: "openai", model: "tts", voice: "nova" },
          source: "default",
        },
      }),
    )

    expect((await socialPostAiStatusService.get(W)).ai.canSpeak).toBe(true)
  })

  test("a destination that cannot publish says why; a ready one has no problem", async () => {
    mocks.list.mockResolvedValue({
      destinations: [
        destination("1", "Cafe Muoi"),
        destination("2", null, "needsReconnect", "instagram"),
      ],
      truncated: false,
    })

    const status = await socialPostAiStatusService.get(W)

    expect(status.destinations).toEqual([
      {
        channel: "facebook",
        id: "1",
        name: "Cafe Muoi",
        problem: null,
        ready: true,
      },
      {
        channel: "instagram",
        id: "2",
        name: "instagram",
        problem: expect.stringContaining("Reconnect"),
        ready: false,
      },
    ])
    expect(mocks.getMany).toHaveBeenCalledOnce()
    expect(mocks.getMany).toHaveBeenCalledWith({
      publishDestinationIds: ["1"],
      workspaceId: W,
    })
  })

  test("pageLanguages lists the languages of the pages' posts, most used first, without repeats", async () => {
    mocks.list.mockResolvedValue({
      destinations: [destination("1", "A"), destination("2", "B")],
      truncated: false,
    })
    mocks.getProfile
      .mockResolvedValueOnce(
        builtProfile("ready", {
          language: "Vietnamese",
          languages: ["Vietnamese", "Thai"],
        }),
      )
      .mockResolvedValueOnce(
        builtProfile("ready", {
          language: "Japanese",
          languages: ["Japanese", "Thai"],
        }),
      )

    const status = await socialPostAiStatusService.get(W)

    expect(status.pageLanguages).toEqual(["Vietnamese", "Thai", "Japanese"])
  })

  test("opening the status queues no page profile build: it only reads", async () => {
    mocks.list.mockResolvedValue({
      destinations: [{ id: "1", state: "ready" }],
    })
    mocks.getProfile.mockResolvedValue(null)

    await socialPostAiStatusService.get(W)

    expect(mocks.getForAiAction).not.toHaveBeenCalled()
    expect(mocks.requestBuild).not.toHaveBeenCalled()
  })

  test.each([
    ["no profile row yet", null, "notRead"],
    [
      "a row never built (a seller's edit)",
      { builtAt: null, data: { language: null }, status: "thin" },
      "building",
    ],
    [
      "a first build that failed",
      { builtAt: null, data: { language: null }, status: "failed" },
      "failed",
    ],
    ["a built, thin profile", builtProfile("thin"), "thin"],
    ["a built, ready profile", builtProfile(), "ready"],
  ])("page profile: %s is %s", async (_name, profile, expected) => {
    mocks.getProfile.mockResolvedValue(profile)

    expect((await socialPostAiStatusService.get(W)).pageProfile).toBe(expected)
  })

  test("never thin while a profile is not read yet: notRead wins over thin", async () => {
    mocks.list.mockResolvedValue({
      destinations: [destination("1", "a"), destination("2", "b")],
      truncated: false,
    })
    mocks.getProfile
      .mockResolvedValueOnce(builtProfile("thin"))
      .mockResolvedValueOnce(null)

    expect((await socialPostAiStatusService.get(W)).pageProfile).toBe("notRead")
  })

  test("everything ready points the agent at createDraftPost", async () => {
    const status = await socialPostAiStatusService.get(W)

    expect(status.nextSteps.at(-1)).toMatchObject({
      procedure: "socialPostsAi.createDraftPost",
    })
  })
})

describe("getStatus: AI video", () => {
  const connected = seedanceChoice("dreamina-seedance-2-0-260128")

  beforeEach(() => {
    mocks.aiVideo.current = "generateAiVideo"
    vi.unstubAllEnvs()
    vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "true")
  })

  test("not connected: cannot make one, with a reason and where to connect", async () => {
    const { aiVideo } = (await socialPostAiStatusService.get(W)).ai

    expect(aiVideo.canMake).toBe(false)
    expect(aiVideo.connected).toBe(false)
    expect(aiVideo.reason).toMatch(SEEDANCE_HINT)
    expect(aiVideo.reasonCode).toBe("notConnected")
    expect(aiVideo.model).toBeNull()
  })

  test("connected: the model's own choices are reported, not hard-coded in the UI", async () => {
    mocks.inUse.mockResolvedValue(usedBy({ video: connected }))

    const { aiVideo } = (await socialPostAiStatusService.get(W)).ai

    expect(aiVideo).toMatchObject({
      canMake: true,
      connected: true,
      reason: null,
      reasonCode: null,
      model: {
        id: "dreamina-seedance-2-0-260128",
        maxSeconds: 15,
        minSeconds: 4,
        secondsChoices: [5, 8, 10],
      },
    })
    expect(aiVideo.model?.ratios).toContain("9:16")
  })

  test("the video choice's resolution and watermark are what the status offers; the model's own limits are reported", async () => {
    mocks.inUse.mockResolvedValue(
      usedBy({
        video: seedanceChoice("dreamina-seedance-2-5-260628", {
          resolution: "1080p",
          watermark: true,
        }),
      }),
    )
    const { aiVideo } = (await socialPostAiStatusService.get(W)).ai
    expect(aiVideo.model).toMatchObject({
      defaultResolution: "1080p",
      defaultWatermark: true,
      maxReferenceImages: 30,
      resolutions: ["480p", "720p", "1080p"],
    })
  })

  test("a saved resolution the model cannot make falls back to the cheapest one", async () => {
    mocks.inUse.mockResolvedValue(
      usedBy({
        video: seedanceChoice("dreamina-seedance-2-5-flash-261115", {
          resolution: "1080p",
          watermark: false,
        }),
      }),
    )
    const { aiVideo } = (await socialPostAiStatusService.get(W)).ai
    expect(aiVideo.model?.defaultResolution).toBe("480p")
    expect(aiVideo.model?.maxReferenceImages).toBe(10)
  })

  test("POST_AI_VIDEOS_PER_DAY=0 turns it off with a reason; the slideshow video is untouched", async () => {
    mocks.inUse.mockResolvedValue(usedBy({ video: connected }))
    mocks.video.current = "renderVideo"
    vi.stubEnv("POST_AI_VIDEOS_PER_DAY", "0")

    const { ai } = await socialPostAiStatusService.get(W)

    expect(ai.aiVideo.canMake).toBe(false)
    expect(ai.aiVideo.reason).toMatch(TURNED_OFF_HINT)
    expect(ai.aiVideo.reasonCode).toBe("off")
    expect(ai.canMakeVideo).toBe(true)
  })

  test("a build without the handler cannot make one", async () => {
    mocks.inUse.mockResolvedValue(usedBy({ video: connected }))
    mocks.aiVideo.current = undefined

    const { aiVideo } = (await socialPostAiStatusService.get(W)).ai
    expect(aiVideo.canMake).toBe(false)
    expect(aiVideo.reasonCode).toBe("unavailable")
  })
})
