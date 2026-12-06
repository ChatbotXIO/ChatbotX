import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  withCache: vi.fn((_key: string, fn: () => unknown) => fn()),
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))
vi.mock("@chatbotx.io/analytics", () => ({ macAnalyticsService: {} }))

const { conversationService } = await import("../src/conversation/service")

const props = {
  conversationId: "conv-1",
  workspaceId: "ws-1",
  before: new Date("2026-11-29T03:19:05.000Z"),
}

const withChallenge = (challenge: unknown) =>
  ({ id: "conv-1", additionalAttributes: { challenge } }) as never

describe("conversationService.settleStepChallengeStartedBefore", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  test("clears a question asked before the call ended, matched on its ids", async () => {
    vi.spyOn(conversationService, "findByUncached").mockResolvedValue(
      withChallenge({
        type: "step",
        data: {
          stepId: "step-1",
          challengeId: "ch-1",
          startedAt: "2026-11-29T03:18:00.000Z",
          lastAttemptAt: "2026-11-29T03:18:00.000Z",
        },
      }),
    )
    const consume = vi
      .spyOn(conversationService, "consumeChallenge")
      .mockResolvedValue(true)

    expect(
      await conversationService.settleStepChallengeStartedBefore(props),
    ).toBe(true)
    expect(consume).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      stepId: "step-1",
      challengeId: "ch-1",
    })
  })

  test("leaves a newer question, a quick-reply challenge, a challenge without id, or none", async () => {
    const find = vi.spyOn(conversationService, "findByUncached")
    const consume = vi
      .spyOn(conversationService, "consumeChallenge")
      .mockResolvedValue(true)

    find.mockResolvedValueOnce(
      withChallenge({
        type: "step",
        data: {
          stepId: "s",
          challengeId: "newer",
          lastAttemptAt: "2026-11-29T03:20:00.000Z",
        },
      }),
    )
    find.mockResolvedValueOnce(
      withChallenge({ type: "quickReply", data: { flowId: "f" } }),
    )
    find.mockResolvedValueOnce(
      withChallenge({
        type: "step",
        data: { stepId: "s", lastAttemptAt: "2026-11-29T03:00:00.000Z" },
      }),
    )
    find.mockResolvedValueOnce(undefined)

    for (let i = 0; i < 4; i += 1) {
      expect(
        await conversationService.settleStepChallengeStartedBefore(props),
      ).toBe(false)
    }
    expect(consume).not.toHaveBeenCalled()
  })
})
