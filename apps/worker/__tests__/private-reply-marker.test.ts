import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockTryMark, mockClear, mockRecordSource } = vi.hoisted(() => ({
  mockTryMark: vi.fn(),
  mockClear: vi.fn(),
  mockRecordSource: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    tryMarkPrivateReply: mockTryMark,
    clearPrivateReplyAttempt: mockClear,
  },
  contactActivityService: { recordPrivateReplySource: mockRecordSource },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { ChannelDeliveryError, ChannelErrorCategory } = await import(
  "@chatbotx.io/sdk"
)
const { dispatchWithPrivateReplyMarker } = await import(
  "../src/lib/private-reply-marker"
)

const SQL_LEAK = /query|update|params|\$1/i

const source = { contactId: "contact-1", channelPostId: "post-1" }

const run = <T>(send: () => Promise<T>) =>
  dispatchWithPrivateReplyMarker({
    workspaceId: "ws-1",
    sourceCommentConversationId: "comment-conv-1",
    source,
    send,
  })

describe("dispatchWithPrivateReplyMarker", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockTryMark.mockResolvedValue(true)
    mockClear.mockResolvedValue(undefined)
    mockRecordSource.mockResolvedValue(undefined)
  })

  test("a non-owner whose handler sent nothing does not re-assert", async () => {
    mockTryMark.mockResolvedValueOnce(false)

    await run(() => Promise.resolve({ messageIds: [], sentCount: 0 }))

    expect(mockTryMark).toHaveBeenCalledTimes(1)
    expect(mockClear).not.toHaveBeenCalled()
  })

  test("a non-owner whose send was accepted re-asserts", async () => {
    mockTryMark.mockResolvedValueOnce(false)

    await run(() => Promise.resolve({ messageIds: ["m"], sentCount: 1 }))

    expect(mockTryMark).toHaveBeenCalledTimes(2)
  })

  test("an owner whose handler sent nothing clears its attempt", async () => {
    await run(() => Promise.resolve({ messageIds: [], sentCount: 0 }))

    expect(mockClear).toHaveBeenCalledTimes(1)
  })

  test("an owner clears its own attempt only for a typed none outcome", async () => {
    const error = new ChannelDeliveryError(
      "no",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { acceptance: "none", acceptedCount: 0 },
    )

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)

    const { attemptAt } = mockTryMark.mock.calls[0][0]
    expect(mockClear).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "comment-conv-1",
      attemptAt,
    })
  })

  test.each([
    "partial",
    "unknown",
  ] as const)("an owner keeps the marker after a %s outcome", async (acceptance) => {
    const error = new ChannelDeliveryError("x", ChannelErrorCategory.UNKNOWN, {
      acceptance,
      acceptedCount: acceptance === "partial" ? 1 : 0,
    })

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)

    expect(mockClear).not.toHaveBeenCalled()
  })

  test("an owner keeps the marker after an untyped failure", async () => {
    const error = new Error("socket hang up")

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)

    expect(mockClear).not.toHaveBeenCalled()
  })

  test("a non-owner whose send is rejected as none clears nothing", async () => {
    mockTryMark.mockResolvedValueOnce(false)
    const error = new ChannelDeliveryError(
      "no",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { acceptance: "none", acceptedCount: 0 },
    )

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)

    expect(mockClear).not.toHaveBeenCalled()
    expect(mockTryMark).toHaveBeenCalledTimes(1)
  })

  test.each([
    "partial",
    "unknown",
  ] as const)("a non-owner re-asserts the marker after a %s outcome and rethrows", async (acceptance) => {
    mockTryMark.mockResolvedValueOnce(false)
    const error = new ChannelDeliveryError("x", ChannelErrorCategory.UNKNOWN, {
      acceptance,
      acceptedCount: acceptance === "partial" ? 1 : 0,
    })

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)

    expect(mockTryMark).toHaveBeenCalledTimes(2)
    expect(mockClear).not.toHaveBeenCalled()
  })

  test("a non-owner whose failed send cannot re-assert still throws the original error", async () => {
    mockTryMark.mockResolvedValueOnce(false)
    mockTryMark.mockRejectedValueOnce(new Error("db down"))
    const error = new ChannelDeliveryError("x", ChannelErrorCategory.UNKNOWN, {
      acceptance: "partial",
      acceptedCount: 1,
    })

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)
  })

  test("a non-owner still sends and re-asserts the marker at its attempt time", async () => {
    mockTryMark.mockResolvedValueOnce(false)
    const send = vi.fn().mockResolvedValue({ messageIds: ["m"], sentCount: 1 })

    await run(send)

    expect(send).toHaveBeenCalledTimes(1)
    expect(mockTryMark).toHaveBeenNthCalledWith(2, {
      workspaceId: "ws-1",
      conversationId: "comment-conv-1",
      attemptAt: mockTryMark.mock.calls[0][0].attemptAt,
    })
  })

  test("a failing re-assert never fails the delivered send", async () => {
    mockTryMark.mockResolvedValueOnce(false)
    mockTryMark.mockRejectedValueOnce(new Error("db down"))

    await expect(
      run(() => Promise.resolve({ messageIds: ["m"], sentCount: 1 })),
    ).resolves.toBeDefined()
  })

  test("a failed marker write aborts the send with a message free of SQL, keeping the original as cause", async () => {
    const original = new Error(
      'Failed query: update "Conversation" set "privateReplyAt" = $1\nparams: 2026',
    )
    mockTryMark.mockRejectedValue(original)
    const send = vi.fn()

    const error = await run(send).catch((e: unknown) => e)

    expect(send).not.toHaveBeenCalled()
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).not.toMatch(SQL_LEAK)
    expect((error as Error).cause).toBe(original)
  })

  test("an accepted send records the private reply source for the contact and post", async () => {
    await run(() => Promise.resolve({ messageIds: ["m"], sentCount: 1 }))

    expect(mockRecordSource).toHaveBeenCalledTimes(1)
    expect(mockRecordSource).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      channelPostId: "post-1",
      occurredAt: expect.any(Date),
    })
  })

  test("a non-owner whose send was accepted still records the source", async () => {
    mockTryMark.mockResolvedValueOnce(false)

    await run(() => Promise.resolve({ messageIds: ["m"], sentCount: 1 }))

    expect(mockRecordSource).toHaveBeenCalledTimes(1)
  })

  test("records no source when the handler sent nothing", async () => {
    await run(() => Promise.resolve({ messageIds: [], sentCount: 0 }))

    expect(mockRecordSource).not.toHaveBeenCalled()
  })

  test.each([
    "none",
    "unknown",
  ] as const)("records no source for a %s failure", async (acceptance) => {
    const error = new ChannelDeliveryError("x", ChannelErrorCategory.UNKNOWN, {
      acceptance,
      acceptedCount: 0,
    })

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)

    expect(mockRecordSource).not.toHaveBeenCalled()
  })

  test("a partly accepted send records the source once and still throws", async () => {
    const error = new ChannelDeliveryError("x", ChannelErrorCategory.UNKNOWN, {
      acceptance: "partial",
      acceptedCount: 1,
    })

    await expect(run(() => Promise.reject(error))).rejects.toBe(error)

    expect(mockRecordSource).toHaveBeenCalledTimes(1)
    expect(mockClear).not.toHaveBeenCalled()
  })

  test("a job without the internal post id still reaches the source writer, which skips it", async () => {
    await dispatchWithPrivateReplyMarker({
      workspaceId: "ws-1",
      sourceCommentConversationId: "comment-conv-1",
      source: { contactId: "contact-1", channelPostId: undefined },
      send: () => Promise.resolve({ sentCount: 1 }),
    })

    expect(mockRecordSource).toHaveBeenCalledWith(
      expect.objectContaining({ channelPostId: undefined }),
    )
  })

  test("runs the send untouched without a source conversation id", async () => {
    const send = vi.fn().mockResolvedValue({ sentCount: 1 })

    await dispatchWithPrivateReplyMarker({
      workspaceId: "ws-1",
      sourceCommentConversationId: undefined,
      send,
    })

    expect(mockTryMark).not.toHaveBeenCalled()
    expect(mockRecordSource).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
  })
})
