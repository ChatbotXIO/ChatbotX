import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findRecentByContactId: vi.fn(),
  sendTypingToChannel: vi.fn(),
  scheduleTypingRefresh: vi.fn(async () => undefined),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactInboxService: {
    findRecentByContactId: mocks.findRecentByContactId,
  },
  contactService: {},
  conversationService: {},
  inboxTeamService: {},
  listOnShiftUserIds: vi.fn(),
  workspaceMemberService: {},
}))

vi.mock("../src/chat/handlers/send-message", () => ({
  resolveWhatsappMessageSourceId: vi.fn(),
  sendTypingToChannel: mocks.sendTypingToChannel,
}))

vi.mock("../src/chat/typing-indicator-schedule", () => ({
  scheduleTypingRefresh: mocks.scheduleTypingRefresh,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: mocks.warn, info: vi.fn() },
}))

const { stepSendTyping } = await import(
  "../src/integration/handlers/step-handlers"
)

const METADATA = { type: "broadcast", broadcastId: "b-1" }
const START = new Date("2026-01-01T00:00:00.000Z")
const contactInbox = { id: "ci-1", channel: "messenger" }
const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
}
const EXPIRES_AFTER_10S = { kind: "expiresAfter", visibleForMs: 10_000 }

const run = (
  overrides: Record<string, unknown> = {},
  step: Record<string, unknown> = {},
) =>
  stepSendTyping({
    conversation,
    contactInbox,
    flowExecutionKey: "job-1",
    nodeVisits: { "node-1": 1 },
    step: { id: "step-1", seconds: 47, ...step },
    ...overrides,
  } as unknown as Parameters<typeof stepSendTyping>[0])

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  vi.clearAllMocks()
  mocks.sendTypingToChannel.mockResolvedValue(EXPIRES_AFTER_10S)
})

afterEach(() => vi.useRealTimers())

describe("stepSendTyping", () => {
  test("holds the flow until the deadline and hands the refresh chain its data", async () => {
    const result = await run({ metadata: METADATA })

    expect(result).toEqual({
      status: "success",
      result: null,
      delayNextMs: 47_000,
    })
    expect(mocks.scheduleTypingRefresh).toHaveBeenCalledWith({
      lifetime: EXPIRES_AFTER_10S,
      data: {
        conversation,
        contactInbox,
        seconds: 47,
        expiresAt: START.getTime() + 47_000,
        metadata: METADATA,
      },
    })
  })

  test("counts the wait from when the send finished, not from the step start", async () => {
    mocks.sendTypingToChannel.mockImplementation(() => {
      vi.setSystemTime(START.getTime() + 3000)
      return Promise.resolve(EXPIRES_AFTER_10S)
    })

    const result = await run()

    expect(result.delayNextMs).toBe(44_000)
  })

  test("still waits when the contact inbox lookup throws", async () => {
    mocks.findRecentByContactId.mockRejectedValue(new Error("db down"))

    const result = await run({ contactInbox: undefined })

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.sendTypingToChannel).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })

  test("sends no typing when no contact inbox can be resolved", async () => {
    mocks.findRecentByContactId.mockResolvedValue(undefined)

    const result = await run({ contactInbox: undefined })

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.sendTypingToChannel).not.toHaveBeenCalled()
    expect(mocks.scheduleTypingRefresh).not.toHaveBeenCalled()
  })

  test("still waits, without scheduling, when the send throws", async () => {
    mocks.sendTypingToChannel.mockRejectedValue(new Error("channel down"))

    const result = await run()

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.scheduleTypingRefresh).not.toHaveBeenCalled()
  })

  test("a channel that showed nothing schedules nothing", async () => {
    mocks.sendTypingToChannel.mockResolvedValue(undefined)

    const result = await run()

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.scheduleTypingRefresh).not.toHaveBeenCalled()
  })

  test("a broadcast sends typing but schedules no refreshes", async () => {
    const result = await run({ isBulkBroadcast: true })

    expect(mocks.sendTypingToChannel).toHaveBeenCalledOnce()
    expect(mocks.scheduleTypingRefresh).not.toHaveBeenCalled()
    expect(result.delayNextMs).toBe(47_000)
  })

  test.each([
    [0, 1],
    [99, 60],
  ])("a legacy seconds of %i is clamped to %i", async (legacy, clamped) => {
    const result = await run({}, { seconds: legacy })

    expect(result.delayNextMs).toBe(clamped * 1000)
    expect(mocks.sendTypingToChannel).toHaveBeenCalledWith(
      expect.objectContaining({ seconds: clamped }),
    )
  })
})
