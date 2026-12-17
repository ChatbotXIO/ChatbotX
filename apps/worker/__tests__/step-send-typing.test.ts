import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findRecentByContactId: vi.fn(),
  showTyping: vi.fn(async () => undefined),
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
}))

vi.mock("../src/chat/typing-indicator-schedule", () => ({
  showTyping: mocks.showTyping,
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
})

afterEach(() => vi.useRealTimers())

describe("stepSendTyping", () => {
  test("holds the flow until the deadline and shows typing with it", async () => {
    const result = await run({ metadata: METADATA })

    expect(result).toEqual({
      status: "success",
      result: null,
      delayNextMs: 47_000,
    })
    expect(mocks.showTyping).toHaveBeenCalledWith({
      conversation,
      contactInbox,
      typing: true,
      seconds: 47,
      expiresAt: START.getTime() + 47_000,
      metadata: METADATA,
    })
  })

  test("counts the wait from the step start", async () => {
    mocks.showTyping.mockImplementation(() => {
      vi.setSystemTime(START.getTime() + 3000)
      return Promise.resolve()
    })

    const result = await run()

    expect(result.delayNextMs).toBe(44_000)
  })

  test("still waits when the contact inbox lookup throws", async () => {
    mocks.findRecentByContactId.mockRejectedValue(new Error("db down"))

    const result = await run({ contactInbox: undefined })

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.showTyping).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })

  test("sends no typing when no contact inbox can be resolved", async () => {
    mocks.findRecentByContactId.mockResolvedValue(undefined)

    const result = await run({ contactInbox: undefined })

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.showTyping).not.toHaveBeenCalled()
  })

  test("still waits when showing typing throws", async () => {
    mocks.showTyping.mockRejectedValue(new Error("channel down"))

    const result = await run()

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("a broadcast shows typing once, with no deadline to refresh against", async () => {
    const result = await run({ isBulkBroadcast: true })

    expect(mocks.showTyping.mock.calls[0]?.[0]).not.toHaveProperty("expiresAt")
    expect(result.delayNextMs).toBe(47_000)
  })

  test.each([
    [0, 1],
    [99, 60],
  ])("a legacy seconds of %i is clamped to %i", async (legacy, clamped) => {
    const result = await run({}, { seconds: legacy })

    expect(result.delayNextMs).toBe(clamped * 1000)
    expect(mocks.showTyping).toHaveBeenCalledWith(
      expect.objectContaining({ seconds: clamped }),
    )
  })
})
