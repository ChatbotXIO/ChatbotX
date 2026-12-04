import {
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  withCache: vi.fn((_key: string, fn: () => unknown) => fn()),
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))
vi.mock("@chatbotx.io/analytics", () => ({ macAnalyticsService: {} }))

const { db } = await import("@chatbotx.io/database/client")
const { conversationService } = await import("../src/conversation/service")

const spyFindFirst = () =>
  vi.spyOn(
    db.query.conversationModel,
    "findFirst" as never,
  ) as unknown as MockInstance<() => Promise<unknown>>

const props = { conversationId: "conv-1", workspaceId: "ws-1" }

describe("conversationService.hasPendingStepChallenge", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  test("true only for a pending Get User Data (step) challenge in the workspace", async () => {
    const find = spyFindFirst()
    find.mockResolvedValue({
      additionalAttributes: { challenge: { type: "step", data: {} } },
    })

    expect(await conversationService.hasPendingStepChallenge(props)).toBe(true)
    expect(find).toHaveBeenCalledWith({
      where: { id: "conv-1", workspaceId: "ws-1" },
      columns: { additionalAttributes: true },
    })
  })

  test("false for a quick-reply challenge, no challenge, or no conversation", async () => {
    const find = spyFindFirst()

    find.mockResolvedValueOnce({
      additionalAttributes: { challenge: { type: "quickReply", data: {} } },
    })
    expect(await conversationService.hasPendingStepChallenge(props)).toBe(false)

    find.mockResolvedValueOnce({ additionalAttributes: null })
    expect(await conversationService.hasPendingStepChallenge(props)).toBe(false)

    find.mockResolvedValueOnce(undefined)
    expect(await conversationService.hasPendingStepChallenge(props)).toBe(false)
  })
})
