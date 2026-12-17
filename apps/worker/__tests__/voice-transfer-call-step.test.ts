import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  runChannelHandler: vi.fn().mockResolvedValue(undefined),
  resolveIntegrationContextFromContactInbox: vi.fn(),
  resolveContactVariablesDeep: vi.fn(),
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
  resolveContactVariablesDeep: mocks.resolveContactVariablesDeep,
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

const { stepVoiceTransferCall } = await import(
  "../src/integration/handlers/step-handlers"
)

const props = (channel: string, phoneNumber = "+1 (415) 555-2671") =>
  ({
    conversation: { id: "conv-1", workspaceId: "ws-1", contactId: "c-1" },
    contactInbox: { id: `ci-${channel}`, channel, contactId: "c-1" },
    step: { id: "1", stepType: "voiceTransferCall", phoneNumber },
  }) as never

describe("stepVoiceTransferCall", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveContactVariablesDeep.mockImplementation(
      async (_contactId: string, value: string) => value,
    )
    mocks.resolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: { runChannelHandler: mocks.runChannelHandler },
      ctx: { auth: {} },
    })
  })

  test("does nothing on a non-voice channel", async () => {
    await stepVoiceTransferCall(props("messenger"))
    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
  })

  test("transfers the call to the normalized E.164 number", async () => {
    await stepVoiceTransferCall(props("voice"))
    expect(mocks.runChannelHandler).toHaveBeenCalledWith(
      "conversation",
      "transferCall",
      expect.objectContaining({
        data: expect.objectContaining({ phoneNumber: "+14155552671" }),
      }),
    )
  })

  test("resolves variables before transferring", async () => {
    mocks.resolveContactVariablesDeep.mockResolvedValueOnce("+14155552671")
    await stepVoiceTransferCall(props("voice", "{{bot_field:9}}"))
    expect(mocks.resolveContactVariablesDeep).toHaveBeenCalledWith(
      "c-1",
      "{{bot_field:9}}",
      expect.any(Object),
    )
    expect(mocks.runChannelHandler).toHaveBeenCalledTimes(1)
  })

  test("skips an invalid number without calling the channel", async () => {
    mocks.resolveContactVariablesDeep.mockResolvedValueOnce("")
    await stepVoiceTransferCall(props("voice", "{{bot_field:9}}"))
    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
    expect(mocks.loggerWarn).toHaveBeenCalled()
  })

  test("swallows and logs handler errors", async () => {
    mocks.runChannelHandler.mockRejectedValueOnce(new Error("boom"))
    await expect(stepVoiceTransferCall(props("voice"))).resolves.toBeUndefined()
    expect(mocks.loggerWarn).toHaveBeenCalled()
  })
})
