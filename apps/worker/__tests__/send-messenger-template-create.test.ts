import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// Hoist mock references
// ---------------------------------------------------------------------------

const {
  mockRepositoryCreate,
  mockRepositoryUpdateSourceId,
  mockCreateMessageRepository,
  mockBroadcast,
  mockEmit,
  mockValidateTemplate,
  mockReplaceVariables,
  mockContactVariables,
  mockSendFlowStep,
  mockRecordSendFailure,
  mockRecordOutboundMessageActivity,
  mockInvalidateTracking,
  mockFindAnyActiveFlow,
  mockEnqueueIntegrationJob,
  mockFindSendableBroadcast,
  mockResolveSendAfterBroadcastStop,
} = vi.hoisted(() => {
  const mockRepositoryCreate = vi.fn().mockResolvedValue({
    id: "msg-created",
    contactInboxId: "ci-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    messageType: "outgoing",
    contentType: "text",
    senderType: "bot",
    sourceId: null,
    text: "Template: my-template",
    contentAttributes: {},
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  })
  const mockRepositoryUpdateSourceId = vi.fn().mockResolvedValue(undefined)

  const mockCreateMessageRepository = vi.fn().mockResolvedValue({
    create: mockRepositoryCreate,
    updateSourceId: mockRepositoryUpdateSourceId,
  })

  return {
    mockRepositoryCreate,
    mockRepositoryUpdateSourceId,
    mockCreateMessageRepository,
    mockBroadcast: vi.fn(),
    mockEmit: vi.fn().mockResolvedValue(undefined),
    mockValidateTemplate: vi.fn().mockResolvedValue({
      inbox: { id: "inbox-1", integrationMessenger: { id: "intg-1" } },
      template: {
        id: "tmpl-1",
        name: "my-template",
        language: "en",
        parameterFormat: "POSITIONAL",
        components: [],
      },
    }),
    mockEnqueueIntegrationJob: vi.fn().mockResolvedValue(undefined),
    mockReplaceVariables: vi.fn().mockResolvedValue([]),
    mockContactVariables: vi.fn().mockResolvedValue([]),
    mockSendFlowStep: vi
      .fn()
      .mockResolvedValue({ messageIds: ["provider-msg-1"] }),
    mockRecordSendFailure: vi.fn().mockResolvedValue(undefined),
    mockRecordOutboundMessageActivity: vi
      .fn()
      .mockResolvedValue({ cacheTags: ["contacts:contact-1:contact-inboxes"] }),
    mockInvalidateTracking: vi.fn().mockResolvedValue(undefined),
    mockFindAnyActiveFlow: vi.fn().mockResolvedValue(null),
    mockFindSendableBroadcast: vi.fn().mockResolvedValue({ id: "broadcast-1" }),
    mockResolveSendAfterBroadcastStop: vi.fn().mockResolvedValue(false),
  }
})

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: mockCreateMessageRepository,
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  messageModel: { id: "id", sourceId: "sourceId" },
  contactInboxModel: { id: "id" },
  conversationModel: { id: "id", lastActivityAt: "lastActivityAt" },
}))

// No template here has a Mini App button, so the Mini App lookup is never
// reached; mocked only to keep its DB-backed module out of the import.
vi.mock("@chatbotx.io/business/mini-app", () => ({
  miniAppService: { findUnscoped: vi.fn() },
}))
vi.mock("@chatbotx.io/business", () => ({
  recordStoredMessageWebhookEventBestEffort: vi
    .fn()
    .mockResolvedValue(undefined),
  recordMessageWebhookEventBestEffort: vi.fn().mockResolvedValue(undefined),
  recordMessageWebhookEvent: vi.fn().mockResolvedValue(undefined),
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
  ) =>
    mockBroadcast(workspaceId, {
      eventType: "messageCreated",
      data,
      route: {
        assignedTeamIds: conversation.assignedInboxTeamId
          ? [conversation.assignedInboxTeamId]
          : [],
        assignedUserIds: conversation.assignedUserId
          ? [conversation.assignedUserId]
          : [],
        ...(conversation.inboxId ? { inboxId: conversation.inboxId } : {}),
      },
    }),
  contactInboxService: {
    recordSendFailure: mockRecordSendFailure,
    invalidateTracking: mockInvalidateTracking,
  },
  conversationService: {
    recordOutboundMessageActivity: mockRecordOutboundMessageActivity,
  },
  messageService: {
    create: async (...args: unknown[]) =>
      (await mockCreateMessageRepository()).create(...args),
    updateSourceId: async (input: {
      createdAt: Date
      id: string
      sourceId: string
      workspaceId: string
    }) =>
      (await mockCreateMessageRepository()).updateSourceId(
        input.id,
        input.sourceId,
        input.workspaceId,
        input.createdAt,
      ),
  },
  flowService: {
    findAnyActive: mockFindAnyActiveFlow,
  },
  broadcastService: {
    findSendableBroadcast: mockFindSendableBroadcast,
    resolveSendAfterBroadcastStop: mockResolveSendAfterBroadcastStop,
  },
}))

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: mockEmit,
}))

vi.mock("@chatbotx.io/realtime-protocol", () => ({
  RealtimeEventType: { messageCreated: "messageCreated" },
  routeForConversation: vi.fn(),
}))

vi.mock("@chatbotx.io/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/sdk")>()
  return {
    ...actual,
    parseSdkError: vi.fn().mockResolvedValue({ message: "sdk error" }),
  }
})

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: vi.fn(() => "test-id") }
})

vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: { getAll: mockContactVariables },
}))

vi.mock("../src/integration/handlers/messenger-template-handler", () => ({
  validateMessengerTemplate: mockValidateTemplate,
  replaceMessengerTemplateVariables: mockReplaceVariables,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

// Delivery helpers stubbed with their real contract; this file only checks
// message creation, so the mark-read forward is a no-op here.
vi.mock("../src/chat/handlers/send-message", () => ({
  recordOutgoingWebhookEvent: vi.fn().mockResolvedValue(undefined),
  isDeliveredDirectMessage: ({ result }: { result: { sentCount: number } }) =>
    result.sentCount > 0,
  markConversationReadAfterDelivery: vi.fn().mockResolvedValue(undefined),
  sendFlowStepToChannel: mockSendFlowStep,
  settleFailedTemplateMessage: vi.fn().mockResolvedValue("removed"),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    evaluateTemplateSent: "evaluateTemplateSent",
  },
  enqueueIntegrationJob: mockEnqueueIntegrationJob,
}))

vi.mock("@chatbotx.io/flow-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/flow-config")>()
  return {
    ...actual,
    messageEventTypeSchema: {
      enum: {
        "message:sent": "message:sent",
        "message:failed": "message:failed",
      },
    },
  }
})

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import type { ProcessMessengerTemplateParams } from "../src/chat/handlers/send-messenger-template"

const mockRecordTemplateSent = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)

vi.mock("../src/chat/handlers/record-template-sent", () => ({
  recordTemplateSent: mockRecordTemplateSent,
}))

const { processMessengerTemplate, sendMessengerTemplateMessage } = await import(
  "../src/chat/handlers/send-messenger-template"
)
const { ChannelError, ChannelErrorCategory } = await import("@chatbotx.io/sdk")

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// Cast partial objects to satisfy strict model types in test context
const fakeConversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
} as unknown as ProcessMessengerTemplateParams["conversation"]

const fakeContactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  channel: "messenger",
} as unknown as ProcessMessengerTemplateParams["contactInbox"]

const fakeTemplate = {
  id: "tmpl-1",
  name: "my-template",
  language: "en" as const,
  parameterFormat: "POSITIONAL" as const,
  params: {} as ProcessMessengerTemplateParams["template"]["params"],
  inboxId: "inbox-1",
} as ProcessMessengerTemplateParams["template"]

const broadcastTemplateJobData: Parameters<
  typeof sendMessengerTemplateMessage
>[0] = {
  conversation: fakeConversation,
  contactInbox: {
    ...fakeContactInbox,
    contactId: "contact-1",
  },
  templateId: "tmpl-1",
  broadcastId: "broadcast-1",
  templateData: {},
  metadata: { type: "broadcast", broadcastId: "broadcast-1" },
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("processMessengerTemplate", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRepositoryCreate.mockResolvedValue({
      id: "msg-created",
      contactInboxId: "ci-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: "Template: my-template",
      contentAttributes: {},
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    })
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      updateSourceId: mockRepositoryUpdateSourceId,
    })
    mockValidateTemplate.mockResolvedValue({
      inbox: { id: "inbox-1", integrationMessenger: { id: "intg-1" } },
      template: {
        id: "tmpl-1",
        name: "my-template",
        language: "en",
        parameterFormat: "POSITIONAL",
        components: [],
      },
    })
    mockReplaceVariables.mockResolvedValue([])
    mockContactVariables.mockResolvedValue([])
    mockSendFlowStep.mockResolvedValue({ messageIds: ["provider-msg-1"] })
    mockEmit.mockResolvedValue(undefined)
    mockEnqueueIntegrationJob.mockResolvedValue(undefined)
  })

  test("calls repository.create() to insert outbound message", async () => {
    await processMessengerTemplate({
      conversation: fakeConversation,
      contactInbox: fakeContactInbox,
      template: fakeTemplate,
    })

    expect(mockCreateMessageRepository).toHaveBeenCalled()
    expect(mockRepositoryCreate).toHaveBeenCalledTimes(1)
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        messageType: "outgoing",
        senderType: "bot",
        workspaceId: "ws-1",
        conversationId: "conv-1",
      }),
    )
  })

  test("does NOT call db.insert directly for message creation — goes through the message repository", async () => {
    await processMessengerTemplate({
      conversation: fakeConversation,
      contactInbox: fakeContactInbox,
      template: fakeTemplate,
    })

    expect(mockRepositoryCreate).toHaveBeenCalledTimes(1)
  })

  test("a template from another page records why it failed instead of an unknown error", async () => {
    mockValidateTemplate.mockResolvedValueOnce(null)

    await expect(
      processMessengerTemplate({
        conversation: fakeConversation,
        contactInbox: fakeContactInbox,
        template: fakeTemplate,
      }),
    ).rejects.toMatchObject({ code: "messageTemplateUnavailable" })

    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({
        errorData: expect.objectContaining({
          code: "messageTemplateUnavailable",
          message: expect.stringContaining(
            "is not available on this contact's page or number",
          ),
        }),
      }),
    )
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
  })

  test("broadcasts realtime event after message created", async () => {
    await processMessengerTemplate({
      conversation: fakeConversation,
      contactInbox: fakeContactInbox,
      template: fakeTemplate,
    })

    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({ eventType: "messageCreated" }),
    )
  })

  test("calls repository.updateSourceId when provider returns providerMessageId", async () => {
    mockSendFlowStep.mockResolvedValue({ messageIds: ["prov-msg-42"] })
    const createdAt = new Date("2026-01-01T00:00:00Z")

    await processMessengerTemplate({
      conversation: fakeConversation,
      contactInbox: fakeContactInbox,
      template: fakeTemplate,
    })

    expect(mockRepositoryUpdateSourceId).toHaveBeenCalledWith(
      "msg-created",
      "prov-msg-42",
      "ws-1",
      createdAt,
    )
    expect(mockRecordOutboundMessageActivity).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contactId: undefined,
      at: createdAt,
      closeHumanReplyWindow: false,
    })
    expect(mockInvalidateTracking).toHaveBeenCalledWith({
      cacheTags: ["contacts:contact-1:contact-inboxes"],
    })
  })

  test("does not rethrow when persisting sourceId fails after a successful send", async () => {
    // Regression: the template was already sent (billable, non-idempotent) —
    // a thrown error here must not propagate, or BullMQ redelivers the job
    // and sends the same template a second time.
    mockSendFlowStep.mockResolvedValue({ messageIds: ["prov-msg-42"] })
    mockRepositoryUpdateSourceId.mockRejectedValueOnce(
      new Error("shard write failed"),
    )

    await expect(
      processMessengerTemplate({
        conversation: fakeConversation,
        contactInbox: fakeContactInbox,
        template: fakeTemplate,
      }),
    ).resolves.toBeDefined()

    expect(mockSendFlowStep).toHaveBeenCalledTimes(1)
  })

  test("does not throw permanent ChannelError from broadcast template send", async () => {
    const error = new ChannelError(
      "(#551) This person isn't available at the moment.",
      ChannelErrorCategory.USER_BLOCKED,
      { code: 551 },
    )
    mockSendFlowStep.mockRejectedValueOnce(error)

    await expect(
      sendMessengerTemplateMessage(broadcastTemplateJobData),
    ).resolves.toBeUndefined()

    expect(mockSendFlowStep).toHaveBeenCalledTimes(1)
    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({ occurredAt: expect.any(Date) }),
    )
  })

  test("rethrows non-ChannelError from Messenger broadcast template send", async () => {
    const error = new Error("unexpected provider failure")
    mockSendFlowStep.mockRejectedValueOnce(error)

    await expect(
      sendMessengerTemplateMessage(broadcastTemplateJobData),
    ).rejects.toBe(error)

    expect(mockSendFlowStep).toHaveBeenCalledTimes(1)
  })

  test("template-not-found failure emits message:failed with inboxId in context", async () => {
    mockValidateTemplate.mockResolvedValueOnce(null)

    await expect(
      sendMessengerTemplateMessage(broadcastTemplateJobData),
    ).rejects.toMatchObject({ code: "messageTemplateUnavailable" })

    expect(mockEmit).toHaveBeenCalledWith(
      "message:failed",
      expect.objectContaining({
        errorData: expect.objectContaining({
          code: "messageTemplateUnavailable",
        }),
        context: expect.objectContaining({
          contactInboxId: "ci-1",
          inboxId: "inbox-1",
        }),
      }),
    )
  })
})

describe("sendMessengerTemplateMessage — stop/resume guard", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindSendableBroadcast.mockResolvedValue({ id: "broadcast-1" })
    mockResolveSendAfterBroadcastStop.mockResolvedValue(false)
    mockValidateTemplate.mockResolvedValue({
      inbox: { id: "inbox-1", integrationMessenger: { id: "intg-1" } },
      template: {
        id: "tmpl-1",
        name: "my-template",
        language: "en",
        parameterFormat: "POSITIONAL",
        components: [],
      },
    })
    mockReplaceVariables.mockResolvedValue([])
    mockContactVariables.mockResolvedValue([])
    mockSendFlowStep.mockResolvedValue({ messageIds: ["provider-msg-1"] })
    mockEmit.mockResolvedValue(undefined)
    mockEnqueueIntegrationJob.mockResolvedValue(undefined)
  })

  test("checks findSendableBroadcast before doing anything else", async () => {
    await sendMessengerTemplateMessage(broadcastTemplateJobData)

    expect(mockFindSendableBroadcast).toHaveBeenCalledWith("broadcast-1")
  })

  test("skips the send and resets the recipient when the broadcast is no longer sendable", async () => {
    mockFindSendableBroadcast.mockResolvedValue(null)

    const result = await sendMessengerTemplateMessage(broadcastTemplateJobData)

    expect(result).toBeUndefined()
    expect(mockValidateTemplate).not.toHaveBeenCalled()
    expect(mockSendFlowStep).not.toHaveBeenCalled()
    expect(mockResolveSendAfterBroadcastStop).toHaveBeenCalledWith({
      broadcastId: "broadcast-1",
      contactKey: { contactId: "contact-1" },
    })
  })

  test("proceeds with the send when the broadcast is still sendable", async () => {
    mockFindSendableBroadcast.mockResolvedValue({ id: "broadcast-1" })

    await sendMessengerTemplateMessage(broadcastTemplateJobData)

    expect(mockSendFlowStep).toHaveBeenCalledTimes(1)
    expect(mockResolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })
})

describe("Messenger template reply buttons", () => {
  const BROADCAST_ID = "11612473309626380"
  const FLOW_ID = "11612473309626390"
  const approvedWith = (...labels: string[]) => ({
    inbox: { id: "inbox-1", integrationMessenger: { id: "intg-1" } },
    template: {
      id: "tmpl-1",
      name: "my-template",
      language: "en",
      parameterFormat: "POSITIONAL",
      components: [
        {
          type: "BUTTONS",
          buttons: labels.map((label) => ({
            type: "POSTBACK",
            text: label,
            payload: "reply_{{1}}",
          })),
        },
      ],
    },
  })
  const sentStep = () => mockSendFlowStep.mock.calls[0][0].step
  const sentButtons = () =>
    sentStep().buttons.map(
      (button: { label: string; buttonType: string | null }) => [
        button.label,
        button.buttonType,
      ],
    )

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindSendableBroadcast.mockResolvedValue({ id: "broadcast-1" })
    mockFindAnyActiveFlow.mockResolvedValue(null)
    mockReplaceVariables.mockResolvedValue({})
    mockContactVariables.mockResolvedValue([])
    mockSendFlowStep.mockResolvedValue({ messageIds: ["provider-msg-1"] })
  })

  describe("sent by a broadcast", () => {
    const sendWith = (
      storedButtons: Array<{ id: string; label: string; flowId?: string }>,
    ) =>
      sendMessengerTemplateMessage({
        ...broadcastTemplateJobData,
        broadcastId: BROADCAST_ID,
        metadata: { type: "broadcast", broadcastId: BROADCAST_ID },
        buttons: storedButtons,
      })

    test.each([
      ["has them in the same order", ["Yes", "No"]],
      ["lists them the other way round", ["No", "Yes"]],
    ])("a page whose template %s gets each flow on its own button", async (_page, labels) => {
      mockValidateTemplate.mockResolvedValue(approvedWith(...labels))

      await sendWith([
        { id: "1", label: "Yes", flowId: FLOW_ID },
        { id: "2", label: "No" },
      ])

      expect(sentButtons()).toEqual(
        labels.map((label) => [
          label,
          label === "Yes" ? "startExternalFlow" : null,
        ]),
      )
    })

    test("a workspace with no active flow sends the buttons with no flow to anchor them", async () => {
      mockValidateTemplate.mockResolvedValue(approvedWith("Yes", "No"))

      await sendWith([
        { id: "1", label: "Yes" },
        { id: "2", label: "No" },
      ])

      expect(mockFindAnyActiveFlow).toHaveBeenCalledTimes(1)
      expect(mockSendFlowStep).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: "" }),
      )
      expect(sentStep().buttons).toHaveLength(2)
    })

    // The lookup depends only on the bindings the send stored: an API send
    // that stored none adds a query for no recipient.
    test.each([
      ["no bindings field", undefined],
      ["an empty one", []],
    ])("a send with %s puts an unrouted button on every position and looks up no flow", async (_case, storedButtons) => {
      mockFindAnyActiveFlow.mockResolvedValue({ id: FLOW_ID })
      mockValidateTemplate.mockResolvedValue(approvedWith("Yes", "No"))

      await sendMessengerTemplateMessage({
        ...broadcastTemplateJobData,
        broadcastId: BROADCAST_ID,
        metadata: { type: "broadcast", broadcastId: BROADCAST_ID },
        buttons: storedButtons,
      })

      expect(sentButtons()).toEqual([
        ["Yes", null],
        ["No", null],
      ])
      expect(mockFindAnyActiveFlow).not.toHaveBeenCalled()
      expect(mockSendFlowStep).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: "" }),
      )
    })

    test("bindings that all run a flow add the missing button without a lookup", async () => {
      mockFindAnyActiveFlow.mockResolvedValue({ id: FLOW_ID })
      mockValidateTemplate.mockResolvedValue(approvedWith("Yes", "No"))

      await sendWith([{ id: "1", label: "Yes", flowId: FLOW_ID }])

      expect(sentButtons()).toEqual([
        ["Yes", "startExternalFlow"],
        ["No", null],
      ])
      expect(mockFindAnyActiveFlow).not.toHaveBeenCalled()
      expect(mockSendFlowStep).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: "" }),
      )
    })

    test("a stored binding with no flow keeps the lookup, and the added button is anchored with it", async () => {
      mockFindAnyActiveFlow.mockResolvedValue({ id: FLOW_ID })
      mockValidateTemplate.mockResolvedValue(approvedWith("Yes", "No", "Maybe"))

      await sendWith([{ id: "1", label: "Yes" }])

      expect(mockFindAnyActiveFlow).toHaveBeenCalledTimes(1)
      expect(sentButtons()).toEqual([
        ["Yes", null],
        ["No", null],
        ["Maybe", null],
      ])
      expect(mockSendFlowStep).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: FLOW_ID }),
      )
    })

    test("a template without a dynamic reply button looks up no flow", async () => {
      mockValidateTemplate.mockResolvedValue(approvedWith())

      await sendMessengerTemplateMessage({
        ...broadcastTemplateJobData,
        broadcastId: BROADCAST_ID,
        metadata: { type: "broadcast", broadcastId: BROADCAST_ID },
      })

      expect(mockFindAnyActiveFlow).not.toHaveBeenCalled()
      expect(mockSendFlowStep).toHaveBeenCalledTimes(1)
    })

    test("a workspace with an active flow anchors the buttons to it", async () => {
      mockFindAnyActiveFlow.mockResolvedValue({ id: FLOW_ID })
      mockValidateTemplate.mockResolvedValue(approvedWith("Yes"))

      await sendWith([{ id: "1", label: "Yes" }])

      expect(mockSendFlowStep).toHaveBeenCalledWith(
        expect.objectContaining({ flowId: FLOW_ID }),
      )
    })
  })

  describe("sent by a flow step", () => {
    const sendFlowButtons = (
      labels: string[],
      metadata: ProcessMessengerTemplateParams["metadata"],
    ) =>
      processMessengerTemplate({
        conversation: fakeConversation,
        contactInbox: fakeContactInbox,
        template: fakeTemplate,
        flow: { id: FLOW_ID },
        metadata,
        step: {
          id: "step-1",
          nodeId: "node-1",
          stepType: "sendMessengerTemplateMessage",
          template: fakeTemplate,
          buttons: labels.map((label, index) => ({
            id: String(index + 1),
            label,
            buttonType: null,
            beforeStep: null,
            steps: [],
          })),
        },
      })

    test.each([
      ["a sequence", { type: "sequence", sequenceStepId: "11612473309626381" }],
      [
        "a comment automation",
        {
          type: "comment_automation",
          commentAutomationId: "11612473309626382",
        },
      ],
      ["a flow of its own", undefined],
    ] as const)("%s sends its buttons unchanged when the template lists them the other way round", async (_surface, metadata) => {
      mockValidateTemplate.mockResolvedValue(approvedWith("Yes", "No"))

      await sendFlowButtons(
        ["No", "Yes"],
        metadata as ProcessMessengerTemplateParams["metadata"],
      )

      expect(
        sentStep().buttons.map((button: { id: string }) => button.id),
      ).toEqual(["1", "2"])
      expect(sentButtons()).toEqual([
        ["No", null],
        ["Yes", null],
      ])
      expect(mockSendFlowStep).toHaveBeenCalledWith(
        expect.objectContaining({ metadata }),
      )
    })

    test("a flow step with fewer buttons than the template gets none added", async () => {
      mockValidateTemplate.mockResolvedValue(approvedWith("Yes", "No"))

      await sendFlowButtons(["Yes"], undefined)

      expect(sentButtons()).toEqual([["Yes", null]])
    })
  })
})
