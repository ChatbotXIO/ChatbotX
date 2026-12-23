import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  cleanup: vi.fn(),
  checkClaimInTx: vi.fn(),
  createImageInTx: vi.fn(),
  queueStored: vi.fn(),
  renewClaim: vi.fn(),
  createInTx: vi.fn(),
  defaultSignature: vi.fn(),
  announce: vi.fn(),
  emit: vi.fn(),
  findClaimedRun: vi.fn(),
  findDestinations: vi.fn(),
  findStudioProduct: vi.fn(),
  imageModel: vi.fn(),
  limits: vi.fn(),
  markPending: vi.fn(),
  prepareDraftTime: vi.fn(),
  readProducts: vi.fn(),
  releaseClaim: vi.fn(),
  resolve: vi.fn(),
  runGuarded: vi.fn(),
  settleRunInTx: vi.fn(),
  takeSlots: vi.fn(),
  giveSlotsBack: vi.fn(),
}))

const tx = { kind: "tx" }

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: async (run: (client: typeof tx) => Promise<unknown>) =>
      await run(tx),
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostApprovalRepository: { markPending: mocks.markPending },
  socialPostRepository: { findDestinations: mocks.findDestinations },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  postStudioActionByMediaKind: { image: "generateImage" },
}))
vi.mock("../src/ai-media-job/service", () => ({
  aiMediaJobService: {
    createImageInTx: mocks.createImageInTx,
    queueStored: mocks.queueStored,
  },
}))
vi.mock("../src/social-post/ai-series.service", () => ({
  aiSeriesService: {
    checkClaimInTx: mocks.checkClaimInTx,
    renewClaim: mocks.renewClaim,
    findClaimedRun: mocks.findClaimedRun,
    releaseClaim: mocks.releaseClaim,
    settleRunInTx: mocks.settleRunInTx,
  },
}))
vi.mock("../src/social-post/media", () => ({
  MediaImportSession: class {
    cleanup = mocks.cleanup
    resolve = mocks.resolve
  },
}))
vi.mock("../src/social-post/notify", () => ({
  announcePostAwaitingApproval: mocks.announce,
  emitSocialPostChanged: mocks.emit,
}))
vi.mock("../src/social-post/schedule.service", () => ({
  socialPostScheduleService: { prepareDraftTime: mocks.prepareDraftTime },
}))
vi.mock("../src/social-post/service", () => ({
  socialPostService: { createInTx: mocks.createInTx },
}))
vi.mock("../src/social-post-snippet/service", () => ({
  composeSignedText: (text: string, signature: string) =>
    `${text}\n\n${signature}`,
  socialPostSnippetService: { signatureForNewPost: mocks.defaultSignature },
}))
vi.mock("../src/social-post-ai/ai-choice.service", () => ({
  resolvePostAiImageModel: mocks.imageModel,
}))
vi.mock("../src/social-post-ai/page-sources", () => ({
  readProductFacts: mocks.readProducts,
}))
vi.mock("../src/social-post-ai/service", () => ({
  AI_DAILY_LIMIT_CODE: "aiDailyLimitReached",
  givePostAiDailySlotsBack: mocks.giveSlotsBack,
  takePostAiDailySlots: mocks.takeSlots,
  runGuardedAiCall: mocks.runGuarded,
  socialPostAiService: { textTargetsForDestinations: mocks.limits },
}))
vi.mock("../src/social-post-ai/studio-shared", () => ({
  deadlineFor: (calls: number) => calls * 15,
  guardOf: ({ choice: _choice, ...guard }: Record<string, unknown>) => guard,
  studioProfileOf: async () => ({}),
}))
vi.mock("../src/social-post-ai/studio-product", () => ({
  findStudioProduct: mocks.findStudioProduct,
}))

const { socialPostAiSeriesRunService, seriesRunKey } = await import(
  "../src/social-post-ai/series-run.service"
)
const { ChatbotXException } = await import("../src/errors")

const SLOT = new Date("2026-12-10T02:00:00Z")
const claim = {
  attempt: 1,
  fence: 5,
  leaseToken: "lease",
  recurrenceId: "s1",
  slot: SLOT,
  workspaceId: "w1",
}
const memory = { angles: ["a"], openings: ["o"], productIds: ["p0"] }
const draft = {
  angle: "morning",
  missingFacts: [],
  opening: "Hello.",
  productId: null as string | null,
  variants: [
    { provider: "facebook", text: "FB text" },
    { provider: "instagram", text: "IG text" },
  ],
}
const run = {
  actorId: "series:s1",
  choice: null,
  idempotencyKey: "k",
  prepare: vi.fn(),
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findClaimedRun.mockResolvedValue({
    destinationIds: ["d2", "d1"],
    memory,
    timezone: "Asia/Ho_Chi_Minh",
    topic: "Coffee",
  })
  mocks.findDestinations.mockResolvedValue([
    { id: "d1", provider: "facebook" },
    { id: "d2", provider: "instagram" },
  ])
  mocks.readProducts.mockResolvedValue([])
  mocks.limits.mockResolvedValue({
    limits: [
      { limit: 100, provider: "facebook" },
      { limit: 100, provider: "instagram" },
    ],
    providers: ["facebook", "instagram"],
  })
  mocks.runGuarded.mockResolvedValue(draft)
  mocks.imageModel.mockResolvedValue({ modelId: "m", provider: "openai" })
  mocks.prepareDraftTime.mockResolvedValue(vi.fn())
  mocks.createInTx.mockResolvedValue({ created: true, id: "post-1" })
  mocks.settleRunInTx.mockResolvedValue(true)
  mocks.releaseClaim.mockResolvedValue(true)
  mocks.createImageInTx.mockResolvedValue({ created: true, id: "job-1" })
  mocks.queueStored.mockResolvedValue(undefined)
  mocks.checkClaimInTx.mockResolvedValue("live")
  mocks.renewClaim.mockImplementation((held: unknown) => Promise.resolve(held))
})

describe("prepare", () => {
  test("a stale claim is given up before anything is paid for", async () => {
    mocks.findClaimedRun.mockResolvedValue(null)

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(false)

    expect(mocks.releaseClaim).toHaveBeenCalledWith(claim)
    expect(mocks.runGuarded).not.toHaveBeenCalled()
  })

  test("the AI call runs before the transaction opens and gets the memory and topic", async () => {
    const order: string[] = []
    mocks.runGuarded.mockImplementation(() => {
      order.push("ai")
      return Promise.resolve(draft)
    })
    mocks.createInTx.mockImplementation(() => {
      order.push("tx")
      return Promise.resolve({ created: true, id: "post-1" })
    })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(order).toEqual(["ai", "tx"])
    expect(mocks.runGuarded.mock.calls[0][0].request).toMatchObject({
      memory,
      slot: SLOT.toISOString(),
      topic: "Coffee",
    })
  })

  test("a run never reads the shop's catalog: the AI is offered no product", async () => {
    await socialPostAiSeriesRunService.prepare({ claim, run })

    const writeSeriesRun = vi.fn(async () => draft)
    await mocks.runGuarded.mock.calls[0][0].produce(
      { writeSeriesRun },
      new AbortController().signal,
    )
    expect(mocks.readProducts).not.toHaveBeenCalled()
    expect(writeSeriesRun).toHaveBeenCalledWith(
      expect.objectContaining({ products: [] }),
    )
  })

  test("every text ends with the default signature; what the AI remembers and draws from does not", async () => {
    mocks.defaultSignature.mockResolvedValue("Shop Test")

    await socialPostAiSeriesRunService.prepare({ claim, run })

    const input = mocks.createInTx.mock.calls[0][1]
    expect(input.text).toBe("FB text\n\nShop Test")
    expect(input.targets).toEqual([
      { destinationId: "d1" },
      { destinationId: "d2", text: "IG text\n\nShop Test" },
    ])
    expect(JSON.stringify(mocks.settleRunInTx.mock.calls)).not.toContain(
      "Shop Test",
    )
  })

  test("creates the draft under the run's key, planned at the slot, pending approval, in the settle transaction", async () => {
    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.prepareDraftTime).toHaveBeenCalledWith({
      plannedAt: SLOT,
      timezone: "Asia/Ho_Chi_Minh",
      workspaceId: "w1",
    })
    const input = mocks.createInTx.mock.calls[0][1]
    expect(mocks.createInTx.mock.calls[0][0]).toBe(tx)
    expect(input).toMatchObject({
      createdById: null,
      createdVia: "aiSeries",
      idempotencyKey: "ai-series:s1:2026-12-10T02:00:00.000Z",
    })
    expect(input.idempotencyKey).toBe(seriesRunKey("s1", SLOT))
    // The first page follows the post's text; only other words are its own.
    expect(input.text).toBe("FB text")
    expect(input.targets).toEqual([
      { destinationId: "d1" },
      { destinationId: "d2", text: "IG text" },
    ])
    expect(input).not.toHaveProperty("scheduledAt")
    await input.afterWrite(tx, "post-1")
    expect(mocks.markPending).toHaveBeenCalledWith(
      { id: "post-1", slotAt: SLOT, workspaceId: "w1" },
      tx,
    )
    expect(mocks.settleRunInTx).toHaveBeenCalledWith(tx, {
      errorCode: null,
      facts: null,
      fence: 5,
      memory: {
        angles: ["a", "morning"],
        openings: ["o", "Hello."],
        productIds: ["p0"],
      },
      outcome: "prepared",
      recurrenceId: "s1",
      slot: SLOT,
      socialPostId: "post-1",
      workspaceId: "w1",
    })
  })

  test("the memory keeps the 12 most recent runs", async () => {
    const full = {
      angles: Array.from({ length: 12 }, (_, i) => `a${i}`),
      openings: Array.from({ length: 12 }, (_, i) => `o${i}`),
      productIds: Array.from({ length: 12 }, (_, i) => `p${i}`),
    }
    mocks.findClaimedRun.mockResolvedValue({
      destinationIds: ["d1"],
      memory: full,
      timezone: "UTC",
      topic: "t",
    })
    mocks.runGuarded.mockResolvedValue({ ...draft, productId: "pNew" })
    mocks.findStudioProduct.mockResolvedValue(null)

    await socialPostAiSeriesRunService.prepare({ claim, run })

    const { memory: next } = mocks.settleRunInTx.mock.calls[0][1]
    expect(next.angles).toHaveLength(12)
    expect(next.angles.at(-1)).toBe("morning")
    expect(next.angles[0]).toBe("a1")
    expect(next.productIds.at(-1)).toBe("pNew")
  })

  test("a lost claim at settle rolls the post back, gives the claim up and cleans the imported file", async () => {
    mocks.settleRunInTx.mockResolvedValue(false)

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(false)

    expect(mocks.releaseClaim).toHaveBeenCalledWith(claim)
    expect(mocks.cleanup).toHaveBeenCalled()
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  test("a rerun that finds the post already made settles with that post", async () => {
    mocks.createInTx.mockResolvedValue({ created: false, id: "post-0" })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.settleRunInTx.mock.calls[0][1].socialPostId).toBe("post-0")
  })

  test("the AI refusing the call writes nothing", async () => {
    mocks.runGuarded.mockRejectedValue(
      new ChatbotXException("no ai", "aiNotConnected", 409),
    )

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).rejects.toMatchObject({ code: "aiNotConnected" })

    expect(mocks.createInTx).not.toHaveBeenCalled()
    expect(mocks.settleRunInTx).not.toHaveBeenCalled()
  })
})

describe("media", () => {
  const product = {
    imageUrl: "https://shop.example/p.jpg",
    linkUrl: null,
    product: { id: "p9" },
  }

  test("a product with a picture attaches the imported file and draws nothing", async () => {
    mocks.runGuarded.mockResolvedValue({ ...draft, productId: "p9" })
    mocks.findStudioProduct.mockResolvedValue(product)
    mocks.resolve.mockResolvedValue([{ mediaLibraryFileId: "file-1" }])

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.resolve).toHaveBeenCalledWith([{ url: product.imageUrl }])
    expect(mocks.createInTx.mock.calls[0][1].media).toEqual([
      { mediaLibraryFileId: "file-1" },
    ])
    expect(mocks.createImageInTx).not.toHaveBeenCalled()
  })

  test("without a product the image job is stored in the same transaction as the post, and queued after it", async () => {
    const order: string[] = []
    mocks.createInTx.mockImplementation(() => {
      order.push("post")
      return Promise.resolve({ created: true, id: "post-1" })
    })
    mocks.createImageInTx.mockImplementation(() => {
      order.push("job")
      return Promise.resolve({ created: true, id: "job-1" })
    })
    mocks.settleRunInTx.mockImplementation(() => {
      order.push("settle")
      return Promise.resolve(true)
    })
    mocks.queueStored.mockImplementation(() => {
      order.push("queued")
      return Promise.resolve()
    })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.createImageInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        attachToSocialPostId: "post-1",
        kind: "image",
        publishDestinationId: "d1",
        workspaceId: "w1",
      }),
    )
    expect(order).toEqual(["post", "job", "settle", "queued"])
    expect(mocks.queueStored).toHaveBeenCalledWith({
      id: "job-1",
      workspaceId: "w1",
    })
  })

  test("the series' language reaches the AI call and travels onto the draft and its image job", async () => {
    mocks.findClaimedRun.mockResolvedValue({
      destinationIds: ["d1"],
      language: "ja",
      memory,
      timezone: "Asia/Ho_Chi_Minh",
      topic: "Coffee",
    })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    const guarded = mocks.runGuarded.mock.calls[0][0]
    expect(guarded.request).toMatchObject({ language: "ja" })
    const writeSeriesRun = vi.fn().mockResolvedValue(draft)
    await guarded.produce({ writeSeriesRun }, new AbortController().signal)
    expect(writeSeriesRun.mock.calls[0][0].language).toEqual({
      code: "ja",
      name: "Japanese",
      source: "post",
    })
    expect(mocks.createInTx.mock.calls[0][1].aiStudio).toEqual({
      language: "ja",
    })
    expect(mocks.createImageInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ language: "ja" }),
    )
  })

  test("claims no data supports stay on the post for the person who approves it", async () => {
    mocks.runGuarded.mockResolvedValueOnce({
      ...draft,
      unsupportedClaims: ["bestSeller"],
    })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.createInTx.mock.calls[0][1].aiStudio).toEqual({
      unsupportedClaims: ["bestSeller"],
    })
  })

  test("a series in the page's language stores no language on its drafts", async () => {
    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.createInTx.mock.calls[0][1].aiStudio).toBeUndefined()
  })

  test("the image limit being reached still stores the post, with no job to queue (the run list shows needsMedia)", async () => {
    mocks.createImageInTx.mockResolvedValue(null)

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(true)

    expect(mocks.settleRunInTx).toHaveBeenCalled()
    expect(mocks.queueStored).not.toHaveBeenCalled()
  })

  test("the image job takes one of the day's AI calls before the transaction and keeps it", async () => {
    mocks.takeSlots.mockImplementation(() => {
      expect(mocks.createInTx).not.toHaveBeenCalled()
    })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.takeSlots).toHaveBeenCalledWith("w1", 1)
    expect(mocks.createImageInTx).toHaveBeenCalled()
    expect(mocks.giveSlotsBack).not.toHaveBeenCalled()
  })

  test("the day's AI calls used up: the post is made without a picture and nothing is given back", async () => {
    mocks.takeSlots.mockRejectedValue(
      new ChatbotXException("limit", "aiDailyLimitReached", 429),
    )

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(true)

    expect(mocks.createInTx).toHaveBeenCalled()
    expect(mocks.createImageInTx).not.toHaveBeenCalled()
    expect(mocks.queueStored).not.toHaveBeenCalled()
    expect(mocks.giveSlotsBack).not.toHaveBeenCalled()
  })

  test.each([
    ["the image limit is reached", null],
    ["the job was made by an earlier run", { created: false, id: "job-0" }],
  ])("the AI call is given back when no new image job is made (%s)", async (_case, outcome) => {
    mocks.createImageInTx.mockResolvedValue(outcome)

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.takeSlots).toHaveBeenCalledWith("w1", 1)
    expect(mocks.giveSlotsBack).toHaveBeenCalledWith("w1", 1)
    expect(mocks.queueStored).not.toHaveBeenCalled()
  })

  test("the AI call is given back when the transaction rolls back", async () => {
    mocks.settleRunInTx.mockResolvedValue(false)

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.createImageInTx).toHaveBeenCalled()
    expect(mocks.giveSlotsBack).toHaveBeenCalledWith("w1", 1)
  })

  test("no image AI: the post is still made and no job is stored", async () => {
    mocks.imageModel.mockResolvedValue(null)

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(true)

    expect(mocks.createImageInTx).not.toHaveBeenCalled()
    expect(mocks.queueStored).not.toHaveBeenCalled()
  })

  test("a product picture that cannot be imported is not replaced by a drawing", async () => {
    mocks.runGuarded.mockResolvedValue({ ...draft, productId: "p9" })
    mocks.findStudioProduct.mockResolvedValue(product)
    mocks.resolve.mockRejectedValue(
      new ChatbotXException("refused", "validation", 422),
    )

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.createImageInTx).not.toHaveBeenCalled()
  })

  test("a replayed job is not queued twice", async () => {
    mocks.createImageInTx.mockResolvedValue({ created: false, id: "job-0" })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.queueStored).not.toHaveBeenCalled()
  })

  test("a failed queueing never undoes the stored post: the row is queued for the media sweeper", async () => {
    mocks.queueStored.mockRejectedValue(new Error("redis down"))

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(true)

    expect(mocks.emit).toHaveBeenCalledOnce()
  })

  test("a prepared post is announced for approval with its slot, after the commit", async () => {
    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith({
      slotAt: claim.slot,
      socialPostId: expect.any(String),
      workspaceId: claim.workspaceId,
    })
  })
})

describe("claim checks", () => {
  test("the lease is not renewed again inside prepare: the claim the handler holds stays the one to release or re-queue", async () => {
    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.renewClaim).not.toHaveBeenCalled()
  })

  test("a run that already has its ledger row is not paid for again: the series only moves on", async () => {
    mocks.findClaimedRun.mockResolvedValue({
      destinationIds: ["d1"],
      memory,
      recorded: true,
      timezone: "UTC",
      topic: "Coffee",
    })

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(false)

    expect(mocks.runGuarded).not.toHaveBeenCalled()
    expect(mocks.createInTx).not.toHaveBeenCalled()
    expect(mocks.settleRunInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ outcome: "prepared", socialPostId: null }),
    )
  })

  test("the claim is checked under the series lock before the post is written; a lost claim writes nothing", async () => {
    mocks.checkClaimInTx.mockResolvedValue("lost")

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(false)

    expect(mocks.checkClaimInTx).toHaveBeenCalledWith(tx, claim)
    expect(mocks.createInTx).not.toHaveBeenCalled()
    expect(mocks.settleRunInTx).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).toHaveBeenCalledWith(claim)
  })

  test("a run already in the ledger only moves the series on: no post, no image, no claim given up", async () => {
    mocks.checkClaimInTx.mockResolvedValue("recorded")

    await expect(
      socialPostAiSeriesRunService.prepare({ claim, run }),
    ).resolves.toBe(false)

    expect(mocks.createInTx).not.toHaveBeenCalled()
    expect(mocks.createImageInTx).not.toHaveBeenCalled()
    expect(mocks.settleRunInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ outcome: "prepared", socialPostId: null }),
    )
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("the product's name and price at writing time are stored with the run", async () => {
    mocks.runGuarded.mockResolvedValue({ ...draft, productId: "p9" })
    mocks.findStudioProduct.mockResolvedValue({
      imageUrl: null,
      linkUrl: null,
      product: { id: "p9", name: "Salted coffee", price: "45000 VND" },
    })

    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.settleRunInTx.mock.calls[0][1].facts).toEqual({
      name: "Salted coffee",
      price: "45000 VND",
      productId: "p9",
    })
  })

  test("a run with no product stores no facts", async () => {
    await socialPostAiSeriesRunService.prepare({ claim, run })

    expect(mocks.settleRunInTx.mock.calls[0][1].facts).toBeNull()
  })
})

describe("fail", () => {
  test("settles the run as prepareFailed with the code and no post", async () => {
    await expect(
      socialPostAiSeriesRunService.fail({ claim, errorCode: "timeout" }),
    ).resolves.toBe(true)

    expect(mocks.settleRunInTx).toHaveBeenCalledWith(tx, {
      errorCode: "timeout",
      fence: 5,
      outcome: "prepareFailed",
      recurrenceId: "s1",
      slot: SLOT,
      socialPostId: null,
      workspaceId: "w1",
    })
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("a stale fence gives the claim up instead", async () => {
    mocks.settleRunInTx.mockResolvedValue(false)

    await expect(
      socialPostAiSeriesRunService.fail({ claim, errorCode: "timeout" }),
    ).resolves.toBe(false)

    expect(mocks.releaseClaim).toHaveBeenCalledWith(claim)
  })
})
