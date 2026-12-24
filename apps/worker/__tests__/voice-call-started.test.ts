import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockReceiveMessage,
  mockWorkspaceFindById,
  mockWorkspaceIsActiveNow,
  mockFlowFindBy,
  mockTryAcquire,
  mockContactInboxFind,
  mockIntegrationQueueAdd,
  mockRunChannelHandler,
  mockResolveIntegrationContext,
  mockAttachConversation,
  mockSettleChallenge,
  mockSessionGet,
  mockFindBySourceId,
} = vi.hoisted(() => ({
  mockSessionGet: vi.fn(),
  mockFindBySourceId: vi.fn(),
  mockSettleChallenge: vi.fn(),
  mockReceiveMessage: vi.fn(),
  mockWorkspaceFindById: vi.fn(),
  mockWorkspaceIsActiveNow: vi.fn(),
  mockFlowFindBy: vi.fn(),
  mockTryAcquire: vi.fn(),
  mockContactInboxFind: vi.fn(),
  mockIntegrationQueueAdd: vi.fn(),
  mockRunChannelHandler: vi.fn(),
  mockResolveIntegrationContext: vi.fn(),
  mockAttachConversation: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  voiceCallSessionStore: {
    attachConversation: mockAttachConversation,
    get: mockSessionGet,
  },
}))

vi.mock("../src/integration/handlers/received-message", () => ({
  receiveMessage: mockReceiveMessage,
}))

vi.mock("@chatbotx.io/business", () => ({
  recordStoredMessageWebhookEventBestEffort: vi
    .fn()
    .mockResolvedValue(undefined),
  recordMessageWebhookEventBestEffort: vi.fn().mockResolvedValue(undefined),
  recordMessageWebhookEvent: vi.fn().mockResolvedValue(undefined),
  workspaceService: {
    findById: mockWorkspaceFindById,
    isActiveNow: mockWorkspaceIsActiveNow,
  },
  flowService: { findBy: mockFlowFindBy },
  defaultReplyThrottleService: {
    tryAcquire: mockTryAcquire,
    release: vi.fn(),
  },
  contactInboxService: { findByIdForWorkspace: mockContactInboxFind },
  messageService: { findBySourceId: mockFindBySourceId },
  conversationService: {
    settleStepChallengeStartedBefore: mockSettleChallenge,
  },
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  integrationQueue: { add: mockIntegrationQueueAdd },
}))

vi.mock("@chatbotx.io/events/context", () => ({
  webhookChannelOrigin: () => "webhook-origin",
}))

vi.mock("../src/services/integrations", () => ({
  resolveIntegrationContextFromContactInbox: mockResolveIntegrationContext,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { processVoiceCallStarted } = await import(
  "../src/integration/handlers/voice-call-started"
)

const data = {
  integrationType: "voice",
  integrationIdentifier: "inbox-1",
  payload: {
    kind: "callStarted",
    provider: "twilio",
    callId: "CA123",
    from: "+15550001111",
    to: "+15550002222",
    at: 1_764_000_000_000,
  },
}

const conversation = { id: "conv-1", workspaceId: "ws-1", contactId: "c-1" }
const message = {
  id: "msg-1",
  contactInboxId: "ci-1",
  conversationId: "conv-1",
  workspaceId: "ws-1",
  createdAt: new Date("2026-11-26T10:00:00Z"),
  text: "Incoming call",
}
const sessionStartedAt = Date.parse("2026-11-26T10:00:00Z")
const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  channel: "voice",
  sourceId: "+15550001111",
}

describe("processVoiceCallStarted", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockReceiveMessage.mockResolvedValue({
      message,
      conversation,
      recordWebhookEvent: () => Promise.resolve(),
    })
    mockWorkspaceFindById.mockResolvedValue({
      id: "ws-1",
      defaultReply: "flow-1",
    })
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockFlowFindBy.mockResolvedValue({
      id: "flow-1",
      active: true,
      currentVersionId: "v-1",
    })
    mockContactInboxFind.mockResolvedValue(contactInbox)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
    mockAttachConversation.mockResolvedValue(true)
    mockSettleChallenge.mockResolvedValue(false)
    mockSessionGet.mockResolvedValue({
      hangingUp: false,
      startedAt: sessionStartedAt,
    })
    mockFindBySourceId.mockResolvedValue(message)
    mockRunChannelHandler.mockResolvedValue({ messageIds: [], sentCount: 1 })
    mockResolveIntegrationContext.mockResolvedValue({
      integration: { runChannelHandler: mockRunChannelHandler },
      ctx: { workspaceId: "ws-1" },
    })
  })

  test("call start enqueues sendFlow for workspace.defaultReply without consulting the throttle", async () => {
    await processVoiceCallStarted(data)

    expect(mockReceiveMessage).toHaveBeenCalledWith({
      ...data,
      isJobRetry: false,
    })
    expect(mockFlowFindBy).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "flow-1",
    })
    expect(mockTryAcquire).not.toHaveBeenCalled()
    expect(mockIntegrationQueueAdd).toHaveBeenCalledTimes(1)
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      {
        type: "sendFlow",
        data: {
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          flowId: "flow-1",
          triggerMessageId: "msg-1",
          triggerMessageCreatedAt: message.createdAt,
          startedByContactMessage: true,
          origin: "webhook-origin",
          trackingContext: undefined,
        },
      },
      { jobId: "voice-call-started-CA123" },
    )
    const jobId = mockIntegrationQueueAdd.mock.calls[0]?.[2]?.jobId as string
    expect(jobId).not.toContain(":")
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
  })

  test("call start binds the live call to its conversation before the flow runs", async () => {
    await processVoiceCallStarted(data)

    expect(mockAttachConversation).toHaveBeenCalledWith("CA123", "conv-1")
    expect(mockAttachConversation.mock.invocationCallOrder[0]).toBeLessThan(
      mockIntegrationQueueAdd.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("call start settles a question left by an earlier call before the flow runs (F12)", async () => {
    const before = Date.now()
    await processVoiceCallStarted(data)

    expect(mockSettleChallenge).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      before: expect.any(Date),
    })
    // Compared on the worker's clock (the clock that stamped the question),
    // not the webhook's receive time.
    const [{ before: settledBefore }] = mockSettleChallenge.mock.calls[0] as [
      { before: Date },
    ]
    expect(settledBefore.getTime()).toBeGreaterThanOrEqual(before)
    expect(settledBefore.getTime()).toBeLessThanOrEqual(Date.now())
    expect(mockSettleChallenge.mock.invocationCallOrder[0]).toBeLessThan(
      mockIntegrationQueueAdd.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("a failed settle never stops the call from being answered", async () => {
    mockSettleChallenge.mockRejectedValueOnce(new Error("db down"))
    await processVoiceCallStarted(data)
    expect(mockIntegrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("call start without a default reply still binds the conversation", async () => {
    mockWorkspaceFindById.mockResolvedValue({ id: "ws-1", defaultReply: null })

    await processVoiceCallStarted(data)

    expect(mockAttachConversation).toHaveBeenCalledWith("CA123", "conv-1")
  })

  test("call start with inactive default reply speaks fallback and hangs up", async () => {
    mockFlowFindBy.mockResolvedValue({
      id: "flow-1",
      active: false,
      currentVersionId: "v-1",
    })

    await processVoiceCallStarted(data)

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockTryAcquire).not.toHaveBeenCalled()
    expect(mockResolveIntegrationContext).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInbox,
    })
    expect(mockRunChannelHandler).toHaveBeenNthCalledWith(
      1,
      "message",
      "sendMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          contact: contactInbox,
          message: expect.objectContaining({
            text: "Sorry, this number is not available right now.",
            conversationId: "conv-1",
            workspaceId: "ws-1",
          }),
        }),
      }),
    )
    expect(mockRunChannelHandler).toHaveBeenNthCalledWith(
      2,
      "conversation",
      "hangUpCall",
      { ctx: { workspaceId: "ws-1" }, data: { contact: contactInbox } },
    )
  })

  test("call start without a default reply speaks fallback and hangs up", async () => {
    mockWorkspaceFindById.mockResolvedValue({ id: "ws-1", defaultReply: null })

    await processVoiceCallStarted(data)

    expect(mockFlowFindBy).not.toHaveBeenCalled()
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockRunChannelHandler.mock.calls.map((c) => c[1])).toEqual([
      "sendMessage",
      "hangUpCall",
    ])
  })

  test("call start on an inactive workspace speaks fallback and hangs up", async () => {
    mockWorkspaceIsActiveNow.mockReturnValue(false)

    await processVoiceCallStarted(data)

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockRunChannelHandler.mock.calls.map((c) => c[1])).toEqual([
      "sendMessage",
      "hangUpCall",
    ])
  })

  test("a redelivered call start on a live call still enqueues the flow from the stored row", async () => {
    mockReceiveMessage.mockResolvedValue({
      message: null,
      conversation,
      recordWebhookEvent: () => Promise.resolve(),
    })

    await processVoiceCallStarted(data)

    expect(mockAttachConversation).toHaveBeenCalledWith("CA123", "conv-1")
    expect(mockFindBySourceId).toHaveBeenCalledWith({
      sourceId: "CA123:start",
      conversationId: "conv-1",
      workspaceId: "ws-1",
      // The sharded repository requires a window; one hour before the session began.
      sinceTime: new Date(sessionStartedAt - 60 * 60 * 1000),
    })
    expect(mockIntegrationQueueAdd).toHaveBeenCalledTimes(1)
    const [, job, opts] = mockIntegrationQueueAdd.mock.calls[0]
    expect(job.data).toMatchObject({
      flowId: "flow-1",
      triggerMessageId: "msg-1",
    })
    // Same job id as the first attempt: a flow already enqueued is not doubled.
    expect(opts).toMatchObject({ jobId: "voice-call-started-CA123" })
  })

  test("a redelivered call start settles only questions asked before the call started", async () => {
    mockReceiveMessage.mockResolvedValue({
      message: null,
      conversation,
      recordWebhookEvent: () => Promise.resolve(),
    })

    await processVoiceCallStarted(data)

    expect(mockSettleChallenge).toHaveBeenCalledWith(
      expect.objectContaining({ before: message.createdAt }),
    )
  })

  test("a redelivered call start after the call ended does nothing", async () => {
    mockReceiveMessage.mockResolvedValue({
      message: null,
      conversation,
      recordWebhookEvent: () => Promise.resolve(),
    })
    mockSessionGet.mockResolvedValue(null)

    await processVoiceCallStarted(data)

    expect(mockFindBySourceId).not.toHaveBeenCalled()
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
    // Idempotent: a retry after a failed bind still binds the call.
    expect(mockAttachConversation).toHaveBeenCalledWith("CA123", "conv-1")
  })

  test("a redelivered call start while hanging up does nothing", async () => {
    mockReceiveMessage.mockResolvedValue({
      message: null,
      conversation,
      recordWebhookEvent: () => Promise.resolve(),
    })
    mockSessionGet.mockResolvedValue({ hangingUp: true })

    await processVoiceCallStarted(data)

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
  })
})
