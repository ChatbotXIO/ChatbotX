import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  collectStudioSources: vi.fn(),
  createPlan: vi.fn(),
  enqueue: vi.fn(),
  releaseDrafting: vi.fn(),
  resolveAi: vi.fn(),
  findStalled: vi.fn(),
  freeze: vi.fn(),
  finishStalled: vi.fn(),
  restoreItem: vi.fn(),
  renewLease: vi.fn(),
  emitPlan: vi.fn(),
  findDestinations: vi.fn(),
  findItem: vi.fn(),
  findPlan: vi.fn(),
  getProfile: vi.fn(),
  getSchedule: vi.fn(),
  listItems: vi.fn(),
  listPlans: vi.fn(),
  listOccupiedSlots: vi.fn(),
  listOwnDates: vi.fn(),
  resolveDestinations: vi.fn(),
  replaceItemIdea: vi.fn(),
  skipItem: vi.fn(),
  startDrafting: vi.fn(),
  store: new Map<string, string>(),
}))
vi.mock("../src/social-post-ai/destinations", () => ({
  resolveDestinations: mocks.resolveDestinations,
}))
vi.mock("../src/workspace-occasion/service", () => ({
  workspaceOccasionService: { list: mocks.listOwnDates },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueuePlanDraftsStep: mocks.enqueue,
}))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: mocks.freeze,
}))
vi.mock("../src/social-post-ai/ai-choice.service", () => ({
  resolvePostAiModel: mocks.resolveAi,
}))
vi.mock("../src/social-post-ai/plan-notify", () => ({
  emitSocialPostPlanChanged: mocks.emitPlan,
}))
vi.mock("@chatbotx.io/redis", async () =>
  (await import("./helpers/post-ai-redis")).fakePostAiRedis(mocks.store),
)
vi.mock("@chatbotx.io/database/client", () => ({
  db: {},
  isUniqueViolationError: (error: unknown) =>
    typeof error === "object" && error !== null && "unique" in error,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  publishDestinationStateRepository: {
    findById: async () => ({ name: "Shoe Corner" }),
  },
  socialPostPlanRepository: {
    create: mocks.createPlan,
    findById: mocks.findPlan,
    findItem: mocks.findItem,
    list: mocks.listPlans,
    listItems: mocks.listItems,
    replaceItemIdea: mocks.replaceItemIdea,
    skipItem: mocks.skipItem,
    findStalled: mocks.findStalled,
    finishStalled: mocks.finishStalled,
    releaseDrafting: mocks.releaseDrafting,
    restoreItem: mocks.restoreItem,
    startDrafting: mocks.startDrafting,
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
  postAnalyticsService: { bestTimes: vi.fn() },
}))
vi.mock("../src/social-post/posting-schedule.service", () => ({
  socialPostingScheduleService: { get: mocks.getSchedule },
}))
vi.mock("../src/social-post/service", () => ({
  socialPostService: { preview: vi.fn() },
}))
vi.mock("../src/webshop/service", () => ({
  webshopService: { getProduct: vi.fn() },
}))

const redis = await import("@chatbotx.io/redis")
const { emptyPostingSlots } = await import("@chatbotx.io/utils/posting-slots")
const { ChatbotXException } = await import("../src/errors")
const { socialPostPlanService } = await import(
  "../src/social-post-ai/plan.service"
)

// 2026-12-07 02:00Z is a Monday, 09:00 in Ho Chi Minh City.
const NOW = new Date("2026-12-07T02:00:00Z")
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
const post = (id: string) => ({
  caption: "c",
  id,
  publishedAt: new Date("2026-11-01T00:00:00Z"),
})
const RICH_SOURCES = {
  comments: [],
  products: [],
  recentPosts: [post("1"), post("2"), post("3")],
}
const THIN_SOURCES = { comments: [], products: [], recentPosts: [] }
const idea = (title: string) => ({
  brief: "b",
  channelPostId: null,
  claims: [],
  id: `id-${title}`,
  needsInput: null,
  productId: null,
  source: "pageFit" as const,
  title,
})
const planRow = (extra: Record<string, unknown> = {}) => ({
  createdAt: new Date("2026-12-07T02:00:00Z"),
  days: 7,
  destinationIds: ["dest-1"],
  draftingLeaseExpiresAt: null,
  id: "plan-1",
  stalled: false,
  postsPerWeek: 3,
  status: "ready",
  timezone: "Asia/Ho_Chi_Minh",
  updatedAt: new Date("2026-12-07T02:00:00Z"),
  workspaceId: "ws-1",
  ...extra,
})
const itemRow = (id: string, extra: Record<string, unknown> = {}) => ({
  date: "2026-12-08",
  errorCode: null,
  format: "image",
  id,
  idea: idea(`T-${id}`),
  planId: "plan-1",
  socialPostId: null,
  status: "planned",
  time: "11:00",
  ...extra,
})

const makeOps = () => ({
  suggestPlan: vi.fn(
    async (input: { slots: { date: string; time: string }[] }) =>
      input.slots.map((slot, index) => ({
        ...slot,
        format: "image" as const,
        idea: idea(`New ${index}`),
      })),
  ),
})
type Ops = ReturnType<typeof makeOps>
const runOf = (ops: Ops, key = "key-1") => ({
  actorId: "member-1",
  choice: null,
  idempotencyKey: key,
  prepare: async () => ops,
})
const base = (ops: Ops, extra: Record<string, unknown> = {}) => ({
  country: "VN",
  createdBy: "user-1",
  days: 7 as const,
  destinationIds: ["dest-1"],
  now: NOW,
  postsPerWeek: 3,
  run: runOf(ops),
  workspaceId: "ws-1",
  ...extra,
})

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    return error instanceof ChatbotXException ? error.code : "other"
  }
  return "none"
}

beforeEach(() => {
  mocks.store.clear()
  mocks.resolveAi.mockResolvedValue({})
  mocks.enqueue.mockResolvedValue(undefined)
  mocks.freeze.mockResolvedValue({ freezeReason: null })
  mocks.releaseDrafting.mockResolvedValue(true)
  ;(redis as unknown as { __resetCounters: () => void }).__resetCounters()
  vi.clearAllMocks()
  mocks.getProfile.mockResolvedValue(EMPTY_PROFILE)
  mocks.collectStudioSources.mockResolvedValue(RICH_SOURCES)
  mocks.findDestinations.mockResolvedValue([
    { id: "dest-1", provider: "facebook" },
  ])
  mocks.getSchedule.mockResolvedValue({
    configured: false,
    destinationId: "dest-1",
    slots: emptyPostingSlots(),
    timezone: "Asia/Ho_Chi_Minh",
    updatedAt: null,
  })
  mocks.listOccupiedSlots.mockResolvedValue([])
  mocks.listOwnDates.mockResolvedValue([])
  mocks.resolveDestinations.mockResolvedValue(["dest-1"])
  mocks.createPlan.mockResolvedValue(planRow())
  mocks.findPlan.mockResolvedValue(planRow())
  mocks.listItems.mockResolvedValue([itemRow("i-1"), itemRow("i-2")])
})

describe("create", () => {
  test("a thin profile returns needsBusinessDescription and calls no model", async () => {
    mocks.collectStudioSources.mockResolvedValue(THIN_SOURCES)
    const ops = makeOps()

    const result = await socialPostPlanService.create(base(ops))

    expect(result).toEqual({ needsBusinessDescription: true })
    expect(ops.suggestPlan).not.toHaveBeenCalled()
    expect(mocks.createPlan).not.toHaveBeenCalled()
  })

  test("a shop with only products and no description or posts needs a business description: plans never build on the catalog", async () => {
    mocks.collectStudioSources.mockResolvedValue({
      ...THIN_SOURCES,
      products: [
        {
          description: null,
          id: "p-1",
          name: "Coffee",
          price: null,
          unitsSold: null,
        },
      ],
    })
    const ops = makeOps()

    const result = await socialPostPlanService.create(base(ops))

    expect(result).toEqual({ needsBusinessDescription: true })
    expect(ops.suggestPlan).not.toHaveBeenCalled()
  })

  test("a destination of another workspace is 404 before anything is paid for", async () => {
    mocks.findDestinations.mockResolvedValue([])
    const ops = makeOps()

    await expect(
      socialPostPlanService.create(base(ops, { destinationIds: ["other"] })),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(ops.suggestPlan).not.toHaveBeenCalled()
  })

  test("asks for the slots of the schedule and saves the plan with its zone", async () => {
    const ops = makeOps()

    const result = await socialPostPlanService.create(base(ops))

    expect("plan" in result).toBe(true)
    const [input] = ops.suggestPlan.mock.calls[0]
    // 3 per week over 7 days, 11:00 every day it is not occupied.
    expect(input.slots).toHaveLength(3)
    expect(input.slots.every((slot) => slot.time === "11:00")).toBe(true)
    expect(mocks.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        days: 7,
        destinationIds: ["dest-1"],
        timezone: "Asia/Ho_Chi_Minh",
        workspaceId: "ws-1",
      }),
    )
  })

  test("a start date in a later week skips the days before it", async () => {
    const ops = makeOps()

    await socialPostPlanService.create(
      base(ops, { postsPerWeek: 7, startDate: "2026-12-14" }),
    )

    const dates = ops.suggestPlan.mock.calls[0][0].slots.map((s) => s.date)
    expect(dates[0]).toBe("2026-12-14")
    expect(dates.every((date) => date >= "2026-12-14")).toBe(true)
  })

  test("a start date that is already over is 422 and nothing is paid for", async () => {
    const ops = makeOps()

    await expect(
      codeOf(
        socialPostPlanService.create(base(ops, { startDate: "2020-01-01" })),
      ),
    ).resolves.toBe("planStartInPast")
    expect(ops.suggestPlan).not.toHaveBeenCalled()
  })

  test("the shop's own dates and the plan's zone reach the occasions", async () => {
    const ops = makeOps()
    mocks.listOwnDates.mockResolvedValue([
      {
        day: 9,
        id: "o1",
        month: 12,
        name: "Anniversary",
        repeatsYearly: true,
        year: null,
      },
    ])

    await socialPostPlanService.create(base(ops))

    expect(mocks.listOwnDates).toHaveBeenCalledWith("ws-1")
    expect(ops.suggestPlan.mock.calls[0][0].occasions).toContainEqual(
      expect.objectContaining({ date: "2026-12-09", name: "Anniversary" }),
    )
  })

  test("a plan that starts in January still gets the Tết of February", async () => {
    const ops = makeOps()

    await socialPostPlanService.create(
      base(ops, { days: 30, postsPerWeek: 7, startDate: "2027-01-20" }),
    )

    const input = ops.suggestPlan.mock.calls[0][0]
    expect(input.slots[0].date).toBe("2027-01-20")
    expect(input.slots).toHaveLength(30)
    expect(input.occasions).toContainEqual(
      expect.objectContaining({ date: "2027-02-06", name: "Tết Nguyên đán" }),
    )
    // Nothing before the plan's first day.
    expect(
      input.occasions.every((o: { date: string }) => o.date >= "2027-01-20"),
    ).toBe(true)
  })

  test.each([
    ["2026-02-31", "planStartInvalid"],
    ["2029-01-01", "planStartInvalid"],
  ])("start date %s is 422 %s", async (startDate, code) => {
    const ops = makeOps()

    await expect(
      codeOf(socialPostPlanService.create(base(ops, { startDate }))),
    ).resolves.toBe(code)
    expect(ops.suggestPlan).not.toHaveBeenCalled()
  })

  test("no slot is offered at a time that is already queued", async () => {
    // 11:00 local on the 8th (04:00Z) is taken.
    mocks.listOccupiedSlots.mockResolvedValue([
      new Date("2026-12-08T04:00:00Z"),
    ])
    const ops = makeOps()

    await socialPostPlanService.create(base(ops, { days: 7, postsPerWeek: 7 }))

    const dates = ops.suggestPlan.mock.calls[0][0].slots.map((s) => s.date)
    expect(dates).not.toContain("2026-12-08")
  })

  test("a repeated call returns the first plan and does not ask or save again", async () => {
    const ops = makeOps()

    await socialPostPlanService.create(base(ops))
    await socialPostPlanService.create(base(ops))

    expect(ops.suggestPlan).toHaveBeenCalledTimes(1)
    expect(mocks.createPlan).toHaveBeenCalledTimes(1)
  })

  test("the same key with the destinations in another order is another request: the first one is the primary", async () => {
    const ops = makeOps()
    mocks.findDestinations.mockResolvedValue([
      { id: "dest-1", provider: "facebook" },
      { id: "dest-2", provider: "facebook" },
    ])
    await socialPostPlanService.create(
      base(ops, { destinationIds: ["dest-1", "dest-2"] }),
    )

    expect(
      await codeOf(
        socialPostPlanService.create(
          base(ops, { destinationIds: ["dest-2", "dest-1"] }),
        ),
      ),
    ).toBe("aiKeyReused")
    expect(ops.suggestPlan).toHaveBeenCalledTimes(1)
  })

  test("a replay returns the first plan even when the page has since become thin", async () => {
    const ops = makeOps()
    await socialPostPlanService.create(base(ops))
    mocks.collectStudioSources.mockResolvedValue(THIN_SOURCES)

    const again = await socialPostPlanService.create(base(ops))

    expect("plan" in again).toBe(true)
    expect(ops.suggestPlan).toHaveBeenCalledTimes(1)
  })

  test("a thin page frees the key, so the same call works once the page has content", async () => {
    mocks.collectStudioSources.mockResolvedValueOnce(THIN_SOURCES)
    const ops = makeOps()
    expect(await socialPostPlanService.create(base(ops))).toEqual({
      needsBusinessDescription: true,
    })

    const second = await socialPostPlanService.create(base(ops))

    expect("plan" in second).toBe(true)
    expect(ops.suggestPlan).toHaveBeenCalledTimes(1)
  })

  test("a thin page is told so even when no AI is connected, and a page with content is told to connect one", async () => {
    const noAi = {
      ...runOf(makeOps()),
      prepare: () =>
        Promise.reject(new ChatbotXException("none", "aiNotConnected", 409)),
    }
    mocks.collectStudioSources.mockResolvedValue(THIN_SOURCES)
    expect(
      await socialPostPlanService.create({ ...base(makeOps()), run: noAi }),
    ).toEqual({ needsBusinessDescription: true })

    mocks.collectStudioSources.mockResolvedValue(RICH_SOURCES)
    expect(
      await codeOf(
        socialPostPlanService.create({ ...base(makeOps()), run: noAi }),
      ),
    ).toBe("aiNotConnected")
  })

  test("a failed model call saves nothing", async () => {
    const ops = makeOps()
    ops.suggestPlan.mockRejectedValue(new Error("boom"))

    await expect(socialPostPlanService.create(base(ops))).rejects.toThrow(
      "boom",
    )
    expect(mocks.createPlan).not.toHaveBeenCalled()
  })
})

describe("startTimezone", () => {
  test("is the posting-schedule zone of the first destination create would use", async () => {
    mocks.getSchedule.mockResolvedValue({
      configured: true,
      destinationId: "dest-1",
      slots: emptyPostingSlots(),
      timezone: "America/New_York",
      updatedAt: null,
    })

    await expect(
      socialPostPlanService.startTimezone({
        fallback: "Asia/Ho_Chi_Minh",
        workspaceId: "ws-1",
      }),
    ).resolves.toBe("America/New_York")
    expect(mocks.getSchedule).toHaveBeenCalledWith({
      destinationId: "dest-1",
      workspaceId: "ws-1",
    })
  })

  test("is the fallback when no destination can be used yet", async () => {
    mocks.resolveDestinations.mockRejectedValue(new Error("none ready"))

    await expect(
      socialPostPlanService.startTimezone({
        fallback: "Asia/Ho_Chi_Minh",
        workspaceId: "ws-1",
      }),
    ).resolves.toBe("Asia/Ho_Chi_Minh")
  })
})

describe("get", () => {
  test("loads the plan and all its lines in two queries", async () => {
    mocks.listItems.mockResolvedValue(
      Array.from({ length: 30 }, (_, i) => itemRow(`i-${i}`)),
    )

    const plan = await socialPostPlanService.get({
      planId: "plan-1",
      workspaceId: "ws-1",
    })

    expect(plan.items).toHaveLength(30)
    expect(mocks.findPlan).toHaveBeenCalledTimes(1)
    expect(mocks.listItems).toHaveBeenCalledTimes(1)
    expect(mocks.findItem).not.toHaveBeenCalled()
  })

  test("fewer lines than asked for show the shortfall and the count", async () => {
    // 3 a week for 7 days asks for 3; the plan holds 2.
    const plan = await socialPostPlanService.get({
      planId: "plan-1",
      workspaceId: "ws-1",
    })

    expect(plan).toMatchObject({
      plannedCount: 2,
      requestedCount: 3,
      shortfallReason: "fewFreeDays",
    })
  })

  test("a plan that holds every post asked for has no shortfall", async () => {
    mocks.listItems.mockResolvedValue([
      itemRow("i-1"),
      itemRow("i-2"),
      itemRow("i-3"),
    ])

    const plan = await socialPostPlanService.get({
      planId: "plan-1",
      workspaceId: "ws-1",
    })

    expect(plan.shortfallReason).toBeNull()
  })

  test.each([
    ["the database says the lease ran out", true],
    ["the lease is live", false],
  ] as const)("stalled follows the database's answer: %s", async (_label, stalled) => {
    mocks.findPlan.mockResolvedValue(planRow({ status: "drafting", stalled }))

    const plan = await socialPostPlanService.get({
      planId: "plan-1",
      workspaceId: "ws-1",
    })

    expect(plan.stalled).toBe(stalled)
  })

  test("a plan of another workspace is 404", async () => {
    mocks.findPlan.mockResolvedValue(null)

    await expect(
      socialPostPlanService.get({ planId: "plan-1", workspaceId: "ws-2" }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })
})

describe("skipItem and replaceItem", () => {
  const ids = { itemId: "i-1", planId: "plan-1", workspaceId: "ws-1" }

  test("skip writes the one line", async () => {
    mocks.skipItem.mockResolvedValue(itemRow("i-1", { status: "skipped" }))

    const item = await socialPostPlanService.skipItem(ids)

    expect(item.status).toBe("skipped")
    expect(mocks.skipItem).toHaveBeenCalledWith({
      id: "i-1",
      planId: "plan-1",
      workspaceId: "ws-1",
    })
  })

  test("skip of a line a worker holds is 409 and of a missing line is 404", async () => {
    mocks.skipItem.mockResolvedValue(null)
    mocks.findItem.mockResolvedValueOnce(itemRow("i-1", { status: "drafting" }))
    expect(await codeOf(socialPostPlanService.skipItem(ids))).toBe(
      "planItemNotEditable",
    )

    mocks.findItem.mockResolvedValueOnce(null)
    await expect(socialPostPlanService.skipItem(ids)).rejects.toMatchObject({
      httpStatusCode: 404,
    })
  })

  test("restore takes a skipped line back, and refuses any other line with 409", async () => {
    mocks.restoreItem.mockResolvedValueOnce(
      itemRow("i-1", { status: "planned" }),
    )
    expect((await socialPostPlanService.restoreItem(ids)).status).toBe(
      "planned",
    )

    mocks.restoreItem.mockResolvedValueOnce(null)
    mocks.findItem.mockResolvedValueOnce(itemRow("i-1", { status: "drafted" }))
    expect(await codeOf(socialPostPlanService.restoreItem(ids))).toBe(
      "planItemNotEditable",
    )
    mocks.restoreItem.mockResolvedValueOnce(null)
    mocks.findItem.mockResolvedValueOnce(null)
    await expect(socialPostPlanService.restoreItem(ids)).rejects.toMatchObject({
      httpStatusCode: 404,
    })
  })

  test("replace asks for one idea for the same date, time and format and writes only the idea", async () => {
    const ops = makeOps()
    mocks.replaceItemIdea.mockImplementation(async (input) =>
      itemRow("i-1", { idea: input.idea }),
    )

    const item = await socialPostPlanService.replaceItem({
      ...ids,
      country: "VN",
      run: runOf(ops),
    })

    const [input] = ops.suggestPlan.mock.calls[0]
    expect(input.slots).toEqual([{ date: "2026-12-08", time: "11:00" }])
    expect(input.formats).toEqual(["image"])
    expect(input.excludeTitles).toEqual(["T-i-1", "T-i-2"])
    expect(item.idea.title).toBe("New 0")
    expect(item.date).toBe("2026-12-08")
    expect(item.time).toBe("11:00")
    expect(Object.keys(mocks.replaceItemIdea.mock.calls[0][0]).sort()).toEqual([
      "baseIdeaId",
      "id",
      "idea",
      "planId",
      "workspaceId",
    ])
  })

  test("replace finds the occasion of the line's own day, whenever the plan started", async () => {
    const ops = makeOps()
    mocks.listItems.mockResolvedValue([itemRow("i-1", { date: "2027-02-06" })])
    mocks.findItem.mockResolvedValue({
      ...itemRow("i-1", { date: "2027-02-06" }),
    })
    mocks.replaceItemIdea.mockImplementation(async (input) =>
      itemRow("i-1", { date: "2027-02-06", idea: input.idea }),
    )

    await socialPostPlanService.replaceItem({
      ...ids,
      country: "VN",
      run: runOf(ops),
    })

    expect(ops.suggestPlan.mock.calls[0][0].occasions).toEqual([
      expect.objectContaining({ date: "2027-02-06", name: "Tết Nguyên đán" }),
    ])
  })

  test("replace of a line a worker already holds is 409 and asks no model", async () => {
    const ops = makeOps()
    mocks.listItems.mockResolvedValue([itemRow("i-1", { status: "drafting" })])

    expect(
      await codeOf(
        socialPostPlanService.replaceItem({
          ...ids,
          country: "VN",
          run: runOf(ops),
        }),
      ),
    ).toBe("planItemNotEditable")
    expect(ops.suggestPlan).not.toHaveBeenCalled()
  })

  test("replace that loses the race to a worker's claim is 409", async () => {
    const ops = makeOps()
    mocks.replaceItemIdea.mockResolvedValue(null)
    mocks.findItem.mockResolvedValue(itemRow("i-1", { status: "drafting" }))

    expect(
      await codeOf(
        socialPostPlanService.replaceItem({
          ...ids,
          country: "VN",
          run: runOf(ops),
        }),
      ),
    ).toBe("planItemNotEditable")
  })
})

describe("startDrafts", () => {
  const ids = {
    createdVia: "ui" as const,
    planId: "plan-1",
    workspaceId: "ws-1",
  }

  test("moves a ready plan to drafting and returns it", async () => {
    mocks.startDrafting.mockResolvedValue(planRow({ status: "drafting" }))
    mocks.findPlan.mockResolvedValue(planRow({ status: "drafting" }))

    const plan = await socialPostPlanService.startDrafts(ids)

    expect(plan.status).toBe("drafting")
  })

  test("queues the drafting job after the plan flipped, once, with the start's own id", async () => {
    mocks.startDrafting.mockResolvedValue(planRow({ status: "drafting" }))
    mocks.findPlan.mockResolvedValue(planRow({ status: "drafting" }))

    await socialPostPlanService.startDrafts(ids)

    expect(mocks.enqueue).toHaveBeenCalledOnce()
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        // Where the call came from travels with the job, for the drafts.
        createdVia: "ui",
        planId: "plan-1",
        workspaceId: "ws-1",
      }),
    )
    expect(mocks.enqueue.mock.calls[0][0].after.kind).toBe("start")
    expect(mocks.startDrafting.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enqueue.mock.invocationCallOrder[0],
    )
    expect(mocks.emitPlan).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "plan-1", status: "drafting" }),
    )
  })

  test("with no AI connected it answers aiNotConnected before the plan flips", async () => {
    mocks.resolveAi.mockRejectedValue(
      new ChatbotXException("none", "aiNotConnected", 409),
    )

    expect(await codeOf(socialPostPlanService.startDrafts(ids))).toBe(
      "aiNotConnected",
    )
    expect(mocks.startDrafting).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a job that cannot be queued puts the plan back to ready and the error reaches the caller", async () => {
    mocks.startDrafting.mockResolvedValue(planRow({ status: "drafting" }))
    mocks.enqueue.mockRejectedValue(new Error("redis down"))

    await expect(socialPostPlanService.startDrafts(ids)).rejects.toThrow(
      "redis down",
    )
    expect(mocks.releaseDrafting).toHaveBeenCalledWith({
      id: "plan-1",
      workspaceId: "ws-1",
    })
  })

  test("a plan that cannot start queues nothing", async () => {
    mocks.startDrafting.mockResolvedValue(null)
    mocks.findPlan.mockResolvedValue(planRow({ status: "drafting" }))

    await expect(socialPostPlanService.startDrafts(ids)).rejects.toMatchObject({
      code: "planDraftsInProgress",
    })
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a unique violation (another plan is drafting) is 409 planDraftsInProgress", async () => {
    mocks.startDrafting.mockRejectedValue({ unique: true })

    expect(await codeOf(socialPostPlanService.startDrafts(ids))).toBe(
      "planDraftsInProgress",
    )
  })

  test("an unrelated database error is not turned into a conflict", async () => {
    mocks.startDrafting.mockRejectedValue(new Error("connection lost"))

    await expect(socialPostPlanService.startDrafts(ids)).rejects.toThrow(
      "connection lost",
    )
  })

  test("a plan that is already drafting is 409, a done or ready plan with nothing planned is 422", async () => {
    mocks.startDrafting.mockResolvedValue(null)
    mocks.findPlan.mockResolvedValueOnce(planRow({ status: "drafting" }))
    expect(await codeOf(socialPostPlanService.startDrafts(ids))).toBe(
      "planDraftsInProgress",
    )
    mocks.findPlan.mockResolvedValueOnce(planRow({ status: "done" }))
    expect(await codeOf(socialPostPlanService.startDrafts(ids))).toBe(
      "planNothingToDraft",
    )
    mocks.findPlan.mockResolvedValueOnce(planRow({ status: "ready" }))
    expect(await codeOf(socialPostPlanService.startDrafts(ids))).toBe(
      "planNothingToDraft",
    )
    mocks.findPlan.mockResolvedValueOnce(null)
    await expect(socialPostPlanService.startDrafts(ids)).rejects.toMatchObject({
      httpStatusCode: 404,
    })
  })
})

describe("list", () => {
  const row = (id: string) => ({
    ...planRow({ id }),
    cursorAt: "2026-12-07 02:00:00.12345+00",
  })

  test("returns a page and a cursor only when another page exists", async () => {
    mocks.listPlans.mockResolvedValue([row("3"), row("2"), row("1")])

    const page = await socialPostPlanService.list({
      limit: 2,
      workspaceId: "ws-1",
    })

    expect(page.plans.map((plan) => plan.id)).toEqual(["3", "2"])
    expect(page.nextCursor).not.toBeNull()
    mocks.listPlans.mockResolvedValue([row("1")])
    mocks.listPlans.mockClear()
    const next = await socialPostPlanService.list({
      cursor: page.nextCursor ?? "",
      limit: 2,
      workspaceId: "ws-1",
    })
    expect(next.nextCursor).toBeNull()
    expect(mocks.listPlans).toHaveBeenCalledWith({
      after: { createdAt: "2026-12-07 02:00:00.12345+00", id: "2" },
      limit: 2,
      workspaceId: "ws-1",
    })
  })

  const cursorOf = (createdAt: string, id: string) =>
    btoa(`${createdAt}|${id}`)
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "")

  test.each([
    ["not base64", "not-a-cursor"],
    ["a time that is not a time", cursorOf("yesterday", "5")],
    ["a month that does not exist", cursorOf("2026-13-45 02:00:00+00", "5")],
    [
      "a day that overflows (31 February)",
      cursorOf("2026-02-31 00:00:00+00", "5"),
    ],
    [
      "a clock that overflows (25:99:99)",
      cursorOf("2026-12-07 25:99:99+00", "5"),
    ],
    ["an id with letters", cursorOf("2026-12-07 02:00:00+00", "5; drop")],
    [
      "an id past 19 digits",
      cursorOf("2026-12-07 02:00:00+00", "1".repeat(20)),
    ],
    [
      "an id past a bigint",
      cursorOf("2026-12-07 02:00:00+00", "9999999999999999999"),
    ],
  ])("a cursor that is not ours (%s) is 422 and reaches no query", async (_label, cursor) => {
    await expect(
      socialPostPlanService.list({ cursor, limit: 2, workspaceId: "ws-1" }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    expect(mocks.listPlans).not.toHaveBeenCalled()
  })

  test("a cursor of ours with a whole-hour offset or with minutes is accepted", async () => {
    mocks.listPlans.mockResolvedValue([])

    await socialPostPlanService.list({
      cursor: cursorOf("2026-12-07 02:00:00.123456+07:00", "5"),
      limit: 2,
      workspaceId: "ws-1",
    })

    expect(mocks.listPlans).toHaveBeenCalledOnce()
  })
})

describe("replaceItem twice", () => {
  const ids = { itemId: "i-1", planId: "plan-1", workspaceId: "ws-1" }
  const replace = (ops: Ops, key: string) =>
    socialPostPlanService.replaceItem({
      ...ids,
      country: "VN",
      run: runOf(ops, key),
    })

  beforeEach(() => {
    mocks.replaceItemIdea.mockImplementation(async (input) =>
      itemRow("i-1", { idea: input.idea }),
    )
  })

  test("two replaces in a row both run, whatever the key the caller made", async () => {
    const ops = makeOps()

    await replace(ops, "first")
    // The line now holds another idea: the builder derives another key.
    await replace(ops, "second")

    expect(ops.suggestPlan).toHaveBeenCalledTimes(2)
  })

  test("the same key after the line changed replays the first answer and does not pay again", async () => {
    const ops = makeOps()

    const first = await replace(ops, "same")
    const second = await replace(ops, "same")

    expect(ops.suggestPlan).toHaveBeenCalledTimes(1)
    expect(second.idea).toEqual(first.idea)
  })
})

describe("a replayed replace never overwrites a newer idea", () => {
  const ids = { itemId: "i-1", planId: "plan-1", workspaceId: "ws-1" }
  let line = itemRow("i-1")

  beforeEach(() => {
    line = itemRow("i-1", { idea: idea("A") })
    mocks.listItems.mockImplementation(() => Promise.resolve([line]))
    mocks.findItem.mockImplementation(() => Promise.resolve(line))
    mocks.replaceItemIdea.mockImplementation((input) => {
      if (line.idea.id !== input.baseIdeaId) {
        return Promise.resolve(null)
      }
      line = { ...line, idea: input.idea }
      return Promise.resolve(line)
    })
  })

  const opsFor = (title: string) => {
    const ops = makeOps()
    ops.suggestPlan.mockImplementation(async (input) =>
      input.slots.map((slot) => ({
        ...slot,
        format: "image" as const,
        idea: idea(title),
      })),
    )
    return ops
  }
  const replace = (title: string, key: string) =>
    socialPostPlanService.replaceItem({
      ...ids,
      country: "VN",
      run: runOf(opsFor(title), key),
    })

  test("k1 gives X, k2 gives Z, a retry of k1 returns Z and writes nothing", async () => {
    await replace("X", "k1")
    await replace("Z", "k2")
    expect(line.idea.title).toBe("Z")
    mocks.replaceItemIdea.mockClear()

    const retried = await replace("never asked", "k1")

    expect(retried.idea.title).toBe("Z")
    expect(line.idea.title).toBe("Z")
    // The replay tried to write X over Z: the conditional UPDATE refused it.
    expect(mocks.replaceItemIdea).toHaveBeenCalledOnce()
    expect(mocks.replaceItemIdea.mock.calls[0][0].idea.title).toBe("X")
  })

  test("an immediate retry of k1 returns the line that already holds X", async () => {
    await replace("X", "k1")

    const retried = await replace("never asked", "k1")

    expect(retried.idea.title).toBe("X")
  })

  test("a line a worker took in the meantime is still refused with 409", async () => {
    await replace("X", "k1")
    line = { ...line, status: "drafting" }

    expect(await codeOf(replace("never asked", "k1"))).toBe(
      "planItemNotEditable",
    )
  })
})

describe("reconcileStalled", () => {
  const stalled = (id: string, createdBy: string | null = "u1") => ({
    createdBy,
    id,
    workspaceId: "ws-1",
  })

  test("a stalled plan with nothing left to write ends; the others start again with a new job", async () => {
    mocks.findStalled.mockResolvedValue([
      stalled("done-plan"),
      stalled("busy-plan"),
      stalled("api-plan", null),
    ])
    mocks.finishStalled.mockImplementation(({ id }) =>
      Promise.resolve(id === "done-plan"),
    )
    mocks.startDrafting.mockResolvedValue(planRow({ status: "drafting" }))
    mocks.findPlan.mockResolvedValue(planRow({ status: "drafting" }))

    const restarted = await socialPostPlanService.reconcileStalled({ limit: 5 })

    expect(restarted).toBe(2)
    expect(mocks.findStalled).toHaveBeenCalledWith({ limit: 5 })
    expect(mocks.startDrafting.mock.calls.map((c) => c[0].id)).toEqual([
      "busy-plan",
      "api-plan",
    ])
    expect(mocks.enqueue.mock.calls.map((c) => c[0].createdVia)).toEqual([
      "ui",
      "api",
    ])
    expect(mocks.emitPlan).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "done-plan", status: "done" }),
    )
  })

  test("a plan that cannot be started (no AI) is released to ready, and the others still start", async () => {
    mocks.findStalled.mockResolvedValue([stalled("a"), stalled("b")])
    mocks.finishStalled.mockResolvedValue(false)
    mocks.resolveAi
      .mockRejectedValueOnce(
        new ChatbotXException("none", "aiNotConnected", 409),
      )
      .mockResolvedValue({})
    mocks.startDrafting.mockResolvedValue(planRow({ status: "drafting" }))
    mocks.findPlan.mockResolvedValue(planRow({ status: "drafting" }))

    expect(await socialPostPlanService.reconcileStalled({ limit: 5 })).toBe(1)
    // The one that failed leaves the stalled set and the screens are told.
    expect(mocks.releaseDrafting).toHaveBeenCalledOnce()
    // Only while it is still stalled: a chain that came back is left alone.
    expect(mocks.releaseDrafting).toHaveBeenCalledWith({
      id: "a",
      onlyIfStalled: true,
      workspaceId: "ws-1",
    })
    expect(mocks.emitPlan).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "a", status: "ready" }),
    )
  })

  test("a frozen workspace's plan is released and never started", async () => {
    mocks.findStalled.mockResolvedValue([stalled("frozen")])
    mocks.finishStalled.mockResolvedValue(false)
    mocks.freeze.mockResolvedValue({ freezeReason: "ownerBlocked" })

    expect(await socialPostPlanService.reconcileStalled({ limit: 5 })).toBe(0)

    expect(mocks.resolveAi).not.toHaveBeenCalled()
    expect(mocks.startDrafting).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.releaseDrafting).toHaveBeenCalledWith({
      id: "frozen",
      onlyIfStalled: true,
      workspaceId: "ws-1",
    })
  })

  test("a failure of the release itself does not stop the others", async () => {
    mocks.findStalled.mockResolvedValue([stalled("a"), stalled("b")])
    mocks.finishStalled.mockResolvedValue(false)
    mocks.resolveAi
      .mockRejectedValueOnce(
        new ChatbotXException("none", "aiNotConnected", 409),
      )
      .mockResolvedValue({})
    mocks.releaseDrafting.mockRejectedValueOnce(new Error("db down"))
    mocks.startDrafting.mockResolvedValue(planRow({ status: "drafting" }))
    mocks.findPlan.mockResolvedValue(planRow({ status: "drafting" }))

    expect(await socialPostPlanService.reconcileStalled({ limit: 5 })).toBe(1)
  })
})

describe("releaseDrafting: the sweeper's release that did not happen", () => {
  test("tells nobody when the plan was no longer stalled and so was left alone", async () => {
    mocks.releaseDrafting.mockResolvedValue(false)

    await socialPostPlanService.releaseDrafting({
      onlyIfStalled: true,
      planId: "plan-1",
      workspaceId: "ws-1",
    })

    expect(mocks.emitPlan).not.toHaveBeenCalled()
  })
})

describe("releaseDrafting", () => {
  test("puts the plan back to ready and tells the open screens", async () => {
    await socialPostPlanService.releaseDrafting({
      planId: "plan-1",
      workspaceId: "ws-1",
    })

    expect(mocks.releaseDrafting).toHaveBeenCalledWith({
      id: "plan-1",
      workspaceId: "ws-1",
    })
    expect(mocks.emitPlan).toHaveBeenCalledWith({
      planId: "plan-1",
      status: "ready",
      workspaceId: "ws-1",
    })
  })
})
