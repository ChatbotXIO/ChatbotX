import type { PageProfileData } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { PageFactsOps } from "../src/social-post-ai/page-sources"

const REF = { publishDestinationId: "d1", workspaceId: "w1" }
const NOW = new Date("2026-12-04T10:00:00.000Z")

const mocks = vi.hoisted(() => ({
  emitChanged: vi.fn(),
  enqueueBuild: vi.fn(),
  findByDestination: vi.fn(),
  findDestination: vi.fn(),
  findIdsInWorkspace: vi.fn(),
  listPosts: vi.fn(),
  loadCredentials: vi.fn(),
  mergeView: vi.fn(),
  productList: vi.fn(),
  hasOrders: vi.fn(),
  unitsSold: vi.fn(),
  updateFields: vi.fn(),
  upsert: vi.fn(),
}))

vi.mock("../src/social-post-ai/page-profile-notify", () => ({
  emitPageProfileChanged: mocks.emitChanged,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueBuildPageProfile: mocks.enqueueBuild,
  PAGE_PROFILE_REFRESH_MS: 7 * 24 * 60 * 60 * 1000,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  channelPostManagementRepository: { list: mocks.listPosts },
  orderAnalyticsRepository: {
    hasCountedOrders: mocks.hasOrders,
    unitsSoldByProduct: mocks.unitsSold,
  },
  publishDestinationProfileRepository: {
    findByDestination: mocks.findByDestination,
    updateFields: mocks.updateFields,
    upsert: mocks.upsert,
  },
  publishDestinationRepository: {
    findIdsInWorkspace: mocks.findIdsInWorkspace,
  },
  publishDestinationStateRepository: { findById: mocks.findDestination },
}))
vi.mock("../src/publish-destination/credentials", () => ({
  loadPublishCredentials: mocks.loadCredentials,
}))
vi.mock("../src/channel-post/comments.service", () => ({
  // The reader the service opens: each page read is recorded on `mergeView`
  // together with what the reader was opened with.
  channelPostCommentsService: {
    openReader: async (readerInput: object) => ({
      readPage: (pageInput: object) =>
        mocks.mergeView({ ...readerInput, ...pageInput }),
    }),
  },
}))
vi.mock("../src/webshop/service", () => ({
  webshopService: { listProducts: mocks.productList },
}))

const { collectPageSources, isThinPageSources, PAGE_SOURCES_MAX_POSTS } =
  await import("../src/social-post-ai/page-sources")
const { publishDestinationProfileService, PAGE_PROFILE_MAX_WRITE_ATTEMPTS } =
  await import("../src/social-post-ai/page-profile.service")
const { pageProfileStatusOf } = await import("@chatbotx.io/database/partials")
const { EMPTY_PAGE_PROFILE_DATA } = await import(
  "../src/social-post-ai/page-profile-merge"
)

const FACTS = {
  about: "A shoe shop",
  address: null,
  category: null,
  description: null,
  hours: null,
  phone: null,
  website: null,
}
const okOps: PageFactsOps = {
  read: vi.fn(async () => ({ facts: FACTS, status: "ok" as const })),
}
const post = (index: number, caption: string | null = `caption ${index}`) => ({
  caption,
  commentsCount: index,
  metricsKnownMask: 1,
  id: `p${index}`,
  publishedAt: new Date(NOW.getTime() - index * 1000),
})
const comment = (text: string | null, sender = "contact") => ({
  sender,
  text,
})
const product = (index: number) => ({
  currency: "VND",
  id: `pr${index}`,
  longDescription: null,
  name: `Shoe ${index}`,
  price: 100 * index,
  shortDescription: `short ${index}`,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findDestination.mockResolvedValue({
    id: "d1",
    inboxId: "i1",
    name: "Shoe Corner",
  })
  mocks.loadCredentials.mockResolvedValue({
    credentials: {
      accessToken: "token",
      destinationExternalId: "page-1",
      publisherKey: "facebook",
    },
    ok: true,
  })
  mocks.listPosts.mockResolvedValue([post(1), post(2), post(3)])
  mocks.mergeView.mockResolvedValue({ items: [comment("Price?")] })
  mocks.productList.mockResolvedValue({ data: [product(1)] })
  mocks.hasOrders.mockResolvedValue(false)
  mocks.unitsSold.mockResolvedValue([])
})

describe("collectPageSources", () => {
  test("reads only the workspace it was given, one call per source", async () => {
    await collectPageSources(REF, okOps)

    expect(mocks.findDestination).toHaveBeenCalledWith({
      id: "d1",
      workspaceId: "w1",
    })
    expect(mocks.listPosts).toHaveBeenCalledTimes(1)
    expect(mocks.listPosts).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1" }),
    )
    expect(mocks.mergeView).toHaveBeenCalledTimes(1)
    expect(mocks.mergeView).toHaveBeenCalledWith(
      expect.objectContaining({
        postIds: ["p1", "p2", "p3"],
        workspaceId: "w1",
      }),
    )
    expect(mocks.productList).toHaveBeenCalledTimes(1)
    expect(mocks.productList).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1" }),
    )
    expect(mocks.unitsSold).toHaveBeenCalledTimes(1)
    expect(mocks.unitsSold).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1" }),
    )
    expect(okOps.read).toHaveBeenCalledTimes(1)
  })

  test("carries the page's name", async () => {
    const sources = await collectPageSources(REF, okOps)
    expect(sources.pageName).toBe("Shoe Corner")
  })

  test("a page with only a name is still thin: a name alone is not a profile", async () => {
    mocks.listPosts.mockResolvedValue([])
    const sources = await collectPageSources(REF, {
      read: vi.fn(async () => ({ status: "unsupported" as const })),
    })
    expect(isThinPageSources(sources)).toBe(true)
  })

  test("cuts captions and comments and keeps the post comment count", async () => {
    mocks.listPosts.mockResolvedValue([post(1, "x".repeat(900))])
    mocks.mergeView.mockResolvedValue({
      items: [comment("y".repeat(500)), comment("page reply", "page")],
    })

    const sources = await collectPageSources(REF, okOps)

    expect(sources.recentPosts).toHaveLength(1)
    expect(sources.recentPosts[0].caption).toHaveLength(600)
    expect(sources.recentPosts[0].commentCount).toBe(1)
    expect(sources.comments).toEqual(["y".repeat(200)])
  })

  test("keeps reading comment pages when the page's own replies crowd the customers' out, up to 60 comments", async () => {
    const cursor = { createdAt: "t", id: "1", shardId: 0 }
    mocks.mergeView
      .mockResolvedValueOnce({
        items: [comment("reply 1", "page"), comment("reply 2", "page")],
        nextCursor: cursor,
      })
      .mockResolvedValueOnce({ items: [comment("Price?")] })

    const sources = await collectPageSources(REF, okOps)

    expect(sources.comments).toEqual(["Price?"])
    expect(mocks.mergeView).toHaveBeenCalledTimes(2)
    expect(mocks.mergeView).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor }),
    )
  })

  test("asks for at most 20 posts and 60 comments and lists at most 20 products", async () => {
    mocks.productList.mockResolvedValue({
      data: Array.from({ length: 30 }, (_, index) => product(index + 1)),
    })

    const sources = await collectPageSources(REF, okOps)

    expect(mocks.listPosts).toHaveBeenCalledWith(
      expect.objectContaining({ limit: PAGE_SOURCES_MAX_POSTS }),
    )
    expect(mocks.mergeView).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 60 }),
    )
    expect(sources.products).toHaveLength(20)
  })

  test("unitsSold is null for every product when the workspace sold nothing", async () => {
    const sources = await collectPageSources(REF, okOps)

    expect(sources.products.map((item) => item.unitsSold)).toEqual([null])
  })

  test("unitsSold comes from the 90-day order statistics, 0 for an unsold product", async () => {
    mocks.productList.mockResolvedValue({ data: [product(1), product(2)] })
    mocks.hasOrders.mockResolvedValue(true)
    mocks.unitsSold.mockResolvedValue([{ productId: "pr1", quantity: 7 }])

    const sources = await collectPageSources(REF, okOps)

    expect(sources.products.map((item) => item.unitsSold)).toEqual([7, 0])
    // Exactly the listed products, in any currency, one grouped statement.
    expect(mocks.unitsSold.mock.calls[0][0].productIds).toEqual(["pr1", "pr2"])
  })

  test("reads products through the shop's visible list, so drafts are not offered", async () => {
    await collectPageSources(REF, okOps)

    expect(mocks.productList).toHaveBeenCalledWith({
      page: 1,
      perPage: 20,
      workspaceId: "w1",
    })
  })

  test("a post whose comment count the channel never reported has a null count", async () => {
    mocks.listPosts.mockResolvedValue([
      { ...post(1), metricsKnownMask: 0 },
      post(2),
    ])

    const sources = await collectPageSources(REF, okOps)

    expect(sources.recentPosts.map((item) => item.commentCount)).toEqual([
      null,
      2,
    ])
  })

  test("starts the posts, products and page facts reads before any of them resolves", async () => {
    const gates: (() => void)[] = []
    const held = <Value>(value: Value) =>
      new Promise<Value>((resolve) => {
        gates.push(() => resolve(value))
      })
    mocks.listPosts.mockReturnValueOnce(held([post(1)]))
    mocks.productList.mockReturnValueOnce(held({ data: [product(1)] }))
    const read = vi.fn(() => held({ facts: FACTS, status: "ok" as const }))

    const running = collectPageSources(REF, { read })
    await vi.waitFor(() => {
      expect(mocks.listPosts).toHaveBeenCalled()
      expect(mocks.productList).toHaveBeenCalled()
      expect(read).toHaveBeenCalled()
    })
    for (const open of gates) {
      open()
    }
    await running
  })

  test("a missing read permission is recorded, not read as an empty page", async () => {
    const ops: PageFactsOps = { read: async () => ({ status: "noPermission" }) }

    const sources = await collectPageSources(REF, ops)

    expect(sources.factsStatus).toBe("noPermission")
    expect(sources.channelFacts).toBeNull()
  })

  test("a blocked credential is noPermission and the channel is not called", async () => {
    mocks.loadCredentials.mockResolvedValue({ blocker: {}, ok: false })

    const sources = await collectPageSources(REF, okOps)

    expect(sources.factsStatus).toBe("noPermission")
    expect(okOps.read).not.toHaveBeenCalled()
  })

  test("a destination without an inbox has no posts and no comments query", async () => {
    mocks.findDestination.mockResolvedValue({ id: "d1", inboxId: null })

    const sources = await collectPageSources(REF, okOps)

    expect(sources.recentPosts).toEqual([])
    expect(mocks.listPosts).not.toHaveBeenCalled()
    expect(mocks.mergeView).not.toHaveBeenCalled()
  })

  test("a destination of another workspace is not found", async () => {
    mocks.findDestination.mockResolvedValue(null)

    await expect(collectPageSources(REF, okOps)).rejects.toMatchObject({
      code: "notFound",
    })
  })
})

describe("isThinPageSources", () => {
  const sources = (posts: number, facts: typeof FACTS | null) =>
    ({
      channelFacts: facts,
      recentPosts: Array.from({ length: posts }, (_, index) => post(index)),
    }) as never

  test("is thin below 3 posts with no facts", () => {
    expect(isThinPageSources(sources(2, null))).toBe(true)
    expect(isThinPageSources(sources(0, { ...FACTS, about: null }))).toBe(true)
  })

  test("is not thin with 3 posts, or with any fact", () => {
    expect(isThinPageSources(sources(3, null))).toBe(false)
    expect(isThinPageSources(sources(0, FACTS))).toBe(false)
  })
})

describe("publishDestinationProfileService.build", () => {
  const built: PageProfileData = {
    ...EMPTY_PAGE_PROFILE_DATA,
    sells: { editedByUser: false, sources: [], value: "shoes" },
  }
  const stored = (version: number, data: PageProfileData = built) => ({
    data,
    version,
  })

  test("writes the profile against the version read at the start", async () => {
    mocks.findByDestination.mockResolvedValue(stored(4))
    mocks.upsert.mockResolvedValue(true)
    const summarise = vi.fn(async () => built)

    const status = await publishDestinationProfileService.build(
      REF,
      { ops: okOps, summarise },
      NOW,
    )

    expect(status).toBe("ready")
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        builtAt: NOW,
        expectedVersion: 4,
        factsStatus: "ok",
        status: "ready",
        workspaceId: "w1",
      }),
    )
  })

  test("a first build states version 0", async () => {
    mocks.findByDestination.mockResolvedValue(null)
    mocks.upsert.mockResolvedValue(true)

    await publishDestinationProfileService.build(REF, {
      ops: okOps,
      summarise: async () => built,
    })

    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ expectedVersion: 0 }),
    )
  })

  test("a refused write reads again, merges again and keeps the field edited meanwhile", async () => {
    const edited = {
      ...built,
      sells: { editedByUser: true, sources: [], value: "my words" },
    }
    mocks.findByDestination
      .mockResolvedValueOnce(stored(1))
      .mockResolvedValueOnce(stored(2, edited))
    mocks.upsert.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await publishDestinationProfileService.build(REF, {
      ops: okOps,
      summarise: async () => ({
        ...built,
        sells: { editedByUser: false, sources: [], value: "rebuilt" },
      }),
    })

    expect(mocks.upsert).toHaveBeenCalledTimes(2)
    expect(mocks.upsert.mock.calls[1][0]).toMatchObject({
      data: { sells: { editedByUser: true, value: "my words" } },
      expectedVersion: 2,
    })
  })

  test("a thin page's retry keeps the data of the row just read", async () => {
    const newer = { ...built, sells: { ...built.sells, value: "newer" } }
    mocks.findByDestination
      .mockResolvedValueOnce(stored(1))
      .mockResolvedValueOnce(stored(2, newer))
    mocks.listPosts.mockResolvedValue([post(1)])
    mocks.upsert.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await publishDestinationProfileService.build(REF, {
      ops: { read: async () => ({ status: "noPermission" }) },
      summarise: vi.fn(),
    })

    expect(mocks.upsert.mock.calls[1][0].data.sells.value).toBe("newer")
  })

  test("gives up after 3 refused writes", async () => {
    mocks.findByDestination.mockResolvedValue(stored(1))
    mocks.upsert.mockResolvedValue(false)

    await expect(
      publishDestinationProfileService.build(REF, {
        ops: okOps,
        summarise: async () => built,
      }),
    ).rejects.toMatchObject({ code: "pageProfileWriteConflict" })
    expect(mocks.upsert).toHaveBeenCalledTimes(PAGE_PROFILE_MAX_WRITE_ATTEMPTS)
  })

  test("a thin page is written as thin without calling the model", async () => {
    mocks.findByDestination.mockResolvedValue(null)
    mocks.listPosts.mockResolvedValue([post(1)])
    mocks.upsert.mockResolvedValue(true)
    const summarise = vi.fn()

    const status = await publishDestinationProfileService.build(REF, {
      ops: { read: async () => ({ status: "noPermission" }) },
      summarise,
    })

    expect(status).toBe("thin")
    expect(summarise).not.toHaveBeenCalled()
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        data: EMPTY_PAGE_PROFILE_DATA,
        factsStatus: "noPermission",
        status: "thin",
      }),
    )
  })
})

describe("publishDestinationProfileService.update", () => {
  test("marks an edited field as the seller's and writes against the read version", async () => {
    mocks.findByDestination.mockResolvedValue({ version: 5 })
    mocks.updateFields.mockResolvedValue(true)

    await publishDestinationProfileService.update(REF, {
      instructions: ["Be brief"],
      sells: "shoes",
    })

    expect(mocks.updateFields).toHaveBeenCalledWith({
      ...REF,
      expectedVersion: 5,
      instructions: ["Be brief"],
      patch: { sells: { editedByUser: true, sources: [], value: "shoes" } },
    })
  })

  test("before the first build an edit creates the row from the empty profile", async () => {
    mocks.findByDestination
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ version: 1 })
    mocks.upsert.mockResolvedValue(true)

    await publishDestinationProfileService.update(REF, { sells: "shoes" })

    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        builtAt: null,
        data: expect.objectContaining({
          sells: { editedByUser: true, sources: [], value: "shoes" },
        }),
        expectedVersion: 0,
        factsStatus: "unsupported",
        status: "thin",
      }),
    )
    expect(mocks.updateFields).not.toHaveBeenCalled()
  })

  test("instructions given with the creating edit are written right after", async () => {
    mocks.findByDestination
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ version: 1 })
    mocks.upsert.mockResolvedValue(true)
    mocks.updateFields.mockResolvedValue(true)

    await publishDestinationProfileService.update(REF, {
      instructions: ["Be brief"],
    })

    expect(mocks.updateFields).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 1,
        instructions: ["Be brief"],
      }),
    )
  })

  test("a create refused because a build inserted the row meanwhile applies the patch to it", async () => {
    mocks.findByDestination
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ version: 1 })
      .mockResolvedValue({ version: 2 })
    mocks.upsert.mockResolvedValue(false)
    mocks.updateFields.mockResolvedValue(true)

    await publishDestinationProfileService.update(REF, { sells: "shoes" })

    expect(mocks.updateFields).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 2,
        patch: { sells: { editedByUser: true, sources: [], value: "shoes" } },
      }),
    )
  })

  test("is not found for a destination that is not in the workspace", async () => {
    mocks.findByDestination.mockResolvedValue(null)
    mocks.upsert.mockResolvedValue(false)

    await expect(
      publishDestinationProfileService.update(REF, { sells: "x" }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("reads again when a rebuild got in first", async () => {
    mocks.findByDestination.mockResolvedValue({ version: 1 })
    mocks.updateFields.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await publishDestinationProfileService.update(REF, { voice: "warm" })

    expect(mocks.updateFields).toHaveBeenCalledTimes(2)
  })
})

describe("publishDestinationProfileService.get", () => {
  const DAY = 86_400_000
  const row = (builtAt: Date | null, status = "ready", factsStatus = "ok") => ({
    builtAt,
    data: EMPTY_PAGE_PROFILE_DATA,
    factsStatus,
    status,
    version: 2,
  })

  test("a read returns the stored profile and never queues a build, whatever its state", async () => {
    const states = [
      null,
      row(null),
      row(new Date(NOW.getTime() - 8 * DAY)),
      row(NOW, "failed"),
      row(NOW, "thin", "noPermission"),
      row(new Date(NOW.getTime() - 6 * DAY)),
    ]
    for (const stored of states) {
      mocks.findByDestination.mockResolvedValueOnce(stored)
      expect(await publishDestinationProfileService.get(REF)).toBe(stored)
    }

    expect(mocks.enqueueBuild).not.toHaveBeenCalled()
  })
})

describe("publishDestinationProfileService.getForAiAction", () => {
  const DAY = 86_400_000
  const row = (builtAt: Date | null, status = "ready", factsStatus = "ok") => ({
    builtAt,
    data: EMPTY_PAGE_PROFILE_DATA,
    factsStatus,
    status,
    version: 2,
  })

  test("a fresh profile is returned and nothing is queued", async () => {
    const fresh = row(new Date(NOW.getTime() - 6 * DAY))
    mocks.findByDestination.mockResolvedValue(fresh)

    expect(
      await publishDestinationProfileService.getForAiAction(REF, NOW),
    ).toBe(fresh)
    expect(mocks.enqueueBuild).not.toHaveBeenCalled()
  })

  test("a profile older than 7 days is returned as it is and one build is queued", async () => {
    const old = row(new Date(NOW.getTime() - 8 * DAY))
    mocks.findByDestination.mockResolvedValue(old)

    expect(
      await publishDestinationProfileService.getForAiAction(REF, NOW),
    ).toBe(old)
    expect(mocks.enqueueBuild).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueBuild).toHaveBeenCalledWith(REF)
  })

  test("a row a seller's edit created before any build (builtAt null) counts as never built, whatever its status", async () => {
    mocks.findByDestination.mockResolvedValue(row(null))

    await publishDestinationProfileService.getForAiAction(REF, NOW)

    expect(mocks.enqueueBuild).toHaveBeenCalledWith(REF)
  })

  test("a failed profile is queued again, without replacing the failed job", async () => {
    mocks.findByDestination.mockResolvedValue(row(NOW, "failed"))

    await publishDestinationProfileService.getForAiAction(REF, NOW)

    expect(mocks.enqueueBuild).toHaveBeenCalledWith(REF)
  })

  test("a page whose facts were refused is not rebuilt: nothing says it changed", async () => {
    mocks.findByDestination.mockResolvedValue(row(NOW, "thin", "noPermission"))

    await publishDestinationProfileService.getForAiAction(REF, NOW)

    expect(mocks.enqueueBuild).not.toHaveBeenCalled()
  })

  test("a destination with no profile is queued", async () => {
    mocks.findByDestination.mockResolvedValue(null)

    expect(
      await publishDestinationProfileService.getForAiAction(REF, NOW),
    ).toBeNull()
    expect(mocks.enqueueBuild).toHaveBeenCalledTimes(1)
  })

  test("a queue outage never fails the action", async () => {
    mocks.findByDestination.mockResolvedValue(null)
    mocks.enqueueBuild.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      publishDestinationProfileService.getForAiAction(REF, NOW),
    ).resolves.toBeNull()
  })
})

describe("publishDestinationProfileService.rebuild", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.findByDestination.mockResolvedValue(null)
  })

  test("asks for one forced build of this destination; a second ask is the same job id, so the queue drops it", async () => {
    await publishDestinationProfileService.rebuild(REF, NOW)
    await publishDestinationProfileService.rebuild(REF, NOW)

    expect(mocks.enqueueBuild).toHaveBeenCalledTimes(2)
    expect(mocks.enqueueBuild.mock.calls[0]).toEqual([{ ...REF, force: true }])
    expect(mocks.enqueueBuild.mock.calls[1]).toEqual(
      mocks.enqueueBuild.mock.calls[0],
    )
  })

  test("is refused with a fix when the profile was built less than 10 minutes ago: every rebuild is a paid call", async () => {
    mocks.findByDestination.mockResolvedValue({
      builtAt: new Date(NOW.getTime() - 9 * 60_000),
    })

    await expect(
      publishDestinationProfileService.rebuild(REF, NOW),
    ).rejects.toMatchObject({
      code: "pageProfileRebuildTooSoon",
      data: { fix: expect.any(String) },
      httpStatusCode: 429,
    })
    expect(mocks.enqueueBuild).not.toHaveBeenCalled()
  })

  test("is allowed after 10 minutes, for a profile never built and for a failed first build", async () => {
    mocks.findByDestination.mockResolvedValueOnce({
      builtAt: new Date(NOW.getTime() - 10 * 60_000),
    })
    await publishDestinationProfileService.rebuild(REF, NOW)
    mocks.findByDestination.mockResolvedValueOnce({ builtAt: null })
    await publishDestinationProfileService.rebuild(REF, NOW)
    await publishDestinationProfileService.rebuild(REF, NOW)

    expect(mocks.enqueueBuild).toHaveBeenCalledTimes(3)
  })

  test("a queue outage is an error: the seller must know nothing was queued", async () => {
    mocks.enqueueBuild.mockRejectedValue(new Error("redis down"))

    await expect(
      publishDestinationProfileService.rebuild(REF, NOW),
    ).rejects.toThrow("redis down")
  })
})

describe("pageProfileStatusOf", () => {
  test("no row is notRead, a row never built is building, unless its first build failed; a built one keeps its status", () => {
    expect(pageProfileStatusOf(null)).toBe("notRead")
    expect(pageProfileStatusOf({ builtAt: null, status: "thin" })).toBe(
      "building",
    )
    expect(pageProfileStatusOf({ builtAt: null, status: "failed" })).toBe(
      "failed",
    )
    expect(pageProfileStatusOf({ builtAt: NOW, status: "thin" })).toBe("thin")
    expect(pageProfileStatusOf({ builtAt: NOW, status: "ready" })).toBe("ready")
  })
})

describe("page profile realtime event", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a committed build tells the workspace its outcome", async () => {
    mocks.findByDestination.mockResolvedValue({
      data: EMPTY_PAGE_PROFILE_DATA,
      version: 1,
    })
    mocks.upsert.mockResolvedValue(true)

    await publishDestinationProfileService.build(
      REF,
      { ops: okOps, summarise: vi.fn(async () => EMPTY_PAGE_PROFILE_DATA) },
      NOW,
    )

    expect(mocks.emitChanged).toHaveBeenCalledWith({
      destinationId: "d1",
      status: expect.any(String),
      workspaceId: "w1",
    })
  })

  test("a build that gave up writing says nothing (its failure handler does)", async () => {
    mocks.findByDestination.mockResolvedValue({
      data: EMPTY_PAGE_PROFILE_DATA,
      version: 1,
    })
    mocks.upsert.mockResolvedValue(false)

    await expect(
      publishDestinationProfileService.build(
        REF,
        { ops: okOps, summarise: vi.fn(async () => EMPTY_PAGE_PROFILE_DATA) },
        NOW,
      ),
    ).rejects.toBeDefined()

    expect(mocks.emitChanged).not.toHaveBeenCalled()
  })

  test.each([
    ["a profile built once, left alone", { builtAt: NOW, version: 2 }],
    [
      "a profile that already failed",
      { builtAt: null, status: "failed", version: 2 },
    ],
    ["a destination with no row", null],
  ])("every settled failure says failed: %s", async (_name, row) => {
    mocks.findByDestination.mockResolvedValue(row)
    mocks.upsert.mockResolvedValue(true)

    await publishDestinationProfileService.markBuildFailed(REF)

    expect(mocks.emitChanged).toHaveBeenCalledWith({
      destinationId: "d1",
      status: "failed",
      workspaceId: "w1",
    })
  })

  test("it says failed even when recording the failure conflicts", async () => {
    mocks.findByDestination.mockResolvedValue({ builtAt: null, version: 1 })
    mocks.upsert.mockResolvedValue(false)

    await expect(
      publishDestinationProfileService.markBuildFailed(REF),
    ).rejects.toBeDefined()

    expect(mocks.emitChanged).toHaveBeenCalledTimes(1)
  })
})
