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
  }
})

const mockTryMarkPrivateReply = vi.hoisted(() => vi.fn())
const mockClearPrivateReplyAttempt = vi.hoisted(() => vi.fn())
const mockRecordPrivateReplySource = vi.hoisted(() => vi.fn())
const mockFindWithAttachments = vi.hoisted(() => vi.fn())
const mockFindReviewForConversation = vi.hoisted(() => vi.fn())
const mockSettleEvent = vi.fn().mockResolvedValue(undefined)
const mockSettleModeration = vi.fn().mockResolvedValue(undefined)
const mockRecordParticipantReply = vi.fn().mockResolvedValue(undefined)
const mockFindContactInboxById = vi.hoisted(() => vi.fn())
const mockHardDelete = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ id: "removed" }]),
)

vi.mock("@chatbotx.io/analytics", () => ({
  commentAutomationAnalyticsService: {
    settleEvent: mockSettleEvent,
    settleModeration: mockSettleModeration,
  },
}))

const mockReconcileAccountSendBlocked = vi.hoisted(() => vi.fn())
vi.mock("../src/chat/handlers/account-send-blocked", () => ({
  reconcileAccountSendBlocked: mockReconcileAccountSendBlocked,
}))

// Feedback to the pacing state is covered in inbox-send-feedback.test.ts; here
// the send must simply run through it unchanged.
const mockWithInboxSendFeedback = vi.hoisted(() =>
  vi.fn((_target: unknown, send: () => Promise<unknown>) => send()),
)
vi.mock("../src/chat/utils/inbox-send-feedback", () => ({
  withInboxSendFeedback: mockWithInboxSendFeedback,
}))

const mockLikeIsLatest = vi.hoisted(() => vi.fn())
const mockChargeCommentActionOnce = vi.hoisted(() => vi.fn())
const mockSerializeLike = vi.hoisted(() => vi.fn())
const mockHasRoom = vi.hoisted(() => vi.fn())
const mockResolveChannelPost = vi.hoisted(() => vi.fn())

const mockRecordStoredWebhookEvent = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)
const mockFindIntelligenceMessage = vi.hoisted(() => vi.fn())
const mockStampIntelligenceAcceptance = vi.hoisted(() => vi.fn())
const mockAcceptIntelligence = vi.hoisted(() => vi.fn())
const mockIntelligenceActivation = vi.hoisted(() => vi.fn())
const mockEnqueueIntelligence = vi.hoisted(() => vi.fn())
const mockEnqueueIntelligenceAcceptance = vi.hoisted(() => vi.fn())

vi.mock("@chatbotx.io/business", () => ({
  conversationIntelligenceService: {
    accept: mockAcceptIntelligence,
    activation: mockIntelligenceActivation,
  },
  recordStoredMessageWebhookEventBestEffort: mockRecordStoredWebhookEvent,
  recordMessageWebhookEventBestEffort: vi.fn().mockResolvedValue(undefined),
  recordMessageWebhookEvent: vi.fn().mockResolvedValue(undefined),
  // No page has helper accounts here: every comment call keeps the page token.
  facebookPageHelperAccountService: {
    findSendSettings: vi.fn(() => Promise.resolve(null)),
  },
  classifyHelperFailure: vi.fn(() => null),
  NO_USABLE_HELPER_ACCOUNT_CODE: "noUsableHelperAccount",
  chargeCommentActionOnce: mockChargeCommentActionOnce,
  commentLikeFence: {
    isLatest: mockLikeIsLatest,
    serialize: mockSerializeLike,
  },
  messageUsageService: { hasRoom: mockHasRoom },
  channelPostShareService: { resolveForSend: mockResolveChannelPost },
  contactActivityService: {
    recordDelivered: mockRecordDelivered,
    recordPrivateReplySource: mockRecordPrivateReplySource,
  },
  contactInboxService: {
    findByIdForWorkspace: mockFindContactInboxById,
    recordOutboundMessageSent: mockRecordOutboundMessageSent,
    recordSendFailure: mockRecordSendFailure,
  },
  contactService: { unblockIfBlocked: mockContactUnblockIfBlocked },
  conversationParticipantService: { recordReply: mockRecordParticipantReply },
  conversationService: {
    findBy: mockFindConversation,
    findEmailReplyParent: mockFindEmailReplyParent,
    markReadByOutbound: mockMarkReadByOutbound,
    tryMarkPrivateReply: mockTryMarkPrivateReply,
    clearPrivateReplyAttempt: mockClearPrivateReplyAttempt,
  },
  publishWorkspaceRealtimeEvent: mockQueueWorkspaceRealtimeEvent,
  queueWorkspaceRealtimeEvent: mockQueueWorkspaceRealtimeEvent,
  reviewService: {
    findForConversationSource: mockFindReviewForConversation,
  },
  messageService: {
    findById: mockFindIntelligenceMessage,
    stampIntelligenceAcceptance: mockStampIntelligenceAcceptance,
    findWithAttachments: mockFindWithAttachments,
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
  enqueueConversationIntelligence: mockEnqueueIntelligence,
  enqueueIntelligenceAcceptance: mockEnqueueIntelligenceAcceptance,
}))

const {
  changeMessageStateOnChannel,
  deleteMessageFromChannel,
  editMessageFromChannel,
  sendFlowStepToChannel,
  sendTypingToChannel,
  sendMessageToChannel,
  settleFailedOutgoingMessage,
  settleFailedTemplateMessage,
} = await import("../src/chat/handlers/send-message")
const { ChannelError, ChannelErrorCategory } = await import("@chatbotx.io/sdk")
const { logger } = await import("../src/lib/logger")

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
}

const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  channel: "messenger",
  contactId: "contact-1",
  sourceId: "psid-1",
  source: "messenger",
}

const isBotSentDashboardCall = (call: unknown[]) => {
  if (call[0] !== "analytics:dashboard") {
    return false
  }

  const payload = call[1]
  return (
    typeof payload === "object" &&
    payload !== null &&
    "eventType" in payload &&
    payload.eventType === "message:bot_sent"
  )
}

describe("chat send-message handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindIntelligenceMessage.mockReset().mockResolvedValue(null)
    mockStampIntelligenceAcceptance.mockReset()
    mockAcceptIntelligence.mockReset()
    mockIntelligenceActivation
      .mockReset()
      .mockResolvedValue({ enabled: true, enabledAt: new Date(0) })
    mockEnqueueIntelligence.mockReset()
    mockEnqueueIntelligenceAcceptance.mockReset()
    mockRunChannelHandler.mockResolvedValue({
      messageIds: ["mid-1"],
      sentCount: 1,
    })
    mockContactUnblockIfBlocked.mockResolvedValue(null)
    mockMarkReadByOutbound.mockResolvedValue(true)
    mockResolveIntegrationContextFromContactInbox.mockResolvedValue({
      ctx: { workspaceId: "ws-1" },
      integration: {
        runChannelHandler: mockRunChannelHandler,
      },
    })
    mockFindConversation.mockResolvedValue(conversation)
    mockRecordDelivered.mockResolvedValue(true)
    mockFindWithAttachments.mockResolvedValue(null)
    mockTryMarkPrivateReply.mockResolvedValue(true)
    mockClearPrivateReplyAttempt.mockResolvedValue(undefined)
    mockRecordPrivateReplySource.mockResolvedValue(undefined)
    for (const key of Object.keys(mockAllIntegrations)) {
      delete mockAllIntegrations[key]
    }
  })

  describe("last delivered", () => {
    const textMessage = (overrides: Record<string, unknown> = {}) =>
      ({
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        text: "hello",
        ...overrides,
      }) as never

    test("records a successful send as delivered on a channel without receipts", async () => {
      mockAllIntegrations.messenger = { deliveryReceipts: false }

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage(),
      })

      expect(mockRecordDelivered).toHaveBeenCalledWith({
        records: [{ contactId: "contact-1", deliveredAt: expect.any(Date) }],
        workspaceId: "ws-1",
      })
    })

    test("runs the provider call through the inbox send feedback, which sees the inbox it goes to", async () => {
      mockAllIntegrations.messenger = { deliveryReceipts: false }

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage(),
      })

      expect(mockWithInboxSendFeedback).toHaveBeenCalledTimes(1)
      expect(mockWithInboxSendFeedback).toHaveBeenCalledWith(
        contactInbox,
        expect.any(Function),
      )
    })

    test("records nothing when the channel accepted no message (sentCount 0)", async () => {
      mockAllIntegrations.messenger = { deliveryReceipts: false }
      mockRunChannelHandler.mockResolvedValueOnce({
        messageIds: [],
        sentCount: 0,
      })

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage(),
      })

      expect(mockRecordDelivered).not.toHaveBeenCalled()
    })

    test("leaves a channel that reports receipts to the delivered listener", async () => {
      mockAllIntegrations.messenger = { deliveryReceipts: true }

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage(),
      })

      expect(mockRecordDelivered).not.toHaveBeenCalled()
    })

    test("records nothing for a channel that is not registered", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage(),
      })

      expect(mockRecordDelivered).not.toHaveBeenCalled()
    })

    test("does not record a public comment reply, but records a private reply", async () => {
      mockAllIntegrations.messenger = { deliveryReceipts: false }

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage({
          type: "comment",
          contentAttributes: {},
          createdAt: new Date(),
        }),
      })
      expect(mockRecordDelivered).not.toHaveBeenCalled()

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage({
          type: "comment",
          contentAttributes: { isPrivateReply: true },
          createdAt: new Date(),
        }),
      })
      expect(mockRecordDelivered).toHaveBeenCalledTimes(1)
    })

    test("never fails or retries the send when recording fails", async () => {
      mockAllIntegrations.messenger = { deliveryReceipts: false }
      mockRecordDelivered.mockRejectedValue(new Error("db down"))

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: textMessage(),
        }),
      ).resolves.not.toThrow()
      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
      expect(logger.warn).toHaveBeenCalled()
    })

    test("records nothing when the send fails", async () => {
      mockAllIntegrations.messenger = { deliveryReceipts: false }
      mockRunChannelHandler.mockRejectedValueOnce(new Error("boom"))

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage(),
      }).catch(() => undefined)

      expect(mockRecordDelivered).not.toHaveBeenCalled()
    })
  })

  describe("email threading (smtp)", () => {
    const smtpInbox = { ...contactInbox, channel: "smtp" }
    const outgoing = (contentAttributes?: Record<string, unknown>) =>
      ({
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
        contentAttributes,
      }) as never
    const sentMessage = () =>
      mockRunChannelHandler.mock.calls[0]?.[2].data.message

    beforeEach(() => {
      mockFindEmailReplyParent.mockResolvedValue(undefined)
    })

    test("attaches the last inbound email's thread headers to the outgoing message", async () => {
      mockFindEmailReplyParent.mockResolvedValue({
        subject: "Order 1234",
        messageId: "<in@example.com>",
      })

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: smtpInbox as never,
        message: outgoing({ keep: true }),
      })

      expect(mockFindEmailReplyParent).toHaveBeenCalledWith({
        conversation,
        contactInboxId: "ci-1",
        replyToMessageId: undefined,
      })
      expect(sentMessage().contentAttributes).toEqual({
        keep: true,
        email: { subject: "Order 1234", messageId: "<in@example.com>" },
      })
    })

    test("an explicit subject on the outgoing message wins over the inherited one", async () => {
      mockFindEmailReplyParent.mockResolvedValue({
        subject: "Order 1234",
        messageId: "<in@example.com>",
      })

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: smtpInbox as never,
        message: outgoing({ email: { subject: "Custom subject" } }),
      })

      expect(sentMessage().contentAttributes.email).toEqual({
        subject: "Custom subject",
        messageId: "<in@example.com>",
      })
    })

    test("sends a fresh outreach unchanged when the conversation has no inbound email", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: smtpInbox as never,
        message: outgoing(),
      })

      expect(sentMessage().contentAttributes).toBeUndefined()
    })

    test("hands SMTP the thread id only for an outreach thread we opened", async () => {
      await sendMessageToChannel({
        conversation: {
          ...conversation,
          sourceId: "email:<customer@example.com>",
          additionalAttributes: null,
        } as never,
        contactInbox: smtpInbox as never,
        message: outgoing(),
      })
      expect(
        mockRunChannelHandler.mock.calls.at(-1)?.[2].data.contact
          .sourceConversationId,
      ).toBeNull()

      await sendMessageToChannel({
        conversation: {
          ...conversation,
          sourceId: "email:<out@acme.test>",
          additionalAttributes: {
            channelConversationId: "email:<out@acme.test>",
          },
        } as never,
        contactInbox: smtpInbox as never,
        message: outgoing(),
      })
      expect(
        mockRunChannelHandler.mock.calls.at(-1)?.[2].data.contact
          .sourceConversationId,
      ).toBe("email:<out@acme.test>")
    })

    test("does not look up an email thread for other channels", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing(),
      })

      expect(mockFindEmailReplyParent).not.toHaveBeenCalled()
    })

    const flowSend = (inbox: unknown) =>
      sendFlowStepToChannel({
        conversation: conversation as never,
        contactInbox: inbox as never,
        flowId: "flow-1",
        step: {
          id: "step-1",
          nodeId: "node-1",
          stepType: "sendText",
          text: "hello",
        } as never,
        botSentAnalytics: {
          triggerHandler: "sendFlowStepToChannel",
          triggerType: "message_bot_sent_flow_step_channel",
        },
      })

    test("passes the last inbound email's thread to a flow step send", async () => {
      const thread = { subject: "Order 1234", messageId: "<in@example.com>" }
      mockFindEmailReplyParent.mockResolvedValue(thread)

      await flowSend(smtpInbox)

      expect(mockFindEmailReplyParent).toHaveBeenCalledWith({
        conversation,
        contactInboxId: "ci-1",
      })
      expect(mockRunChannelHandler).toHaveBeenCalledWith(
        "message",
        "sendFlowStep",
        expect.objectContaining({
          data: expect.objectContaining({ emailThread: thread }),
        }),
      )
    })

    test("does not look up an email thread for a flow step on other channels", async () => {
      await flowSend(contactInbox)

      expect(mockFindEmailReplyParent).not.toHaveBeenCalled()
      expect(mockRunChannelHandler.mock.calls[0]?.[2].data.emailThread).toBe(
        undefined,
      )
    })
  })

  describe("manual-send contact inbox refresh", () => {
    const manualMessage = {
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contentType: "text",
      messageType: "outgoing",
      senderType: "user",
      text: "hello",
    } as never
    const DAY_MS = 24 * 60 * 60 * 1000
    const whatsappInbox = (ageMs: number) =>
      ({
        ...contactInbox,
        channel: "whatsapp",
        lastIncomingMessageAt: new Date(Date.now() - ageMs),
      }) as never

    beforeEach(() => {
      mockFindContactInboxById.mockReset()
    })

    test("re-reads a closed window and passes the fresh timestamp", async () => {
      const fresh = new Date()
      mockFindContactInboxById.mockResolvedValue({
        lastIncomingMessageAt: fresh,
      })

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: whatsappInbox(2 * DAY_MS),
        message: manualMessage,
        sendFrom: "inbox",
      })

      expect(mockFindContactInboxById).toHaveBeenCalledOnce()
      expect(
        mockRunChannelHandler.mock.calls[0]?.[2].data.contact,
      ).toMatchObject({ lastIncomingMessageAt: fresh })
    })

    test("does not re-read an open window", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: whatsappInbox(DAY_MS / 2),
        message: manualMessage,
        sendFrom: "inbox",
      })

      expect(mockFindContactInboxById).not.toHaveBeenCalled()
    })

    test("does not re-read for automation sends", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: whatsappInbox(2 * DAY_MS),
        message: manualMessage,
      })

      expect(mockFindContactInboxById).not.toHaveBeenCalled()
    })
  })

  test("passes sendFrom to sendMessage channel handler", async () => {
    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
      } as never,
      sendFrom: "inbox",
    })

    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "message",
      "sendMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          sendFrom: "inbox",
        }),
      }),
    )
    expect(mockRecordOutboundMessageSent).toHaveBeenCalledWith({
      contactInboxId: "ci-1",
      contactId: "contact-1",
      workspaceId: "ws-1",
      at: expect.any(Date),
    })
    expect(mockEmit.mock.calls.filter(isBotSentDashboardCall)).toHaveLength(0)
  })

  test("persists provider message id as sourceId for a bot outgoing message", async () => {
    // Regression: bot/agent outgoing messages were saved with sourceId=null, so
    // the channel's echo webhook (createOrUpdate → findBySourceId) could not
    // dedup against them and re-inserted a duplicate row during coexist sync.
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["wamid.echo-1"],
      sentCount: 1,
    })

    const createdAt = new Date("2026-07-09T08:37:21.108Z")

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-bot-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "automated reply",
        createdAt,
      } as never,
    })

    expect(mockUpdateSourceId).toHaveBeenCalledWith(
      "msg-bot-1",
      "wamid.echo-1",
      "ws-1",
      createdAt,
    )
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: createdAt,
      silent: false,
    })
  })

  test("does not mark the conversation read when the channel accepts no messages", async () => {
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: [],
      sentCount: 0,
    })

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-zero",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "not delivered",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  test("does not mark the conversation read for a public comment reply", async () => {
    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-comment-public",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "public reply",
        type: "comment",
        contentAttributes: {},
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  test("marks the DM conversation read for a delivered private comment reply", async () => {
    const createdAt = new Date("2026-07-09T08:37:21.108Z")

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-comment-private",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "private reply",
        type: "comment",
        contentAttributes: { isPrivateReply: true },
        createdAt,
      } as never,
    })

    expect(mockMarkReadByOutbound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: createdAt,
      silent: false,
    })
  })

  // The option means "the bot's own messages count as read"; a broadcast is a
  // bot message like any other, so excluding it would leave every recipient
  // conversation bold with the option on.
  test("marks a broadcast send read without a realtime conversation update", async () => {
    await sendMessageToChannel({
      conversation: conversation as never,
      isBulkBroadcast: true,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-broadcast",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "broadcast",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
      metadata: {
        type: "broadcast",
        broadcastId: "broadcast-1",
        contactInboxId: "ci-1",
      },
    })

    expect(mockMarkReadByOutbound).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        readAt: new Date("2026-07-09T08:37:21.108Z"),
        silent: true,
      }),
    )
  })

  test("swallows and logs mark-read failures after a delivered send", async () => {
    const error = new Error("database unavailable")
    const createdAt = new Date("2026-07-09T08:37:21.108Z")
    mockMarkReadByOutbound.mockRejectedValueOnce(error)

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-mark-read-failure",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "bot",
          sourceId: null,
          text: "delivered",
          createdAt,
        } as never,
      }),
    ).resolves.toEqual({ messageIds: ["mid-1"], sentCount: 1 })

    expect(logger.warn).toHaveBeenCalledWith(
      {
        err: error,
        workspaceId: "ws-1",
        conversationId: "conv-1",
        inboxId: "inbox-1",
        readAt: createdAt,
        silent: false,
      },
      "markReadByOutbound after a delivered send failed",
    )
  })

  test("emits one bot-sent dashboard event per accepted provider message", async () => {
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["m1", "m2", "m3"],
      sentCount: 3,
    })

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-bot-multi",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "automated reply",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    const botSentCalls = mockEmit.mock.calls.filter(isBotSentDashboardCall)

    expect(botSentCalls).toHaveLength(3)
    expect(botSentCalls).toEqual(
      expect.arrayContaining([
        [
          "analytics:dashboard",
          expect.objectContaining({
            eventType: "message:bot_sent",
            metadata: expect.objectContaining({
              triggerContext: expect.objectContaining({
                triggerHandler: "sendMessageToChannel",
                triggerType: "message_bot_sent_channel",
              }),
              sentPayload: {
                index: 0,
                count: 3,
                providerMessageId: "m1",
              },
            }),
          }),
        ],
      ]),
    )
  })

  test("does not emit bot-sent dashboard events for zero-send results", async () => {
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: [],
      sentCount: 0,
    })

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-bot-zero",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "automated reply",
      } as never,
    })

    expect(mockEmit.mock.calls.filter(isBotSentDashboardCall)).toHaveLength(0)
  })

  describe("human-sent dashboard events", () => {
    const outgoing = (overrides: Record<string, unknown>) =>
      ({
        id: "msg-human-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        senderId: "admin-1",
        sourceId: null,
        text: "hello from an agent",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
        ...overrides,
      }) as never

    const humanSentCalls = () =>
      mockEmit.mock.calls.filter(
        (call) =>
          call[0] === "analytics:dashboard" &&
          (call[1] as { eventType?: string }).eventType ===
            "message:human_sent",
      )

    test("emits one human-sent event per accepted part with admin, channel, inbox and a stable id", async () => {
      mockRunChannelHandler.mockResolvedValueOnce({
        messageIds: ["m1", "m2"],
        sentCount: 2,
      })

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({}),
      })

      const calls = humanSentCalls()
      expect(calls).toHaveLength(2)
      expect(calls.map((call) => call[1])).toEqual([
        expect.objectContaining({
          adminId: "admin-1",
          senderType: "human",
          channel: "messenger",
          inboxId: "inbox-1",
          contactId: "contact-1",
          eventId: "msg-human-1:0",
          occurredAt: new Date("2026-07-09T08:37:21.108Z"),
        }),
        expect.objectContaining({
          eventId: "msg-human-1:1",
          occurredAt: new Date("2026-07-09T08:37:21.108Z"),
        }),
      ])
      expect(mockEmit.mock.calls.filter(isBotSentDashboardCall)).toHaveLength(0)
    })

    test("re-running the same message yields the same logical ids", async () => {
      const message = outgoing({})
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message,
      })
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message,
      })

      const ids = humanSentCalls().map(
        (call) => (call[1] as { eventId: string }).eventId,
      )
      expect(ids).toEqual(["msg-human-1:0", "msg-human-1:0"])
    })

    test.each([
      "api",
      "system",
      "contact",
    ] as const)("emits no human-sent event for a %s sender", async (senderType) => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({ senderType }),
      })

      expect(humanSentCalls()).toHaveLength(0)
    })

    test("records the member as a participant at the message time", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({}),
      })

      expect(mockRecordParticipantReply).toHaveBeenCalledExactlyOnceWith({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        userId: "admin-1",
        at: new Date("2026-07-09T08:37:21.108Z"),
      })
    })

    test("a private reply records the participant against the message's own conversation", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({ conversationId: "dm-conv-9" }),
      })

      expect(mockRecordParticipantReply).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: "dm-conv-9" }),
      )
    })

    test.each([
      "api",
      "system",
      "contact",
    ] as const)("records no participant for a %s sender", async (senderType) => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({ senderType }),
      })

      expect(mockRecordParticipantReply).not.toHaveBeenCalled()
    })

    test("records no participant for a user message without a sender id", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({ senderId: null }),
      })

      expect(mockRecordParticipantReply).not.toHaveBeenCalled()
    })

    test("records no participant when the channel send fails", async () => {
      mockRunChannelHandler.mockRejectedValueOnce(new Error("channel down"))

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({}),
      }).catch(() => undefined)

      expect(mockRecordParticipantReply).not.toHaveBeenCalled()
    })

    test("still emits the human-sent analytics when recording the participant rejects", async () => {
      mockRecordParticipantReply.mockRejectedValueOnce(new Error("db down"))

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: outgoing({}),
        }),
      ).resolves.toEqual(expect.objectContaining({ sentCount: 1 }))

      expect(humanSentCalls()).toHaveLength(1)
    })

    test("records the participant even when the human-sent analytics emit rejects", async () => {
      mockEmit.mockImplementation((type: string) =>
        type === "analytics:dashboard"
          ? Promise.reject(new Error("redis unavailable"))
          : Promise.resolve(undefined),
      )

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: outgoing({}),
        }),
      ).resolves.toEqual(expect.objectContaining({ sentCount: 1 }))

      expect(humanSentCalls().length).toBeGreaterThan(0)
      expect(mockRecordParticipantReply).toHaveBeenCalledOnce()
      mockEmit.mockReset()
    })

    test("a re-run of the same message records the same participant time", async () => {
      const message = outgoing({})
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message,
      })
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message,
      })

      const [first, second] = mockRecordParticipantReply.mock.calls
      expect(first).toEqual(second)
    })

    test("emits nothing for a user message without a sender id", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({ senderId: null }),
      })

      expect(humanSentCalls()).toHaveLength(0)
    })

    test("emits nothing when the channel send fails", async () => {
      mockRunChannelHandler.mockRejectedValueOnce(new Error("channel down"))

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing({}),
      }).catch(() => undefined)

      expect(humanSentCalls()).toHaveLength(0)
    })

    test("does not retry the send when the human-sent emit rejects", async () => {
      mockEmit.mockImplementationOnce((type: string) =>
        type === "analytics:dashboard"
          ? Promise.reject(new Error("redis unavailable"))
          : Promise.resolve(undefined),
      )

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: outgoing({}),
        }),
      ).resolves.toEqual({ messageIds: ["mid-1"], sentCount: 1 })
      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    })
  })

  test("does not retry the send when the bot-sent analytics emit rejects", async () => {
    // Regression: the message is already live on the channel at this point —
    // a rejected analytics emit must be swallowed, not rethrown, or BullMQ
    // redelivers the job and the channel handler runs again, sending the
    // same message twice.
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["mid-1"],
      sentCount: 1,
    })
    mockEmit.mockImplementationOnce((type: string) => {
      if (type === "analytics:dashboard") {
        return Promise.reject(new Error("redis unavailable"))
      }
      return Promise.resolve(undefined)
    })

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-bot-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "bot",
          sourceId: null,
          text: "automated reply",
          createdAt: new Date("2026-07-09T08:37:21.108Z"),
        } as never,
      }),
    ).resolves.toEqual({ messageIds: ["mid-1"], sentCount: 1 })

    expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    expect(mockEmit).not.toHaveBeenCalledWith(
      "message:failed",
      expect.anything(),
    )
  })

  test("a bookkeeping failure before the stats does not skip counting a delivered bot message", async () => {
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["mid-1"],
      sentCount: 1,
    })
    mockRecordOutboundMessageSent.mockRejectedValueOnce(new Error("db down"))

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-bot-2",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "bot",
          sourceId: null,
          text: "automated reply",
          createdAt: new Date("2026-07-09T08:37:21.108Z"),
        } as never,
      }),
    ).resolves.toEqual({ messageIds: ["mid-1"], sentCount: 1 })

    expect(mockEmit.mock.calls.some(isBotSentDashboardCall)).toBe(true)
  })

  test("does not retry the send when persisting a comment reply's sourceId fails", async () => {
    // Regression: the reply is already live on the channel at this point — a
    // thrown error here must be swallowed, not rethrown, or BullMQ redelivers
    // the job and sendComment fires again, posting a second duplicate reply.
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["reply-1"],
      sentCount: 1,
    })
    mockUpdateSourceId.mockRejectedValueOnce(new Error("shard write failed"))

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-comment-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "comment reply",
          type: "comment",
          parentId: "parent-1",
          createdAt: new Date("2026-07-09T08:37:21.108Z"),
        } as never,
      }),
    ).resolves.toEqual({ messageIds: ["reply-1"], sentCount: 1 })

    expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
  })

  test("auto-unblocks after a successful non-comment send", async () => {
    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
      } as never,
    })

    expect(mockContactUnblockIfBlocked).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
  })

  test("does not auto-unblock after a comment reply send", async () => {
    const createdAt = new Date("2026-01-04T03:04:05.000Z")
    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-comment-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "comment reply",
        type: "comment",
        createdAt,
      } as never,
    })

    expect(mockContactUnblockIfBlocked).not.toHaveBeenCalled()
    expect(mockRecordOutboundMessageSent).toHaveBeenCalledWith({
      contactInboxId: "ci-1",
      contactId: "contact-1",
      workspaceId: "ws-1",
      at: createdAt,
    })
  })

  test("does not update sourceId when the channel returns no provider id", async () => {
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: [],
      sentCount: 0,
    })

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-bot-2",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        sourceId: null,
        text: "automated reply",
      } as never,
    })

    expect(mockUpdateSourceId).not.toHaveBeenCalled()
    expect(mockEmit.mock.calls.filter(isBotSentDashboardCall)).toHaveLength(0)
  })

  describe("hands the broadcast metadata to the account-block reconciler", () => {
    const metadata = { type: "broadcast", broadcastId: "b-1" }

    test("when sendMessageToChannel's send is refused", async () => {
      mockReconcileAccountSendBlocked.mockResolvedValue(false)
      mockRunChannelHandler.mockRejectedValueOnce(new Error("blocked"))

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "bot",
          text: "hello",
          createdAt: new Date("2026-09-15T06:11:52.105Z"),
        } as never,
        metadata: metadata as never,
      }).catch(() => undefined)

      expect(mockReconcileAccountSendBlocked).toHaveBeenCalledWith(
        expect.objectContaining({ metadata }),
      )
    })

    test("when sendFlowStepToChannel's send is refused", async () => {
      mockReconcileAccountSendBlocked.mockResolvedValue(false)
      mockRunChannelHandler.mockRejectedValueOnce(new Error("blocked"))

      await sendFlowStepToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        flowId: "flow-1",
        step: {
          id: "step-1",
          nodeId: "node-1",
          stepType: "sendText",
          text: "hello",
        } as never,
        metadata: metadata as never,
        botSentAnalytics: {
          triggerHandler: "sendFlowStepToChannel",
          triggerType: "message_bot_sent_flow_step_channel",
        },
      }).catch(() => undefined)

      expect(mockReconcileAccountSendBlocked).toHaveBeenCalledWith(
        expect.objectContaining({ metadata }),
      )
    })
  })

  test("passes sendFrom to sendFlowStep channel handler", async () => {
    await sendFlowStepToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      flowId: "flow-1",
      step: {
        id: "step-1",
        nodeId: "node-1",
        stepType: "sendText",
        text: "hello",
      } as never,
      sendFrom: "inbox",
      botSentAnalytics: {
        triggerHandler: "sendFlowStepToChannel",
        triggerType: "message_bot_sent_flow_step_channel",
      },
    })

    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "message",
      "sendFlowStep",
      expect.objectContaining({
        data: expect.objectContaining({
          sendFrom: "inbox",
        }),
      }),
    )
    expect(mockRecordOutboundMessageSent).toHaveBeenCalledWith({
      contactInboxId: "ci-1",
      contactId: "contact-1",
      workspaceId: "ws-1",
      at: expect.any(Date),
    })
  })

  test("a member-initiated flow-step send is a human message, with or without a message id", async () => {
    const step = {
      id: "step-1",
      nodeId: "node-1",
      stepType: "sendText",
      text: "hello",
    } as never
    const sentAt = new Date("2026-07-09T08:37:21.108Z")
    const humanCalls = () =>
      mockEmit.mock.calls
        .filter(
          (call) =>
            call[0] === "analytics:dashboard" &&
            (call[1] as { eventType?: string }).eventType ===
              "message:human_sent",
        )
        .map(([, payload]) => payload as Record<string, unknown>)

    await sendFlowStepToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      flowId: "",
      step,
      messageId: "msg-9",
      botSentAnalytics: { triggerHandler: "t", triggerType: "t" },
      humanSender: { adminId: "admin-1", occurredAt: sentAt },
    })
    await sendFlowStepToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      flowId: "",
      step,
      botSentAnalytics: { triggerHandler: "t", triggerType: "t" },
      humanSender: { adminId: "admin-1", occurredAt: sentAt },
    })

    const [withId, withoutId] = humanCalls()
    expect(withId).toMatchObject({
      adminId: "admin-1",
      eventId: "msg-9:0",
      occurredAt: sentAt,
    })
    expect(withoutId).toMatchObject({ adminId: "admin-1", occurredAt: sentAt })
    expect(withoutId).not.toHaveProperty("eventId")
    expect(mockEmit.mock.calls.filter(isBotSentDashboardCall)).toHaveLength(0)
    expect(mockRecordParticipantReply).toHaveBeenCalledTimes(2)
    expect(mockRecordParticipantReply).toHaveBeenCalledWith({
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      userId: "admin-1",
      at: sentAt,
    })
  })

  test("emits flow-step bot events using supplied trigger metadata", async () => {
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["p1", "p2"],
      sentCount: 2,
    })

    await sendFlowStepToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      flowId: "flow-1",
      step: {
        id: "step-1",
        nodeId: "node-1",
        stepType: "sendText",
        text: "hello",
      } as never,
      botSentAnalytics: {
        triggerHandler: "customFlowHandler",
        triggerType: "custom_flow_trigger",
      },
    })

    const botSentCalls = mockEmit.mock.calls.filter(isBotSentDashboardCall)

    expect(botSentCalls).toHaveLength(2)
    expect(botSentCalls[0][1]).toEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          triggerContext: expect.objectContaining({
            triggerHandler: "customFlowHandler",
            triggerType: "custom_flow_trigger",
          }),
          sentPayload: {
            index: 0,
            count: 2,
            providerMessageId: "p1",
          },
        }),
      }),
    )
  })

  test("still returns the send result when the flow-step bot-sent analytics emit rejects", async () => {
    // Same regression as sendMessageToChannel: the flow step already landed
    // on the channel, so a failing analytics emit must not surface as an
    // error the caller (sendFlowStep) could mistake for a failed send.
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["p1"],
      sentCount: 1,
    })
    mockEmit.mockImplementationOnce((type: string) => {
      if (type === "analytics:dashboard") {
        return Promise.reject(new Error("redis unavailable"))
      }
      return Promise.resolve(undefined)
    })

    await expect(
      sendFlowStepToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        flowId: "flow-1",
        step: {
          id: "step-1",
          nodeId: "node-1",
          stepType: "sendText",
          text: "hello",
        } as never,
        botSentAnalytics: {
          triggerHandler: "customFlowHandler",
          triggerType: "custom_flow_trigger",
        },
      }),
    ).resolves.toEqual({ messageIds: ["p1"], sentCount: 1 })
  })

  // `errorData` is whatever `parseSdkError` produced and carries no stack, so
  // unless the frames are captured here — while the thrown value is still in
  // hand — `ErrorLog.stackTrace` is NULL for every outbound send failure, the
  // densest write path in the system.
  test("emits the thrown error's stack frames alongside the failure", async () => {
    const error = new ChannelError(
      "expired human agent window",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { code: "messenger_human_agent_window_expired" },
    )
    mockRunChannelHandler.mockRejectedValueOnce(error)

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    const failed = mockEmit.mock.calls.find(
      (call: unknown[]) => call[0] === "message:failed",
    )
    const errorStack = (failed?.[1] as { errorStack?: string }).errorStack

    expect(errorStack).toEqual(expect.stringContaining("    at "))
    // Frames only: the message lives in `errorData`, not stored twice.
    expect(errorStack).not.toContain("expired human agent window")
  })

  test("does not throw non-retryable ChannelError after emitting failure", async () => {
    const error = new ChannelError(
      "expired human agent window",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { code: "messenger_human_agent_window_expired" },
    )
    mockRunChannelHandler.mockRejectedValueOnce(error)

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "hello",
          createdAt: new Date("2026-07-09T08:37:21.108Z"),
        } as never,
        sendFrom: "inbox",
      }),
    ).resolves.toEqual({ messageIds: [], sentCount: 0 })

    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()

    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({
        action: { messageId: "msg-1" },
        errorData: { message: "sdk error" },
      }),
    )
    expect(mockRecordOutboundMessageSent).not.toHaveBeenCalled()
    expect(mockRecordSendFailure).not.toHaveBeenCalled()
    expect(mockUpdateSendError).toHaveBeenCalledWith(
      "msg-1",
      "sdk error",
      "ws-1",
      expect.any(Date),
    )
    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageFailed",
      data: { messageId: "msg-1", error: "sdk error" },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("routes a send-failure event to the conversation's assigned agent/team, not just full-access members", async () => {
    // Assigned-scope members need this failed-send event for their
    // conversation.
    const error = new ChannelError(
      "expired human agent window",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { code: "messenger_human_agent_window_expired" },
    )
    mockRunChannelHandler.mockRejectedValueOnce(error)

    const assignedConversation = {
      ...conversation,
      assignedUserId: "user-42",
      assignedInboxTeamId: "team-7",
    }
    mockFindConversation.mockResolvedValue(assignedConversation)

    await sendMessageToChannel({
      conversation: assignedConversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
      sendFrom: "inbox",
    })

    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageFailed",
      data: { messageId: "msg-1", error: "sdk error" },
      route: { assignedTeamIds: ["team-7"], assignedUserIds: ["user-42"] },
    })
  })

  test("routes a send failure using the conversation's assignment at emission time", async () => {
    mockRunChannelHandler.mockRejectedValueOnce(
      new ChannelError(
        "expired human agent window",
        ChannelErrorCategory.PAYLOAD_INVALID,
        { code: "messenger_human_agent_window_expired" },
      ),
    )
    mockFindConversation.mockResolvedValue({
      ...conversation,
      assignedInboxTeamId: "team-current",
      assignedUserId: "user-current",
    })

    await sendMessageToChannel({
      conversation: {
        ...conversation,
        assignedInboxTeamId: "team-queued",
        assignedUserId: "user-queued",
      } as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
      sendFrom: "inbox",
    })

    expect(mockFindConversation).toHaveBeenCalledWith({
      where: { id: "conv-1", workspaceId: "ws-1" },
    })
    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageFailed",
      data: { messageId: "msg-1", error: "sdk error" },
      route: {
        assignedTeamIds: ["team-current"],
        assignedUserIds: ["user-current"],
      },
    })
  })

  test("routes a comment reply's messageIdAssigned event with a route, full-access by default", async () => {
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["reply-1"],
      sentCount: 1,
    })

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-comment-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "comment reply",
        type: "comment",
        parentId: "parent-1",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageIdAssigned",
      data: { messageId: "msg-comment-1", commentId: "reply-1" },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("routes a comment reply's messageIdAssigned event to the conversation's assigned agent/team", async () => {
    // Assigned-scope members need the provider comment id for their
    // conversation.
    mockRunChannelHandler.mockResolvedValueOnce({
      messageIds: ["reply-1"],
      sentCount: 1,
    })

    const assignedConversation = {
      ...conversation,
      assignedUserId: "user-42",
      assignedInboxTeamId: "team-7",
    }
    mockFindConversation.mockResolvedValue(assignedConversation)

    await sendMessageToChannel({
      conversation: assignedConversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-comment-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "comment reply",
        type: "comment",
        parentId: "parent-1",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageIdAssigned",
      data: { messageId: "msg-comment-1", commentId: "reply-1" },
      route: { assignedTeamIds: ["team-7"], assignedUserIds: ["user-42"] },
    })
  })

  test("removes a failed bulk outbound message without publishing anything", async () => {
    mockRunChannelHandler.mockRejectedValueOnce(
      new ChannelError(
        "provider rejected",
        ChannelErrorCategory.PAYLOAD_INVALID,
        { code: "provider_rejected" },
      ),
    )

    await sendMessageToChannel({
      conversation: conversation as never,
      isBulkBroadcast: true,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-bulk-error",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        text: "broadcast",
        contentAttributes: {
          metadata: {
            type: "broadcast",
            broadcastId: "broadcast-1",
            contactInboxId: "ci-1",
          },
        },
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    expect(mockUpdateSendError).not.toHaveBeenCalled()
    expect(mockHardDelete).toHaveBeenCalledWith({
      id: "msg-bulk-error",
      workspaceId: "ws-1",
      conversationId: expect.any(String),
      createdAt: new Date("2026-07-09T08:37:21.108Z"),
    })
    expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("removes a failed broadcast continuation message and publishes messageRemoved", async () => {
    mockRunChannelHandler.mockRejectedValueOnce(
      new ChannelError(
        "provider rejected",
        ChannelErrorCategory.PAYLOAD_INVALID,
        { code: "provider_rejected" },
      ),
    )

    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-broadcast-continuation",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        text: "follow-up",
        contentAttributes: {
          metadata: {
            type: "broadcast",
            broadcastId: "broadcast-1",
            contactInboxId: "ci-1",
          },
        },
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    expect(mockUpdateSendError).not.toHaveBeenCalled()
    expect(mockHardDelete).toHaveBeenCalledWith(
      expect.objectContaining({ id: "msg-broadcast-continuation" }),
    )
    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageRemoved",
      data: { messageIds: ["msg-broadcast-continuation"] },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  describe("outbound webhook events", () => {
    const outgoing = {
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contentType: "text",
      messageType: "outgoing",
      senderType: "user",
      text: "hello",
      createdAt: new Date("2026-07-09T08:37:21.108Z"),
    } as never

    test("accepts a manual webchat message for Insights after queue serialization", async () => {
      const createdAt = new Date("2026-12-28T08:32:26.422Z")
      const stored = {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        type: "message",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
        createdAt,
      }
      const stamped = {
        ...stored,
        contentAttributes: {
          _conversationIntelligence: {
            acceptedAt: createdAt.toISOString(),
            sourceSentAt: null,
            origin: "live",
          },
        },
      }
      const job = { workspaceId: "ws-1", episodeId: "episode-1" }
      // BullMQ persists dates as strings; the repository requires a Date.
      mockStampIntelligenceAcceptance.mockResolvedValue(stamped)
      mockAcceptIntelligence.mockResolvedValue(job)
      mockRunChannelHandler.mockResolvedValueOnce({
        messageIds: [],
        sentCount: 1,
      })

      await sendMessageToChannel(
        JSON.parse(
          JSON.stringify({
            conversation,
            contactInbox: { ...contactInbox, channel: "webchat" },
            message: stored,
            sendFrom: "inbox",
          }),
        ),
      )

      expect(mockFindIntelligenceMessage).not.toHaveBeenCalled()
      expect(mockStampIntelligenceAcceptance).toHaveBeenCalledWith(
        { workspaceId: "ws-1", id: "msg-1", createdAt },
        expect.any(Date),
      )
      expect(mockAcceptIntelligence).toHaveBeenCalledWith(stamped)
      expect(mockEnqueueIntelligence).toHaveBeenCalledExactlyOnceWith(job)
    })

    test("skips the Insights stamp when the workspace has intelligence off", async () => {
      mockIntelligenceActivation.mockResolvedValue({
        enabled: false,
        enabledAt: null,
      })

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
      })

      expect(mockIntelligenceActivation).toHaveBeenCalledWith("ws-1")
      expect(mockStampIntelligenceAcceptance).not.toHaveBeenCalled()
      expect(mockAcceptIntelligence).not.toHaveBeenCalled()
    })

    test("retries a failed send stamp in an acceptance job carrying the stamp time", async () => {
      mockStampIntelligenceAcceptance.mockRejectedValue(new Error("shard down"))

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
      })

      expect(mockAcceptIntelligence).not.toHaveBeenCalled()
      expect(mockEnqueueIntelligenceAcceptance).toHaveBeenCalledExactlyOnceWith(
        {
          workspaceId: "ws-1",
          messageId: "msg-1",
          createdAt: "2026-07-09T08:37:21.108Z",
          stampAt: expect.any(String),
        },
      )
    })

    test("retries a failed acceptance in a job, but not a failed analysis enqueue", async () => {
      const stamped = {
        id: "msg-1",
        workspaceId: "ws-1",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      }
      mockStampIntelligenceAcceptance.mockResolvedValue(stamped)
      mockAcceptIntelligence.mockRejectedValueOnce(new Error("lock timeout"))

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
      })

      expect(mockEnqueueIntelligenceAcceptance).toHaveBeenCalledExactlyOnceWith(
        {
          workspaceId: "ws-1",
          messageId: "msg-1",
          createdAt: "2026-07-09T08:37:21.108Z",
        },
      )

      mockEnqueueIntelligenceAcceptance.mockClear()
      mockAcceptIntelligence.mockResolvedValue({ workspaceId: "ws-1" })
      mockEnqueueIntelligence.mockRejectedValue(new Error("redis down"))
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
      })
      expect(mockEnqueueIntelligenceAcceptance).not.toHaveBeenCalled()
    })

    test("announces message_sent once for an accepted send", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
      })

      expect(mockRecordStoredWebhookEvent).toHaveBeenCalledTimes(1)
      expect(mockRecordStoredWebhookEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          messageId: "msg-1",
          conversationId: "conv-1",
        }),
        { event: "sent" },
      )
    })

    test("announces nothing when the channel sent nothing", async () => {
      mockRunChannelHandler.mockResolvedValueOnce({
        messageIds: [],
        sentCount: 0,
      })
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
      })

      expect(mockRecordStoredWebhookEvent).not.toHaveBeenCalled()
    })

    test("a terminal failure announces message_failed with the parsed error", async () => {
      mockRunChannelHandler.mockRejectedValueOnce(
        new ChannelError(
          "expired window",
          ChannelErrorCategory.PAYLOAD_INVALID,
          {
            code: "messenger_human_agent_window_expired",
          },
        ),
      )
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
        sendFrom: "inbox",
      })

      expect(mockRecordStoredWebhookEvent).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "msg-1" }),
        { event: "failed", error: { message: "sdk error" } },
      )
      expect(mockRecordStoredWebhookEvent).not.toHaveBeenCalledWith(
        expect.anything(),
        { event: "sent" },
      )
    })

    test("a throw after the channel accepted the message never announces message_failed", async () => {
      mockQueueWorkspaceRealtimeEvent.mockRejectedValueOnce(new Error("redis"))

      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: outgoing,
        sendFrom: "inbox",
      }).catch(() => undefined)

      expect(mockRecordStoredWebhookEvent).toHaveBeenCalledWith(
        expect.anything(),
        { event: "sent" },
      )
      expect(mockRecordStoredWebhookEvent).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ event: "failed" }),
      )
    })

    describe("sendFlowStepToChannel", () => {
      const createdAt = new Date("2026-07-09T08:37:21.108Z")
      const flowSend = (
        overrides: Record<string, unknown> = {},
        dispatch?: { accepted: boolean },
      ) =>
        sendFlowStepToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          flowId: "flow-1",
          step: {
            id: "step-1",
            nodeId: "node-1",
            stepType: "sendText",
            text: "hello",
          } as never,
          messageId: "msg-1",
          messageCreatedAt: createdAt,
          botSentAnalytics: {
            triggerHandler: "sendFlowStepToChannel",
            triggerType: "message_bot_sent_flow_step_channel",
          },
          dispatch,
          ...overrides,
        })

      test("announces message_sent once the channel accepted the step", async () => {
        const dispatch = { accepted: false }

        await flowSend({}, dispatch)

        expect(dispatch.accepted).toBe(true)
        expect(mockRecordStoredWebhookEvent).toHaveBeenCalledTimes(1)
        expect(mockRecordStoredWebhookEvent).toHaveBeenCalledWith(
          expect.objectContaining({ messageId: "msg-1", createdAt }),
          { event: "sent" },
        )
      })

      test("runs the provider call through the inbox send feedback, which sees the inbox it goes to", async () => {
        await flowSend()

        expect(mockWithInboxSendFeedback).toHaveBeenCalledTimes(1)
        expect(mockWithInboxSendFeedback).toHaveBeenCalledWith(
          contactInbox,
          expect.any(Function),
        )
        expect(mockRunChannelHandler).toHaveBeenCalledWith(
          "message",
          "sendFlowStep",
          expect.anything(),
        )
      })

      test("announces nothing when nothing was sent", async () => {
        mockRunChannelHandler.mockResolvedValueOnce({
          messageIds: [],
          sentCount: 0,
        })

        await flowSend()

        expect(mockRecordStoredWebhookEvent).not.toHaveBeenCalled()
      })

      test("a refused send is neither accepted nor announced", async () => {
        const dispatch = { accepted: false }
        mockRunChannelHandler.mockRejectedValueOnce(new Error("refused"))

        await flowSend({}, dispatch).catch(() => undefined)

        expect(dispatch.accepted).toBe(false)
        expect(mockRecordStoredWebhookEvent).not.toHaveBeenCalled()
      })
    })

    test("a comment conversation announces nothing", async () => {
      await sendMessageToChannel({
        conversation: { ...conversation, sourceId: "post-1" } as never,
        contactInbox: contactInbox as never,
        message: outgoing,
      })

      expect(mockRecordStoredWebhookEvent).not.toHaveBeenCalled()
    })
  })

  test("does not persist a sendError on a successful send", async () => {
    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
      } as never,
    })

    expect(mockUpdateSendError).not.toHaveBeenCalled()
    expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("clears a prior sendError when a retry (attemptsMade > 0) succeeds", async () => {
    const createdAt = new Date("2026-07-09T08:37:21.108Z")

    await sendMessageToChannel(
      {
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "hello",
          clientId: "client-1",
          createdAt,
        } as never,
      },
      1,
    )

    expect(mockUpdateSendError).toHaveBeenCalledWith(
      "msg-1",
      null,
      "ws-1",
      createdAt,
    )
    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageFailed",
      data: { messageId: "msg-1", clientId: "client-1", error: null },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("clears a bulk send error without publishing it", async () => {
    const createdAt = new Date("2026-07-09T08:37:21.108Z")

    await sendMessageToChannel(
      {
        conversation: conversation as never,
        isBulkBroadcast: true,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-bulk-retry",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "bot",
          text: "broadcast",
          clientId: "client-1",
          contentAttributes: {
            metadata: {
              type: "broadcast",
              broadcastId: "broadcast-1",
              contactInboxId: "ci-1",
            },
          },
          createdAt,
        } as never,
      },
      1,
    )

    expect(mockUpdateSendError).toHaveBeenCalledWith(
      "msg-bulk-retry",
      null,
      "ws-1",
      createdAt,
    )
    expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("does not clear sendError on a first-attempt (non-retry) successful send", async () => {
    await sendMessageToChannel({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: {
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        text: "hello",
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      } as never,
    })

    expect(mockUpdateSendError).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("does not retry a retryable ChannelError for messenger/instagram channels", async () => {
    const error = new ChannelError(
      "network error",
      ChannelErrorCategory.NETWORK_ERROR,
      { code: "network_error" },
    )
    mockRunChannelHandler.mockRejectedValueOnce(error)

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never, // channel: "messenger"
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "hello",
        } as never,
      }),
    ).resolves.toEqual({ messageIds: [], sentCount: 0 })

    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({
        action: { messageId: "msg-1" },
        errorData: { message: "sdk error" },
      }),
    )
  })

  test("does not retry a retryable ChannelError for the instagram channel", async () => {
    const error = new ChannelError(
      "network error",
      ChannelErrorCategory.NETWORK_ERROR,
      { code: "network_error" },
    )
    mockRunChannelHandler.mockRejectedValueOnce(error)

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: { ...contactInbox, channel: "instagram" } as never,
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "hello",
        } as never,
      }),
    ).resolves.toEqual({ messageIds: [], sentCount: 0 })
  })

  test("still throws a retryable ChannelError for channels outside the fix scope", async () => {
    const error = new ChannelError(
      "rate limited",
      ChannelErrorCategory.RATE_LIMITED,
      { code: "rate_limited" },
    )
    mockRunChannelHandler.mockRejectedValueOnce(error)

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: { ...contactInbox, channel: "whatsapp" } as never,
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "hello",
        } as never,
      }),
    ).rejects.toBe(error)

    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()

    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({
        action: { messageId: "msg-1" },
        errorData: { message: "sdk error" },
      }),
    )
  })

  test("does not retry missing integration auth resolution errors", async () => {
    const error = new ChannelError(
      "Unable to find integration auth for channel: messenger",
      ChannelErrorCategory.AUTH_FAILED,
      { code: "integration_auth_missing" },
    )
    mockResolveIntegrationContextFromContactInbox.mockRejectedValueOnce(error)

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "hello",
        } as never,
      }),
    ).resolves.toEqual({ messageIds: [], sentCount: 0 })

    expect(mockRunChannelHandler).not.toHaveBeenCalled()
    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({
        action: { messageId: "msg-1" },
        errorData: { message: "sdk error" },
      }),
    )
  })

  test("records a reconciled Meta 138017 send error when the realtime refresh cannot publish", async () => {
    // 138017 = the consumer already granted a permanent permission. The worker
    // records the local grant and nudges open threads to refetch
    // `useOutboundCallMode` (button flips to direct-dial) — but the request
    // message never reached the consumer, so the send-error icon must still
    // show. It must NOT rethrow (permanent error → a BullMQ retry would just
    // re-POST the request to Meta).
    const createdAt = new Date("2026-09-15T06:11:52.105Z")
    const error = new ChannelError(
      "(#138017) already approved",
      ChannelErrorCategory.AUTH_FAILED,
      { code: 138_017 },
    )
    mockRunChannelHandler.mockRejectedValueOnce(error)
    mockQueueWorkspaceRealtimeEvent.mockRejectedValueOnce(
      new Error("Redis unavailable"),
    )

    await expect(
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: { ...contactInbox, channel: "whatsapp" } as never,
        message: {
          id: "msg-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "user",
          text: "We would like to call you",
          contentAttributes: { type: "whatsapp_call_permission_request" },
          createdAt,
        } as never,
        sendFrom: "inbox",
      }),
    ).resolves.toEqual({ messageIds: [], sentCount: 0 })

    expect(mockRecordPermanentGrant).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      grantedAt: expect.any(Date),
    })
    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "whatsappCallPermissionUpdated",
      data: { conversationId: "conv-1" },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({ action: { messageId: "msg-1" } }),
    )
    expect(mockUpdateSendError).toHaveBeenCalledWith(
      "msg-1",
      "sdk error",
      "ws-1",
      createdAt,
    )
  })

  // A public comment-automation reply is recorded `sent` when it is enqueued —
  // the Graph API call only happens here, so this is the only place that knows
  // the reply never landed.
  describe("comment automation analytics settlement", () => {
    const commentReply = {
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contentType: "text",
      messageType: "outgoing",
      senderType: "bot",
      type: "comment",
      text: "hello",
      contentAttributes: {
        replyToCommentId: "comment-1",
        commentAutomation: {
          automationId: "automation-1",
          replyChannel: "public",
        },
      },
    }

    test("flips the event to failed when the send terminally fails", async () => {
      mockRunChannelHandler.mockRejectedValueOnce(
        new ChannelError("token revoked", ChannelErrorCategory.AUTH_FAILED, {
          code: "auth_failed",
        }),
      )

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: commentReply as never,
        }),
      ).resolves.toEqual({ messageIds: [], sentCount: 0 })

      expect(mockSettleEvent).toHaveBeenCalledWith({
        automationId: "automation-1",
        commentId: "comment-1",
        replyChannel: "public",
        status: "failed",
        errorDetail: "sdk error",
      })
    })

    test("leaves the event alone while another attempt is still to come", async () => {
      mockRunChannelHandler.mockRejectedValueOnce(
        new ChannelError("rate limited", ChannelErrorCategory.RATE_LIMITED, {
          code: "rate_limited",
        }),
      )

      await expect(
        sendMessageToChannel(
          {
            conversation: conversation as never,
            contactInbox: { ...contactInbox, channel: "whatsapp" } as never,
            message: commentReply as never,
          },
          0,
          true,
        ),
      ).rejects.toThrow()

      expect(mockSettleEvent).not.toHaveBeenCalled()
    })

    test("ignores a failed send that is not a comment-automation reply", async () => {
      mockRunChannelHandler.mockRejectedValueOnce(
        new ChannelError("token revoked", ChannelErrorCategory.AUTH_FAILED, {
          code: "auth_failed",
        }),
      )

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: {
            ...commentReply,
            contentAttributes: { replyToCommentId: "comment-1" },
          } as never,
        }),
      ).resolves.toEqual({ messageIds: [], sentCount: 0 })

      expect(mockSettleEvent).not.toHaveBeenCalled()
    })

    test("does not settle a successful send", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: commentReply as never,
      })

      expect(mockSettleEvent).not.toHaveBeenCalled()
    })
  })
  describe("inbox send result (composer queue signal)", () => {
    const createdAt = new Date("2026-07-09T08:37:21.108Z")
    const inboxMessage = (overrides: Record<string, unknown> = {}) =>
      ({
        id: "msg-inbox",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "user",
        senderId: "user-1",
        text: "hello",
        clientId: "client-1",
        createdAt,
        ...overrides,
      }) as never

    test("a first-attempt inbox send publishes messageFailed with error null, without touching the row", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: inboxMessage(),
        sendFrom: "inbox",
      })

      expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
        eventType: "messageFailed",
        data: { messageId: "msg-inbox", clientId: "client-1", error: null },
        route: { assignedTeamIds: [], assignedUserIds: [] },
      })
      expect(mockUpdateSendError).not.toHaveBeenCalled()
    })

    test("a send that is not from the inbox publishes nothing", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: inboxMessage(),
      })

      expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
    })

    test("a bulk broadcast send publishes nothing even with sendFrom set", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        isBulkBroadcast: true,
        message: inboxMessage({
          senderType: "bot",
          contentAttributes: {
            metadata: {
              type: "broadcast",
              broadcastId: "b-1",
              contactInboxId: "ci-1",
            },
          },
        }),
        sendFrom: "inbox",
      })

      expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
    })

    test("the confirmation goes out even when later bookkeeping fails, which never marks the message failed or retries it", async () => {
      mockRecordOutboundMessageSent.mockRejectedValueOnce(new Error("db down"))

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: inboxMessage(),
          sendFrom: "inbox",
        }),
      ).resolves.toEqual({ messageIds: ["mid-1"], sentCount: 1 })

      expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith(
        "ws-1",
        expect.objectContaining({
          eventType: "messageFailed",
          data: expect.objectContaining({ error: null }),
        }),
      )
      // Only the confirmation: no error was written or published.
      expect(mockUpdateSendError).not.toHaveBeenCalled()
      expect(mockEmit).not.toHaveBeenCalledWith(
        "message:failed",
        expect.anything(),
      )
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "msg-inbox" }),
        expect.stringContaining("Post-send bookkeeping failed"),
      )
    })

    test("a failure to publish the confirmation is only logged", async () => {
      mockQueueWorkspaceRealtimeEvent.mockImplementationOnce(() => {
        throw new Error("redis down")
      })

      await expect(
        sendMessageToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          message: inboxMessage(),
          sendFrom: "inbox",
        }),
      ).resolves.toEqual({ messageIds: ["mid-1"], sentCount: 1 })
    })
  })

  describe("send error is recorded only once it is final", () => {
    const failing = (
      willRetryOnThrow: boolean,
      sendFrom?: "inbox" | "api",
      contentAttributes?: Record<string, unknown>,
      senderType: "user" | "bot" = "user",
    ) => {
      mockRunChannelHandler.mockRejectedValueOnce(
        new ChannelError("rate limited", ChannelErrorCategory.RATE_LIMITED, {
          code: "rate_limited",
        }),
      )
      return sendMessageToChannel(
        {
          conversation: conversation as never,
          contactInbox: { ...contactInbox, channel: "whatsapp" } as never,
          message: {
            id: "msg-1",
            workspaceId: "ws-1",
            conversationId: "conv-1",
            contactInboxId: "ci-1",
            contentType: "text",
            messageType: "outgoing",
            senderType,
            text: "hello",
            clientId: "client-1",
            contentAttributes,
            createdAt: new Date("2026-07-09T08:37:21.108Z"),
          } as never,
          sendFrom,
        },
        0,
        willRetryOnThrow,
      )
    }

    test("while the job will still retry, nothing is persisted or shown", async () => {
      await expect(failing(true, "inbox")).rejects.toBeInstanceOf(ChannelError)

      expect(mockUpdateSendError).not.toHaveBeenCalled()
      expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
      // The failure event still carries willRetry for analytics and logs.
      expect(mockEmit).toHaveBeenCalledWith(
        "message:failed",
        expect.objectContaining({ willRetry: true }),
      )
    })

    test("on the final failure the error is persisted and published", async () => {
      await expect(failing(false, "inbox")).rejects.toBeInstanceOf(ChannelError)

      expect(mockUpdateSendError).toHaveBeenCalledWith(
        "msg-1",
        "sdk error",
        "ws-1",
        new Date("2026-07-09T08:37:21.108Z"),
      )
      expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith(
        "ws-1",
        expect.objectContaining({
          eventType: "messageFailed",
          data: expect.objectContaining({ error: "sdk error" }),
        }),
      )
    })

    test.each([
      ["an API send", "api" as const],
      ["an automated send", undefined],
    ])("while %s will still retry, its row is left alone", async (_name, sendFrom) => {
      await expect(failing(true, sendFrom)).rejects.toBeInstanceOf(ChannelError)

      expect(mockUpdateSendError).not.toHaveBeenCalled()
      expect(mockHardDelete).not.toHaveBeenCalled()
      expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
    })

    test.each([
      ["an API send", "api" as const, "user" as const],
      ["an automated (bot) send", undefined, "bot" as const],
    ])("on the final failure of %s the message is removed, not marked", async (_name, sendFrom, senderType) => {
      await expect(
        failing(false, sendFrom, undefined, senderType),
      ).rejects.toBeInstanceOf(ChannelError)

      expect(mockUpdateSendError).not.toHaveBeenCalled()
      expect(mockHardDelete).toHaveBeenCalledWith({
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: expect.any(String),
        createdAt: new Date("2026-07-09T08:37:21.108Z"),
      })
      expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
        eventType: "messageRemoved",
        data: { messageIds: ["msg-1"] },
        route: { assignedTeamIds: [], assignedUserIds: [] },
      })
      // The failure still reaches the Error Log through `message:failed`.
      expect(mockEmit).toHaveBeenCalledWith(
        "message:failed",
        expect.objectContaining({ willRetry: false }),
      )
    })

    test("a message stamped as sent from the inbox is kept even when the job does not say so", async () => {
      await expect(
        failing(false, undefined, { sentFromInbox: true }),
      ).rejects.toBeInstanceOf(ChannelError)

      expect(mockHardDelete).not.toHaveBeenCalled()
      expect(mockUpdateSendError).toHaveBeenCalledWith(
        "msg-1",
        "sdk error",
        "ws-1",
        new Date("2026-07-09T08:37:21.108Z"),
      )
    })
  })

  describe("settleFailedOutgoingMessage", () => {
    const createdAt = new Date("2026-11-18T10:00:00.000Z")
    const settle = (
      overrides: Partial<Parameters<typeof settleFailedOutgoingMessage>[0]>,
    ) =>
      settleFailedOutgoingMessage({
        message: { id: "msg-9", clientId: "client-9", createdAt },
        conversationId: "conv-1",
        workspaceId: "ws-1",
        errorMessage: "provider said no",
        ...overrides,
      })

    test("keeps an Inbox message with its error", async () => {
      await expect(settle({ sendFrom: "inbox" })).resolves.toBe("kept")

      expect(mockHardDelete).not.toHaveBeenCalled()
      expect(mockUpdateSendError).toHaveBeenCalledWith(
        "msg-9",
        "provider said no",
        "ws-1",
        createdAt,
      )
      expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
        eventType: "messageFailed",
        data: {
          messageId: "msg-9",
          clientId: "client-9",
          error: "provider said no",
        },
        route: { assignedTeamIds: [], assignedUserIds: [] },
      })
    })

    test("keeps a message stamped sentFromInbox whatever the job says", async () => {
      await expect(
        settle({
          message: {
            id: "msg-9",
            createdAt,
            contentAttributes: { sentFromInbox: true },
          },
        }),
      ).resolves.toBe("kept")
      expect(mockHardDelete).not.toHaveBeenCalled()
    })

    test("keeps a member's message that predates the marker (late failed status)", async () => {
      // The row has no `sentFromInbox` at all and the status callback carries no
      // `sendFrom`: it was sent from the Inbox before the marker existed.
      await expect(
        settle({
          message: {
            id: "msg-old",
            createdAt,
            contentAttributes: {},
            senderType: "user",
          },
        }),
      ).resolves.toBe("kept")
      expect(mockHardDelete).not.toHaveBeenCalled()
    })

    test("removes a message stamped sentFromInbox: false even though a member sent it", async () => {
      await expect(
        settle({
          message: {
            id: "msg-api",
            createdAt,
            contentAttributes: { sentFromInbox: false },
            senderType: "user",
          },
        }),
      ).resolves.toBe("removed")
      expect(mockHardDelete).toHaveBeenCalledTimes(1)
    })

    test("removes an unstamped bot message", async () => {
      await expect(
        settle({
          message: {
            id: "msg-bot",
            createdAt,
            contentAttributes: {},
            senderType: "bot",
          },
        }),
      ).resolves.toBe("removed")
    })

    test.each([
      ["api", "api" as const],
      ["an automation", undefined],
    ])("removes a message from %s and publishes messageRemoved", async (_name, sendFrom) => {
      await expect(settle({ sendFrom })).resolves.toBe("removed")

      expect(mockUpdateSendError).not.toHaveBeenCalled()
      expect(mockHardDelete).toHaveBeenCalledWith({
        id: "msg-9",
        workspaceId: "ws-1",
        conversationId: expect.any(String),
        createdAt,
      })
      expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
        eventType: "messageRemoved",
        data: { messageIds: ["msg-9"] },
        route: { assignedTeamIds: [], assignedUserIds: [] },
      })
    })

    test("removes a bulk message without any realtime event", async () => {
      await expect(settle({ silent: true })).resolves.toBe("removed")

      expect(mockHardDelete).toHaveBeenCalledTimes(1)
      expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
    })

    test("does nothing while a retry is still coming", async () => {
      await expect(settle({ willRetry: true })).resolves.toBe("pending")
      await expect(
        settle({ sendFrom: "inbox", willRetry: true }),
      ).resolves.toBe("pending")

      expect(mockHardDelete).not.toHaveBeenCalled()
      expect(mockUpdateSendError).not.toHaveBeenCalled()
      expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
    })

    test("skips a send that never wrote a message", async () => {
      await expect(settle({ message: undefined })).resolves.toBe("skipped")
      expect(mockHardDelete).not.toHaveBeenCalled()
    })

    test("a delete failure is logged, never thrown", async () => {
      mockHardDelete.mockRejectedValueOnce(new Error("shard down"))

      await expect(settle({})).resolves.toBe("removed")
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "msg-9" }),
        "Failed to remove a failed outgoing message",
      )
    })

    test("a template attempt that will be retried removes its own row, even from the Inbox", async () => {
      await expect(
        settleFailedTemplateMessage({
          message: { id: "msg-9", createdAt },
          conversationId: "conv-1",
          workspaceId: "ws-1",
          errorMessage: "rate limited",
          sendFrom: "inbox",
          willRetry: true,
        }),
      ).resolves.toBe("removed")

      expect(mockHardDelete).toHaveBeenCalledTimes(1)
      expect(mockUpdateSendError).not.toHaveBeenCalled()
    })
  })

  describe("changing a comment's like / hidden state", () => {
    const stored = {
      id: "msg-1",
      workspaceId: "ws-1",
      type: "comment",
      sourceId: "comment-1",
      createdAt: new Date("2026-11-22T10:00:00.123Z"),
      // The row as the job read it: a `phoneCounted` mark may have been added
      // by the comment path since, which a write of this object would erase.
      attributes: { hidden: false, liked: false },
      contentAttributes: { postId: "post-1" },
    }
    const job = (overrides: Record<string, unknown> = {}) => ({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      message: { id: "msg-1", createdAt: stored.createdAt },
      ...overrides,
    })

    beforeEach(async () => {
      const { messageService } = await import("@chatbotx.io/business")
      vi.mocked(messageService.findWithAttachments).mockResolvedValue(
        stored as never,
      )
      mockPatchAttributes.mockClear()
      mockRunChannelHandler.mockClear()
      mockRunChannelHandler.mockResolvedValue(undefined)
      mockLikeIsLatest.mockReset()
      mockLikeIsLatest.mockResolvedValue(true)
      mockChargeCommentActionOnce.mockReset()
      mockChargeCommentActionOnce.mockResolvedValue(true)
      mockSerializeLike.mockReset()
      mockSerializeLike.mockImplementation(
        (_props: unknown, fn: () => Promise<unknown>) => fn(),
      )
      mockHasRoom.mockReset()
      mockHasRoom.mockResolvedValue(true)
    })

    test("a queued post-setting hide is not applied or charged once the quota ran out", async () => {
      mockHasRoom.mockResolvedValue(false)

      await changeMessageStateOnChannel(
        job({ hidden: true, usageSource: "postCommentSetting" }) as never,
      )

      expect(mockHasRoom).toHaveBeenCalledWith("ws-1")
      expect(mockPatchAttributes).not.toHaveBeenCalled()
      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(mockChargeCommentActionOnce).not.toHaveBeenCalled()
    })

    test("a moderation hide ignores the message quota", async () => {
      mockHasRoom.mockResolvedValue(false)

      await changeMessageStateOnChannel(job({ hidden: true }) as never)

      expect(mockHasRoom).not.toHaveBeenCalled()
      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    })

    test("a like that waits for the comment lock while a newer unlike runs is stale once it gets the lock", async () => {
      // The newer unlike was queued while this like waited for the lock.
      mockSerializeLike.mockImplementation(
        (_props: unknown, fn: () => Promise<unknown>) => {
          mockLikeIsLatest.mockResolvedValue(false)
          return fn()
        },
      )

      await changeMessageStateOnChannel(
        job({ liked: true, likeSeq: 1 }) as never,
      )

      expect(mockSerializeLike).toHaveBeenCalledWith(
        { commentId: "msg-1", seq: 1, workspaceId: "ws-1" },
        expect.any(Function),
      )
      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(mockPatchAttributes.mock.calls[0]?.[0].patch.liked).toBeUndefined()
    })

    test("a hide asked by a post comment setting charges one message after the provider hid it", async () => {
      mockRunChannelHandler.mockImplementation(() => {
        expect(mockChargeCommentActionOnce).not.toHaveBeenCalled()
        return Promise.resolve()
      })

      await changeMessageStateOnChannel(
        job({ hidden: true, usageSource: "postCommentSetting" }) as never,
      )

      expect(mockChargeCommentActionOnce).toHaveBeenCalledTimes(1)
      expect(mockChargeCommentActionOnce).toHaveBeenCalledWith({
        comment: { createdAt: stored.createdAt, id: "msg-1" },
        key: "quotaChargedHide",
        workspaceId: "ws-1",
      })
    })

    test("a provider failure charges nothing", async () => {
      mockRunChannelHandler.mockRejectedValue(new Error("provider down"))

      await expect(
        changeMessageStateOnChannel(
          job({ hidden: true, usageSource: "postCommentSetting" }) as never,
        ),
      ).rejects.toThrow("provider down")

      expect(mockChargeCommentActionOnce).not.toHaveBeenCalled()
    })

    test("a moderation hide and any other state change are never charged", async () => {
      await changeMessageStateOnChannel(job({ hidden: true }) as never)
      await changeMessageStateOnChannel(job({ hidden: false }) as never)
      await changeMessageStateOnChannel(
        job({ liked: true, usageSource: "postCommentSetting" }) as never,
      )

      expect(mockChargeCommentActionOnce).not.toHaveBeenCalled()
    })

    test("a failing charge fails the job so the retry charges", async () => {
      mockChargeCommentActionOnce.mockRejectedValue(new Error("redis down"))

      await expect(
        changeMessageStateOnChannel(
          job({ hidden: true, usageSource: "postCommentSetting" }) as never,
        ),
      ).rejects.toThrow("redis down")
    })

    test("a stale like, superseded by a later unlike, never reaches the provider", async () => {
      mockLikeIsLatest.mockResolvedValue(false)

      await changeMessageStateOnChannel(
        job({ liked: true, likeSeq: 1 }) as never,
      )

      expect(mockLikeIsLatest).toHaveBeenCalledWith({
        commentId: "msg-1",
        seq: 1,
        workspaceId: "ws-1",
      })
      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(mockPatchAttributes).not.toHaveBeenCalled()
    })

    test("a like that becomes stale while the job runs is not sent", async () => {
      mockLikeIsLatest.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

      await changeMessageStateOnChannel(
        job({ liked: true, likeSeq: 1 }) as never,
      )

      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(mockPatchAttributes.mock.calls[0]?.[0].patch.liked).toBeUndefined()
    })

    test("the latest like is applied", async () => {
      await changeMessageStateOnChannel(
        job({ liked: false, likeSeq: 2 }) as never,
      )

      expect(mockRunChannelHandler).toHaveBeenCalledWith(
        "comment",
        "likeComment",
        expect.objectContaining({
          data: { commentId: "comment-1", liked: false },
        }),
      )
    })

    test("a hide job is never fenced", async () => {
      mockLikeIsLatest.mockResolvedValue(false)

      await changeMessageStateOnChannel(job({ hidden: true }) as never)

      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
      expect(mockRunChannelHandler.mock.calls[0]?.[1]).toBe("hideComment")
    })

    test("patches only the key it changes, never the whole attributes object", async () => {
      await changeMessageStateOnChannel(job({ hidden: true }) as never)

      expect(mockPatchAttributes).toHaveBeenCalledTimes(1)
      expect(mockPatchAttributes).toHaveBeenCalledWith({
        createdAt: stored.createdAt,
        id: "msg-1",
        patch: { hidden: true, liked: undefined },
        workspaceId: "ws-1",
      })
    })

    test("a concurrent phoneCounted write survives: the job writes no copy of the row it read", async () => {
      await changeMessageStateOnChannel(job({ liked: true }) as never)

      const written = mockPatchAttributes.mock.calls[0]?.[0]
      // The patch holds the changed key only; nothing of the stale row's
      // attributes object (which lacks the mark) is sent back.
      expect(
        Object.keys(written.patch).filter(
          (key) => written.patch[key] !== undefined,
        ),
      ).toEqual(["liked"])
      expect(written).not.toHaveProperty("attributes")
    })

    test("both keys are patched when both are given", async () => {
      await changeMessageStateOnChannel(
        job({ hidden: false, liked: true }) as never,
      )

      expect(mockPatchAttributes.mock.calls[0]?.[0].patch).toEqual({
        hidden: false,
        liked: true,
      })
    })
  })

  describe("a shared post", () => {
    const postMessage = (overrides: Record<string, unknown> = {}) => ({
      id: "msg-post",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contentType: "text",
      messageType: "outgoing",
      senderType: "user",
      text: "Summer sale\nhttps://example.com/p/1",
      createdAt: new Date("2026-09-15T06:11:52.105Z"),
      contentAttributes: {
        type: "channel_post",
        shareMode: "textLink",
        channelPostId: "post-1",
        externalPostId: "ext-1",
        permalink: "https://example.com/p/1",
        thumbnail: null,
        caption: "Summer sale",
      },
      ...overrides,
    })
    const send = (
      overrides: Record<string, unknown> = {},
      sendFrom: "inbox" | "api" = "inbox",
    ) =>
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: postMessage(overrides) as never,
        sendFrom,
      })

    beforeEach(() => {
      mockResolveChannelPost.mockResolvedValue({})
    })

    test("is re-checked against the post and the inbox right before it is dispatched", async () => {
      await send()

      expect(mockResolveChannelPost).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        channel: "messenger",
        channelPostId: "post-1",
      })
      expect(mockResolveChannelPost.mock.invocationCallOrder[0]).toBeLessThan(
        mockRunChannelHandler.mock.invocationCallOrder[0] ?? 0,
      )
      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    })

    test("a post removed since the send was queued is never dispatched, is not retried, and a member's message keeps its error", async () => {
      const { ChannelPostShareRefusedError } = await import(
        "@chatbotx.io/business/errors"
      )
      mockResolveChannelPost.mockRejectedValue(
        new ChannelPostShareRefusedError("channelPostNotFound"),
      )

      const result = await send({}, "inbox")

      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(result).toEqual({ messageIds: [], sentCount: 0 })
      const failed = mockEmit.mock.calls.filter(
        ([type]) => type === "message:failed",
      )
      expect(failed).toHaveLength(1)
      expect(failed[0]?.[1]).toMatchObject({ willRetry: false })
      expect(mockUpdateSendError).toHaveBeenCalled()
    })

    test("a post removed since the send was queued is removed, not kept, when the send did not come from the Inbox", async () => {
      const { ChannelPostShareRefusedError } = await import(
        "@chatbotx.io/business/errors"
      )
      mockResolveChannelPost.mockRejectedValue(
        new ChannelPostShareRefusedError("channelPostNotFound"),
      )

      await send({}, "api")

      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(mockUpdateSendError).not.toHaveBeenCalled()
    })

    test("a provider rejection of a post share goes through the existing failure path", async () => {
      mockRunChannelHandler.mockRejectedValueOnce(
        new ChannelError("rejected", ChannelErrorCategory.PAYLOAD_INVALID, {
          code: 100,
        }),
      )

      await send()

      const failed = mockEmit.mock.calls.filter(
        ([type]) => type === "message:failed",
      )
      expect(failed).toHaveLength(1)
      expect(failed[0]?.[1]).toMatchObject({ willRetry: false })
    })

    test("a message that is not a post share is never looked up", async () => {
      await send({ contentAttributes: null })

      expect(mockResolveChannelPost).not.toHaveBeenCalled()
    })
  })
  describe("private reply marker", () => {
    const commentConversationId = "comment-conv-1"
    const textMessage = (overrides: Record<string, unknown> = {}) =>
      ({
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        contentType: "text",
        messageType: "outgoing",
        senderType: "bot",
        text: "hello",
        ...overrides,
      }) as never
    const privateReplyMessage = () =>
      textMessage({
        type: "comment",
        parentId: "comment-msg-1",
        parentCreatedAt: new Date("2026-07-01T00:00:00.000Z"),
        contentAttributes: { isPrivateReply: true },
        createdAt: new Date(),
      })
    const sendPrivateReply = () =>
      sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: privateReplyMessage(),
      })

    beforeEach(() => {
      mockFindWithAttachments.mockResolvedValue({
        id: "comment-msg-1",
        sourceId: "fb-comment-1",
        conversationId: commentConversationId,
      })
    })

    test("marks the comment conversation of the parent comment, not the DM row's, before the handler runs", async () => {
      await sendPrivateReply()

      expect(mockTryMarkPrivateReply).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        conversationId: commentConversationId,
        attemptAt: expect.any(Date),
      })
      expect(mockTryMarkPrivateReply.mock.invocationCallOrder[0]).toBeLessThan(
        mockRunChannelHandler.mock.invocationCallOrder[0],
      )
    })

    test("records the private reply source from the parent comment's internal post id", async () => {
      mockFindWithAttachments.mockResolvedValue({
        id: "comment-msg-1",
        sourceId: "fb-comment-1",
        conversationId: commentConversationId,
        contentAttributes: { postId: "provider-post-1", channelPostId: "77" },
      })

      await sendPrivateReply()

      expect(mockRecordPrivateReplySource).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactId: contactInbox.contactId,
        channelPostId: "77",
        occurredAt: expect.any(Date),
      })
    })

    test("a parent comment stored before the id existed passes none", async () => {
      await sendPrivateReply()

      expect(mockRecordPrivateReplySource).toHaveBeenCalledWith(
        expect.objectContaining({ channelPostId: undefined }),
      )
    })

    test("a public comment reply is never marked", async () => {
      await sendMessageToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: textMessage({
          type: "comment",
          parentId: "comment-msg-1",
          parentCreatedAt: new Date("2026-07-01T00:00:00.000Z"),
          contentAttributes: {},
          createdAt: new Date(),
        }),
      })

      expect(mockTryMarkPrivateReply).not.toHaveBeenCalled()
    })

    describe("the first comment-anchored flow send", () => {
      const step = { id: "s", stepType: "sendText", text: "hi" } as never
      const sendFlow = (commentAnchor: Record<string, unknown>) =>
        sendFlowStepToChannel({
          conversation: conversation as never,
          contactInbox: contactInbox as never,
          flowId: "",
          step,
          commentAnchor: commentAnchor as never,
          botSentAnalytics: { triggerHandler: "t", triggerType: "t" },
        })
      const anchor = {
        commentId: "fb-comment-1",
        replyChannel: "private",
        sourceCommentConversationId: commentConversationId,
      }

      test("marks before the handler", async () => {
        await sendFlow(anchor)

        expect(mockTryMarkPrivateReply).toHaveBeenCalledWith({
          workspaceId: "ws-1",
          conversationId: commentConversationId,
          attemptAt: expect.any(Date),
        })
        expect(
          mockTryMarkPrivateReply.mock.invocationCallOrder[0],
        ).toBeLessThan(mockRunChannelHandler.mock.invocationCallOrder[0])
      })

      test("records the private reply source from the anchor's internal post id", async () => {
        await sendFlow({ ...anchor, channelPostId: "77" })

        expect(mockRecordPrivateReplySource).toHaveBeenCalledWith({
          workspaceId: "ws-1",
          contactId: contactInbox.contactId,
          channelPostId: "77",
          occurredAt: expect.any(Date),
        })
      })

      test.each([
        ["a spent anchor", { ...anchor, spent: true }],
        ["a public anchor", { ...anchor, replyChannel: "public" }],
        [
          "a job queued before the field existed",
          { commentId: "fb-comment-1", replyChannel: "private" },
        ],
      ])("never marks for %s", async (_name, commentAnchor) => {
        await sendFlow(commentAnchor)
        expect(mockTryMarkPrivateReply).not.toHaveBeenCalled()
        expect(mockRecordPrivateReplySource).not.toHaveBeenCalled()
      })
    })
  })

  describe("review conversations", () => {
    const reviewConversation = {
      ...conversation,
      sourceId: "review:11640681410281472",
    }
    const createdAt = new Date("2026-12-01T10:00:00.000Z")
    const reply = (overrides: Record<string, unknown> = {}) => ({
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contentType: "text",
      messageType: "outgoing",
      senderType: "user",
      type: "comment",
      text: "thanks",
      parentId: "comment-1",
      parentCreatedAt: createdAt,
      createdAt,
      ...overrides,
    })
    const send = (
      message: Record<string, unknown>,
      sendFrom: "inbox" | "api" = "inbox",
      inConversation: Record<string, unknown> = reviewConversation,
    ) =>
      sendMessageToChannel(
        {
          conversation: inConversation as never,
          contactInbox: contactInbox as never,
          message: message as never,
          sendFrom,
        },
        0,
        false,
      )

    test("a reply to a comment of the thread goes out through sendComment", async () => {
      mockFindWithAttachments.mockResolvedValue({
        id: "comment-1",
        conversationId: "conv-1",
        sourceId: "fb-comment-1",
      })

      await send(reply())

      expect(mockRunChannelHandler).toHaveBeenCalledWith(
        "comment",
        "sendComment",
        expect.objectContaining({
          data: expect.objectContaining({
            message: expect.objectContaining({
              contentAttributes: expect.objectContaining({
                replyToCommentId: "fb-comment-1",
              }),
            }),
          }),
        }),
      )
    })

    describe("reviewReply telemetry", () => {
      const reviewKey = "fb-review-key"
      const replyLogs = () =>
        vi
          .mocked(logger.info)
          .mock.calls.filter(
            ([fields]) =>
              (fields as { event?: string } | undefined)?.event ===
              "reviewReply",
          )
          .map(([fields]) => fields)

      beforeEach(() => {
        vi.mocked(logger.info).mockClear()
        mockFindReviewForConversation.mockResolvedValue({
          providerReviewKey: reviewKey,
        })
      })

      test("a sent reply to the review message logs outcome sent, without a provider code", async () => {
        mockFindWithAttachments.mockResolvedValue({
          id: "comment-1",
          conversationId: "conv-1",
          sourceId: reviewKey,
        })

        await send(reply())

        expect(replyLogs()).toEqual([
          {
            event: "reviewReply",
            conversationId: "conv-1",
            messageId: "msg-1",
            outcome: "sent",
          },
        ])
      })

      test("a provider refusal of the reply to the review message logs outcome failed with code, subcode and type", async () => {
        mockFindWithAttachments.mockResolvedValue({
          id: "comment-1",
          conversationId: "conv-1",
          sourceId: reviewKey,
        })
        const { parseSdkError } = await import("@chatbotx.io/sdk")
        vi.mocked(parseSdkError).mockResolvedValueOnce({
          message: "Invalid parameter",
          code: 100,
          subcode: 33,
          statusCode: 400,
          type: "GraphMethodException",
        })
        mockRunChannelHandler.mockRejectedValueOnce(
          new Error("Invalid parameter"),
        )

        await expect(send(reply())).rejects.toThrow("Invalid parameter")

        expect(replyLogs()).toEqual([
          {
            event: "reviewReply",
            conversationId: "conv-1",
            messageId: "msg-1",
            outcome: "failed",
            code: 100,
            subcode: 33,
            type: "GraphMethodException",
          },
        ])
      })

      test("a reply to a comment under the review, and a reply the guard refuses, log nothing", async () => {
        mockFindWithAttachments.mockResolvedValue({
          id: "comment-1",
          conversationId: "conv-1",
          sourceId: "fb-comment-1",
        })
        await send(reply())
        await send(reply({ parentId: null }))

        expect(replyLogs()).toEqual([])
      })
    })

    test.each([
      ["a message that is not a comment", { type: "message" }],
      ["a comment with no reply target", { parentId: null }],
      ["a private reply", { contentAttributes: { isPrivateReply: true } }],
      [
        "a caller-supplied replyToCommentId",
        { contentAttributes: { replyToCommentId: "other" } },
      ],
    ])("%s is refused as a permanent failure, an Inbox send kept with its error and nothing sent", async (_name, overrides) => {
      await send(reply(overrides))

      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(mockUpdateSendError).toHaveBeenCalledWith(
        "msg-1",
        expect.any(String),
        "ws-1",
        createdAt,
      )
      expect(mockEmit).toHaveBeenCalledWith(
        "message:failed",
        expect.objectContaining({ willRetry: false }),
      )
    })

    test("a refusal is logged once by the guard at warn, never at error", async () => {
      vi.mocked(logger.error).mockClear()
      vi.mocked(logger.warn).mockClear()

      await send(reply({ parentId: null }))

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "noReplyTarget" }),
        "reviewChatJobRefused",
      )
      expect(logger.error).not.toHaveBeenCalled()
    })

    test("an API send is refused the same way, its row removed and the failure terminal", async () => {
      await send(reply({ parentId: null }), "api")

      expect(mockRunChannelHandler).not.toHaveBeenCalled()
      expect(mockUpdateSendError).not.toHaveBeenCalled()
      expect(mockHardDelete).toHaveBeenCalled()
      expect(mockEmit).toHaveBeenCalledWith(
        "message:failed",
        expect.objectContaining({ willRetry: false }),
      )
    })

    test("a private reply whose parent comment is in a review thread is refused from any conversation", async () => {
      mockFindWithAttachments.mockResolvedValue({
        id: "comment-1",
        conversationId: "conv-review",
        sourceId: "fb-comment-1",
      })
      mockFindConversation.mockResolvedValue({
        id: "conv-review",
        workspaceId: "ws-1",
        sourceId: "review:11640681410281472",
      })

      await send(
        reply({ contentAttributes: { isPrivateReply: true } }),
        "inbox",
        conversation,
      )

      expect(mockRunChannelHandler).not.toHaveBeenCalled()
    })

    test("typing is a no-op", async () => {
      await sendTypingToChannel({
        conversation: reviewConversation as never,
        contactInbox: contactInbox as never,
        typing: true,
        seconds: 3,
      } as never)

      expect(
        mockResolveIntegrationContextFromContactInbox,
      ).not.toHaveBeenCalled()
      expect(mockRunChannelHandler).not.toHaveBeenCalled()
    })

    describe("moderation of stored messages", () => {
      const job = {
        conversation: reviewConversation as never,
        contactInbox: contactInbox as never,
        message: { id: "msg-1", createdAt },
      }
      const REVIEW_KEY = "fb-review-key"
      const stored = (
        messageType: "incoming" | "outgoing",
        sourceId = "fb-comment-1",
      ) => ({
        id: "msg-1",
        workspaceId: "ws-1",
        type: "comment",
        messageType,
        sourceId,
        createdAt,
        attributes: {},
        contentAttributes: {},
      })

      beforeEach(() => {
        mockRunChannelHandler.mockClear()
        mockRunChannelHandler.mockResolvedValue(undefined)
        mockFindReviewForConversation.mockResolvedValue({
          providerReviewKey: REVIEW_KEY,
        })
      })

      test("like / hide is sent for a comment under the review, never for our own reply or the review message", async () => {
        mockFindWithAttachments.mockResolvedValue(stored("outgoing"))
        await changeMessageStateOnChannel({ ...job, hidden: true } as never)
        mockFindWithAttachments.mockResolvedValue(
          stored("incoming", REVIEW_KEY),
        )
        await changeMessageStateOnChannel({ ...job, hidden: true } as never)
        expect(mockRunChannelHandler).not.toHaveBeenCalled()

        mockFindWithAttachments.mockResolvedValue(stored("incoming"))
        await changeMessageStateOnChannel({ ...job, hidden: true } as never)
        expect(mockRunChannelHandler).toHaveBeenCalledOnce()
      })

      test.each([
        [
          "changeChannelMessageState",
          changeMessageStateOnChannel,
          "outgoing",
          "fb-reply-1",
        ],
        [
          "deleteChannelMessage",
          deleteMessageFromChannel,
          "incoming",
          REVIEW_KEY,
        ],
      ] as const)("a refused %s moderation job is settled as failed, nothing sent", async (_name, run, messageType, sourceId) => {
        mockSettleModeration.mockClear()
        mockFindWithAttachments.mockResolvedValue(stored(messageType, sourceId))

        await run({
          ...job,
          hidden: true,
          newText: "x",
          moderation: { automationId: "auto-1", commentId: "comment-1" },
        } as never)

        expect(mockRunChannelHandler).not.toHaveBeenCalled()
        expect(mockSettleModeration).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: "ws-1",
            automationId: "auto-1",
            commentId: "comment-1",
            status: "failed",
          }),
        )
      })

      test("delete is refused for the review message only; a comment and our own reply go through", async () => {
        mockFindWithAttachments.mockResolvedValue(
          stored("incoming", REVIEW_KEY),
        )
        await deleteMessageFromChannel({ ...job } as never)
        expect(mockRunChannelHandler).not.toHaveBeenCalled()

        mockFindWithAttachments.mockResolvedValue(stored("incoming"))
        await deleteMessageFromChannel({ ...job } as never)
        mockFindWithAttachments.mockResolvedValue(stored("outgoing"))
        await deleteMessageFromChannel({ ...job } as never)
        expect(mockRunChannelHandler).toHaveBeenCalledTimes(2)
      })

      test("edit of an incoming message is refused, of our own reply it goes through", async () => {
        mockFindWithAttachments.mockResolvedValue(stored("incoming"))
        await editMessageFromChannel({ ...job, newText: "x" } as never)
        expect(mockRunChannelHandler).not.toHaveBeenCalled()

        mockFindWithAttachments.mockResolvedValue(stored("outgoing"))
        await editMessageFromChannel({ ...job, newText: "x" } as never)
        expect(mockRunChannelHandler).toHaveBeenCalledOnce()
      })
    })
  })
})
