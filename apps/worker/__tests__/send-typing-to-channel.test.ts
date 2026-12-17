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

const EXPIRES_AFTER_MS = 20_000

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
        typingIndicatorExpiresAfterMs: EXPIRES_AFTER_MS,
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

  test("returns how long the indicator lasts when typing was shown", async () => {
    const contactInbox = { id: "ci-1", channel: "messenger" } as never

    const result = await sendTypingToChannel({
      conversation,
      contactInbox,
      typing: true,
    })

    expect(result).toBe(EXPIRES_AFTER_MS)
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
    { name: "an expired job", expiresAt: 999, lookups: 0, sends: 0 },
    { name: "a job still wanted", expiresAt: 1001, lookups: 1, sends: 1 },
    {
      name: "a job without an expiry",
      expiresAt: undefined,
      lookups: 1,
      sends: 1,
    },
  ])("$name: $lookups lookup(s), $sends send(s)", async ({
    expiresAt,
    lookups,
    sends,
  }) => {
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

    expect(
      mocks.resolveIntegrationContextFromContactInbox,
    ).toHaveBeenCalledTimes(lookups)
    expect(mocks.runChannelHandler).toHaveBeenCalledTimes(sends)
  })

  test("a lookup that runs past the deadline sends nothing", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    const resolved = await mocks.resolveIntegrationContextFromContactInbox()
    mocks.resolveIntegrationContextFromContactInbox.mockImplementation(() => {
      vi.setSystemTime(2000)
      return Promise.resolve(resolved)
    })
    const contactInbox = { id: "ci-1", channel: "messenger" } as never

    const result = await sendTypingToChannel({
      conversation,
      contactInbox,
      typing: true,
      expiresAt: 1500,
    })
    vi.useRealTimers()

    expect(result).toBeUndefined()
    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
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
