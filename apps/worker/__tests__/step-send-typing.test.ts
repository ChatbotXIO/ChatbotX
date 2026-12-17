import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findRecentByContactId: vi.fn(),
  sendTypingToChannel: vi.fn(),
  scheduleTypingRefreshes: vi.fn(async () => undefined),
  cancelTypingRefreshes: vi.fn(async () => undefined),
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

vi.mock("../src/chat/typing-indicator-schedule", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/chat/typing-indicator-schedule")
    >()
  return {
    ...actual,
    scheduleTypingRefreshes: mocks.scheduleTypingRefreshes,
    cancelTypingRefreshes: mocks.cancelTypingRefreshes,
  }
})

vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: mocks.warn, info: vi.fn() },
}))

const { stepSendTyping } = await import(
  "../src/integration/handlers/step-handlers"
)

const SHA256_HEX = /^[a-f0-9]{64}$/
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
    scheduledAt: START,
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
  test("holds the flow until the deadline and refreshes from when the send finished", async () => {
    mocks.sendTypingToChannel.mockImplementation(() => {
      vi.setSystemTime(START.getTime() + 3000)
      return Promise.resolve(EXPIRES_AFTER_10S)
    })

    const result = await run({ metadata: METADATA })

    expect(result).toEqual({
      status: "success",
      result: null,
      delayNextMs: 44_000,
    })
    const [input] = mocks.scheduleTypingRefreshes.mock.calls[0] as unknown as [
      { runAts: number[]; now: number; jobKey: string },
    ]
    expect(input).toMatchObject({
      data: { conversation, contactInbox, seconds: 47, metadata: METADATA },
    })
    expect(input.runAts[0]).toBe(START.getTime() + 3000 + 8000)
    expect(input.now).toBe(START.getTime() + 3000)
    expect(input.jobKey).toMatch(SHA256_HEX)
  })

  test("a retry with the same scheduledAt keeps the deadline", async () => {
    vi.setSystemTime(START.getTime() + 10_000)

    const result = await run({ isRetry: true })

    expect(result.delayNextMs).toBe(37_000)
  })

  test("a first run that starts late still waits the full seconds", async () => {
    vi.setSystemTime(START.getTime() + 10_000)

    const result = await run({}, { seconds: 30 })

    expect(mocks.sendTypingToChannel).toHaveBeenCalledWith(
      expect.objectContaining({ seconds: 30 }),
    )
    expect(result.delayNextMs).toBe(30_000)
  })

  test("a retry tells the channel only the seconds left", async () => {
    vi.setSystemTime(START.getTime() + 10_000)

    const result = await run({ isRetry: true }, { seconds: 30 })

    expect(mocks.sendTypingToChannel).toHaveBeenCalledWith(
      expect.objectContaining({ seconds: 20 }),
    )
    expect(result.delayNextMs).toBe(20_000)
  })

  test("never tells the channel more than the step's seconds when the producer clock runs ahead", async () => {
    await run(
      { scheduledAt: new Date(START.getTime() + 5), isRetry: true },
      { seconds: 30 },
    )

    expect(mocks.sendTypingToChannel).toHaveBeenCalledWith(
      expect.objectContaining({ seconds: 30 }),
    )
  })

  test("shows nothing once the deadline has passed", async () => {
    vi.setSystemTime(START.getTime() + 30_000)

    const result = await run({ isRetry: true }, { seconds: 30 })

    expect(mocks.sendTypingToChannel).not.toHaveBeenCalled()
    expect(mocks.scheduleTypingRefreshes).not.toHaveBeenCalled()
    expect(result.delayNextMs).toBe(0)
  })

  test("inboxes sharing one execution key get different refresh job keys, a retry the same", async () => {
    const jobKeyFor = async (id: string) => {
      mocks.scheduleTypingRefreshes.mockClear()
      await run({ contactInbox: { ...contactInbox, id } })
      const [input] = mocks.scheduleTypingRefreshes.mock
        .calls[0] as unknown as [{ jobKey: string }]
      return input.jobKey
    }

    const first = await jobKeyFor("ci-1")

    expect(await jobKeyFor("ci-2")).not.toBe(first)
    expect(await jobKeyFor("ci-1")).toBe(first)
  })

  test("a retry cancels the first run's pending refreshes before scheduling", async () => {
    await run({ isRetry: true })

    const [jobKey] = mocks.cancelTypingRefreshes.mock.calls[0] as unknown as [
      string,
    ]
    expect(jobKey).toMatch(SHA256_HEX)
    expect(
      mocks.cancelTypingRefreshes.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.scheduleTypingRefreshes.mock.invocationCallOrder[0])
    expect(mocks.scheduleTypingRefreshes).toHaveBeenCalledWith(
      expect.objectContaining({ jobKey }),
    )
  })

  test("a retry past its deadline still cancels the pending refreshes", async () => {
    vi.setSystemTime(START.getTime() + 60_000)

    await run({ isRetry: true })

    expect(mocks.cancelTypingRefreshes).toHaveBeenCalledOnce()
    expect(mocks.sendTypingToChannel).not.toHaveBeenCalled()
  })

  test("a first run cancels nothing", async () => {
    await run()

    expect(mocks.cancelTypingRefreshes).not.toHaveBeenCalled()
  })

  test("a broadcast retry cancels nothing", async () => {
    await run({ isRetry: true, isBulkBroadcast: true })

    expect(mocks.cancelTypingRefreshes).not.toHaveBeenCalled()
  })

  test("a retry without a durable key cancels nothing", async () => {
    await run({ isRetry: true, flowExecutionKey: "flow-inline-abc" })

    expect(mocks.cancelTypingRefreshes).not.toHaveBeenCalled()
  })

  test("a random flow key gives no refresh job key", async () => {
    await run({ flowExecutionKey: "flow-inline-abc" })

    const [input] = mocks.scheduleTypingRefreshes.mock.calls[0] as unknown as [
      { jobKey: string | undefined },
    ]
    expect(input.jobKey).toBeUndefined()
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
    expect(mocks.scheduleTypingRefreshes).not.toHaveBeenCalled()
  })

  test("still waits, without scheduling, when the send throws", async () => {
    mocks.sendTypingToChannel.mockRejectedValue(new Error("channel down"))

    const result = await run()

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.scheduleTypingRefreshes).not.toHaveBeenCalled()
  })

  test("a channel that showed nothing schedules nothing", async () => {
    mocks.sendTypingToChannel.mockResolvedValue(undefined)

    const result = await run()

    expect(result.delayNextMs).toBe(47_000)
    expect(mocks.scheduleTypingRefreshes).not.toHaveBeenCalled()
  })

  test("a broadcast sends typing but schedules no refreshes", async () => {
    const result = await run({ isBulkBroadcast: true })

    expect(mocks.sendTypingToChannel).toHaveBeenCalledOnce()
    expect(mocks.scheduleTypingRefreshes).not.toHaveBeenCalled()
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
