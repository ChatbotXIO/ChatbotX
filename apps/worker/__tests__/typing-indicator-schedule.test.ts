import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  chatQueueAdd: vi.fn(async () => undefined),
  sendTypingToChannel: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return { ...actual, chatQueue: { add: mocks.chatQueueAdd } }
})
vi.mock("../src/chat/handlers/send-message", () => ({
  sendTypingToChannel: mocks.sendTypingToChannel,
}))

const { ChatJobAction } = await import("@chatbotx.io/worker-config")
const { showTyping } = await import("../src/chat/typing-indicator-schedule")

const NOW = new Date("2026-01-01T00:00:00.000Z")
const data = {
  conversation: { id: "conv-1" },
  contactInbox: { id: "ci-1" },
  typing: false,
  seconds: 47,
  expiresAt: NOW.getTime() + 47_000,
} as unknown as Parameters<typeof showTyping>[0]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.clearAllMocks()
})

afterEach(() => vi.useRealTimers())

describe("showTyping", () => {
  test.each([
    [25_000, 20_000],
    [20_000, 16_000],
    [5000, 4000],
  ])("a %i ms indicator is refreshed after %i ms", async (expiresAfterMs, delay) => {
    mocks.sendTypingToChannel.mockResolvedValue(expiresAfterMs)

    await showTyping(data)

    expect(mocks.sendTypingToChannel).toHaveBeenCalledWith(data)
    expect(mocks.chatQueueAdd).toHaveBeenCalledOnce()
    expect(mocks.chatQueueAdd).toHaveBeenCalledWith(
      ChatJobAction.sendTyping,
      { type: ChatJobAction.sendTyping, data: { ...data, typing: true } },
      { delay, attempts: 1, removeOnComplete: true },
    )
  })

  test("schedules nothing when the channel showed nothing or never expires it", async () => {
    mocks.sendTypingToChannel.mockResolvedValue(undefined)

    await showTyping(data)

    expect(mocks.chatQueueAdd).not.toHaveBeenCalled()
  })

  test("schedules nothing when the indicator lasts to the deadline", async () => {
    mocks.sendTypingToChannel.mockResolvedValue(47_000)

    await showTyping(data)

    expect(mocks.chatQueueAdd).not.toHaveBeenCalled()
  })

  test("schedules nothing without a deadline", async () => {
    mocks.sendTypingToChannel.mockResolvedValue(25_000)

    await showTyping({ ...data, expiresAt: undefined })

    expect(mocks.chatQueueAdd).not.toHaveBeenCalled()
  })
})
