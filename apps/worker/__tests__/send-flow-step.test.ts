import { beforeEach, describe, expect, test, vi } from "vitest"

const HTTP_URL_RE = /^https?:\/\//i

// ---------------------------------------------------------------------------
// Hoist mock references
// ---------------------------------------------------------------------------

const {
  mockRepositoryCreate,
  mockRepositoryCreateWithAttachments,
  mockCreateMessageRepository,
  mockFindConversation,
  mockFindContactInbox,
  mockBroadcast,
  mockEmit,
  mockresolveTenantSettings,
  mockResolveContactVariables,
  mockResolveMediaUrl,
  mockUploadFileFromUrl,
  mockSendFlowStepToChannel,
  mockSendMessageToChannel,
  mockProcessWhatsappTemplate,
  mockProcessMessengerTemplate,
  mockRecordOutboundFlowStep,
  mockPrepareChannelPost,
  mockRecordOutboundMessageActivity,
  mockRecordSendFailure,
  mockInvalidateTracking,
  mockConversationInvalidate,
  mockFindAppointmentCalendarBySlug,
  mockSignAppointmentWebviewToken,
  mockMarkReadByOutbound,
  mockPrepareProductMessage,
  mockLogProviderErrorForChannel,
  mockMarkContactFailed,
} = vi.hoisted(() => {
  const mockFindConversation = vi.fn()
  const mockFindContactInbox = vi.fn()

  const mockRepositoryCreate = vi.fn().mockResolvedValue({
    id: "msg-created",
    contactInboxId: "ci-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    messageType: "outgoing",
    contentType: "text",
    senderType: "bot",
    sourceId: null,
    text: "hello",
    contentAttributes: {},
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  })

  const mockRepositoryCreateWithAttachments = vi.fn().mockResolvedValue({
    id: "msg-with-att",
    contactInboxId: "ci-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    messageType: "outgoing",
    contentType: "text",
    senderType: "bot",
    sourceId: null,
    text: null,
    contentAttributes: {},
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    attachments: [],
  })

  const mockCreateMessageRepository = vi.fn().mockResolvedValue({
    create: mockRepositoryCreate,
    createWithAttachments: mockRepositoryCreateWithAttachments,
  })

  return {
    mockRepositoryCreate,
    mockRepositoryCreateWithAttachments,
    mockCreateMessageRepository,
    mockFindConversation,
    mockFindContactInbox,
    mockBroadcast: vi.fn(),
    mockEmit: vi.fn().mockResolvedValue(undefined),
    mockresolveTenantSettings: vi
      .fn()
      .mockResolvedValue({ storageUrl: "https://storage.example.com" }),
    mockResolveContactVariables: vi
      .fn()
      .mockImplementation(
        (_contactId: string, step: unknown, _source: unknown) =>
          Promise.resolve(step),
      ),
    mockResolveMediaUrl: vi.fn(
      async (
        ref: {
          attachmentId: string
          channel: string
          kind: "attachment"
          originPath: string
        },
        finalize: (key: string) => string | Promise<string>,
      ) => {
        if (ref.originPath.startsWith("failed:")) {
          return null
        }
        return ["messenger", "instagram", "whatsapp"].includes(ref.channel) &&
          HTTP_URL_RE.test(ref.originPath)
          ? `https://app.example.com/media/attachment/${ref.attachmentId}`
          : await finalize(ref.originPath)
      },
    ),
    mockUploadFileFromUrl: vi.fn().mockResolvedValue({
      originPath: "public/space/ws-1/conversations/conv-1/file-id",
      fileType: "image/jpeg",
      fileSize: 12_345,
      fileName: "image.jpg",
    }),
    mockSendFlowStepToChannel: vi
      .fn()
      .mockResolvedValue({ messageIds: ["provider-1"], sentCount: 1 }),
    mockSendMessageToChannel: vi
      .fn()
      .mockResolvedValue({ messageIds: ["provider-comment-1"], sentCount: 1 }),
    mockProcessWhatsappTemplate: vi
      .fn()
      .mockResolvedValue({ messageId: "msg-wa" }),
    mockProcessMessengerTemplate: vi
      .fn()
      .mockResolvedValue({ messageId: "msg-ms" }),
    mockRecordOutboundFlowStep: vi
      .fn()
      .mockResolvedValue({ cacheTags: ["contacts:contact-1:contact-inboxes"] }),
    mockRecordOutboundMessageActivity: vi
      .fn()
      .mockResolvedValue({ cacheTags: ["contacts:contact-1:contact-inboxes"] }),
    mockRecordSendFailure: vi.fn().mockResolvedValue(undefined),
    mockInvalidateTracking: vi.fn().mockResolvedValue(undefined),
    mockConversationInvalidate: vi.fn().mockResolvedValue(undefined),
    mockFindAppointmentCalendarBySlug: vi.fn(),
    mockSignAppointmentWebviewToken: vi.fn().mockResolvedValue("webview-token"),
    mockMarkReadByOutbound: vi.fn().mockResolvedValue(true),
    mockPrepareProductMessage: vi.fn(),
    mockPrepareChannelPost: vi.fn(),
    mockLogProviderErrorForChannel: vi.fn().mockResolvedValue(undefined),
    mockMarkContactFailed: vi.fn().mockResolvedValue(undefined),
  }
})

const { mockResolveCollectionStep } = vi.hoisted(() => ({
  mockResolveCollectionStep: vi.fn(),
}))

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: mockCreateMessageRepository,
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {},
  eq: vi.fn(),
}))

vi.mock("@chatbotx.io/analytics", () => ({
  botMessageFallbackReasons: {
    enum: {
      button_not_found: "button_not_found",
      handler_error_to_fallback: "handler_error_to_fallback",
      no_content: "no_content",
      unsupported_message_type: "unsupported_message_type",
    },
  },
  botMessageResults: { enum: { fallback: "fallback", success: "success" } },
  botMessageRouteTypes: {
    enum: { agent: "agent", fallback: "fallback", flow: "flow" },
  },
  trackingResponseTypes: {
    enum: {
      ai_agent: "ai_agent",
      automated_response: "automated_response",
      flow: "flow",
      none: "none",
    },
  },
}))

vi.mock("@chatbotx.io/database/schema", () => {
  const schema = { pick: vi.fn(() => schema) }
  return {
    createSelectSchema: vi.fn(() => schema),
    integrationWebchatModel: {},
    messageModel: { id: "id", sourceId: "sourceId" },
    contactInboxModel: { id: "id" },
    conversationModel: { id: "id", lastActivityAt: "lastActivityAt" },
  }
})

const mockRecordStoredWebhookEvent = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)

vi.mock("@chatbotx.io/business", () => ({
  recordStoredMessageWebhookEventBestEffort: mockRecordStoredWebhookEvent,
  recordMessageWebhookEventBestEffort: vi.fn().mockResolvedValue(undefined),
  recordMessageWebhookEvent: vi.fn().mockResolvedValue(undefined),
  broadcastService: { markContactFailed: mockMarkContactFailed },
  appointmentCalendarService: {
    findByPublicLinkSlug: mockFindAppointmentCalendarBySlug,
  },
  publishWorkspaceRealtimeEvent: mockBroadcast,
  queueWorkspaceRealtimeEvent: mockBroadcast,
  queueMessageCreatedEvent: (
    workspaceId: string,
    data: unknown,
    conversation: {
      assignedInboxTeamId?: string | null
      assignedUserId?: string | null
      inboxId?: string | null
    },
    inboxId?: string,
  ) => {
    const resolvedInboxId = inboxId ?? conversation.inboxId
    return mockBroadcast(workspaceId, {
      eventType: "messageCreated",
      data,
      route: {
        assignedTeamIds: conversation.assignedInboxTeamId
          ? [conversation.assignedInboxTeamId]
          : [],
        assignedUserIds: conversation.assignedUserId
          ? [conversation.assignedUserId]
          : [],
        ...(resolvedInboxId ? { inboxId: resolvedInboxId } : {}),
      },
    })
  },
  publishGuestRealtimeEvent: vi.fn().mockResolvedValue(undefined),
  contactInboxService: {
    findByUncached: mockFindContactInbox,
    findRecentByContactId: mockFindContactInbox,
    recordSendFailure: mockRecordSendFailure,
    invalidateTracking: mockInvalidateTracking,
  },
  conversationService: {
    findByIdWithContactUnscoped: mockFindConversation,
    invalidate: mockConversationInvalidate,
    recordOutboundFlowStep: mockRecordOutboundFlowStep,
    recordOutboundMessageActivity: mockRecordOutboundMessageActivity,
    markReadByOutbound: mockMarkReadByOutbound,
  },
  productMessageService: { prepareOutgoing: mockPrepareProductMessage },
  channelPostShareService: { prepareOutgoing: mockPrepareChannelPost },
  resolveCollectionStep: mockResolveCollectionStep,
  resolveTenantSettings: mockresolveTenantSettings,
  messageService: {
    create: mockRepositoryCreate,
    createWithAttachments: (input: {
      attachments: unknown[]
      message: unknown
    }) => mockRepositoryCreateWithAttachments(input.message, input.attachments),
  },
  resolveMediaUrl: mockResolveMediaUrl,
}))

vi.mock("@chatbotx.io/business/error-log", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/business/error-log")>()
  return {
    ...actual,
    logProviderErrorForChannel: mockLogProviderErrorForChannel,
  }
})

vi.mock("@chatbotx.io/encryption", () => ({
  signAppointmentWebviewToken: mockSignAppointmentWebviewToken,
}))

// Its own subpath, not the barrel: `node:crypto` modules stay out of
// `@chatbotx.io/encryption`'s index so the builder's Edge bundle can load it.
// Only the HMAC is stubbed here — `@chatbotx.io/business/open-link` runs for
// real, so the exemptions it decides (same origin, self channel) stay covered.
vi.mock("@chatbotx.io/encryption/open-link-token", () => ({
  signOpenLinkUrl: vi.fn(() => "open-link-signature"),
  verifyOpenLinkUrl: vi.fn(() => true),
}))

// No step here carries an Open Mini App button, so the Mini App lookup is
// never reached; mocked only to keep its DB-backed module out of the import.
vi.mock("@chatbotx.io/business/mini-app", () => ({
  miniAppService: { findUnscoped: vi.fn() },
}))
vi.mock("@chatbotx.io/business/utils", () => ({
  getPublicFileUrl: vi.fn((path: string, base: string) => `${base}/${path}`),
}))

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: mockEmit,
}))

vi.mock("@chatbotx.io/realtime-protocol", () => ({
  RealtimeEventType: { messageCreated: "messageCreated" },
  routeForConversation: vi.fn(
    (
      conversation: {
        assignedInboxTeamId?: string | null
        assignedUserId?: string | null
        inboxId?: string | null
      },
      inboxId?: string | null,
    ) => ({
      assignedTeamIds: conversation.assignedInboxTeamId
        ? [conversation.assignedInboxTeamId]
        : [],
      assignedUserIds: conversation.assignedUserId
        ? [conversation.assignedUserId]
        : [],
      inboxId: inboxId ?? conversation.inboxId,
    }),
  ),
}))

vi.mock("@chatbotx.io/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/sdk")>()
  return {
    ...actual,
    parseSdkError: vi.fn().mockResolvedValue({ message: "sdk error" }),
    IntegrationException: class IntegrationException extends Error {},
  }
})

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: vi.fn(() => "test-id") }
})

vi.mock("@chatbotx.io/variables", () => ({
  resolveContactVariablesDeep: mockResolveContactVariables,
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploadFileFromUrl: mockUploadFileFromUrl,
}))

vi.mock("@chatbotx.io/flow-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/flow-config")>()
  return { ...actual }
})

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("../src/services/integrations", () => ({
  allIntegrations: {},
  resolveIntegrationContextFromContactInbox: vi.fn(),
}))

const mockSettleFailedOutgoingMessage = vi.hoisted(() =>
  vi.fn().mockResolvedValue("removed"),
)

vi.mock("../src/chat/handlers/send-message", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/chat/handlers/send-message")>()
  return {
    ...actual,
    sendFlowStepToChannel: mockSendFlowStepToChannel,
    sendMessageToChannel: mockSendMessageToChannel,
    settleFailedOutgoingMessage: mockSettleFailedOutgoingMessage,
    markConversationReadAfterDelivery: mockMarkReadByOutbound,
  }
})

const { mockRememberSmsDirectMessage } = vi.hoisted(() => ({
  mockRememberSmsDirectMessage: vi.fn(async () => undefined),
}))
vi.mock("../src/chat/utils/sms-direct", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/chat/utils/sms-direct")>()
  return { ...actual, rememberSmsDirectMessage: mockRememberSmsDirectMessage }
})

vi.mock("../src/chat/handlers/send-messenger-template", () => ({
  processMessengerTemplate: mockProcessMessengerTemplate,
}))

vi.mock("../src/chat/handlers/send-whatsapp-template", () => ({
  processWhatsappTemplate: mockProcessWhatsappTemplate,
}))

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import {
  BROADCAST_PAYLOAD_TYPE,
  SEQUENCE_SCHEDULE_PAYLOAD_TYPE,
  sendTextStepSchema,
} from "@chatbotx.io/flow-config"
import type { ChatJobSendFlowStep } from "@chatbotx.io/worker-config"
import { logger } from "../src/lib/logger"

const { sendChatMessage, sendFlowStep } = await import(
  "../src/chat/handlers/send-flow-step"
)

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type SendFlowStepData = ChatJobSendFlowStep["data"]

const fakeConversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
  contact: { id: "contact-1" },
} as unknown as NonNullable<SendFlowStepData["conversationId"]>

const fakeContactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  channel: "messenger",
  contactId: "contact-1",
  sourceId: "src-ci-1",
  source: "messenger",
  lastMessageAt: new Date("2026-01-01T00:00:00Z"),
} as unknown as NonNullable<SendFlowStepData>

// sendText step — no url
const sendTextStep = {
  id: "step-1",
  nodeId: "node-1",
  stepType: "sendText",
  text: "hello from flow",
  buttons: [],
} as unknown as SendFlowStepData["step"]

// sendImage step — has url property
const sendImageStep = {
  id: "step-2",
  nodeId: "node-2",
  stepType: "sendImage",
  url: "https://example.com/img.jpg",
  buttons: [],
} as unknown as SendFlowStepData["step"]

const baseParams: SendFlowStepData = {
  conversationId: "conv-1",
  flowId: "flow-1",
  flowVersionId: "fv-1",
  step: sendTextStep,
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("sendFlowStep", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindConversation.mockResolvedValue(fakeConversation)
    mockFindContactInbox.mockResolvedValue(fakeContactInbox)
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments: mockRepositoryCreateWithAttachments,
    })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
      appUrl: "https://app.example.test",
    })
    mockResolveContactVariables.mockImplementation(
      (_contactId: string, step: unknown, _source: unknown) =>
        Promise.resolve(step),
    )
    mockRepositoryCreate.mockResolvedValue({
      id: "msg-created",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: "hello from flow",
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    })
    mockRepositoryCreateWithAttachments.mockResolvedValue({
      id: "msg-with-att",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: null,
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
      attachments: [],
    })
    mockUploadFileFromUrl.mockResolvedValue({
      originPath: "public/space/ws-1/conversations/conv-1/test-id",
      fileType: "image/jpeg",
      fileSize: 12_345,
      fileName: "image.jpg",
    })
    mockSendFlowStepToChannel.mockResolvedValue({
      messageIds: ["provider-1"],
      sentCount: 1,
    })
    mockSendMessageToChannel.mockResolvedValue({
      messageIds: ["provider-comment-1"],
      sentCount: 1,
    })
    mockEmit.mockResolvedValue(undefined)
    mockFindAppointmentCalendarBySlug.mockResolvedValue(null)
    mockSignAppointmentWebviewToken.mockResolvedValue("webview-token")
    mockMarkReadByOutbound.mockResolvedValue(true)
  })

  test("returns early when conversation not found — repository not called", async () => {
    mockFindConversation.mockResolvedValue(null)

    await sendFlowStep(baseParams)

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
  })

  test("returns early when contactInbox not found — repository not called", async () => {
    mockFindContactInbox.mockResolvedValue(null)

    await sendFlowStep(baseParams)

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
  })

  test("forwards appointmentId when resolving contact variables", async () => {
    await sendFlowStep({
      ...baseParams,
      appointmentId: "appointment-1",
    })

    expect(mockResolveContactVariables).toHaveBeenCalledWith(
      "contact-1",
      sendTextStep,
      expect.objectContaining({
        appointmentId: "appointment-1",
      }),
      expect.anything(),
    )
  })

  test("forwards sentByUserId when resolving contact variables", async () => {
    await sendFlowStep({
      ...baseParams,
      sentByUserId: "user-1",
    })

    expect(mockResolveContactVariables).toHaveBeenCalledWith(
      "contact-1",
      sendTextStep,
      expect.objectContaining({ sentByUserId: "user-1" }),
      expect.anything(),
    )
  })

  test("does not set sentByUserId when the flow was not sent by an inbox user", async () => {
    await sendFlowStep(baseParams)

    const source = mockResolveContactVariables.mock.calls[0]?.[2] as Record<
      string,
      unknown
    >
    expect(source).not.toHaveProperty("sentByUserId")
  })

  // Only deliverable steps reach this resolve, so every string in them is
  // author copy — unlike the external-request/JavaScript handlers, which
  // resolve separately and must leave `{a|b}` alone.
  test("opts into spintax when resolving a deliverable step", async () => {
    await sendFlowStep(baseParams)

    expect(mockResolveContactVariables).toHaveBeenCalledWith(
      "contact-1",
      sendTextStep,
      expect.anything(),
      { spintax: true },
    )
  })

  test("skips non-deliverable AI steps instead of sending an empty channel message", async () => {
    const aiAnalyzeImageStep = {
      id: "step-ai-image",
      nodeId: "node-ai",
      stepType: "aiAnalyzeImage",
      provider: "openaiCompatible",
      integrationId: "integration-1",
      model: "vision-model",
      prompt: "Describe this image",
      inputFieldId: "image-field",
      outputFieldId: "output-field",
      temperature: 0.4,
      maxOutputTokens: 512,
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({ ...baseParams, step: aiAnalyzeImageStep })

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockRepositoryCreateWithAttachments).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })

  test("skips blank sendText steps instead of sending an empty Messenger payload", async () => {
    const blankSendTextStep = {
      ...sendTextStep,
      text: "",
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({ ...baseParams, step: blankSendTextStep })

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockRepositoryCreateWithAttachments).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })

  test.each([
    ["sendQuickReply", { message: "   ", quickReplies: [] }],
    ["whatsappCallButton", { text: "   ", buttonLabel: "Call" }],
    ["sendViewCatalog", { text: "   ", footer: "", thumbnailProductId: "" }],
  ])("skips a whitespace-only %s step instead of sending an empty message", async (stepType, fields) => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
    })
    const blankStep = {
      id: "step-blank",
      nodeId: "node-blank",
      stepType,
      ...fields,
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({ ...baseParams, step: blankStep })

    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })

  test.each([
    ["sendText", { text: "Hello", buttons: [] }],
    ["whatsappCallButton", { text: "Hello", buttonLabel: "Call" }],
    [
      "sendViewCatalog",
      { text: "Hello", footer: "Bye", thumbnailProductId: "sku-1" },
    ],
  ])("stores the %s body as the message text so the inbox shows it", async (stepType, fields) => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
    })
    const step = {
      id: "step-text",
      nodeId: "node-text",
      stepType,
      ...fields,
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({ ...baseParams, step })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Hello" }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledTimes(1)
  })

  test("passes Get User Data's stepQuestion mark through to the channel send", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
    })
    const step = {
      id: "step-question",
      nodeId: "node-question",
      stepType: "sendText",
      text: "What is your number?",
      buttons: [],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      step,
      stepQuestion: true,
      precedesStepQuestion: true,
    })
    expect(mockSendFlowStepToChannel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stepQuestion: true,
        precedesStepQuestion: true,
      }),
    )

    await sendFlowStep({ ...baseParams, step })
    expect(mockSendFlowStepToChannel).toHaveBeenLastCalledWith(
      expect.objectContaining({ stepQuestion: undefined }),
    )
  })

  test("marks a sendViewCatalog message with its resolved footer so the inbox can show the catalog button", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
    })
    const step = {
      id: "step-catalog",
      nodeId: "node-catalog",
      stepType: "sendViewCatalog",
      text: "Browse",
      footer: "Free shipping",
      thumbnailProductId: "sku-1",
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({ ...baseParams, step })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({
          viewCatalog: { footer: "Free shipping" },
        }),
      }),
    )
  })

  test("does not mark other text steps as a view-catalog message", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
    })
    const step = {
      id: "step-text-plain",
      nodeId: "node-text-plain",
      stepType: "sendText",
      text: "Hello",
      buttons: [],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({ ...baseParams, step })

    expect(
      mockRepositoryCreate.mock.calls.at(-1)?.[0]?.contentAttributes,
    ).not.toHaveProperty("viewCatalog")
  })

  test("skips a step the RESOLVED channel's policy marks unsupported (omnichannel sendCard reaching Telegram)", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "telegram",
    })
    const cardStep = {
      id: "step-card-telegram",
      nodeId: "node-card",
      stepType: "sendCard",
      cards: [{ id: "card-1", title: "Card", buttons: [] }],
      buttons: [],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({ ...baseParams, step: cardStep })

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockRepositoryCreateWithAttachments).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })

  describe("card button limit of the resolved channel", () => {
    const fiveButtons = Array.from({ length: 5 }, (_, index) => ({
      id: `b${index + 1}`,
      label: `Option ${index + 1}`,
      buttonType: null,
      beforeStep: null,
      steps: [],
    }))
    const lineTextStep = {
      id: "step-line",
      nodeId: "node-line",
      stepType: "sendText",
      text: "Pick one",
      buttons: fiveButtons,
    } as unknown as SendFlowStepData["step"]
    const lineCarouselStep = {
      id: "step-line-carousel",
      nodeId: "node-line",
      stepType: "sendCarousel",
      layout: "horizontal",
      cards: [
        { id: "c1", stepType: "sendCard", title: "A", buttons: fiveButtons },
      ],
    } as unknown as SendFlowStepData["step"]
    const DROPPED =
      "Dropping card buttons over the resolved channel's card button limit"
    const sentStep = () =>
      mockSendFlowStepToChannel.mock.calls.at(-1)?.[0]?.step as {
        buttons?: { id: string }[]
        cards?: { buttons: { id: string }[] }[]
      }

    test("a 5-button text step is passed to a 3-button channel unchanged", async () => {
      await sendFlowStep({
        ...baseParams,
        contactInboxId: "ci-1",
        step: lineTextStep,
      })

      expect(sentStep().buttons).toHaveLength(5)
      expect(logger.warn).not.toHaveBeenCalledWith(expect.anything(), DROPPED)
    })

    test("each carousel card is cut to the channel's card limit and logged", async () => {
      await sendFlowStep({
        ...baseParams,
        contactInboxId: "ci-1",
        step: lineCarouselStep,
      })

      expect(sentStep().cards?.[0]?.buttons.map((button) => button.id)).toEqual(
        ["b1", "b2", "b3"],
      )
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: "messenger",
          dropped: [{ group: "cards.0", kept: 3, dropped: 2 }],
        }),
        DROPPED,
      )
    })

    test("LINE keeps all 5 card buttons and logs nothing", async () => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        channel: "line",
      })

      await sendFlowStep({
        ...baseParams,
        contactInboxId: "ci-1",
        step: lineCarouselStep,
      })

      expect(sentStep().cards?.[0]?.buttons).toHaveLength(5)
      expect(logger.warn).not.toHaveBeenCalledWith(expect.anything(), DROPPED)
    })
  })

  describe("whatsappLocation step", () => {
    const locationStep = {
      id: "step-location",
      nodeId: "node-location",
      stepType: "whatsappLocation",
      name: "Head office",
      address: "1 Main St",
      latitude: 15.5614,
      longitude: 108.4867,
    } as unknown as SendFlowStepData["step"]

    test("stores a location message with its coordinates on WhatsApp", async () => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        channel: "whatsapp",
      })

      await sendFlowStep({ ...baseParams, step: locationStep })

      expect(mockRepositoryCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          contentType: "location",
          text: "Head office: 1 Main St",
          contentAttributes: expect.objectContaining({
            latitude: "15.5614",
            longitude: "108.4867",
            name: "Head office",
            address: "1 Main St",
            stepId: "step-location",
          }),
        }),
      )
      expect(mockSendFlowStepToChannel).toHaveBeenCalledTimes(1)
    })

    test("skips the step when an omnichannel flow reaches a non-WhatsApp contact", async () => {
      await sendFlowStep({ ...baseParams, step: locationStep })

      expect(mockRepositoryCreate).not.toHaveBeenCalled()
      expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
    })
  })

  test("calls repository.create() for step without url (sendText)", async () => {
    await sendFlowStep({
      ...baseParams,
      sendFrom: "inbox",
      step: sendTextStep,
    })

    expect(mockRepositoryCreate).toHaveBeenCalledTimes(1)
    expect(mockRepositoryCreateWithAttachments).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        messageType: "outgoing",
        senderType: "bot",
        workspaceId: "ws-1",
        conversationId: "conv-1",
      }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        botSentAnalytics: {
          triggerHandler: "sendFlowStep",
          triggerType: "message_bot_sent_flow",
        },
        sendFrom: "inbox",
      }),
    )
    expect(mockResolveContactVariables).toHaveBeenCalledWith(
      "contact-1",
      sendTextStep,
      expect.objectContaining({
        contactInbox: expect.objectContaining({ id: "ci-1" }),
      }),
      expect.anything(),
    )
  })

  test("uses the job contactInboxId instead of falling back to the latest inbox", async () => {
    const broadcastContactInbox = {
      ...fakeContactInbox,
      id: "ci-broadcast",
      sourceId: "src-ci-broadcast",
    } as unknown as typeof fakeContactInbox
    mockFindContactInbox.mockResolvedValueOnce(broadcastContactInbox)

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-broadcast",
      isBulkBroadcast: true,
      metadata: {
        type: "broadcast",
        broadcastId: "broadcast-1",
        contactInboxId: "ci-broadcast",
      },
    })

    expect(mockFindContactInbox).toHaveBeenCalledWith({
      where: {
        id: "ci-broadcast",
        contactId: "contact-1",
      },
    })
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInboxId: "ci-broadcast",
        contentAttributes: expect.objectContaining({
          metadata: expect.objectContaining({
            type: "broadcast",
            contactInboxId: "ci-broadcast",
          }),
        }),
      }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInbox: expect.objectContaining({ id: "ci-broadcast" }),
        messageId: "msg-created",
      }),
    )
    expect(mockBroadcast).not.toHaveBeenCalled()
    expect(mockRecordOutboundFlowStep).toHaveBeenCalledWith(
      expect.objectContaining({ closeHumanReplyWindow: false }),
    )
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith(
      expect.objectContaining({ silent: true }),
    )
  })

  test("publishes a broadcast button continuation with preserved metadata", async () => {
    await sendFlowStep({
      ...baseParams,
      metadata: {
        type: "broadcast",
        broadcastId: "broadcast-1",
        contactInboxId: "ci-1",
      },
    })

    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({ eventType: "messageCreated" }),
    )
    expect(mockRecordOutboundFlowStep).toHaveBeenCalledWith(
      expect.objectContaining({
        // Proactive broadcast sends never close the waiting window.
        closeHumanReplyWindow: false,
      }),
    )
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith(
      expect.objectContaining({ silent: false }),
    )
  })

  test("a plain bot flow step closes the human reply window", async () => {
    await sendFlowStep(baseParams)

    expect(mockRecordOutboundFlowStep).toHaveBeenCalledWith(
      expect.objectContaining({ closeHumanReplyWindow: true }),
    )
  })

  describe("a failed send", () => {
    beforeEach(() => {
      mockSendFlowStepToChannel.mockRejectedValueOnce(new Error("rejected"))
    })

    test("of an automated flow step settles its message without the inbox rule", async () => {
      await sendFlowStep(baseParams)

      expect(mockEmit).toHaveBeenCalledWith(
        "message:failed",
        expect.objectContaining({ willRetry: false }),
      )
      expect(mockSettleFailedOutgoingMessage).toHaveBeenCalledWith({
        message: expect.objectContaining({ id: "msg-created" }),
        conversationId: "conv-1",
        workspaceId: "ws-1",
        errorMessage: expect.any(String),
        sendFrom: undefined,
        silent: false,
      })
    })

    test("announces message_failed before the row is settled", async () => {
      const order: string[] = []
      mockRecordStoredWebhookEvent.mockImplementationOnce(() => {
        order.push("webhook")
        return Promise.resolve()
      })
      mockSettleFailedOutgoingMessage.mockImplementationOnce(() => {
        order.push("settle")
        return Promise.resolve("removed")
      })

      await sendFlowStep(baseParams)

      expect(order).toEqual(["webhook", "settle"])
      expect(mockRecordStoredWebhookEvent).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "msg-created" }),
        expect.objectContaining({ event: "failed" }),
      )
    })

    test("of a flow sent from the inbox passes sendFrom so the message is kept", async () => {
      await sendFlowStep({ ...baseParams, sendFrom: "inbox" })

      expect(mockSettleFailedOutgoingMessage).toHaveBeenCalledWith(
        expect.objectContaining({ sendFrom: "inbox" }),
      )
    })

    test("of a bulk broadcast step settles silently", async () => {
      await sendFlowStep({
        ...baseParams,
        isBulkBroadcast: true,
        metadata: { type: BROADCAST_PAYLOAD_TYPE } as never,
      })

      expect(mockSettleFailedOutgoingMessage).toHaveBeenCalledWith(
        expect.objectContaining({ silent: true }),
      )
    })
  })

  test("a throw after the channel accepted the step never announces message_failed", async () => {
    mockSendFlowStepToChannel.mockImplementationOnce(
      (input: { dispatch: { accepted: boolean } }) => {
        input.dispatch.accepted = true
        return Promise.reject(new Error("bookkeeping failed"))
      },
    )

    await sendFlowStep(baseParams)

    expect(mockRecordStoredWebhookEvent).not.toHaveBeenCalled()
  })

  test("VoiceCallEndedError settles silently", async () => {
    const { VoiceCallEndedError } = await import("@chatbotx.io/sdk")
    mockSendFlowStepToChannel.mockRejectedValueOnce(new VoiceCallEndedError())

    await sendFlowStep({
      ...baseParams,
      trackingContext: {
        aiProvider: "none",
        conversationId: "conv-1",
        messageId: "trigger-1",
        responseType: "flow",
        startTime: Date.now(),
        triggerType: "bot_response_default_reply_flow_no_ai_agent",
        workspaceId: "ws-1",
      },
    } as never)

    // The caller hung up: not a failed send — no `message:failed` (so no
    // provider Error Log), no fallback analytics, the row is removed once.
    expect(mockEmit).not.toHaveBeenCalledWith(
      "message:failed",
      expect.anything(),
    )
    expect(mockEmit).not.toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.anything(),
    )
    expect(mockLogProviderErrorForChannel).not.toHaveBeenCalled()
    expect(mockSettleFailedOutgoingMessage).toHaveBeenCalledTimes(1)
    expect(mockSettleFailedOutgoingMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ id: "msg-created" }),
        willRetry: false,
      }),
    )
  })

  test("SmsNotOptedInError is settled through the real settle (one Error Log row, no message:failed) and sendFlowStep resolves", async () => {
    const { SmsNotOptedInError } = await import("@chatbotx.io/sdk")
    mockSendFlowStepToChannel.mockRejectedValueOnce(new SmsNotOptedInError())

    // Resolving (not throwing) is what lets the flow carry on to the next step.
    await expect(sendFlowStep(baseParams)).resolves.toBeUndefined()

    expect(mockLogProviderErrorForChannel).toHaveBeenCalledTimes(1)
    expect(mockLogProviderErrorForChannel).toHaveBeenCalledWith(
      "sms",
      expect.objectContaining({
        workspaceId: "ws-1",
        error: expect.objectContaining({
          message: "Contact has not opted in to SMS",
        }),
      }),
    )
    expect(mockEmit).not.toHaveBeenCalledWith(
      "message:failed",
      expect.anything(),
    )
    expect(mockEmit).not.toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.anything(),
    )
  })

  test("a blocked SMS step of a broadcast marks the recipient failed, not an Error Log row", async () => {
    const { SmsNotOptedInError } = await import("@chatbotx.io/sdk")
    mockSendFlowStepToChannel.mockRejectedValueOnce(new SmsNotOptedInError())

    await sendFlowStep({
      ...baseParams,
      isBulkBroadcast: true,
      metadata: {
        type: BROADCAST_PAYLOAD_TYPE,
        broadcastId: "bc-1",
      } as never,
    })

    expect(mockMarkContactFailed).toHaveBeenCalledWith(
      expect.objectContaining({ broadcastId: "bc-1" }),
    )
    expect(mockLogProviderErrorForChannel).not.toHaveBeenCalled()
  })

  test("a direct SMS is texted to the phone and stored on the run's contact inbox", async () => {
    await sendFlowStep({
      ...baseParams,
      step: sendTextStep,
      smsDirect: { inboxId: "inbox-sms", to: "+18777804236" },
    })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInboxId: "ci-1",
        contentAttributes: expect.objectContaining({ deliveryChannel: "sms" }),
      }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInbox: expect.objectContaining({
          id: "ci-1",
          contactId: "contact-1",
          inboxId: "inbox-sms",
          channel: "sms",
          sourceId: "+18777804236",
        }),
        messageId: "msg-created",
      }),
    )
    expect(mockRememberSmsDirectMessage).toHaveBeenCalledWith("provider-1", {
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
    })
  })

  test("a direct SMS that Twilio accepted is not failed when remembering it throws", async () => {
    mockRememberSmsDirectMessage.mockRejectedValueOnce(new Error("redis down"))

    await sendFlowStep({
      ...baseParams,
      step: sendTextStep,
      smsDirect: { inboxId: "inbox-sms", to: "+18777804236" },
    })

    expect(mockSettleFailedOutgoingMessage).not.toHaveBeenCalled()
    expect(mockEmit).not.toHaveBeenCalledWith(
      "message:failed",
      expect.anything(),
    )
    expect(mockEmit).toHaveBeenCalledWith("message:sent", expect.anything())
  })

  test("a normal send does not record a direct SMS", async () => {
    await sendFlowStep({ ...baseParams, step: sendTextStep })

    expect(mockRememberSmsDirectMessage).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.not.objectContaining({
          deliveryChannel: expect.anything(),
        }),
      }),
    )
  })

  test("stamps a flow step sent from the inbox as sentFromInbox", async () => {
    await sendFlowStep({ ...baseParams, sendFrom: "inbox" })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({ sentFromInbox: true }),
      }),
    )
  })

  test("stamps the member behind a manual flow step", async () => {
    await sendFlowStep({
      ...baseParams,
      sendFrom: "inbox",
      sentByUserId: "user-7",
    })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({ sentByUserId: "user-7" }),
      }),
    )
  })

  test("stamps the member behind an API flow step sent with a member token", async () => {
    await sendFlowStep({
      ...baseParams,
      sendFrom: "api",
      sentByUserId: "user-7",
    })

    const [created] = mockRepositoryCreate.mock.calls[0] as [
      { contentAttributes: Record<string, unknown> },
    ]
    expect(created.contentAttributes).toHaveProperty("sentByUserId", "user-7")
  })

  test("never stamps an automated flow step, even when a sender id is present", async () => {
    await sendFlowStep({ ...baseParams, sentByUserId: "user-7" })

    const [created] = mockRepositoryCreate.mock.calls[0] as [
      { contentAttributes: Record<string, unknown> },
    ]
    expect(created.contentAttributes).not.toHaveProperty("sentByUserId")
  })

  test("does not mark an API flow step sentFromInbox", async () => {
    await sendFlowStep({ ...baseParams, sendFrom: "api" })

    const [created] = mockRepositoryCreate.mock.calls[0] as [
      { contentAttributes: Record<string, unknown> },
    ]
    expect(created.contentAttributes).not.toHaveProperty("sentFromInbox")
  })

  test("an inbox-originated flow step leaves the window to the producer claim", async () => {
    await sendFlowStep({ ...baseParams, sendFrom: "inbox" })

    expect(mockRecordOutboundFlowStep).toHaveBeenCalledWith(
      expect.objectContaining({ closeHumanReplyWindow: false }),
    )
  })

  test("sequence schedule and bulk broadcast steps keep the window open", async () => {
    await sendFlowStep({
      ...baseParams,
      metadata: { type: "sequenceSchedule" },
    })
    await sendFlowStep({
      ...baseParams,
      isBulkBroadcast: true,
      metadata: { type: "broadcast", broadcastId: "b", contactInboxId: "ci-1" },
    })

    expect(mockRecordOutboundFlowStep).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ closeHumanReplyWindow: false }),
    )
    expect(mockRecordOutboundFlowStep).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ closeHumanReplyWindow: false }),
    )
  })

  test("keeps a second automatic broadcast step out of realtime", async () => {
    await sendFlowStep({
      ...baseParams,
      isBulkBroadcast: true,
      metadata: {
        type: "broadcast",
        broadcastId: "broadcast-1",
        contactInboxId: "ci-1",
      },
      step: { ...sendTextStep, id: "step-2" },
    })

    expect(mockBroadcast).not.toHaveBeenCalled()
    expect(mockRecordOutboundFlowStep).toHaveBeenCalledWith(
      expect.objectContaining({ closeHumanReplyWindow: false }),
    )
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith(
      expect.objectContaining({ silent: true }),
    )
  })

  test("signs pasted appointment booking links at send time", async () => {
    mockFindAppointmentCalendarBySlug.mockResolvedValueOnce({
      id: "calendar-1",
    })
    const bookingButtonStep = {
      ...sendTextStep,
      buttons: [
        {
          id: "button-1",
          label: "Book appointment",
          buttonType: "openWebsite",
          beforeStep: {
            id: "before-1",
            stepType: "openWebsite",
            url: "https://app.example.test/booking/public-slug",
            browserSize: 100,
          },
          steps: [],
        },
      ],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: bookingButtonStep,
    })

    expect(mockFindAppointmentCalendarBySlug).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      publicLinkSlug: "public-slug",
    })
    expect(mockSignAppointmentWebviewToken).toHaveBeenCalledWith({
      source: "flow",
      mode: "book",
      workspaceId: "ws-1",
      calendarId: "calendar-1",
      contactId: "contact-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      channel: "messenger",
      flowId: "flow-1",
      flowVersionId: "fv-1",
      stepId: "step-1",
    })
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        step: expect.objectContaining({
          buttons: [
            expect.objectContaining({
              beforeStep: expect.objectContaining({
                url: "https://app.example.test/booking/picker?token=webview-token",
              }),
            }),
          ],
        }),
      }),
    )
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({
          payload: expect.objectContaining({
            buttons: [
              expect.objectContaining({
                url: "https://app.example.test/booking/picker?token=webview-token",
              }),
            ],
          }),
        }),
      }),
    )
  })

  test("signs pasted appointment booking links from another origin", async () => {
    mockFindAppointmentCalendarBySlug.mockResolvedValueOnce({
      id: "calendar-1",
    })
    const bookingButtonStep = {
      ...sendTextStep,
      buttons: [
        {
          id: "button-1",
          label: "Book appointment",
          buttonType: "openWebsite",
          beforeStep: {
            id: "before-1",
            stepType: "openWebsite",
            url: "https://other.example.test/booking/public-slug",
            browserSize: 100,
          },
          steps: [],
        },
      ],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: bookingButtonStep,
    })

    expect(mockFindAppointmentCalendarBySlug).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      publicLinkSlug: "public-slug",
    })
    expect(mockSignAppointmentWebviewToken).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        calendarId: "calendar-1",
      }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        step: expect.objectContaining({
          buttons: [
            expect.objectContaining({
              beforeStep: expect.objectContaining({
                url: "https://app.example.test/booking/picker?token=webview-token",
              }),
            }),
          ],
        }),
      }),
    )
  })

  // -------------------------------------------------------------------------
  // Deep-link interstitial (`/go`)
  // -------------------------------------------------------------------------

  const openWebsiteStep = (url: string) =>
    ({
      ...sendTextStep,
      buttons: [
        {
          id: "button-1",
          label: "Open",
          buttonType: "openWebsite",
          beforeStep: {
            id: "before-1",
            stepType: "openWebsite",
            url,
            browserSize: 100,
          },
          steps: [],
        },
      ],
    }) as unknown as SendFlowStepData["step"]

  const sentButtonUrl = () =>
    mockSendFlowStepToChannel.mock.calls.at(-1)?.[0]?.step?.buttons?.[0]
      ?.beforeStep?.url

  const persistedButtonUrl = () =>
    mockRepositoryCreate.mock.calls.at(-1)?.[0]?.contentAttributes?.payload
      ?.buttons?.[0]?.url

  const GO_PREFIX = "https://app.example.test/go/ws-1?u="

  test("routes an open-website button through the interstitial, in both sinks", async () => {
    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: openWebsiteStep("https://zalo.me/g/owfqvp123"),
    })

    // The wire payload and the persisted Message row are encoded separately and
    // must not drift — that is the whole reason the rewrite happens upstream of
    // both.
    expect(sentButtonUrl()).toContain(GO_PREFIX)
    expect(persistedButtonUrl()).toBe(sentButtonUrl())
  })

  // -------------------------------------------------------------------------
  // Call Phone Number buttons
  // -------------------------------------------------------------------------

  const callPhoneStep = (phoneNumber: string, label = "Call") =>
    ({
      ...sendTextStep,
      buttons: [
        {
          id: "button-1",
          label,
          buttonType: "callPhoneNumber",
          beforeStep: {
            id: "before-1",
            stepType: "callPhoneNumber",
            phoneNumber,
          },
          steps: [],
        },
      ],
    }) as unknown as SendFlowStepData["step"]

  const sentCallButton = () =>
    mockSendFlowStepToChannel.mock.calls.at(-1)?.[0]?.step?.buttons?.[0]

  const persistedCallButton = () =>
    mockRepositoryCreate.mock.calls.at(-1)?.[0]?.contentAttributes?.payload
      ?.buttons?.[0]

  test("normalises a resolved call number and keeps the label on a native channel", async () => {
    mockResolveContactVariables.mockImplementation(
      (_contactId: string, step: unknown) =>
        Promise.resolve(
          JSON.parse(
            JSON.stringify(step).replace(
              "{{contact.phone}}",
              "+1 415 555 2671",
            ),
          ),
        ),
    )

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: callPhoneStep("{{contact.phone}}"),
    })

    expect(sentCallButton()).toMatchObject({
      label: "Call",
      buttonType: "callPhoneNumber",
      beforeStep: { phoneNumber: "+14155552671" },
    })
    expect(persistedCallButton()).toMatchObject({
      buttonType: "phoneNumber",
      label: "Call",
      phoneNumber: "+14155552671",
    })
  })

  test("shows the number in the title on a channel that cannot dial", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "telegram",
    })

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: callPhoneStep("+14155552671"),
    })

    expect(sentCallButton()?.label).toBe("Call +14155552671")
    // Stored as the reply button the contact actually got, not a dial link.
    expect(persistedCallButton()).toMatchObject({
      buttonType: "postback",
      label: "Call +14155552671",
    })
    expect(persistedCallButton()).not.toHaveProperty("phoneNumber")
  })

  test("degrades an unresolved number to an inert reply button", async () => {
    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: callPhoneStep("{{contact.phone}}"),
    })

    expect(sentCallButton()).toMatchObject({
      buttonType: null,
      beforeStep: null,
      label: "Call",
    })
    expect(persistedCallButton()).toMatchObject({
      buttonType: "postback",
      label: "Call",
    })
  })

  test("leaves every link outside the deep-link table untouched", async () => {
    // The detour exists to open a native app. A link it cannot open gains
    // nothing from it and would only put the builder in the path of a link that
    // worked fine without it.
    const url = "https://example.com/promo"

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: openWebsiteStep(url),
    })

    expect(sentButtonUrl()).toBe(url)
    expect(persistedButtonUrl()).toBe(url)
  })

  test("leaves a magic link alone so its click code can still be attached", async () => {
    // Covered twice over — a magic link is not in the deep-link table, and it is
    // same-origin. Pinned because the second guard is what stops a future table
    // entry from breaking attribution: `appendCodeToMagicLink` recognises magic
    // links by a `^/r/` pathname regex, so wrapping one means `?code=` is never
    // attached and every click on it goes unattributed.
    const magicLink = "https://app.example.test/r/ws-1/promo"

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: openWebsiteStep(magicLink),
    })

    expect(sentButtonUrl()).toBe(magicLink)
  })

  test("still routes an m.me link sent over Messenger", async () => {
    // The self-channel exemption must not catch this one: `m.me` inside
    // Messenger's own iOS webview is exactly the case that does nothing, so the
    // rule carries no channel and the link takes the detour.
    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: openWebsiteStep("https://m.me/9679565075442614"),
    })

    expect(sentButtonUrl()).toContain(GO_PREFIX)
  })

  test("leaves a Zalo link alone when the message goes out over Zalo", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "zalo",
    })
    const url = "https://zalo.me/g/owfqvp123"

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: openWebsiteStep(url),
    })

    expect(sentButtonUrl()).toBe(url)
  })

  test("routes card buttons and quick replies through the interstitial", async () => {
    const cardStep = {
      id: "step-1",
      nodeId: "node-1",
      stepType: "sendCard",
      cards: [
        {
          id: "card-1",
          title: "Card",
          buttons: [
            {
              id: "button-1",
              label: "Open",
              buttonType: "openWebsite",
              beforeStep: {
                id: "before-1",
                stepType: "openWebsite",
                url: "https://zalo.me/g/owfqvp123",
                browserSize: 100,
              },
              steps: [],
            },
          ],
        },
      ],
      buttons: [],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: cardStep,
      quickReplies: [
        {
          id: "qr-1",
          label: "Open",
          buttonType: "openWebsite",
          beforeStep: {
            id: "before-qr-1",
            stepType: "openWebsite",
            url: "https://zalo.me/g/quickreply1",
            browserSize: 100,
          },
          steps: [],
        },
      ],
    } as unknown as SendFlowStepData)

    const call = mockSendFlowStepToChannel.mock.calls.at(-1)?.[0]
    expect(call?.step?.cards?.[0]?.buttons?.[0]?.beforeStep?.url).toContain(
      GO_PREFIX,
    )
    expect(call?.quickReplies?.[0]?.url).toContain(GO_PREFIX)
  })

  test.each([
    ["broadcast", { type: "broadcast", broadcastId: "bc-1" }],
    ["sequence", { type: "sequence_schedule", sequenceStepId: "seq-step-1" }],
  ])("routes %s buttons through the interstitial as well", async (_label, metadata) => {
    // Broadcasts and sequences reach the channel through this same handler,
    // so they are covered by construction — pinned here because that is a
    // conclusion about a call chain, not something visible in this file.
    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: openWebsiteStep("https://zalo.me/g/owfqvp123"),
      metadata,
    } as unknown as SendFlowStepData)

    expect(sentButtonUrl()).toContain(GO_PREFIX)
  })

  test("signs latest-version appointment booking links with executed version", async () => {
    mockFindAppointmentCalendarBySlug.mockResolvedValueOnce({
      id: "calendar-1",
    })
    const bookingButtonStep = {
      ...sendTextStep,
      buttons: [
        {
          id: "button-1",
          label: "Book appointment",
          buttonType: "openWebsite",
          beforeStep: {
            id: "before-1",
            stepType: "openWebsite",
            url: "https://builder.chatbotx.online/booking/public-slug",
            browserSize: 100,
          },
          steps: [],
        },
      ],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      flowVersionId: undefined,
      executedFlowVersionId: "fv-latest",
      contactInboxId: "ci-1",
      step: bookingButtonStep,
    })

    expect(mockSignAppointmentWebviewToken).toHaveBeenCalledWith({
      source: "flow",
      mode: "book",
      workspaceId: "ws-1",
      calendarId: "calendar-1",
      contactId: "contact-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      channel: "messenger",
      flowId: "flow-1",
      flowVersionId: "fv-latest",
      stepId: "step-1",
    })
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({
          payload: expect.objectContaining({
            buttons: [
              expect.objectContaining({
                url: "https://app.example.test/booking/picker?token=webview-token",
              }),
            ],
          }),
        }),
      }),
    )
  })

  test("does not sign appointment booking links when flowVersionId is missing", async () => {
    const bookingButtonStep = {
      ...sendTextStep,
      buttons: [
        {
          id: "button-1",
          label: "Book appointment",
          buttonType: "openWebsite",
          beforeStep: {
            id: "before-1",
            stepType: "openWebsite",
            url: "https://app.example.test/booking/public-slug",
            browserSize: 100,
          },
          steps: [],
        },
      ],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      flowVersionId: undefined,
      contactInboxId: "ci-1",
      step: bookingButtonStep,
    })

    expect(mockFindAppointmentCalendarBySlug).not.toHaveBeenCalled()
    expect(mockSignAppointmentWebviewToken).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        step: expect.objectContaining({
          buttons: [
            expect.objectContaining({
              beforeStep: expect.objectContaining({
                url: "https://app.example.test/booking/public-slug",
              }),
            }),
          ],
        }),
      }),
    )
  })

  test("does not sign non-booking open website links", async () => {
    const nonBookingButtonStep = {
      ...sendTextStep,
      buttons: [
        {
          id: "button-1",
          label: "Open docs",
          buttonType: "openWebsite",
          beforeStep: {
            id: "before-1",
            stepType: "openWebsite",
            url: "https://app.example.test/docs",
            browserSize: 100,
          },
          steps: [],
        },
      ],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: nonBookingButtonStep,
    })

    expect(mockFindAppointmentCalendarBySlug).not.toHaveBeenCalled()
    expect(mockSignAppointmentWebviewToken).not.toHaveBeenCalled()
  })

  test("signs pasted appointment booking links inside carousel cards", async () => {
    mockFindAppointmentCalendarBySlug.mockResolvedValueOnce({
      id: "calendar-1",
    })
    const carouselStep = {
      id: "carousel-step",
      nodeId: "node-1",
      stepType: "sendCarousel",
      layout: "horizontal",
      cards: [
        {
          id: "card-1",
          nodeId: "node-1",
          stepType: "sendCard",
          title: "Demo Calendar",
          subtitle: "",
          buttons: [
            {
              id: "button-1",
              label: "Book appointment",
              buttonType: "openWebsite",
              beforeStep: {
                id: "before-1",
                stepType: "openWebsite",
                url: "https://app.example.test/booking/public-slug",
                browserSize: 100,
              },
              steps: [],
            },
          ],
        },
      ],
    } as unknown as SendFlowStepData["step"]

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: carouselStep,
    })

    expect(mockSignAppointmentWebviewToken).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        calendarId: "calendar-1",
        contactId: "contact-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        flowId: "flow-1",
        flowVersionId: "fv-1",
        stepId: "carousel-step",
      }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        step: expect.objectContaining({
          cards: [
            expect.objectContaining({
              buttons: [
                expect.objectContaining({
                  beforeStep: expect.objectContaining({
                    url: "https://app.example.test/booking/picker?token=webview-token",
                  }),
                }),
              ],
            }),
          ],
        }),
      }),
    )
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({
          payload: expect.objectContaining({
            cards: [
              expect.objectContaining({
                buttons: [
                  expect.objectContaining({
                    url: "https://app.example.test/booking/picker?token=webview-token",
                  }),
                ],
              }),
            ],
          }),
        }),
      }),
    )
  })

  test("emits message:sent for a 24h broadcast flow step with message and provider ids", async () => {
    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      metadata: {
        type: "broadcast",
        broadcastId: "broadcast-1",
        contactInboxId: "ci-1",
      },
    })

    expect(mockEmit).toHaveBeenCalledWith(
      "message:sent",
      expect.objectContaining({
        context: expect.objectContaining({
          contactInboxId: "ci-1",
          contactId: "contact-1",
          workspaceId: "ws-1",
        }),
        action: expect.objectContaining({
          flowId: "flow-1",
          flowVersionId: "fv-1",
          messageId: "msg-created",
          sourceId: "provider-1",
        }),
        metadata: expect.objectContaining({
          type: "broadcast",
          broadcastId: "broadcast-1",
          contactInboxId: "ci-1",
        }),
      }),
    )
  })

  test("persists and forwards rich response metadata to channel sender", async () => {
    const richResponse = {
      executionId: "exec-1",
      buttonPayloads: {
        "button-1": {
          executionId: "exec-1",
          buttonId: "button-1",
          payload: {
            type: "actions" as const,
            actions: [{ action: "add_tag", tag_name: "lead" }],
          },
        },
      },
    }

    await sendFlowStep({
      ...baseParams,
      richResponse,
      step: sendTextStep,
    })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({ richResponse }),
      }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({ richResponse }),
    )
  })

  test("forwards and persists quick replies on the carrier message", async () => {
    const quickReplies = [
      {
        id: "qr-1",
        label: "Yes",
        buttonType: null,
        beforeStep: null,
        steps: [],
      },
    ]
    const stepWithButtons = {
      ...sendTextStep,
      buttons: [
        {
          id: "btn-1",
          label: "Existing",
          buttonType: null,
          beforeStep: null,
          steps: [],
        },
      ],
    }

    await sendFlowStep({
      ...baseParams,
      step: stepWithButtons,
      quickReplies,
    } as SendFlowStepData & { quickReplies: typeof quickReplies })

    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        quickReplies: [
          expect.objectContaining({
            id: "qr-1",
            label: "Yes",
            buttonType: "postback",
            postback: expect.stringContaining("flow-1"),
          }),
        ],
      }),
    )
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({
          payload: expect.objectContaining({
            buttons: expect.arrayContaining([
              expect.objectContaining({ id: "btn-1", label: "Existing" }),
              expect.objectContaining({ id: "qr-1", label: "Yes" }),
            ]),
          }),
        }),
      }),
    )
  })

  describe("presetQuickReplies (caller-encoded quick replies, e.g. Get User Data's Skip)", () => {
    const skip = {
      id: "skip-1",
      label: "Skip",
      buttonType: "postback" as const,
      postback: "STEP_INPUT_SKIP|11612473309626368",
    }

    test("reaches the channel untouched and is stored as a button of the message", async () => {
      await sendFlowStep({
        ...baseParams,
        step: sendTextStep,
        presetQuickReplies: [skip],
      })

      expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
        expect.objectContaining({ quickReplies: [skip] }),
      )
      expect(mockRepositoryCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          contentAttributes: expect.objectContaining({
            payload: expect.objectContaining({
              buttons: expect.arrayContaining([skip]),
            }),
          }),
        }),
      )
    })

    test("goes after the step's own quick replies", async () => {
      const quickReplies = [
        {
          id: "qr-1",
          label: "Yes",
          buttonType: null,
          beforeStep: null,
          steps: [],
        },
      ]

      await sendFlowStep({
        ...baseParams,
        step: sendTextStep,
        quickReplies,
        presetQuickReplies: [skip],
      } as SendFlowStepData & { quickReplies: typeof quickReplies })

      const call = mockSendFlowStepToChannel.mock.calls[0]?.[0] as {
        quickReplies: { id: string }[]
      }
      expect(call.quickReplies.map((reply) => reply.id)).toEqual([
        "qr-1",
        "skip-1",
      ])
    })

    test.each([
      ["omitted", undefined],
      ["empty", []],
    ])("adds nothing when %s", async (_label, presetQuickReplies) => {
      await sendFlowStep({
        ...baseParams,
        step: sendTextStep,
        presetQuickReplies,
      })

      const call = mockSendFlowStepToChannel.mock.calls[0]?.[0] as {
        quickReplies?: unknown
      }
      expect(call.quickReplies).toBeUndefined()
    })
  })

  test("calls repository.createWithAttachments() for step with url (sendImage)", async () => {
    await sendFlowStep({ ...baseParams, step: sendImageStep })

    expect(mockUploadFileFromUrl).toHaveBeenCalledWith(
      "https://example.com/img.jpg",
      expect.stringContaining("public/space/ws-1/conversations/conv-1/"),
    )
    expect(mockRepositoryCreateWithAttachments).toHaveBeenCalledTimes(1)
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
  })

  test("decorates a mirrored flow attachment without mutating the repository row", async () => {
    const repositoryMessage = {
      id: "msg-with-att",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: null,
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
      attachments: [
        {
          id: "att-mirrored",
          originPath: "public/space/ws-1/conversations/conv-1/mirrored.jpg",
        },
      ],
    }
    mockRepositoryCreateWithAttachments.mockResolvedValueOnce(repositoryMessage)

    await sendFlowStep({ ...baseParams, step: sendImageStep })

    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "msg-with-att",
      }),
    )
    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        data: expect.objectContaining({
          attachments: [
            expect.objectContaining({
              url: "https://storage.example.com/public/space/ws-1/conversations/conv-1/mirrored.jpg",
            }),
          ],
        }),
      }),
    )
    expect(repositoryMessage.attachments[0]).not.toHaveProperty("url")
  })

  test.each([
    "tiktok",
    "api",
  ])("finalizes a fresh mirrored attachment for the %s channel", async (channel) => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel,
    })
    mockRepositoryCreateWithAttachments.mockResolvedValueOnce({
      id: `msg-${channel}`,
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: null,
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
      attachments: [
        {
          id: `att-${channel}`,
          originPath: `public/space/ws-1/conversations/conv-1/${channel}.jpg`,
        },
      ],
    })

    await sendFlowStep({ ...baseParams, step: sendImageStep })

    expect(mockResolveMediaUrl).toHaveBeenCalledWith(
      expect.objectContaining({ channel }),
      expect.any(Function),
    )
    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        data: expect.objectContaining({
          attachments: [
            expect.objectContaining({
              url: `https://storage.example.com/public/space/ws-1/conversations/conv-1/${channel}.jpg`,
            }),
          ],
        }),
      }),
    )
  })

  test("keeps a mirrored flow attachment's public URL unchanged", async () => {
    mockRepositoryCreateWithAttachments.mockResolvedValueOnce({
      id: "msg-with-att",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: null,
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
      attachments: [
        {
          id: "att-mirrored",
          originPath: "public/space/ws-1/messages/a.jpg",
        },
      ],
    })

    await sendFlowStep({ ...baseParams, step: sendImageStep })

    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        data: expect.objectContaining({
          attachments: [
            expect.objectContaining({
              url: "https://storage.example.com/public/space/ws-1/messages/a.jpg",
            }),
          ],
        }),
      }),
    )
  })

  test("does NOT call db.insert directly for message creation — goes through the message repository", async () => {
    await sendFlowStep({ ...baseParams, step: sendTextStep })

    expect(mockRepositoryCreate).toHaveBeenCalledTimes(1)
  })

  test("updates contact inbox lastMessageAt and conversation lastActivityAt after creating a flow message", async () => {
    await sendFlowStep({ ...baseParams, step: sendTextStep })

    const createdMessage = await mockRepositoryCreate.mock.results[0]?.value
    expect(mockRecordOutboundFlowStep).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      at: createdMessage.createdAt,
      closeHumanReplyWindow: true,
      lastStep: undefined,
      currentStep: "step-1",
    })
    expect(mockInvalidateTracking).toHaveBeenCalledWith({
      cacheTags: ["contacts:contact-1:contact-inboxes"],
    })
    expect(mockConversationInvalidate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["conv-1"],
    })
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: createdMessage.createdAt,
      silent: false,
    })
  })

  test("does not mark the conversation read when a flow send accepts no messages", async () => {
    mockSendFlowStepToChannel.mockResolvedValueOnce({
      messageIds: [],
      sentCount: 0,
    })

    await sendFlowStep(baseParams)

    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  test("marks the conversation read for a broadcast flow send", async () => {
    await sendFlowStep({
      ...baseParams,
      metadata: { broadcastId: "broadcast-1" },
    })

    expect(mockMarkReadByOutbound).toHaveBeenCalledTimes(1)
  })

  test("does not mark the conversation read when no message row was created", async () => {
    mockRepositoryCreate.mockResolvedValueOnce(undefined)

    await sendFlowStep(baseParams)

    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  test("delegates to processWhatsappTemplate for sendWaTemplateMessage step — does not call createMessageRepository directly", async () => {
    const waStep = {
      id: "step-wa",
      nodeId: "node-wa",
      stepType: "sendWaTemplateMessage",
      template: { id: "tmpl-1", name: "template", language: "en", params: {} },
      buttons: [],
    } as unknown as SendFlowStepData["step"]

    const waContactInbox = {
      ...fakeContactInbox,
      channel: "whatsapp",
    } as unknown as typeof fakeContactInbox
    mockFindContactInbox.mockResolvedValue(waContactInbox)

    await sendFlowStep({ ...baseParams, step: waStep })

    expect(mockProcessWhatsappTemplate).toHaveBeenCalled()
    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
  })

  test("hands the inbox sender to processWhatsappTemplate for a template step", async () => {
    const waStep = {
      id: "step-wa",
      nodeId: "node-wa",
      stepType: "sendWaTemplateMessage",
      template: { id: "tmpl-1", name: "template", language: "en", params: {} },
      buttons: [],
    } as unknown as SendFlowStepData["step"]
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
    } as unknown as typeof fakeContactInbox)

    await sendFlowStep({ ...baseParams, step: waStep, sentByUserId: "user-1" })

    expect(mockProcessWhatsappTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ sentByUserId: "user-1" }),
    )
  })

  test("delegates to processMessengerTemplate for sendMessengerTemplateMessage step — does not call createMessageRepository directly", async () => {
    const msStep = {
      id: "step-ms",
      nodeId: "node-ms",
      stepType: "sendMessengerTemplateMessage",
      template: {
        id: "tmpl-2",
        name: "ms-template",
        language: "en",
        parameterFormat: "POSITIONAL",
        params: {},
      },
      buttons: [],
    } as unknown as SendFlowStepData["step"]

    const msContactInbox = {
      ...fakeContactInbox,
      channel: "messenger",
    } as unknown as typeof fakeContactInbox
    mockFindContactInbox.mockResolvedValue(msContactInbox)

    await sendFlowStep({ ...baseParams, step: msStep })

    expect(mockProcessMessengerTemplate).toHaveBeenCalled()
    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
  })

  test("hands the inbox sender to processMessengerTemplate for a template step", async () => {
    const msStep = {
      id: "step-ms",
      nodeId: "node-ms",
      stepType: "sendMessengerTemplateMessage",
      template: {
        id: "tmpl-2",
        name: "ms-template",
        language: "en",
        parameterFormat: "POSITIONAL",
        params: {},
      },
      buttons: [],
    } as unknown as SendFlowStepData["step"]
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "messenger",
    } as unknown as typeof fakeContactInbox)

    await sendFlowStep({ ...baseParams, step: msStep, sentByUserId: "user-1" })

    expect(mockProcessMessengerTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ sentByUserId: "user-1" }),
    )
  })

  test("forwards a private commentAnchor to sendFlowStepToChannel when the resolved contactInbox is messenger", async () => {
    await sendFlowStep({
      ...baseParams,
      commentAnchor: { commentId: "comment-1", replyChannel: "private" },
    })

    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        commentAnchor: { commentId: "comment-1", replyChannel: "private" },
      }),
    )
    expect(mockSendMessageToChannel).not.toHaveBeenCalled()
  })

  test("forwards a private commentAnchor when the resolved contactInbox is instagram", async () => {
    const instagramContactInbox = {
      ...fakeContactInbox,
      channel: "instagram",
    } as unknown as typeof fakeContactInbox
    mockFindContactInbox.mockResolvedValue(instagramContactInbox)

    await sendFlowStep({
      ...baseParams,
      commentAnchor: { commentId: "comment-1", replyChannel: "private" },
    })

    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        commentAnchor: { commentId: "comment-1", replyChannel: "private" },
      }),
    )
    expect(mockSendMessageToChannel).not.toHaveBeenCalled()
  })

  test("suppresses a private commentAnchor when the resolved contactInbox is neither messenger nor instagram", async () => {
    const webchatContactInbox = {
      ...fakeContactInbox,
      channel: "webchat",
    } as unknown as typeof fakeContactInbox
    mockFindContactInbox.mockResolvedValue(webchatContactInbox)

    await sendFlowStep({
      ...baseParams,
      commentAnchor: { commentId: "comment-1", replyChannel: "private" },
    })

    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({ commentAnchor: undefined }),
    )
    expect(mockSendMessageToChannel).not.toHaveBeenCalled()
  })

  test("routes to sendMessageToChannel with a type:comment message when commentAnchor.replyChannel is public", async () => {
    await sendFlowStep({
      ...baseParams,
      commentAnchor: { commentId: "comment-1", replyChannel: "public" },
    })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "comment",
        contentAttributes: expect.objectContaining({
          replyToCommentId: "comment-1",
        }),
      }),
    )
    expect(mockSendMessageToChannel).toHaveBeenCalledOnce()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  test("routes to sendMessageToChannel for a public commentAnchor even when the contactInbox is instagram", async () => {
    const instagramContactInbox = {
      ...fakeContactInbox,
      channel: "instagram",
    } as unknown as typeof fakeContactInbox
    mockFindContactInbox.mockResolvedValue(instagramContactInbox)

    await sendFlowStep({
      ...baseParams,
      commentAnchor: { commentId: "comment-1", replyChannel: "public" },
    })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "comment",
        contentAttributes: expect.objectContaining({
          replyToCommentId: "comment-1",
        }),
      }),
    )
    expect(mockSendMessageToChannel).toHaveBeenCalledOnce()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  // A public anchor now survives every step of the run, so a media step reaches
  // the comment channel too — with its attachment on the row, which is what
  // makes an unsupported send (Instagram comment replies are text-only) show up
  // as a failed message in the inbox instead of vanishing.
  test("routes a media step with a public commentAnchor through the comment channel, attachment included", async () => {
    const instagramContactInbox = {
      ...fakeContactInbox,
      channel: "instagram",
    } as unknown as typeof fakeContactInbox
    mockFindContactInbox.mockResolvedValue(instagramContactInbox)

    await sendFlowStep({
      ...baseParams,
      step: sendImageStep,
      commentAnchor: { commentId: "comment-1", replyChannel: "public" },
    })

    expect(mockRepositoryCreateWithAttachments).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "comment",
        contentAttributes: expect.objectContaining({
          replyToCommentId: "comment-1",
        }),
      }),
      expect.arrayContaining([
        expect.objectContaining({ workspaceId: "ws-1" }),
      ]),
    )
    expect(mockSendMessageToChannel).toHaveBeenCalledOnce()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })
})

describe("sendChatMessage", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments: mockRepositoryCreateWithAttachments,
    })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
    })
    mockRepositoryCreate.mockResolvedValue({
      id: "msg-chat",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: "hello from chat",
      contentAttributes: {},
      createdAt: new Date("2026-01-02T00:00:00Z"),
      updatedAt: new Date("2026-01-02T00:00:00Z"),
    })
  })

  test("never stamps a member on a chat message row", async () => {
    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      text: "hello from chat",
    })

    const [created] = mockRepositoryCreate.mock.calls[0] as [
      { contentAttributes: Record<string, unknown> },
    ]
    expect(created.contentAttributes).not.toHaveProperty("sentByUserId")
  })

  test("updates contact inbox lastMessageAt and conversation lastActivityAt after creating a chat message", async () => {
    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      text: "hello from chat",
    })

    const createdMessage = await mockRepositoryCreate.mock.results[0]?.value
    expect(mockRecordOutboundMessageActivity).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      at: createdMessage.createdAt,
      closeHumanReplyWindow: true,
    })
    expect(mockInvalidateTracking).toHaveBeenCalledWith({
      cacheTags: ["contacts:contact-1:contact-inboxes"],
    })
  })

  test("stores flowId and stepId on the message when the caller names its flow step", async () => {
    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      text: "what is your phone number?",
      flowOrigin: { flowId: "flow-1", stepId: "step-1" },
    })

    expect(mockRepositoryCreate).toHaveBeenCalledTimes(1)
    expect(mockRepositoryCreate.mock.calls[0]?.[0].contentAttributes).toEqual(
      expect.objectContaining({ flowId: "flow-1", stepId: "step-1" }),
    )
  })

  test("leaves contentAttributes without flow keys when the caller passes no flowOrigin", async () => {
    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      text: "plain",
    })

    const attributes = mockRepositoryCreate.mock.calls[0]?.[0].contentAttributes
    expect(attributes).not.toHaveProperty("flowId")
    expect(attributes).not.toHaveProperty("stepId")
  })

  test("never tells the send it will be retried: sendChatMessage swallows failures, so the send error must be recorded at once", async () => {
    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      text: "hello from chat",
    })

    expect(mockSendMessageToChannel).toHaveBeenCalledWith(
      expect.anything(),
      0,
      false,
    )
  })

  test("uses the resolved fallback inbox when routing the realtime message", async () => {
    mockFindContactInbox.mockResolvedValue(fakeContactInbox)

    await sendChatMessage({
      conversation: fakeConversation as never,
      text: "hello from chat",
    })

    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        route: expect.objectContaining({ inboxId: fakeContactInbox.inboxId }),
      }),
    )
  })

  test("keeps a broadcast continuation visible in realtime", async () => {
    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      text: "broadcast follow-up",
      metadata: { type: "broadcast", broadcastId: "b-1" } as never,
    })

    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({ eventType: "messageCreated" }),
    )
  })

  test("keeps an initial broadcast chat prompt out of realtime", async () => {
    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      text: "broadcast prompt",
      metadata: { type: "broadcast", broadcastId: "b-1" } as never,
      isBulkBroadcast: true,
    })

    expect(mockRecordOutboundMessageActivity).toHaveBeenCalledWith(
      expect.objectContaining({ closeHumanReplyWindow: false }),
    )
    expect(mockBroadcast).not.toHaveBeenCalled()
  })

  test("falls back to text url when chat message media download fails", async () => {
    mockUploadFileFromUrl.mockRejectedValueOnce(
      new Error("Failed to download file: 403"),
    )

    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      url: "https://storage.googleapis.com/private/image.png",
    })

    expect(mockRepositoryCreateWithAttachments).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "https://storage.googleapis.com/private/image.png",
      }),
    )
  })

  test("broadcasts a null URL when defensive resolution marks a chat attachment failed", async () => {
    mockRepositoryCreateWithAttachments.mockResolvedValueOnce({
      id: "msg-chat-att",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: null,
      contentAttributes: {},
      createdAt: new Date("2026-01-02T00:00:00Z"),
      updatedAt: new Date("2026-01-02T00:00:00Z"),
      attachments: [
        {
          id: "att-chat-failed",
          originPath: "failed:unresolvable",
        },
      ],
    })

    await sendChatMessage({
      conversation: fakeConversation as never,
      contactInbox: fakeContactInbox as never,
      url: "https://source.example.com/image.jpg",
    })

    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        data: expect.objectContaining({
          attachments: [
            expect.objectContaining({
              url: null,
            }),
          ],
        }),
      }),
    )
  })
})

describe("sendFlowStep — sendProducts", () => {
  const whatsappContactInbox = {
    ...fakeContactInbox,
    channel: "whatsapp",
  } as unknown as typeof fakeContactInbox

  const sendProductsStep = {
    id: "step-products",
    nodeId: "node-products",
    stepType: "sendProducts",
    display: "products",
    header: "Our picks",
    body: "Have a look",
    sections: [{ title: "Shoes", productIds: ["11", "12"] }],
  } as unknown as SendFlowStepData["step"]

  const productMessage = {
    display: "products" as const,
    header: "Our picks",
    body: "Have a look",
    sections: [
      {
        title: "Shoes",
        items: [{ productId: "11" }, { productId: "12" }],
      },
    ],
  }

  const prepared = (
    message: typeof productMessage,
    missing: { productId: string }[] = [],
  ) => ({
    message,
    missing,
    text: message.body,
    contentAttributes: { type: "product_message", payload: message },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindConversation.mockResolvedValue(fakeConversation)
    mockFindContactInbox.mockResolvedValue(whatsappContactInbox)
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments: mockRepositoryCreateWithAttachments,
    })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
      appUrl: "https://app.example.test",
    })
    mockResolveContactVariables.mockImplementation(
      (_contactId: string, step: unknown) => Promise.resolve(step),
    )
    mockRepositoryCreate.mockResolvedValue({
      id: "msg-products",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: "Have a look",
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    })
    mockSendFlowStepToChannel.mockResolvedValue({
      messageIds: ["provider-1"],
      sentCount: 1,
    })
    mockEmit.mockResolvedValue(undefined)
    mockPrepareProductMessage.mockResolvedValue(prepared(productMessage))
  })

  const run = () =>
    sendFlowStep({
      conversationId: "conv-1",
      flowId: "flow-1",
      flowVersionId: "fv-1",
      step: sendProductsStep,
    })

  test("resolves the products for the contact's channel and persists the snapshot", async () => {
    await run()

    expect(mockPrepareProductMessage).toHaveBeenCalledTimes(1)
    expect(mockPrepareProductMessage).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "whatsapp",
      content: sendProductsStep,
      onMissing: "drop",
    })
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Have a look",
        contentAttributes: expect.objectContaining({
          type: "product_message",
          payload: productMessage,
          stepId: "step-products",
        }),
      }),
    )
  })

  test("hands the resolved products to the channel and leaves the step as authored", async () => {
    await run()

    expect(mockSendFlowStepToChannel).toHaveBeenCalledTimes(1)
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        productMessage,
        step: expect.objectContaining({
          stepType: "sendProducts",
          sections: [{ title: "Shoes", productIds: ["11", "12"] }],
        }),
      }),
    )
    expect(mockRecordOutboundFlowStep).toHaveBeenCalledTimes(1)
    expect(mockEmit).toHaveBeenCalledWith(
      "message:sent",
      expect.objectContaining({
        action: expect.objectContaining({ messageId: "msg-products" }),
      }),
    )
  })

  test("stores the text the product service prepared", async () => {
    mockPrepareProductMessage.mockResolvedValue({
      ...prepared(productMessage),
      text: "Only a header",
    })

    await run()

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Only a header" }),
    )
  })

  test("an unresolvable step creates no message, sends nothing and is recorded once", async () => {
    mockPrepareProductMessage.mockRejectedValue(
      new Error("Product message cannot be sent: catalogNotConnected"),
    )

    await run()

    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockRepositoryCreateWithAttachments).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
    expect(mockRecordOutboundFlowStep).not.toHaveBeenCalled()
    const failed = mockEmit.mock.calls.filter(
      ([type]) => type === "message:failed",
    )
    expect(failed).toHaveLength(1)
    expect(failed[0]?.[1]).toMatchObject({
      action: { messageId: "", flowId: "flow-1" },
      willRetry: false,
      context: { channel: "whatsapp" },
    })
    expect(mockEmit).not.toHaveBeenCalledWith("message:sent", expect.anything())
  })

  test("sends what is left and logs the products that were dropped, once", async () => {
    mockPrepareProductMessage.mockResolvedValue(
      prepared(productMessage, [{ productId: "13" }, { productId: "14" }]),
    )

    await run()

    expect(mockSendFlowStepToChannel).toHaveBeenCalledTimes(1)
    expect(mockLogProviderErrorForChannel).toHaveBeenCalledTimes(1)
    expect(mockLogProviderErrorForChannel).toHaveBeenCalledWith(
      "whatsapp",
      expect.objectContaining({
        workspaceId: "ws-1",
        contactId: "contact-1",
        sourceId: "src-ci-1",
        error: expect.objectContaining({
          message: expect.stringContaining("13, 14"),
        }),
      }),
    )
  })

  test.each([
    BROADCAST_PAYLOAD_TYPE,
    SEQUENCE_SCHEDULE_PAYLOAD_TYPE,
  ])("still sends but writes no ErrorLog row for a %s recipient", async (type) => {
    mockPrepareProductMessage.mockResolvedValue(
      prepared(productMessage, [{ productId: "13" }]),
    )

    await sendFlowStep({
      conversationId: "conv-1",
      flowId: "flow-1",
      flowVersionId: "fv-1",
      step: sendProductsStep,
      metadata: { type, contactInboxId: "ci-1" } as never,
    })

    expect(mockSendFlowStepToChannel).toHaveBeenCalledTimes(1)
    expect(mockLogProviderErrorForChannel).not.toHaveBeenCalled()
  })

  test("does not log anything when every product was sendable", async () => {
    await run()

    expect(mockLogProviderErrorForChannel).not.toHaveBeenCalled()
  })

  test("skips the step on a channel that cannot send products, before resolving anything", async () => {
    mockFindContactInbox.mockResolvedValue(fakeContactInbox)

    await run()

    expect(mockPrepareProductMessage).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })

  test("a step of another type never touches the product service", async () => {
    mockFindContactInbox.mockResolvedValue(whatsappContactInbox)

    await sendFlowStep({ ...baseParams })

    expect(mockPrepareProductMessage).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.not.objectContaining({ productMessage: expect.anything() }),
    )
  })
})

describe("sendFlowStep — product collection", () => {
  const collectionStep = {
    id: "collection-step",
    nodeId: "node-1",
    stepType: "sendCollection",
    dataType: "products",
    collectionType: "automated",
    conditions: {
      name: "",
      categoryId: null,
      subcategoryId: null,
      vendorId: null,
    },
    productIds: [],
  } as unknown as SendFlowStepData["step"]

  const productCard = {
    id: "card-p1",
    stepType: "sendCard",
    title: "Shirt",
    subtitle: "$15.00 · Acme",
    image: {
      id: "img-p1",
      stepType: "sendImage",
      mode: "url",
      url: "https://img.example/p1.jpg",
      buttons: [],
    },
    buttons: [
      {
        id: "view-p1",
        label: "View",
        buttonType: "openWebsite",
        beforeStep: {
          id: "open-p1",
          stepType: "openWebsite",
          url: "https://app.example.test/shop/ws-1/products/p1?token=signed",
          browserSize: 100,
        },
        steps: [],
      },
    ],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindConversation.mockResolvedValue(fakeConversation)
    mockFindContactInbox.mockResolvedValue(fakeContactInbox)
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
      appUrl: "https://app.example.test",
    })
    mockResolveContactVariables.mockImplementation(
      (_contactId: string, step: unknown) => Promise.resolve(step),
    )
    mockRepositoryCreate.mockResolvedValue({
      id: "msg-created",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: null,
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    })
    mockSendFlowStepToChannel.mockResolvedValue({
      messageIds: ["provider-1"],
      sentCount: 1,
    })
  })

  test("on Messenger: resolved after the variables, stored as a carousel and sent with its cards", async () => {
    mockResolveCollectionStep.mockImplementation(
      async ({ step }: { step: object }) => ({ ...step, cards: [productCard] }),
    )

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: collectionStep,
    })

    expect(mockResolveCollectionStep).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      contactInboxId: "ci-1",
      step: expect.objectContaining({ id: "collection-step" }),
    })
    // Product names are store data: the variable pass runs on the authored
    // step, before the cards exist.
    const [variablesAt] = mockResolveContactVariables.mock.invocationCallOrder
    const [collectionAt] = mockResolveCollectionStep.mock.invocationCallOrder
    expect(variablesAt).toBeLessThan(collectionAt as number)

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({
          type: "template",
          payload: expect.objectContaining({
            templateType: "carousel",
            cards: [expect.objectContaining({ title: "Shirt" })],
          }),
        }),
      }),
    )
    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        step: expect.objectContaining({
          stepType: "sendCollection",
          cards: [expect.objectContaining({ title: "Shirt" })],
        }),
      }),
    )
  })

  test("a collection that matches no product sends and stores nothing", async () => {
    mockResolveCollectionStep.mockResolvedValue(null)

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: collectionStep,
    })

    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })

  test("a contact on a channel without collections is skipped before any lookup", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
      source: "whatsapp",
    })

    await sendFlowStep({
      ...baseParams,
      contactInboxId: "ci-1",
      step: collectionStep,
    })

    expect(mockResolveCollectionStep).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
  })
})

describe("sendFlowStep — sendChannelPost", () => {
  const POST_LINK = "https://example.com/p/1"
  const postStep = {
    id: "7001",
    nodeId: "node-post",
    stepType: "sendChannelPost",
    channelPostId: "post-1",
  } as unknown as SendFlowStepData["step"]

  const cardEntity = (shareMode: "nativeMedia" | "textLink") => ({
    type: "channel_post" as const,
    shareMode,
    channelPostId: "post-1",
    externalPostId: "ext-1",
    permalink: POST_LINK,
    thumbnail: "https://cdn.example.com/1.jpg",
    caption: "Summer sale",
  })
  const nativePrepared = {
    post: { id: "post-1" },
    content: { mode: "nativeMedia" as const, externalPostId: "ext-1" },
    text: null,
    contentAttributes: cardEntity("nativeMedia"),
  }
  const textLinkPrepared = {
    post: { id: "post-1" },
    content: {
      mode: "textLink" as const,
      text: `Summer sale\n${POST_LINK}`,
    },
    text: `Summer sale\n${POST_LINK}`,
    contentAttributes: cardEntity("textLink"),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindConversation.mockResolvedValue(fakeConversation)
    mockFindContactInbox.mockResolvedValue(fakeContactInbox)
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments: mockRepositoryCreateWithAttachments,
    })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
      appUrl: "https://app.example.test",
    })
    mockResolveContactVariables.mockImplementation(
      (_contactId: string, step: unknown) => Promise.resolve(step),
    )
    mockRepositoryCreate.mockResolvedValue({
      id: "msg-post",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: null,
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    })
    mockSendFlowStepToChannel.mockResolvedValue({
      messageIds: ["provider-1"],
      sentCount: 1,
    })
    mockEmit.mockResolvedValue(undefined)
    mockPrepareChannelPost.mockResolvedValue(textLinkPrepared)
  })

  const run = (extra: Record<string, unknown> = {}) =>
    sendFlowStep({
      conversationId: "conv-1",
      flowId: "flow-1",
      flowVersionId: "fv-1",
      step: postStep,
      ...extra,
    })

  test("resolves the post once, for the contact's inbox and channel, before any row exists", async () => {
    await run()

    expect(mockPrepareChannelPost).toHaveBeenCalledTimes(1)
    expect(mockPrepareChannelPost).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      channel: "messenger",
      channelPostId: "post-1",
    })
    expect(mockPrepareChannelPost.mock.invocationCallOrder[0]).toBeLessThan(
      mockRepositoryCreate.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("a text-link share is handed over as a valid sendText step with the authored id and no buttons", async () => {
    await run()

    expect(mockSendFlowStepToChannel).toHaveBeenCalledTimes(1)
    const { step } = mockSendFlowStepToChannel.mock.calls[0]?.[0] as {
      step: Record<string, unknown>
    }
    expect(step).toEqual({
      id: "7001",
      nodeId: "node-post",
      stepType: "sendText",
      text: `Summer sale\n${POST_LINK}`,
      buttons: [],
    })
    expect(sendTextStepSchema.safeParse(step).success).toBe(true)
  })

  test("a native share is handed over as the authored step plus the platform id", async () => {
    mockPrepareChannelPost.mockResolvedValue(nativePrepared)

    await run()

    expect(mockSendFlowStepToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        step: expect.objectContaining({
          id: "7001",
          stepType: "sendChannelPost",
          channelPostId: "post-1",
          externalPostId: "ext-1",
        }),
      }),
    )
  })

  test("the row stores the real text and the post card, keeping the authored step id", async () => {
    await run()

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: textLinkPrepared.text,
        contentAttributes: expect.objectContaining({
          ...cardEntity("textLink"),
          stepId: "7001",
          flowId: "flow-1",
        }),
      }),
    )
  })

  test("a native share stores no text, only the card", async () => {
    mockPrepareChannelPost.mockResolvedValue(nativePrepared)

    await run()

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: null,
        contentAttributes: expect.objectContaining(cardEntity("nativeMedia")),
      }),
    )
  })

  test("analytics and the flow position keep the original sendChannelPost step id", async () => {
    await run()

    expect(mockRecordOutboundFlowStep).toHaveBeenCalledWith(
      expect.objectContaining({ currentStep: "7001" }),
    )
  })

  test("passes the comment anchor through, spent or not, like any text step", async () => {
    const unspent = {
      commentId: "c-1",
      replyChannel: "private",
      spent: false,
    }
    await run({ commentAnchor: unspent })
    expect(mockSendFlowStepToChannel).toHaveBeenLastCalledWith(
      expect.objectContaining({ commentAnchor: unspent }),
    )

    await run({ commentAnchor: { ...unspent, spent: true } })
    expect(mockSendFlowStepToChannel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        commentAnchor: expect.objectContaining({ spent: true }),
      }),
    )
  })

  test("an unresolvable post creates no message, sends nothing and is recorded once", async () => {
    mockPrepareChannelPost.mockRejectedValue(
      new Error("The post cannot be sent: channelPostNotFound"),
    )

    await run()

    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockSendFlowStepToChannel).not.toHaveBeenCalled()
    expect(mockRecordOutboundFlowStep).not.toHaveBeenCalled()
    const failed = mockEmit.mock.calls.filter(
      ([type]) => type === "message:failed",
    )
    expect(failed).toHaveLength(1)
    expect(failed[0]?.[1]).toMatchObject({
      action: { messageId: "", flowId: "flow-1" },
      willRetry: false,
      context: { channel: "messenger" },
    })
    expect(mockEmit).not.toHaveBeenCalledWith("message:sent", expect.anything())
  })
})
