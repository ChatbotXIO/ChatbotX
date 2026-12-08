import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ clearWatchOnReply: vi.fn() }))

vi.mock("@chatbotx.io/business", () => ({
  clearWatchOnReply: mocks.clearWatchOnReply,
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: vi.fn() } }))

const { clearReplyWatchAfterServiceSend } = await import(
  "../src/chat/handlers/reply-watch-service-send"
)

const send = (
  aiReplyWatchOutcome: "pending" | "flagged" | "autoTaken" | null,
) =>
  clearReplyWatchAfterServiceSend({
    workspaceId: "ws-1",
    contactInbox: { id: "ci-1", aiReplyWatchOutcome },
    isTemplateMessage: false,
    dispatchedAt: new Date("2026-12-01T12:00:00.000Z"),
  })

describe("clearReplyWatchAfterServiceSend", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.clearWatchOnReply.mockResolvedValue(true)
  })

  test.each([
    "pending",
    "flagged",
  ] as const)("a %s watch is cleared once", async (outcome) => {
    await send(outcome)
    expect(mocks.clearWatchOnReply).toHaveBeenCalledTimes(1)
  })

  test.each([
    null,
    "autoTaken",
  ] as const)("a thread whose watch is %s costs no write", async (outcome) => {
    await send(outcome)
    expect(mocks.clearWatchOnReply).not.toHaveBeenCalled()
  })
})
