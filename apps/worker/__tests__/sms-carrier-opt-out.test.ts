import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  setSmsOptIn: vi.fn(),
  optOutSmsByPhone: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  broadcastService: { stopSendingForBlockedAccount: vi.fn() },
  threadControlService: { recordEvent: vi.fn() },
  contactService: {
    setSmsOptIn: mocks.setSmsOptIn,
    optOutSmsByPhone: mocks.optOutSmsByPhone,
    // Mirrors the service: the contact, then every contact with the phone.
    recordSmsOptOut: async (input: {
      workspaceId: string
      contactId?: string
      phoneNumber: string
      source: string
    }) => {
      if (input.contactId) {
        await mocks.setSmsOptIn({
          workspaceId: input.workspaceId,
          id: input.contactId,
          value: false,
          source: input.source,
        })
      }
      return await mocks.optOutSmsByPhone({
        workspaceId: input.workspaceId,
        phoneNumber: input.phoneNumber,
        source: input.source,
      })
    },
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  casStore: { setIfAbsent: vi.fn(), del: vi.fn() },
}))
vi.mock("@chatbotx.io/channel-registry/thread-control", () => ({
  syncThreadOwner: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-messenger", () => ({
  isThreadControlRejection: () => false,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: mocks.loggerError, info: vi.fn() },
}))

const { reconcileChannelSendError } = await import(
  "../src/chat/handlers/channel-send-error-reconcilers"
)
const { ChannelError, ChannelErrorCategory } = await import("@chatbotx.io/sdk")

const run = (error: unknown, channel = "sms") =>
  reconcileChannelSendError({
    error,
    conversation: { id: "conv-1", workspaceId: "ws-1" },
    contactInbox: {
      id: "ci-1",
      contactId: "contact-1",
      inboxId: "inbox-1",
      channel,
      sourceId: "+15551234567",
    },
    contentAttributes: undefined,
  } as never)

const optedOut = () =>
  new ChannelError("unsubscribed", ChannelErrorCategory.UNKNOWN, {
    code: "21610",
  })

describe("SMS synchronous 21610 reconciler", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.setSmsOptIn.mockResolvedValue({ previous: true, current: false })
    mocks.optOutSmsByPhone.mockResolvedValue([])
  })

  test("opts out every other contact with the same phone", async () => {
    await run(optedOut())
    expect(mocks.optOutSmsByPhone).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      phoneNumber: "+15551234567",
      source: "carrierOptOut",
    })
  })

  test("resets smsOptIn with source carrierOptOut and does not claim the error", async () => {
    await expect(run(optedOut())).resolves.toBe(false)
    expect(mocks.setSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
      value: false,
      source: "carrierOptOut",
    })
  })

  test("ignores another channel", async () => {
    await run(optedOut(), "whatsapp")
    expect(mocks.setSmsOptIn).not.toHaveBeenCalled()
  })

  test("ignores another error code", async () => {
    await run(
      new ChannelError("bad", ChannelErrorCategory.UNKNOWN, { code: "21211" }),
    )
    expect(mocks.setSmsOptIn).not.toHaveBeenCalled()
  })

  test("a failed consent write is logged and never thrown", async () => {
    const failure = new Error("db down")
    mocks.setSmsOptIn.mockRejectedValueOnce(failure)
    await expect(run(optedOut())).resolves.toBe(false)
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure }),
      expect.any(String),
    )
  })
})
