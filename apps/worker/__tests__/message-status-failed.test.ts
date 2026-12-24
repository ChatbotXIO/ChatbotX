import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  emit: vi.fn().mockResolvedValue(undefined),
  markReadByContact: vi.fn(),
  findBySourceId: vi.fn(),
  findContactInbox: vi.fn(),
  identifyIntegration: vi.fn(),
  runChannelHandler: vi.fn(),
  runFlowPostback: vi.fn().mockResolvedValue(undefined),
  setSmsOptIn: vi.fn().mockResolvedValue({ previous: true, current: false }),
  optOutSmsByPhone: vi.fn().mockResolvedValue([]),
  findSmsDirectMessage: vi.fn().mockResolvedValue(null),
  settleFailedOutgoingMessage: vi.fn().mockResolvedValue("removed"),
  recordOutgoingWebhookEvent: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/business", () => ({
  buildContext: vi.fn().mockResolvedValue({ workspaceId: "ws-1" }),
  conversationService: { markReadByContact: mocks.markReadByContact },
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

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: vi
    .fn()
    .mockResolvedValue({ findBySourceId: mocks.findBySourceId }),
  getSafeSinceTime: vi.fn(() => new Date(0)),
  contactInboxRepository: {
    findWithConversationAndContact: mocks.findContactInbox,
  },
}))

vi.mock("@chatbotx.io/event-bus", () => ({ emit: mocks.emit }))

vi.mock("@chatbotx.io/sdk", () => ({
  SdkException: class SdkException extends Error {},
  resolveSourceScopedIdentityMatch: async (
    identity: { sourceId: string },
    lookup: (where: { sourceId: string }) => Promise<unknown>,
  ) => {
    const row = await lookup({ sourceId: identity.sourceId })
    return row ? { row, matchedBy: "sourceId" as const } : undefined
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { messageStatus: "messageStatus" },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("../src/services/integrations", () => ({
  allIntegrations: {
    whatsapp: { runChannelHandler: mocks.runChannelHandler },
    sms: { runChannelHandler: mocks.runChannelHandler },
  },
  integrationService: {
    identifyInboxAndIntegrationAuthFromIdentifier: mocks.identifyIntegration,
  },
}))

vi.mock("../src/integration/handlers/flow", () => ({
  runFlowPostback: mocks.runFlowPostback,
}))

vi.mock("../src/chat/utils/sms-direct", () => ({
  findSmsDirectMessage: mocks.findSmsDirectMessage,
}))

vi.mock("../src/chat/handlers/send-message", () => ({
  recordOutgoingWebhookEvent: mocks.recordOutgoingWebhookEvent,
  settleFailedOutgoingMessage: mocks.settleFailedOutgoingMessage,
}))

const { handleMessageStatus } = await import(
  "../src/integration/handlers/message-status"
)

const createdAt = new Date("2026-11-18T08:00:00.000Z")

const storedMessage = (overrides: Record<string, unknown> = {}) => ({
  id: "msg-1",
  conversationId: "conv-1",
  messageType: "outgoing",
  createdAt,
  sourceId: "wamid-1",
  contentAttributes: {},
  ...overrides,
})

const failedStatus = (error: unknown = { message: "Recipient not on WA" }) =>
  handleMessageStatus({
    integrationType: "whatsapp",
    integrationIdentifier: "phone-number-1",
    payload: { messageId: "wamid-1", status: "failed", error },
  } as never)

describe("handleMessageStatus — a provider reports a send failed", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.identifyIntegration.mockResolvedValue({
      inbox: { id: "inbox-1", workspaceId: "ws-1", channel: "whatsapp" },
      integrationRow: { id: "integration-1" },
    })
    mocks.runChannelHandler.mockResolvedValue({
      contact: { sourceId: "contact-source-1" },
    })
    mocks.findContactInbox.mockResolvedValue({
      id: "ci-1",
      contactId: "contact-1",
      sourceId: "contact-source-1",
      lastMessageAt: null,
      conversation: { id: "conv-1", workspaceId: "ws-1" },
      contact: { id: "contact-1" },
    })
    mocks.findBySourceId.mockResolvedValue(storedMessage())
  })

  test("emits message:failed, then settles the message by the shared rule", async () => {
    await failedStatus()

    expect(mocks.emit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({ willRetry: false }),
    )
    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith({
      message: expect.objectContaining({ id: "msg-1" }),
      conversationId: "conv-1",
      workspaceId: "ws-1",
      errorMessage: "Recipient not on WA",
      silent: false,
    })
  })

  test("announces message_failed with the provider error, before the row is deleted", async () => {
    const order: string[] = []
    mocks.recordOutgoingWebhookEvent.mockImplementationOnce(() => {
      order.push("webhook")
      return Promise.resolve()
    })
    mocks.settleFailedOutgoingMessage.mockImplementationOnce(() => {
      order.push("settle")
      return Promise.resolve("removed")
    })
    const error = { code: 131_047, message: "Re-engagement" }

    await failedStatus(error)

    expect(order).toEqual(["webhook", "settle"])
    expect(mocks.recordOutgoingWebhookEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ id: "msg-1" }),
      }),
      { event: "failed", error },
      expect.any(Date),
    )
  })

  test("stamps message_failed with the provider's reported time", async () => {
    await handleMessageStatus({
      integrationType: "whatsapp",
      integrationIdentifier: "phone-number-1",
      payload: {
        messageId: "wamid-1",
        status: "failed",
        timestamp: 1_700_000_000,
        error: {},
      },
    } as never)

    const reported = new Date(1_700_000_000_000)
    expect(mocks.recordOutgoingWebhookEvent).toHaveBeenCalledWith(
      expect.anything(),
      { event: "failed", error: {} },
      reported,
    )
    expect(mocks.emit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({ occurredAt: reported }),
    )
  })

  test("stamps message_failed with now when the provider gives no time", async () => {
    vi.useFakeTimers()
    const now = new Date("2026-12-01T00:00:00.000Z")
    vi.setSystemTime(now)
    try {
      await failedStatus()
    } finally {
      vi.useRealTimers()
    }

    expect(mocks.recordOutgoingWebhookEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ event: "failed" }),
      now,
    )
  })

  test("announces nothing when the message is not found or is not ours", async () => {
    mocks.findBySourceId.mockResolvedValueOnce(undefined)
    await failedStatus()
    mocks.findBySourceId.mockResolvedValueOnce(
      storedMessage({ messageType: "incoming" }),
    )
    await failedStatus()

    expect(mocks.recordOutgoingWebhookEvent).not.toHaveBeenCalled()
  })

  test("announces message_read once for a read receipt of our message", async () => {
    await handleMessageStatus({
      integrationType: "whatsapp",
      integrationIdentifier: "phone-number-1",
      payload: {
        messageId: "wamid-1",
        status: "read",
        timestamp: 1_700_000_000,
      },
    } as never)

    expect(mocks.recordOutgoingWebhookEvent).toHaveBeenCalledTimes(1)
    expect(mocks.recordOutgoingWebhookEvent).toHaveBeenCalledWith(
      expect.anything(),
      { event: "read" },
      new Date(1_700_000_000_000),
    )
  })

  test.each([
    "read",
    "failed",
  ] as const)("clamps a future %s time to now", async (status) => {
    vi.useFakeTimers()
    const now = new Date("2026-12-01T00:00:00.000Z")
    vi.setSystemTime(now)
    try {
      await handleMessageStatus({
        integrationType: "whatsapp",
        integrationIdentifier: "phone-number-1",
        payload: {
          messageId: "wamid-1",
          status,
          timestamp: Math.floor(now.getTime() / 1000) + 3600,
          error: {},
        },
      } as never)
    } finally {
      vi.useRealTimers()
    }

    expect(mocks.recordOutgoingWebhookEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ event: status }),
      now,
    )
    if (status === "read") {
      expect(mocks.markReadByContact).toHaveBeenCalledWith(
        expect.objectContaining({ seenAt: now }),
      )
    }
  })

  test("falls back to a generic error text when the provider gives none", async () => {
    await failedStatus({})

    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        errorMessage: "The channel reported that the message was not delivered",
      }),
    )
  })

  test("settles a broadcast message silently", async () => {
    mocks.findBySourceId.mockResolvedValue(
      storedMessage({
        contentAttributes: { metadata: { type: "broadcast" } },
      }),
    )

    await failedStatus()

    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith(
      expect.objectContaining({ silent: true }),
    )
  })

  test("runs a template's Failed status branch before settling", async () => {
    mocks.findBySourceId.mockResolvedValue(
      storedMessage({
        contentAttributes: {
          type: "whatsapp_template",
          payload: {
            buttons: [{ id: "b-1", label: "Failed", postback: "flow:pb" }],
          },
        },
      }),
    )
    const order: string[] = []
    mocks.runFlowPostback.mockImplementationOnce(() => {
      order.push("postback")
      return Promise.resolve()
    })
    mocks.settleFailedOutgoingMessage.mockImplementationOnce(() => {
      order.push("settle")
      return Promise.resolve("removed")
    })

    await failedStatus()

    expect(order).toEqual(["postback", "settle"])
  })

  test("a status branch that throws leaves the message for the retry", async () => {
    mocks.findBySourceId.mockResolvedValue(
      storedMessage({
        contentAttributes: {
          type: "whatsapp_template",
          payload: {
            buttons: [{ id: "b-1", label: "Failed", postback: "flow:pb" }],
          },
        },
      }),
    )
    mocks.runFlowPostback.mockRejectedValueOnce(new Error("queue down"))

    await expect(failedStatus()).rejects.toThrow("queue down")
    expect(mocks.settleFailedOutgoingMessage).not.toHaveBeenCalled()
  })

  test("never settles a delivered message", async () => {
    await handleMessageStatus({
      integrationType: "whatsapp",
      integrationIdentifier: "phone-number-1",
      payload: { messageId: "wamid-1", status: "delivered" },
    } as never)

    expect(mocks.settleFailedOutgoingMessage).not.toHaveBeenCalled()
  })
})

describe("handleMessageStatus — Twilio 21610 carrier opt-out", () => {
  const smsFailed = (error: unknown, channel = "sms") => {
    mocks.identifyIntegration.mockResolvedValue({
      inbox: { id: "inbox-sms", workspaceId: "ws-1", channel },
      integrationRow: { id: "integration-sms" },
    })
    return handleMessageStatus({
      integrationType: channel,
      integrationIdentifier: "inbox-sms",
      payload: {
        messageId: "SM-1",
        status: "failed",
        timestamp: 1_760_000_000_000,
        error,
      },
    } as never)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.runChannelHandler.mockResolvedValue({
      contact: { sourceId: "+15551234567" },
    })
    mocks.findContactInbox.mockResolvedValue({
      id: "ci-1",
      contactId: "contact-1",
      sourceId: "+15551234567",
      lastMessageAt: null,
      conversation: { id: "conv-1", workspaceId: "ws-1" },
      contact: { id: "contact-1" },
    })
    mocks.findBySourceId.mockResolvedValue(storedMessage({ sourceId: "SM-1" }))
  })

  test("21610 failed status sets smsOptIn false and settles the outgoing message", async () => {
    await smsFailed({
      code: 21_610,
      message: "Attempt to send to unsubscribed",
    })

    expect(mocks.setSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
      value: false,
      source: "carrierOptOut",
    })
    expect(mocks.optOutSmsByPhone).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      phoneNumber: "+15551234567",
      source: "carrierOptOut",
    })
    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        errorMessage: "Attempt to send to unsubscribed",
      }),
    )
  })

  test("a direct SMS's status is found by its Twilio SID, not the phone", async () => {
    mocks.findSmsDirectMessage.mockResolvedValueOnce({
      workspaceId: "ws-1",
      contactInboxId: "ci-messenger",
    })
    mocks.findContactInbox.mockResolvedValueOnce({
      id: "ci-messenger",
      contactId: "contact-1",
      sourceId: "psid-1",
      lastMessageAt: null,
      conversation: { id: "conv-1", workspaceId: "ws-1" },
      contact: { id: "contact-1", workspaceId: "ws-1" },
    })

    await smsFailed({ code: 30_007, message: "Carrier violation" })

    expect(mocks.findSmsDirectMessage).toHaveBeenCalledWith("SM-1")
    expect(mocks.findContactInbox).toHaveBeenCalledTimes(1)
    expect(mocks.findContactInbox).toHaveBeenCalledWith({
      where: { id: "ci-messenger" },
    })
    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith(
      expect.objectContaining({ errorMessage: "Carrier violation" }),
    )
  })

  test("ignores a direct SMS mapping from another workspace", async () => {
    mocks.findSmsDirectMessage.mockResolvedValueOnce({
      workspaceId: "ws-other",
      contactInboxId: "ci-other",
    })

    await smsFailed({ code: 30_007, message: "Carrier violation" })

    expect(mocks.findContactInbox).not.toHaveBeenCalledWith({
      where: { id: "ci-other" },
    })
  })

  test("another failure code leaves consent unchanged", async () => {
    await smsFailed({ code: 30_007, message: "Carrier violation" })

    expect(mocks.setSmsOptIn).not.toHaveBeenCalled()
    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalled()
  })

  test("a 21610 code on a non-SMS channel leaves consent unchanged", async () => {
    mocks.findBySourceId.mockResolvedValue(storedMessage())
    await smsFailed({ code: 21_610, message: "x" }, "whatsapp")

    expect(mocks.setSmsOptIn).not.toHaveBeenCalled()
  })
})
