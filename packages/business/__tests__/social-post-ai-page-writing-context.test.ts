import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ findById: vi.fn(), getForAiAction: vi.fn() }))

vi.mock("../src/social-post-ai/page-profile.service", () => ({
  publishDestinationProfileService: { getForAiAction: mocks.getForAiAction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  publishDestinationStateRepository: { findById: mocks.findById },
}))

const { pageWritingContextOf } = await import(
  "../src/social-post-ai/studio-shared"
)

const field = (value: string) => ({ sources: [], value })
const empty = {
  commonQuestions: { sources: [], value: [] },
  contact: field(""),
  language: null,
  languages: [],
  sells: field(""),
  voice: field(""),
}
const scope = { publishDestinationId: "page-1", workspaceId: "ws-1" }

describe("pageWritingContextOf", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findById.mockResolvedValue({ name: "Mug House" })
  })

  test("keeps what the page is about, its voice and the owner's instructions", async () => {
    mocks.getForAiAction.mockResolvedValue({
      data: {
        ...empty,
        contact: field("0900"),
        sells: field("Handmade mugs"),
        voice: field("Warm"),
      },
      instructions: ["Call customers friends", "No discounts"],
    })

    await expect(pageWritingContextOf(scope)).resolves.toEqual({
      ownerInstructions: "- Call customers friends\n- No discounts",
      page: { about: "Handmade mugs", voice: "Warm" },
    })
  })

  test("an empty profile gives nothing to the writer", async () => {
    mocks.getForAiAction.mockResolvedValue(null)

    await expect(pageWritingContextOf(scope)).resolves.toEqual({
      ownerInstructions: null,
      page: null,
    })
  })
})
