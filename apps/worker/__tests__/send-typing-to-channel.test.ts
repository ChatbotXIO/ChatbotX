import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findLastIncomingMessageSourceId: vi.fn(),
  runChannelHandler: vi.fn().mockResolvedValue({ shown: true }),
  hasChannelHandler: vi.fn().mockReturnValue(true),
  resolveIntegrationContextFromContactInbox: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    findLastIncomingMessageSourceId: mocks.findLastIncomingMessageSourceId,
  },
  contactInboxService: {},
  contactService: {},
}))
vi.mock("@chatbotx.io/database/client", () => ({ db: {}, eq: vi.fn() }))
vi.mock("../src/services/integrations", () => ({
  allIntegrations: { messenger: {}, whatsapp: {} },
  resolveIntegrationContextFromContactInbox:
    mocks.resolveIntegrationContextFromContactInbox,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const { sendTypingToChannel } = await import(
  "../src/chat/handlers/send-message"
)

const lifetime = { kind: "expiresAfter", visibleForMs: 20_000 } as const

const conversation = { id: "conv-1", workspaceId: "ws-1" } as never

describe("sendTypingToChannel", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.runChannelHandler.mockResolvedValue({ shown: true })
    mocks.hasChannelHandler.mockReturnValue(true)
    mocks.resolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: {
        runChannelHandler: mocks.runChannelHandler,
        hasChannelHandler: mocks.hasChannelHandler,
        typingIndicator: lifetime,
      },
      ctx: {},
    })
  })

  test("WhatsApp typing anchors on the newest incoming wamid", async () => {
    mocks.findLastIncomingMessageSourceId.mockResolvedValue("wamid.abc")
    const contactInbox = { id: "ci-1", channel: "whatsapp" } as never

    await sendTypingToChannel({ conversation, contactInbox, typing: true })

    expect(mocks.findLastIncomingMessageSourceId).toHaveBeenCalledWith({
      conversation,
      contactInboxId: "ci-1",
    })
    expect(mocks.runChannelHandler).toHaveBeenCalledWith(
      "conversation",
      "sendTyping",
      {
        ctx: {},
        data: {
          contact: contactInbox,
          typing: true,
          seconds: undefined,
          messageSourceId: "wamid.abc",
        },
      },
    )
  })

  test("other channels skip the lookup", async () => {
    const contactInbox = { id: "ci-1", channel: "messenger" } as never

    await sendTypingToChannel({ conversation, contactInbox, typing: true })

    expect(mocks.findLastIncomingMessageSourceId).not.toHaveBeenCalled()
    expect(mocks.runChannelHandler).toHaveBeenCalledWith(
      "conversation",
      "sendTyping",
      expect.objectContaining({
        data: expect.objectContaining({ messageSourceId: undefined }),
      }),
    )
  })

  test("channel without a typing handler is skipped before any lookup", async () => {
    mocks.hasChannelHandler.mockReturnValue(false)
    const contactInbox = { id: "ci-1", channel: "whatsapp" } as never

    const result = await sendTypingToChannel({
      conversation,
      contactInbox,
      typing: true,
    })

    expect(result).toBeUndefined()
    expect(mocks.hasChannelHandler).toHaveBeenCalledWith(
      "conversation",
      "sendTyping",
    )
    expect(mocks.findLastIncomingMessageSourceId).not.toHaveBeenCalled()
    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
  })

  test("returns the integration lifetime when typing was shown", async () => {
    const contactInbox = { id: "ci-1", channel: "messenger" } as never

    const result = await sendTypingToChannel({
      conversation,
      contactInbox,
      typing: true,
    })

    expect(result).toEqual(lifetime)
  })

  test("returns undefined when the handler shows nothing", async () => {
    mocks.runChannelHandler.mockResolvedValue({ shown: false })
    const contactInbox = { id: "ci-1", channel: "messenger" } as never

    const result = await sendTypingToChannel({
      conversation,
      contactInbox,
      typing: true,
    })

    expect(result).toBeUndefined()
  })

  test.each([
    ["an expired job", 999, 0],
    ["a job still wanted", 1001, 1],
    ["a job without an expiry", undefined, 1],
  ])("%s: the handler runs %i time(s) after the lookups", async (_name, expiresAt, calls) => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    const contactInbox = { id: "ci-1", channel: "messenger" } as never

    await sendTypingToChannel({
      conversation,
      contactInbox,
      typing: true,
      expiresAt,
    })
    vi.useRealTimers()

    expect(mocks.runChannelHandler).toHaveBeenCalledTimes(calls)
  })

  test("channel errors still throw", async () => {
    mocks.runChannelHandler.mockRejectedValue(new Error("boom"))
    const contactInbox = { id: "ci-1", channel: "messenger" } as never

    await expect(
      sendTypingToChannel({ conversation, contactInbox, typing: true }),
    ).rejects.toThrow("boom")
  })

  test("unregistered channel returns undefined without resolving anything", async () => {
    const contactInbox = { id: "ci-1", channel: "zaloOa" } as never

    const result = await sendTypingToChannel({
      conversation,
      contactInbox,
      typing: true,
    })

    expect(result).toBeUndefined()
    expect(
      mocks.resolveIntegrationContextFromContactInbox,
    ).not.toHaveBeenCalled()
    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
  })
})
