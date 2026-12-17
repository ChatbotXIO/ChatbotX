import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const chatQueueAdd = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return { ...actual, chatQueue: { add: chatQueueAdd } }
})

const { ChatJobAction } = await import("@chatbotx.io/worker-config")
const { scheduleTypingRefresh } = await import(
  "../src/chat/typing-indicator-schedule"
)

const NOW = new Date("2026-01-01T00:00:00.000Z")
const data = {
  conversation: { id: "conv-1" },
  contactInbox: { id: "ci-1" },
  seconds: 47,
  expiresAt: NOW.getTime() + 47_000,
} as unknown as Parameters<typeof scheduleTypingRefresh>[0]["data"]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.clearAllMocks()
})

afterEach(() => vi.useRealTimers())

describe("scheduleTypingRefresh", () => {
  test.each([
    [25_000, 20_000],
    [20_000, 16_000],
    [5000, 4000],
  ])("a %i ms indicator is refreshed after %i ms", async (visibleForMs, delay) => {
    await scheduleTypingRefresh({
      lifetime: { kind: "expiresAfter", visibleForMs },
      data,
    })

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    expect(chatQueueAdd).toHaveBeenCalledWith(
      ChatJobAction.sendTyping,
      {
        type: ChatJobAction.sendTyping,
        data: { ...data, typing: true },
      },
      { delay, attempts: 1, removeOnComplete: true },
    )
  })

  test("schedules nothing for a channel that hides typing itself", async () => {
    await scheduleTypingRefresh({
      lifetime: { kind: "requestedDuration" },
      data,
    })

    expect(chatQueueAdd).not.toHaveBeenCalled()
  })

  test("schedules nothing when the indicator lasts to the deadline", async () => {
    await scheduleTypingRefresh({
      lifetime: { kind: "expiresAfter", visibleForMs: 47_000 },
      data,
    })

    expect(chatQueueAdd).not.toHaveBeenCalled()
  })
})
