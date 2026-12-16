import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  createInTx: vi.fn(),
  draftFromIdea: vi.fn(),
  findById: vi.fn(),
  findDefault: vi.fn(),
  findDestinations: vi.fn(),
  findItem: vi.fn(),
  lockClaim: vi.fn(),
  markDrafted: vi.fn(),
}))

const tx = { tx: true }

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (run: (inner: unknown) => unknown) => run(tx) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostPlanRepository: {
    findById: mocks.findById,
    findItem: mocks.findItem,
    lockClaim: mocks.lockClaim,
    markDrafted: mocks.markDrafted,
  },
  socialPostRepository: { findDestinations: mocks.findDestinations },
  socialPostSnippetRepository: { findDefault: mocks.findDefault },
}))
vi.mock("../src/social-post/notify", () => ({
  emitSocialPostChanged: vi.fn(),
}))
vi.mock("../src/social-post-ai/plan-notify", () => ({
  emitSocialPostPlanChanged: vi.fn(),
}))
vi.mock("../src/social-post/schedule.service", () => ({
  socialPostScheduleService: { prepareDraftTime: vi.fn(async () => vi.fn()) },
}))
vi.mock("../src/social-post/service", () => ({
  socialPostService: { createInTx: mocks.createInTx },
}))
vi.mock("../src/social-post-ai/studio.service", () => ({
  socialPostStudioService: { draftFromIdea: mocks.draftFromIdea },
}))

const { socialPostPlanDraftService } = await import(
  "../src/social-post-ai/plan-drafts.service"
)

const claim = {
  attempt: 1,
  id: "i1",
  ideaId: "idea-1",
  planId: "p1",
  workspaceId: "w1",
}
const plan = (language: string | null) => ({
  createdBy: "u1",
  destinationIds: ["d1"],
  id: "p1",
  language,
  timezone: "Asia/Ho_Chi_Minh",
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findItem.mockResolvedValue({
    attempt: 1,
    date: "2026-12-10",
    idea: { id: "idea-1", title: "Coffee" },
    status: "drafting",
    time: "09:00",
  })
  mocks.findDestinations.mockResolvedValue([{ id: "d1", provider: "facebook" }])
  mocks.draftFromIdea.mockResolvedValue({
    missingFacts: [],
    variants: [{ provider: "facebook", text: "Hello" }],
  })
  mocks.lockClaim.mockResolvedValue(true)
  mocks.createInTx.mockResolvedValue({ created: true, id: "post-1" })
  mocks.markDrafted.mockResolvedValue(true)
  mocks.findDefault.mockResolvedValue(null)
})

describe("a plan line's draft", () => {
  test("is written in the plan's language and keeps it as the draft's language", async () => {
    mocks.findById.mockResolvedValue(plan("ja"))

    await socialPostPlanDraftService.writeItemDraft({
      claim,
      createdVia: "ui",
      run: {} as never,
    })

    expect(mocks.draftFromIdea.mock.calls[0][0].language).toBe("ja")
    expect(mocks.createInTx.mock.calls[0][1].aiStudio).toEqual({
      language: "ja",
    })
  })

  test("a plan in the page's language sends no language and stores none", async () => {
    mocks.findById.mockResolvedValue(plan(null))

    await socialPostPlanDraftService.writeItemDraft({
      claim,
      createdVia: "ui",
      run: {} as never,
    })

    expect(mocks.draftFromIdea.mock.calls[0][0].language).toBeUndefined()
    expect(mocks.createInTx.mock.calls[0][1].aiStudio).toBeUndefined()
  })

  test("starts with the workspace's default signature, like any new post", async () => {
    mocks.findById.mockResolvedValue(plan(null))
    mocks.findDefault.mockResolvedValue({ content: "— Shop A" })

    await socialPostPlanDraftService.writeItemDraft({
      claim,
      createdVia: "ui",
      run: {} as never,
    })

    expect(mocks.createInTx.mock.calls[0][1].text).toBe("Hello\n\n— Shop A")
  })
})
