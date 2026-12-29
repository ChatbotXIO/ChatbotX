import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockEmit,
  mockResolveIntegrationContextFromContactInbox,
  mockRunChannelHandler,
  mockDbUpdate,
  mockUpdateSourceId,
  mockUpdateSendError,
  mockCreateMessageRepository,
  mockContactUnblockIfBlocked,
  mockRecordOutboundMessageSent,
  mockRecordSendFailure,
  mockChatQueueAdd,
  mockQueueWorkspaceRealtimeEvent,
  mockRecordPermanentGrant,
  mockMarkReadByOutbound,
  mockFindConversation,
  mockFindEmailReplyParent,
  mockRecordDelivered,
  mockPatchAttributes,
  mockAllIntegrations,
  mockFindSmsOptIn,
  mockMarkContactFailed,
  mockLogProviderError,
} = vi.hoisted(() => {
  const updateChain = {
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue(undefined),
  }

  const updateSourceId = vi.fn().mockResolvedValue(undefined)
  const updateSendError = vi.fn().mockResolvedValue(undefined)

  return {
    mockEmit: vi.fn().mockResolvedValue(undefined),
    mockResolveIntegrationContextFromContactInbox: vi.fn(),
    mockRunChannelHandler: vi
      .fn()
      .mockResolvedValue({ messageIds: ["mid-1"], sentCount: 1 }),
    mockDbUpdate: vi.fn().mockReturnValue(updateChain),
    mockUpdateSourceId: updateSourceId,
    mockUpdateSendError: updateSendError,
    mockCreateMessageRepository: vi.fn().mockResolvedValue({
      updateSourceId,
      updateSendError,
      findById: vi.fn().mockResolvedValue(null),
    }),
    mockContactUnblockIfBlocked: vi.fn().mockResolvedValue(null),
    mockRecordOutboundMessageSent: vi.fn().mockResolvedValue(undefined),
    mockRecordSendFailure: vi.fn().mockResolvedValue(undefined),
    mockChatQueueAdd: vi.fn().mockResolvedValue(undefined),
    mockQueueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
    mockRecordPermanentGrant: vi.fn().mockResolvedValue(undefined),
    mockMarkReadByOutbound: vi.fn().mockResolvedValue(true),
    mockFindConversation: vi.fn(),
    mockFindEmailReplyParent: vi.fn(),
    mockRecordDelivered: vi.fn().mockResolvedValue(true),
    mockPatchAttributes: vi.fn().mockResolvedValue({ id: "msg-1" }),
    mockAllIntegrations: {} as Record<string, { deliveryReceipts: boolean }>,
    mockFindSmsOptIn: vi.fn(),
    mockMarkContactFailed: vi.fn().mockResolvedValue(undefined),
    mockLogProviderError: vi.fn().mockResolvedValue(undefined),
  }
})

const mockSettleEvent = vi.fn().mockResolvedValue(undefined)
const mockRecordParticipantReply = vi.fn().mockResolvedValue(undefined)
const mockHardDelete = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ id: "removed" }]),
)

vi.mock("@chatbotx.io/analytics", () => ({
  commentAutomationAnalyticsService: { settleEvent: mockSettleEvent },
}))

const mockReconcileAccountSendBlocked = vi.hoisted(() => vi.fn())
vi.mock("../src/chat/handlers/account-send-blocked", () => ({
  reconcileAccountSendBlocked: mockReconcileAccountSendBlocked,
}))

const mockLikeIsLatest = vi.hoisted(() => vi.fn())
const mockChargeCommentActionOnce = vi.hoisted(() => vi.fn())
const mockSerializeLike = vi.hoisted(() => vi.fn())
const mockHasRoom = vi.hoisted(() => vi.fn())

vi.mock("@chatbotx.io/business", () => ({
  recordStoredMessageWebhookEventBestEffort: vi
    .fn()
    .mockResolvedValue(undefined),
  recordMessageWebhookEventBestEffort: vi.fn().mockResolvedValue(undefined),
  recordMessageWebhookEvent: vi.fn().mockResolvedValue(undefined),
  chargeCommentActionOnce: mockChargeCommentActionOnce,
  commentLikeFence: {
    isLatest: mockLikeIsLatest,
    serialize: mockSerializeLike,
  },
  messageUsageService: { hasRoom: mockHasRoom },
  contactActivityService: { recordDelivered: mockRecordDelivered },
  contactInboxService: {
    recordOutboundMessageSent: mockRecordOutboundMessageSent,
    recordSendFailure: mockRecordSendFailure,
  },
  contactService: {
    unblockIfBlocked: mockContactUnblockIfBlocked,
    findSmsOptIn: mockFindSmsOptIn,
  },
  broadcastService: { markContactFailed: mockMarkContactFailed },
  conversationParticipantService: { recordReply: mockRecordParticipantReply },
  conversationService: {
    findBy: mockFindConversation,
    findEmailReplyParent: mockFindEmailReplyParent,
    markReadByOutbound: mockMarkReadByOutbound,
  },
  publishWorkspaceRealtimeEvent: mockQueueWorkspaceRealtimeEvent,
  queueWorkspaceRealtimeEvent: mockQueueWorkspaceRealtimeEvent,
  messageService: {
    findWithAttachments: vi.fn().mockResolvedValue(null),
    hardDelete: mockHardDelete,
    patchAttributes: mockPatchAttributes,
    updateAttributes: vi.fn().mockResolvedValue(undefined),
    updateSendError: (input: {
      createdAt: Date
      id: string
      sendError: string | null
      workspaceId: string
    }) =>
      mockUpdateSendError(
        input.id,
        input.sendError,
        input.workspaceId,
        input.createdAt,
      ),
    updateSourceId: (input: {
      createdAt: Date
      id: string
      sourceId: string
      workspaceId: string
    }) =>
      mockUpdateSourceId(
        input.id,
        input.sourceId,
        input.workspaceId,
        input.createdAt,
      ),
  },
  whatsappCallPermissionService: {
    recordPermanentGrant: mockRecordPermanentGrant,
  },
  // These rows never observed conversation routing: the current row is the
  // job's row (the real service returns it without a query).
  threadControlService: {
    refreshForRouting: ({ contactInbox }: { contactInbox: unknown }) =>
      Promise.resolve(contactInbox),
  },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    update: mockDbUpdate,
  },
  eq: vi.fn((col: unknown, val: unknown) => ({ __eq: [col, val] })),
}))

vi.mock("@chatbotx.io/database/schema", () => {
  const schema = { pick: vi.fn(() => schema) }
  return {
    createSelectSchema: vi.fn(() => schema),
    integrationWebchatModel: {},
    messageModel: { id: "id", sourceId: "sourceId" },
    whatsappFlowModel: { id: "id", sourceId: "sourceId" },
  }
})

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: mockEmit,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: mockCreateMessageRepository,
}))

vi.mock("@chatbotx.io/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/sdk")>()
  return {
    ...actual,
    parseSdkError: vi.fn().mockResolvedValue({ message: "sdk error" }),
  }
})

// Feedback to the pacing state is covered in inbox-send-feedback.test.ts.
vi.mock("../src/chat/utils/inbox-send-feedback", () => ({
  withInboxSendFeedback: (_target: unknown, send: () => Promise<unknown>) =>
    send(),
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("../src/services/integrations", () => ({
  allIntegrations: mockAllIntegrations,
  resolveIntegrationContextFromContactInbox:
    mockResolveIntegrationContextFromContactInbox,
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  chatQueue: { add: mockChatQueueAdd },
}))

const mockReconcileChannelSendError = vi.hoisted(() =>
  vi.fn().mockResolvedValue(false),
)
vi.mock("../src/chat/handlers/channel-send-error-reconcilers", () => ({
  reconcileChannelSendError: mockReconcileChannelSendError,
}))

vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderErrorForChannel: mockLogProviderError,
}))

const { sendFlowStepToChannel, sendMessageToChannel } = await import(
  "../src/chat/handlers/send-message"
)
const { SMS_NOT_OPTED_IN_ERROR, SMS_NOT_OPTED_IN_REASON } = await import(
  "../src/chat/handlers/sms-opt-in-gate"
)
const { SmsNotOptedInError } = await import("@chatbotx.io/sdk")

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
}

const smsInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  channel: "sms",
  contactId: "contact-1",
  sourceId: "+15550001111",
  source: "sms",
}

const createdAt = new Date("2026-12-09T10:00:00.000Z")

const message = {
  id: "msg-sms",
  workspaceId: "ws-1",
  conversationId: "conv-1",
  contactInboxId: "ci-1",
  contentType: "text",
  messageType: "outgoing",
  senderType: "bot",
  text: "Hello",
  contentAttributes: {},
  createdAt,
} as never

const failedEmits = () =>
  mockEmit.mock.calls.filter((call: unknown[]) => call[0] === "message:failed")

const sendMessage = (extra: Record<string, unknown> = {}, channel = "sms") =>
  sendMessageToChannel(
    {
      conversation: conversation as never,
      contactInbox: { ...smsInbox, channel } as never,
      message,
      ...extra,
    },
    // A retry budget is still in hand: the gate must not use it.
    0,
    true,
  )

const sendStep = (channel = "sms") =>
  sendFlowStepToChannel({
    conversation: conversation as never,
    contactInbox: { ...smsInbox, channel } as never,
    flowId: "flow-1",
    step: {
      id: "step-1",
      stepType: "sendText",
      text: "hi",
      buttons: [],
    } as never,
    botSentAnalytics: {
      triggerHandler: "sendFlowStep",
      triggerType: "message_bot_sent_flow",
    },
  })

describe("SMS consent last-line gate", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveIntegrationContextFromContactInbox.mockResolvedValue({
      ctx: { workspaceId: "ws-1" },
      integration: { runChannelHandler: mockRunChannelHandler },
    })
    mockFindConversation.mockResolvedValue(conversation)
    mockRunChannelHandler.mockResolvedValue({
      messageIds: ["mid-1"],
      sentCount: 1,
    })
    mockFindSmsOptIn.mockResolvedValue(false)
  })

  test("flow sendText to a non-opted-in contact makes no Twilio call, removes the row and writes one Error Log entry", async () => {
    await expect(sendStep()).rejects.toBeInstanceOf(SmsNotOptedInError)
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
    expect(mockReconcileChannelSendError).not.toHaveBeenCalled()

    // The flow-step caller settles it through the shared helper.
    const { settleSmsNotOptedIn } = await import(
      "../src/chat/handlers/send-message"
    )
    await settleSmsNotOptedIn({
      message,
      conversation,
      contactInbox: smsInbox,
      isBulkOutbound: false,
    })
    expect(mockHardDelete).toHaveBeenCalledTimes(1)
    expect(mockHardDelete).toHaveBeenCalledWith({
      id: "msg-sms",
      workspaceId: "ws-1",
      createdAt,
      conversationId: "conv-1",
    })
    expect(mockLogProviderError).toHaveBeenCalledTimes(1)
    expect(mockLogProviderError).toHaveBeenCalledWith(
      "sms",
      expect.objectContaining({
        workspaceId: "ws-1",
        contactId: "contact-1",
        sourceId: "+15550001111",
        error: expect.objectContaining({ message: SMS_NOT_OPTED_IN_ERROR }),
      }),
    )
    expect(failedEmits()).toHaveLength(0)
    expect(mockMarkContactFailed).not.toHaveBeenCalled()
  })

  test("a message send is refused with no Twilio call, no retry and no message:failed", async () => {
    const result = await sendMessage()

    expect(result).toEqual({ messageIds: [], sentCount: 0 })
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
    expect(failedEmits()).toHaveLength(0)
    expect(mockReconcileChannelSendError).not.toHaveBeenCalled()
    expect(mockHardDelete).toHaveBeenCalledTimes(1)
    expect(mockLogProviderError).toHaveBeenCalledTimes(1)
  })

  test("an Inbox message is kept with the not-opted-in error", async () => {
    await sendMessage({ sendFrom: "inbox" })

    expect(mockHardDelete).not.toHaveBeenCalled()
    expect(mockUpdateSendError).toHaveBeenCalledWith(
      "msg-sms",
      SMS_NOT_OPTED_IN_ERROR,
      "ws-1",
      createdAt,
    )
  })

  test("an opted-in contact is sent to", async () => {
    mockFindSmsOptIn.mockResolvedValue(true)

    const result = await sendMessage()

    expect(result.sentCount).toBe(1)
    expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    expect(mockLogProviderError).not.toHaveBeenCalled()
  })

  test("another channel never reads consent", async () => {
    await sendMessage({}, "messenger")
    await sendStep("messenger")

    expect(mockFindSmsOptIn).not.toHaveBeenCalled()
    expect(mockRunChannelHandler).toHaveBeenCalledTimes(2)
  })

  test("re-reads smsOptIn uncached and blocks a job enqueued before STOP", async () => {
    // Opted in when the job was queued...
    mockFindSmsOptIn.mockResolvedValueOnce(true)
    await sendMessage()
    expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)

    // ...then the contact texts STOP: the very next send is refused.
    mockFindSmsOptIn.mockResolvedValueOnce(false)
    await sendMessage()
    expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    expect(mockFindSmsOptIn).toHaveBeenCalledTimes(2)
    expect(mockFindSmsOptIn).toHaveBeenLastCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
  })

  test("broadcast send: marks the recipient skipped, no Error Log, no message:failed", async () => {
    const result = await sendMessage({
      metadata: { type: "broadcast", broadcastId: "bc-1" },
      isBulkBroadcast: true,
    })

    expect(result).toEqual({ messageIds: [], sentCount: 0 })
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
    expect(mockMarkContactFailed).toHaveBeenCalledTimes(1)
    expect(mockMarkContactFailed).toHaveBeenCalledWith({
      broadcastId: "bc-1",
      contactId: "contact-1",
      reason: SMS_NOT_OPTED_IN_REASON,
    })
    expect(SMS_NOT_OPTED_IN_REASON).toBe("Skipped \u2013 not opted in to SMS")
    expect(mockLogProviderError).not.toHaveBeenCalled()
    expect(failedEmits()).toHaveLength(0)
  })

  test("a sequence-origin blocked send writes one Error Log row and does not mark a broadcast recipient", async () => {
    await sendMessage({
      metadata: { type: "sequenceSchedule", sequenceStepId: "st-1" },
      isBulkBroadcast: true,
    })

    expect(mockRunChannelHandler).not.toHaveBeenCalled()
    expect(mockLogProviderError).toHaveBeenCalledTimes(1)
    expect(mockLogProviderError).toHaveBeenCalledWith(
      "sms",
      expect.objectContaining({ workspaceId: "ws-1", contactId: "contact-1" }),
    )
    expect(mockMarkContactFailed).not.toHaveBeenCalled()
    expect(failedEmits()).toHaveLength(0)
  })
})
