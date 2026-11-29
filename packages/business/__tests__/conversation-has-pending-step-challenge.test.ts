import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  withCache: vi.fn((_key: string, fn: () => unknown) => fn()),
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))
vi.mock("@chatbotx.io/analytics", () => ({ macAnalyticsService: {} }))

const { conversationService } = await import("../src/conversation/service")

const props = { conversationId: "conv-1", workspaceId: "ws-1" }

describe("conversationService.hasPendingStepChallenge", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  test("true only for a pending Get User Data (step) challenge in the workspace", async () => {
    const find = vi
      .spyOn(conversationService, "findByUncached")
      .mockResolvedValue({
        id: "conv-1",
        additionalAttributes: { challenge: { type: "step", data: {} } },
      } as never)

    expect(await conversationService.hasPendingStepChallenge(props)).toBe(true)
    expect(find).toHaveBeenCalledWith({
      where: { id: "conv-1", workspaceId: "ws-1" },
    })
  })

  test("false for a quick-reply challenge, no challenge, or no conversation", async () => {
    const find = vi.spyOn(conversationService, "findByUncached")

    find.mockResolvedValueOnce({
      additionalAttributes: { challenge: { type: "quickReply", data: {} } },
    } as never)
    expect(await conversationService.hasPendingStepChallenge(props)).toBe(false)

    find.mockResolvedValueOnce({ additionalAttributes: null } as never)
    expect(await conversationService.hasPendingStepChallenge(props)).toBe(false)

    find.mockResolvedValueOnce(undefined)
    expect(await conversationService.hasPendingStepChallenge(props)).toBe(false)
  })
})
