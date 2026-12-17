import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  runChannelHandler: vi.fn().mockResolvedValue(undefined),
  resolveIntegrationContextFromContactInbox: vi.fn(),
  loggerWarn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {},
  contactInboxService: {},
  contactService: {},
  inboxTeamService: {},
  workspaceMemberService: {},
}))
vi.mock("@chatbotx.io/database/client", () => ({ gte: vi.fn() }))
vi.mock("@chatbotx.io/database/schema", () => ({ conversationModel: {} }))
vi.mock("@chatbotx.io/variables", () => ({
  resolveContactVariablesDeep: vi.fn(),
}))
vi.mock("@chatbotx.io/channel-registry/thread-control", () => ({
  requestThreadControlAction: vi.fn(),
}))
vi.mock("../src/services/integrations", () => ({
  allIntegrations: {},
  resolveIntegrationContextFromContactInbox:
    mocks.resolveIntegrationContextFromContactInbox,
}))
vi.mock("../src/chat/typing-indicator-schedule", () => ({
  planTypingRefreshes: vi.fn(),
  scheduleTypingRefreshes: vi.fn(),
}))
vi.mock("../src/chat/handlers/send-message", () => ({
  sendTypingToChannel: vi.fn(),
  resolveWhatsappMessageSourceId: vi.fn(),
}))
vi.mock("../src/lib/logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}))

const { stepVoiceHangUp } = await import(
  "../src/integration/handlers/step-handlers"
)

const props = (channel: string) =>
  ({
    conversation: { id: "conv-1", workspaceId: "ws-1", contactId: "c-1" },
    contactInbox: { id: `ci-${channel}`, channel, contactId: "c-1" },
    step: { id: "1", stepType: "voiceHangUp" },
  }) as never

describe("stepVoiceHangUp", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: { runChannelHandler: mocks.runChannelHandler },
      ctx: { auth: {} },
    })
  })

  test("does nothing on a non-voice channel", async () => {
    await stepVoiceHangUp(props("messenger"))
    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
  })

  test("hangs up the call on the voice channel", async () => {
    await stepVoiceHangUp(props("voice"))
    expect(mocks.runChannelHandler).toHaveBeenCalledTimes(1)
    expect(mocks.runChannelHandler).toHaveBeenCalledWith(
      "conversation",
      "hangUpCall",
      expect.objectContaining({ data: expect.any(Object) }),
    )
  })

  test("swallows and logs handler errors", async () => {
    mocks.runChannelHandler.mockRejectedValueOnce(new Error("boom"))
    await expect(stepVoiceHangUp(props("voice"))).resolves.toBeUndefined()
    expect(mocks.loggerWarn).toHaveBeenCalled()
  })
})
