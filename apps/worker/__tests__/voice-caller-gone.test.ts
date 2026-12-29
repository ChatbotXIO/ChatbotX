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
  contactService: { unblockIfBlocked: mockContactUnblockIfBlocked },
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

const { sendFlowStepToChannel, sendMessageToChannel } = await import(
  "../src/chat/handlers/send-message"
)
const { VoiceCallEndedError } = await import("@chatbotx.io/sdk")

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
}

const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  channel: "voice",
  contactId: "contact-1",
  sourceId: "+15550001111",
  source: "voice",
}

const failedEmits = () =>
  mockEmit.mock.calls.filter((call: unknown[]) => call[0] === "message:failed")

const createdAt = new Date("2026-11-26T10:00:00.000Z")

describe("voice caller gone", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveIntegrationContextFromContactInbox.mockResolvedValue({
      ctx: { workspaceId: "ws-1" },
      integration: { runChannelHandler: mockRunChannelHandler },
    })
    mockFindConversation.mockResolvedValue(conversation)
    mockRunChannelHandler.mockRejectedValue(new VoiceCallEndedError())
  })

  test("VoiceCallEndedError settles silently", async () => {
    const result = await sendMessageToChannel(
      {
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        message: {
          id: "msg-voice",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          contentType: "text",
          messageType: "outgoing",
          senderType: "bot",
          text: "Thanks for calling",
          contentAttributes: {},
          createdAt,
        } as never,
      },
      // A retry budget is still in hand: the error must not use it.
      0,
      true,
    )

    expect(result).toEqual({ messageIds: [], sentCount: 0 })
    // No `message:failed` → the provider Error Log listener never runs.
    expect(failedEmits()).toHaveLength(0)
    expect(mockReconcileChannelSendError).not.toHaveBeenCalled()
    // settleFailedOutgoingMessage ran once, as a final failure: row removed.
    expect(mockHardDelete).toHaveBeenCalledTimes(1)
    expect(mockHardDelete).toHaveBeenCalledWith({
      id: "msg-voice",
      workspaceId: "ws-1",
      conversationId: expect.any(String),
      createdAt,
    })
    expect(mockUpdateSendError).not.toHaveBeenCalled()
  })

  test("sendFlowStepToChannel rethrows VoiceCallEndedError without reconciling", async () => {
    await expect(
      sendFlowStepToChannel({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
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
      }),
    ).rejects.toBeInstanceOf(VoiceCallEndedError)

    expect(mockReconcileChannelSendError).not.toHaveBeenCalled()
  })
  test("sendFlowStepToChannel passes voice answer hints from the pending challenge and the step marks", async () => {
    mockRunChannelHandler.mockResolvedValue({ messageIds: [], sentCount: 1 })
    const step = { challenge: { type: "step", data: {} } }
    const send = (
      attrs: unknown,
      marks: { stepQuestion?: boolean; precedesStepQuestion?: boolean } = {},
      channel = "voice",
    ) =>
      sendFlowStepToChannel({
        ...marks,
        conversation: { ...conversation, additionalAttributes: attrs } as never,
        contactInbox: { ...contactInbox, channel } as never,
        flowId: "flow-1",
        step: {
          id: "step-1",
          stepType: "sendText",
          text: "What is your number?",
          buttons: [],
        } as never,
        botSentAnalytics: {
          triggerHandler: "sendFlowStep",
          triggerType: "message_bot_sent_flow",
        },
      })
    const hintsOf = (n: number) => {
      const data = (
        mockRunChannelHandler.mock.calls[n] as unknown as [
          string,
          string,
          { data: Record<string, unknown> },
        ]
      )[2].data
      return {
        awaitingStepAnswer: data.awaitingStepAnswer,
        stepQuestion: data.stepQuestion,
        precedesStepQuestion: data.precedesStepQuestion,
      }
    }

    // The question's prompt while its challenge is pending: answer mode.
    await send(step, { stepQuestion: true })
    // Anything else while the challenge is pending (retry message, other
    // text): pending mode only.
    await send(step)
    // Instruction text before the question in the same node: pending mode,
    // although the challenge is not written yet.
    await send(null, { precedesStepQuestion: true })
    // A prompt whose challenge was settled meanwhile is spoken normally.
    await send(null, { stepQuestion: true })
    // A quick-reply challenge, or another channel: nothing.
    await send({ challenge: { type: "quickReply", data: {} } })
    await send(step, { stepQuestion: true }, "messenger")

    const none = {
      awaitingStepAnswer: undefined,
      stepQuestion: undefined,
      precedesStepQuestion: undefined,
    }
    expect([0, 1, 2, 3, 4, 5].map(hintsOf)).toEqual([
      { ...none, awaitingStepAnswer: true, stepQuestion: true },
      { ...none, awaitingStepAnswer: true },
      // Held by the call and spoken together with the question.
      { ...none, awaitingStepAnswer: true, precedesStepQuestion: true },
      none,
      none,
      none,
    ])
  })
})
