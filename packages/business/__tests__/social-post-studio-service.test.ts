import { beforeEach, describe, expect, test, vi } from "vitest"
import type { SocialMediaInput } from "../src/social-post/types"

const mocks = vi.hoisted(() => ({
  bestTimes: vi.fn(),
  collectStudioSources: vi.fn(),
  findDestinations: vi.fn(),
  getProduct: vi.fn(),
  freeSlots: vi.fn(),
  listOwnDates: vi.fn(),
  getProfile: vi.fn(),
  listOccupiedSlots: vi.fn(),
  preview: vi.fn(),
  store: new Map<string, string>(),
  warn: vi.fn(),
}))
vi.mock("../src/workspace-occasion/service", () => ({
  workspaceOccasionService: { list: mocks.listOwnDates },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: mocks.warn },
}))

vi.mock("@chatbotx.io/redis", async () =>
  (await import("./helpers/post-ai-redis")).fakePostAiRedis(mocks.store),
)
vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  publishDestinationStateRepository: {
    findById: async () => ({ name: "Shoe Corner" }),
  },
  socialPostRepository: { findDestinations: mocks.findDestinations },
  socialPostSchedulingRepository: {
    listOccupiedSlots: mocks.listOccupiedSlots,
  },
}))
vi.mock("../src/social-post-ai/page-sources", () => ({
  PAGE_PROFILE_MIN_POSTS: 3,
  collectStudioSources: mocks.collectStudioSources,
}))
vi.mock("../src/social-post-ai/page-profile.service", () => ({
  publishDestinationProfileService: { getForAiAction: mocks.getProfile },
}))
vi.mock("../src/post-analytics/service", () => ({
  postAnalyticsService: { bestTimes: mocks.bestTimes },
}))
vi.mock("../src/social-post/posting-schedule.service", () => ({
  socialPostingScheduleService: { freeSlots: mocks.freeSlots },
}))
vi.mock("../src/social-post/schedule-policy", () => ({
  earliestSchedule: (now: Date) => new Date(now.getTime() + 5 * 60_000),
}))
vi.mock("../src/social-post/service", () => ({
  socialPostService: { preview: mocks.preview },
}))
vi.mock("../src/webshop/service", () => ({
  webshopService: { getProduct: mocks.getProduct },
}))

const redis = await import("@chatbotx.io/redis")
const { POST_PUBLISHING_RULES } = await import(
  "@chatbotx.io/utils/post-publishing"
)
const { ChatbotXException, notFoundException } = await import("../src/errors")
const { PostAiProviderFailure, runGuardedAiCall } = await import(
  "../src/social-post-ai/service"
)
const { socialPostStudioService } = await import(
  "../src/social-post-ai/studio.service"
)

const EMPTY_PROFILE = {
  data: {
    commonQuestions: { sources: [], value: [] },
    contact: { editedByUser: false, sources: [], value: "" },
    language: null,
    sells: { editedByUser: false, sources: [], value: "" },
    voice: { editedByUser: false, sources: [], value: "" },
  },
  instructions: [],
}
const SCOPE = { publishDestinationId: "dest-1", workspaceId: "ws-1" }
const IDEA = {
  brief: "b",
  channelPostId: null,
  claims: [],
  id: "i-1",
  needsInput: null,
  productId: null,
  source: "pageFit" as const,
  title: "t",
}
const post = (id: string) => ({
  caption: "c",
  commentCount: null,
  id,
  publishedAt: new Date("2026-11-01T00:00:00Z"),
})
const RICH_SOURCES = {
  comments: [],
  products: [],
  recentPosts: [post("1"), post("2"), post("3")],
}

const makeOps = () => ({
  draftFromIdea: vi.fn(async () => ({
    missingFacts: [],
    variants: [{ provider: "facebook" as const, text: "hello" }],
  })),
  fitVariant: vi.fn(async () => "short" as string | null),
  suggestIdeas: vi.fn(async () => [IDEA]),
  suggestOpenings: vi.fn(async () => ["Opening"]),
  writeStoryboard: vi.fn(async () => ({
    scenes: [{ text: "One" }, { text: "Two" }, { text: "Three" }],
  })),
})
type Ops = ReturnType<typeof makeOps>
const runOf = (
  ops: Ops,
  key = "key-1",
  choice: { integrationId?: string; model?: string } | null = null,
) => ({
  actorId: "member-1",
  choice,
  idempotencyKey: key,
  prepare: async () => ops,
})

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    return error instanceof ChatbotXException ||
      error instanceof PostAiProviderFailure
      ? error.code
      : "other"
  }
  return "none"
}

beforeEach(() => {
  vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "true")
  mocks.store.clear()
  mocks.listOwnDates.mockResolvedValue([])
  ;(redis as unknown as { __resetCounters: () => void }).__resetCounters()
  vi.clearAllMocks()
  mocks.getProfile.mockResolvedValue(EMPTY_PROFILE)
  mocks.collectStudioSources.mockResolvedValue(RICH_SOURCES)
  mocks.findDestinations.mockResolvedValue([
    { id: "dest-1", provider: "instagram" },
  ])
  mocks.listOccupiedSlots.mockResolvedValue([])
})

describe("runGuardedAiCall", () => {
  const call = (
    overrides: Partial<Parameters<typeof runGuardedAiCall>[0]> = {},
  ) =>
    runGuardedAiCall({
      actorId: "member-1",
      idempotencyKey: "key-1",
      prepare: async () => "model",
      produce: async () => ({ ideas: [{ title: "a" }], n: 1 }),
      request: { op: "x" },
      workspaceId: "ws-1",
      ...overrides,
    })

  test("claims live as long as the run's deadline plus the margin; the default stays 30 s", async () => {
    const claim = vi.mocked(redis.distributedStore.claimKey)

    await call({ idempotencyKey: "default" })
    const defaultTtls = claim.mock.calls.map(([, , ttl]) => ttl)
    claim.mockClear()
    await call({ deadlineSeconds: 90, idempotencyKey: "long" })
    const longTtls = claim.mock.calls.map(([, , ttl]) => ttl)

    expect(defaultTtls).toEqual([30, 30])
    expect(longTtls).toEqual([100, 100])
  })

  test("hands produce one abort signal for the whole run", async () => {
    const produce = vi.fn(async (_prepared: string, signal: AbortSignal) => ({
      aborted: signal.aborted,
    }))

    await call({ deadlineSeconds: 90, produce })

    expect(produce.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal)
  })

  test("aborting the caller's request aborts the signal produce received", async () => {
    const caller = new AbortController()
    let received: AbortSignal | null = null
    const produce = vi.fn((_prepared: string, signal: AbortSignal) => {
      received = signal
      caller.abort()
      return Promise.resolve({ aborted: signal.aborted })
    })

    await call({ produce, requestSignal: caller.signal })

    expect((received as AbortSignal | null)?.aborted).toBe(true)
  })

  test("without a caller signal produce's signal is not aborted by anyone", async () => {
    const produce = vi.fn(async (_prepared: string, signal: AbortSignal) => ({
      aborted: signal.aborted,
    }))

    await call({ produce })

    expect(produce.mock.results[0]).toBeDefined()
    expect(produce.mock.calls[0]?.[1].aborted).toBe(false)
  })
})

describe("socialPostStudioService.suggestIdeas", () => {
  test("a shop with only products and no description or posts needs a business description: ideas never come from the catalog", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      comments: [],
      products: [
        {
          description: null,
          id: "p-1",
          name: "Coffee",
          price: null,
          unitsSold: null,
        },
      ],
      recentPosts: [],
    })
    const ops = makeOps()

    const result = await socialPostStudioService.suggestIdeas({
      ...SCOPE,
      country: "VN",
      timezone: "UTC",
      run: runOf(ops),
    })

    expect(result).toEqual({ needsBusinessDescription: true })
    expect(ops.suggestIdeas).not.toHaveBeenCalled()
  })

  test("a page with no description, posts or products needs a business description and never calls the model", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      comments: [],
      products: [],
      recentPosts: [],
    })
    const ops = makeOps()
    const prepare = vi.fn(async () => ops)

    const result = await socialPostStudioService.suggestIdeas({
      ...SCOPE,
      country: "VN",
      timezone: "UTC",
      run: { ...runOf(ops), prepare },
    })

    expect(result).toEqual({ needsBusinessDescription: true })
    expect(mocks.getProfile).toHaveBeenCalledTimes(1)
    expect(prepare).not.toHaveBeenCalled()
    expect(ops.suggestIdeas).not.toHaveBeenCalled()
  })

  test("a never-built profile (placeholder thin status) with real data is not treated as thin", async () => {
    mocks.getProfile.mockResolvedValue({
      ...EMPTY_PROFILE,
      builtAt: null,
      status: "thin",
    })
    const ops = makeOps()

    const result = await socialPostStudioService.suggestIdeas({
      ...SCOPE,
      country: "VN",
      timezone: "UTC",
      run: runOf(ops),
    })

    expect(result).toEqual({ ideas: [IDEA] })
  })

  test("the page's name reaches the model with its profile", async () => {
    const ops = makeOps()

    await socialPostStudioService.suggestIdeas({
      ...SCOPE,
      country: "VN",
      timezone: "UTC",
      run: runOf(ops),
    })

    expect(ops.suggestIdeas).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({ pageName: "Shoe Corner" }),
      }),
    )
  })

  test("the shop's own dates of the workspace reach the occasions, read in the workspace zone", async () => {
    mocks.listOwnDates.mockResolvedValue([
      {
        day: 5,
        id: "o1",
        month: 12,
        name: "Anniversary",
        repeatsYearly: true,
        year: null,
      },
    ])
    const ops = makeOps()

    await socialPostStudioService.suggestIdeas({
      ...SCOPE,
      country: null,
      now: new Date("2026-12-01T00:00:00Z"),
      run: runOf(ops),
      timezone: "Asia/Ho_Chi_Minh",
    })

    expect(mocks.listOwnDates).toHaveBeenCalledWith(SCOPE.workspaceId)
    expect(ops.suggestIdeas.mock.calls[0][0].occasions).toContainEqual(
      expect.objectContaining({ date: "2026-12-05", name: "Anniversary" }),
    )
  })

  test("a seed skips the description check", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      comments: [],
      products: [],
      recentPosts: [],
    })
    const ops = makeOps()

    const result = await socialPostStudioService.suggestIdeas({
      ...SCOPE,
      country: null,
      from: { text: "new coffee" },
      run: runOf(ops),
      timezone: "UTC",
    })

    expect(result).toEqual({ ideas: [IDEA] })
  })
})

describe("the other model functions go through the guard", () => {
  test("draftFromIdea writes without the product when the shop no longer shows it", async () => {
    mocks.getProduct.mockRejectedValue(notFoundException("Product not found"))
    const ops = makeOps()

    await socialPostStudioService.draftFromIdea({
      ...SCOPE,
      destinationIds: ["dest-1"],
      idea: { ...IDEA, productId: "p-1" },
      opening: "Hi",
      run: runOf(ops),
    })

    expect(ops.draftFromIdea).toHaveBeenCalledWith(
      expect.objectContaining({ product: undefined }),
    )
  })

  test("draftFromIdea passes the length the seller chose, and a new length is a new paid call", async () => {
    const ops = makeOps()
    const draft = (format: "long" | "short", key: string) =>
      socialPostStudioService.draftFromIdea({
        ...SCOPE,
        destinationIds: ["dest-1"],
        format,
        idea: IDEA,
        run: runOf(ops, key),
      })

    await draft("long", "key-1")
    // The same key and length replay the stored draft; a reused key with
    // another length is refused, so the screen sends a new key per press.
    await draft("long", "key-1")
    expect(await codeOf(draft("short", "key-1"))).toBe("aiKeyReused")
    await draft("short", "key-2")

    expect(ops.draftFromIdea).toHaveBeenCalledTimes(2)
    expect(ops.draftFromIdea.mock.calls[0]?.[0]).toMatchObject({
      format: "long",
    })
    expect(ops.draftFromIdea.mock.calls[1]?.[0]).toMatchObject({
      format: "short",
    })
  })

  test("draftFromIdea passes the product of the idea and the networks' limits", async () => {
    const product = {
      description: "Salted coffee",
      id: "p-1",
      name: "Coffee",
      price: "3 USD",
    }
    mocks.getProduct.mockResolvedValue({
      currency: "USD",
      id: "p-1",
      images: [],
      longDescription: null,
      name: "Coffee",
      price: 3,
      shortDescription: "Salted coffee",
    })
    const ops = makeOps()

    await socialPostStudioService.draftFromIdea({
      ...SCOPE,
      destinationIds: ["dest-1"],
      idea: { ...IDEA, productId: "p-1" },
      opening: "Hi",
      run: runOf(ops),
    })

    expect(mocks.getProduct).toHaveBeenCalledWith({
      productId: "p-1",
      workspaceId: "ws-1",
    })
    expect(ops.draftFromIdea).toHaveBeenCalledWith(
      expect.objectContaining({
        product,
        providers: ["instagram"],
      }),
    )
  })
})

describe("socialPostStudioService.reviewDraft", () => {
  const review = (
    targets: {
      destinationId: string
      media?: SocialMediaInput[] | null
      text?: string
    }[],
    text: string | null,
    media: SocialMediaInput[] = [],
  ) =>
    socialPostStudioService.reviewDraft({
      media,
      targets,
      text,
      workspaceId: "ws-1",
    })

  test("text with [GIÁ] is a missingFact issue", async () => {
    mocks.preview.mockResolvedValue([
      { destinationId: "d1", issues: [], mediaCount: 0, provider: "facebook" },
    ])

    const { issues } = await review([{ destinationId: "d1" }], "Giá [GIÁ] ly")

    expect(issues).toContainEqual({
      code: "missingFact",
      destinationId: "d1",
      detail: "GIÁ",
    })
  })

  test("a destination that needs an image and has none is mediaRequired; a video-only one is channelUnsupported", async () => {
    const issue = {
      code: "contentTypeNotSupported",
      field: "contentType",
      message: "no text posts",
    }
    mocks.preview.mockResolvedValue([
      {
        destinationId: "ig",
        issues: [issue],
        mediaCount: 0,
        provider: "instagram",
      },
      {
        destinationId: "tt",
        issues: [issue],
        mediaCount: 0,
        provider: "tiktok",
      },
    ])

    const { issues } = await review(
      [{ destinationId: "ig" }, { destinationId: "tt" }],
      "hello",
    )

    expect(issues.map((i) => [i.destinationId, i.code])).toEqual([
      ["ig", "mediaRequired"],
      ["tt", "channelUnsupported"],
    ])
  })

  test("a URL image counts as media", async () => {
    mocks.preview.mockResolvedValue([
      { destinationId: "ig", issues: [], mediaCount: 1, provider: "instagram" },
    ])

    const { issues } = await review([{ destinationId: "ig" }], "hello", [
      { url: "https://cdn.example.com/c.jpg" },
    ])

    expect(issues).toEqual([])
    expect(mocks.preview).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({
          media: [{ url: "https://cdn.example.com/c.jpg" }],
        }),
      }),
    )
  })

  test("a destination's own files are checked for it, not the post's", async () => {
    mocks.preview.mockResolvedValue([
      { destinationId: "tt", issues: [], mediaCount: 1, provider: "tiktok" },
    ])
    const video = { url: "https://cdn.example.com/v.mp4" }

    await review([{ destinationId: "tt", media: [video] }], "hello", [
      { url: "https://cdn.example.com/c.jpg" },
    ])

    expect(mocks.preview).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({
          targets: [{ destinationId: "tt", media: [video] }],
        }),
      }),
    )
  })

  test("a too-long text is tooLong", async () => {
    mocks.preview.mockResolvedValue([
      {
        destinationId: "d1",
        issues: [{ code: "textTooLong", field: "text", message: "too long" }],
        mediaCount: 0,
        provider: "facebook",
      },
    ])

    const { issues } = await review([{ destinationId: "d1" }], "x")

    expect(issues).toEqual([
      { code: "tooLong", destinationId: "d1", detail: "too long" },
    ])
  })

  test("changing a channel's rule in the rules table changes the result without editing the service", async () => {
    const issue = {
      code: "contentTypeNotSupported",
      field: "contentType",
      message: "no text posts",
    }
    mocks.preview.mockResolvedValue([
      {
        destinationId: "tt",
        issues: [issue],
        mediaCount: 0,
        provider: "tiktok",
      },
    ])
    const tiktok = POST_PUBLISHING_RULES.tiktok
    const original = tiktok.contentTypes
    try {
      tiktok.contentTypes = {
        ...original,
        image: POST_PUBLISHING_RULES.instagram.contentTypes.image,
      }

      const { issues } = await review([{ destinationId: "tt" }], "hello")

      expect(issues[0]?.code).toBe("mediaRequired")
    } finally {
      tiktok.contentTypes = original
    }
  })
})

describe("socialPostStudioService.suggestTimes", () => {
  const NOW = new Date("2026-12-01T00:00:00Z")

  test("without enough history every suggestion is general", async () => {
    mocks.bestTimes.mockResolvedValue({
      status: "insufficientData",
      timezone: "UTC",
      top: [],
    })
    mocks.freeSlots.mockResolvedValue({
      items: [
        new Date("2026-12-02T12:00:00Z"),
        new Date("2026-12-03T12:00:00Z"),
      ],
      timezone: "UTC",
    })

    const { suggestions } = await socialPostStudioService.suggestTimes({
      ...SCOPE,
      now: NOW,
    })

    expect(suggestions).toHaveLength(2)
    expect(suggestions.every((s) => s.basis === "general")).toBe(true)
    expect(suggestions[0]?.reason).toBe("nextFreeSlot")
  })

  test("with history the best slot's next turn comes first as bestTime, at most 3 in all", async () => {
    // 2026-12-01 is a Tuesday (ISO 2).
    mocks.bestTimes.mockResolvedValue({
      status: "ok",
      timezone: "UTC",
      top: [
        { hour: 20, sampleSize: 5, score: 2, weekday: 4 },
        { hour: 9, sampleSize: 5, score: 1.5, weekday: 2 },
      ],
    })
    mocks.freeSlots.mockResolvedValue({
      items: [
        new Date("2026-12-05T12:00:00Z"),
        new Date("2026-12-06T12:00:00Z"),
        new Date("2026-12-07T12:00:00Z"),
      ],
      timezone: "UTC",
    })

    const { suggestions } = await socialPostStudioService.suggestTimes({
      ...SCOPE,
      now: NOW,
    })

    expect(suggestions).toHaveLength(3)
    expect(suggestions[0]).toEqual({
      at: "2026-12-01T09:00:00.000Z",
      basis: "history",
      reason: "bestTime",
    })
    expect(suggestions[1]?.at).toBe("2026-12-03T20:00:00.000Z")
  })

  test("a best slot is read in the workspace zone, not the destination schedule's zone", async () => {
    // Tuesday 09:00 in Ho Chi Minh (UTC+7) is 02:00Z; the schedule lives in New York.
    mocks.bestTimes.mockResolvedValue({
      status: "ok",
      timezone: "Asia/Ho_Chi_Minh",
      top: [{ hour: 9, sampleSize: 5, score: 2, weekday: 2 }],
    })
    mocks.freeSlots.mockResolvedValue({
      items: [],
      timezone: "America/New_York",
    })

    const { suggestions } = await socialPostStudioService.suggestTimes({
      ...SCOPE,
      now: NOW,
    })

    expect(suggestions[0]).toEqual({
      at: "2026-12-01T02:00:00.000Z",
      basis: "history",
      reason: "bestTime",
    })
  })

  test("with no schedule it offers the next days with nothing queued, at 11:00 (office hours)", async () => {
    mocks.bestTimes.mockResolvedValue({
      status: "insufficientData",
      timezone: "UTC",
      top: [],
    })
    mocks.freeSlots.mockResolvedValue({ items: [], timezone: "UTC" })
    mocks.listOccupiedSlots.mockResolvedValue([
      new Date("2026-12-01T11:00:00Z"),
    ])

    const { suggestions } = await socialPostStudioService.suggestTimes({
      ...SCOPE,
      now: NOW,
    })

    expect(suggestions.map((s) => s.at)).toEqual([
      "2026-12-02T11:00:00.000Z",
      "2026-12-03T11:00:00.000Z",
      "2026-12-04T11:00:00.000Z",
    ])
    expect(suggestions.every((s) => s.reason === "emptyDay")).toBe(true)
  })
})

describe("socialPostStudioService.autoDraft", () => {
  const PRODUCT = {
    description: null,
    id: "p-1",
    name: "Coffee",
    price: null,
    unitsSold: null,
  }

  beforeEach(() => {
    mocks.bestTimes.mockResolvedValue({
      status: "insufficientData",
      timezone: "UTC",
      top: [],
    })
    mocks.freeSlots.mockResolvedValue({
      items: [new Date("2026-12-02T12:00:00Z")],
      timezone: "UTC",
    })
    // Every version within its limit unless a test says otherwise.
    mocks.preview.mockResolvedValue([])
  })

  const auto = (ops: Ops) =>
    socialPostStudioService.autoDraft({
      ...SCOPE,
      country: null,
      destinationIds: ["dest-1"],
      run: runOf(ops),
    })

  test("writes the chosen idea at the length the seller picked", async () => {
    const ops = makeOps()

    await socialPostStudioService.autoDraft({
      ...SCOPE,
      country: null,
      destinationIds: ["dest-1"],
      format: "long",
      run: runOf(ops),
    })

    expect(ops.draftFromIdea.mock.calls[0]?.[0]).toMatchObject({
      format: "long",
    })
  })

  test("takes the product image when the idea has a productId", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      ...RICH_SOURCES,
      products: [PRODUCT],
    })
    mocks.getProduct.mockResolvedValue({
      currency: "USD",
      id: "p-1",
      images: [{ type: "link", url: "https://cdn.example.com/c.jpg" }],
      longDescription: null,
      name: "Coffee",
      price: 0,
      shortDescription: null,
    })
    const ops = makeOps()
    ops.suggestIdeas.mockResolvedValue([
      { ...IDEA, productId: "p-1", source: "product" as never },
    ])

    const result = await auto(ops)

    expect(result).toMatchObject({
      media: [{ url: "https://cdn.example.com/c.jpg" }],
      opening: "Opening",
      time: { reason: "nextFreeSlot" },
    })
  })

  test("suggests video scenes only when a destination takes video and no image", async () => {
    mocks.findDestinations.mockResolvedValue([
      { id: "dest-1", provider: "tiktok" },
    ])
    const videoOps = makeOps()
    videoOps.draftFromIdea.mockResolvedValue({
      missingFacts: [],
      variants: [{ provider: "tiktok" as never, text: "video words" }],
    })

    const withVideo = await auto(videoOps)
    mocks.findDestinations.mockResolvedValue([
      { id: "dest-1", provider: "facebook" },
    ])
    const plainOps = makeOps()
    const without = await socialPostStudioService.autoDraft({
      ...SCOPE,
      country: null,
      destinationIds: ["dest-1"],
      run: runOf(plainOps, "key-2"),
    })

    expect(withVideo).toMatchObject({
      scenes: [{ text: "One" }, { text: "Two" }, { text: "Three" }],
    })
    expect(videoOps.writeStoryboard).toHaveBeenCalledWith(
      expect.objectContaining({ postText: "video words" }),
    )
    expect(without).not.toHaveProperty("scenes")
    expect(plainOps.writeStoryboard).not.toHaveBeenCalled()
  })

  test("writes no scenes while POST_STUDIO_SLIDESHOW_ENABLED is off: nothing could render them", async () => {
    vi.stubEnv("POST_STUDIO_SLIDESHOW_ENABLED", "false")
    mocks.findDestinations.mockResolvedValue([
      { id: "dest-1", provider: "tiktok" },
    ])
    const ops = makeOps()
    ops.draftFromIdea.mockResolvedValue({
      missingFacts: [],
      variants: [{ provider: "tiktok" as never, text: "video words" }],
    })

    const result = await auto(ops)

    expect(result).not.toHaveProperty("scenes")
    expect(ops.writeStoryboard).not.toHaveBeenCalled()
  })

  test("a storyboard that fails leaves the scenes out and keeps the draft", async () => {
    mocks.findDestinations.mockResolvedValue([
      { id: "dest-1", provider: "tiktok" },
    ])
    const ops = makeOps()
    ops.draftFromIdea.mockResolvedValue({
      missingFacts: [],
      variants: [{ provider: "tiktok" as never, text: "video words" }],
    })
    ops.writeStoryboard.mockRejectedValue(new Error("model said no"))

    const result = await auto(ops)

    expect(result).toMatchObject({ opening: "Opening" })
    expect(result).not.toHaveProperty("scenes")
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1" }),
      expect.stringContaining("storyboard"),
    )
  })

  test("a version over its network's limit is shortened once by the model, as a draft from a sentence is", async () => {
    mocks.findDestinations.mockResolvedValue([
      { id: "dest-1", provider: "facebook" },
    ])
    mocks.preview.mockResolvedValueOnce([
      {
        destinationId: "dest-1",
        issues: [{ code: "textTooLong", field: "text", message: "too long" }],
        maxCharacters: 3,
        mediaCount: 0,
        options: {},
        provider: "facebook",
      },
    ])
    const ops = makeOps()

    const result = await auto(ops)

    expect(ops.fitVariant).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        limit: 3,
        provider: "facebook",
        text: "hello",
      }),
    )
    expect(result).toMatchObject({
      variants: [{ provider: "facebook", text: "short" }],
    })
  })

  test("a version within its limit is kept as written, with no extra model call", async () => {
    const ops = makeOps()

    const result = await auto(ops)

    expect(ops.fitVariant).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      variants: [{ provider: "facebook", text: "hello" }],
    })
  })

  test("has no media when the idea has no productId", async () => {
    const result = await auto(makeOps())

    expect(result).toMatchObject({ media: [] })
    expect(mocks.getProduct).not.toHaveBeenCalled()
  })

  test("a product hidden since the suggestion gives a draft without product or media, cached normally", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      ...RICH_SOURCES,
      products: [PRODUCT],
    })
    mocks.getProduct.mockRejectedValue(notFoundException("Product not found"))
    const ops = makeOps()
    ops.suggestIdeas.mockResolvedValue([
      { ...IDEA, productId: "p-1", source: "product" as never },
    ])

    const first = await auto(ops)
    const second = await auto(ops)

    expect(first).toMatchObject({ media: [] })
    expect(second).toEqual(first)
    expect(ops.draftFromIdea).toHaveBeenCalledTimes(1)
    expect(ops.draftFromIdea).toHaveBeenCalledWith(
      expect.objectContaining({ product: undefined }),
    )
  })

  test("another product lookup error is not swallowed", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      ...RICH_SOURCES,
      products: [PRODUCT],
    })
    mocks.getProduct.mockRejectedValue(new Error("db down"))
    const ops = makeOps()
    ops.suggestIdeas.mockResolvedValue([
      { ...IDEA, productId: "p-1", source: "product" as never },
    ])

    expect(await codeOf(auto(ops))).toBe("other")
  })

  test("an empty model answer is a failed call, not a cached needsBusinessDescription", async () => {
    const ops = makeOps()
    ops.suggestIdeas.mockResolvedValue([])

    expect(await codeOf(auto(ops))).toBe("emptyOutput")
    // A provider failure is remembered, so the retry replays it without paying.
    expect(await codeOf(auto(ops))).toBe("emptyOutput")
    expect(ops.suggestIdeas).toHaveBeenCalledTimes(1)
  })

  test("needs a business description when the page has nothing", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      comments: [],
      products: [],
      recentPosts: [],
    })
    const ops = makeOps()

    expect(await auto(ops)).toEqual({ needsBusinessDescription: true })
    expect(ops.suggestIdeas).not.toHaveBeenCalled()
  })
})

describe("the post's language", () => {
  const JAPANESE = { code: "ja", name: "Japanese", source: "post" }
  const VIETNAMESE_PAGE = {
    ...EMPTY_PROFILE,
    data: { ...EMPTY_PROFILE.data, language: "Vietnamese" },
  }

  test("reaches the carousel and the AI video prompt, which only see the post text", async () => {
    mocks.getProfile.mockResolvedValue(VIETNAMESE_PAGE)
    const ops = {
      ...makeOps(),
      suggestCarousel: vi.fn(async () => ({
        kind: "sales" as const,
        missingFacts: [],
        reason: "r",
        slides: [],
      })),
      writeVideoPrompt: vi.fn(async () => ({ prompt: "p" })),
    }

    await socialPostStudioService.suggestCarousel({
      ...SCOPE,
      language: "ja",
      photoCount: 0,
      postText: "日本語の投稿",
      run: runOf(ops as never, "carousel"),
    })
    await socialPostStudioService.writeVideoPrompt({
      ...SCOPE,
      hasStartImage: false,
      language: "ja",
      postText: "日本語の投稿",
      run: runOf(ops as never, "video"),
    })

    expect(ops.suggestCarousel.mock.calls[0]?.[0]).toMatchObject({
      language: JAPANESE,
    })
    expect(ops.writeVideoPrompt.mock.calls[0]?.[0]).toMatchObject({
      language: JAPANESE,
    })
  })

  test("without one the steps get the page's language", async () => {
    mocks.getProfile.mockResolvedValue(VIETNAMESE_PAGE)
    const ops = makeOps()

    await socialPostStudioService.suggestOpenings({
      ...SCOPE,
      idea: IDEA,
      run: runOf(ops, "openings"),
    })

    expect(ops.suggestOpenings.mock.calls[0]?.[0]).toMatchObject({
      language: { code: "vi", name: "Vietnamese", source: "page" },
    })
  })
})

describe("openings for an idea about a product", () => {
  test("get the product's facts and nothing else about it", async () => {
    mocks.getProduct.mockResolvedValue({
      currency: "USD",
      id: "p-1",
      images: [],
      longDescription: null,
      name: "Coffee",
      price: 3,
      shortDescription: "Salted coffee",
    })
    const ops = makeOps()

    await socialPostStudioService.suggestOpenings({
      ...SCOPE,
      idea: { ...IDEA, productId: "p-1" },
      run: runOf(ops, "openings-product"),
    })

    expect(ops.suggestOpenings.mock.calls[0]?.[0].product).toMatchObject({
      id: "p-1",
      name: "Coffee",
      price: "3 USD",
    })
  })
})

describe("openings for the seller's own sentence", () => {
  test("are written from the sentence, with no idea, in the language it asks for", async () => {
    const ops = makeOps()

    await socialPostStudioService.suggestOpenings({
      ...SCOPE,
      prompt: "write in Japanese: salted coffee",
      run: runOf(ops, "prompt-openings"),
    })

    const input = ops.suggestOpenings.mock.calls[0]?.[0]
    expect(input).toMatchObject({ prompt: "write in Japanese: salted coffee" })
    expect(input).not.toHaveProperty("idea")
    expect(input?.language).toMatchObject({ code: "ja", source: "post" })
  })

  test("the same key replays without a second paid call", async () => {
    const ops = makeOps()
    const props = {
      ...SCOPE,
      prompt: "salted coffee",
      run: runOf(ops, "prompt-openings-replay"),
    }

    await socialPostStudioService.suggestOpenings(props)
    await socialPostStudioService.suggestOpenings(props)

    expect(ops.suggestOpenings).toHaveBeenCalledTimes(1)
  })
})
