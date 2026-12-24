import { beforeEach, describe, expect, test, vi } from "vitest"

// Job-level ordering proof for the `incomingMessage` case in
// `src/integration/worker.ts`: the receiveMessage-level assertion in
// received-message.test.ts is a fine proxy, but this proves the profile refresh
// resolves before automated-response dispatch through the real worker
// processor. Unlike integration-worker-boot.test.ts, this file does not mock
// `./handlers/received-message`; it boots the real receiveMessage pipeline
// while mocking only DB, Redis, and channel-registry dependencies.
// ---------------------------------------------------------------------------

type CapturedWorker = {
  queueName: unknown
  processor: (job: {
    data: unknown
    attemptsMade?: number
    stalledCounter?: number
  }) => Promise<unknown>
}

const {
  mockCreateOrUpdate,
  mockCreateMessageRepository,
  mockDbUpdate,
  mockFindContactInbox,
  mockRunChannelHandler,
  mockBuildContext,
  mockresolveTenantSettings,
  mockUpdateContactFromMessage,
  mockContactUnblockIfBlocked,
  mockContactUpdate,
  mockDbTransaction,
  mockDbCount,
  mockWorkspaceIsActiveNow,
  mockSyncScopedIdentity,
  mockIsUniqueViolationError,
  mockContactProfileRefresh,
  mockResolveIntegrationContextFromContactInbox,
  mockResolveIncomingTextRouting,
  mockAutomatedResponseEnqueue,
  mockConversationFindOrCreate,
  mockGetWhatsappCallPermissionReply,
  mockRecordCallPermissionReply,
  mockRecordInboundDelivery,
  mockReceiveThreadControlEvent,
  mockReleaseOwnedThread,
  mockDistributedLockRunExclusive,
  mockPublishToWorkspaceParty,
  workerState,
} = vi.hoisted(() => {
  const mockDbSet = vi.fn()
  const updateChain = { set: mockDbSet, where: vi.fn() }
  updateChain.set.mockReturnValue(updateChain)
  updateChain.where.mockResolvedValue(undefined)
  const mockDbUpdate = vi.fn().mockReturnValue(updateChain)
  const mockDbTransaction = vi
    .fn()
    .mockImplementation((fn: (tx: unknown) => unknown) =>
      fn({ update: mockDbUpdate }),
    )
  const mockDbCount = vi.fn().mockResolvedValue(1)
  const mockFindContactInbox = vi.fn()
  const mockRunChannelHandler = vi.fn()
  const mockCreateOrUpdate = vi.fn()
  const mockCreateMessageRepository = vi.fn().mockResolvedValue({
    createOrUpdate: mockCreateOrUpdate,
    createOrUpdateWithAttachments: vi.fn(),
  })

  return {
    mockCreateOrUpdate,
    mockCreateMessageRepository,
    mockDbUpdate,
    mockFindContactInbox,
    mockRunChannelHandler,
    mockBuildContext: vi.fn().mockResolvedValue({ workspaceId: "ws-1" }),
    mockresolveTenantSettings: vi
      .fn()
      .mockResolvedValue({ storageUrl: "https://files.example.test" }),
    mockUpdateContactFromMessage: vi.fn().mockResolvedValue(undefined),
    mockContactUnblockIfBlocked: vi.fn().mockResolvedValue(null),
    mockContactUpdate: vi.fn().mockResolvedValue({}),
    mockDbTransaction,
    mockDbCount,
    mockWorkspaceIsActiveNow: vi.fn().mockReturnValue(true),
    // Pass-through by default: returns the matched contactInbox unchanged.
    mockSyncScopedIdentity: vi.fn(
      async ({ contactInbox }: { contactInbox: unknown }) => ({
        contactInbox,
        learnedPrimaryIdentity: undefined,
      }),
    ),
    mockIsUniqueViolationError: vi.fn().mockReturnValue(false),
    mockContactProfileRefresh: vi.fn(),
    mockResolveIntegrationContextFromContactInbox: vi.fn(),
    mockResolveIncomingTextRouting: vi.fn(),
    mockAutomatedResponseEnqueue: vi.fn().mockResolvedValue(undefined),
    mockConversationFindOrCreate: vi.fn(),
    mockGetWhatsappCallPermissionReply: vi.fn(),
    mockRecordCallPermissionReply: vi.fn().mockResolvedValue(undefined),
    mockRecordInboundDelivery: vi.fn().mockResolvedValue(null),
    mockReceiveThreadControlEvent: vi.fn().mockResolvedValue(undefined),
    mockReleaseOwnedThread: vi.fn().mockResolvedValue(undefined),
    // Pass-through by default: matches every other test file's
    // `distributedLock` convention (see e.g. `drip-handler.test.ts`).
    mockDistributedLockRunExclusive: vi.fn(
      async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
    ),
    mockPublishToWorkspaceParty: vi.fn(),
    workerState: { capturedWorkers: [] as CapturedWorker[] },
  }
})

// ---------------------------------------------------------------------------
// Worker-boot infra (mirrors integration-worker-boot.test.ts)
// ---------------------------------------------------------------------------

// The gated Google click lookup has its own suite (google-click-lookup.test.ts).
vi.mock("../src/integration/handlers/coexist/ad-conversation-resync", () => ({
  scheduleAdConversationResync: vi.fn(),
}))
vi.mock("../src/integration/handlers/google-click-lookup", () => ({
  lookupAndPersistGoogleClick: vi.fn(async () => null),
  persistNewContactGoogleClick: vi.fn(async () => undefined),
}))

vi.mock("bullmq", () => {
  class WorkerMock {
    close = vi.fn()
    on = vi.fn()
    constructor(queueName: unknown, processor: CapturedWorker["processor"]) {
      workerState.capturedWorkers.push({ queueName, processor })
    }
  }
  return { Worker: WorkerMock, UnrecoverableError: class extends Error {} }
})

vi.mock("../src/env", () => ({
  env: { INTEGRATION_WORKER_CONCURRENCY: 10 },
}))

vi.mock("../src/lib/bootstrap", () => ({
  ensureBootstrapped: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: vi.fn().mockResolvedValue(false),
}))

vi.mock("../src/lib/resolve-workspace-id", () => ({
  resolveWorkspaceId: vi.fn().mockResolvedValue("ws-1"),
}))

vi.mock("../src/integration/job-context", () => ({
  runIntegrationJobWithWebhookContext: (
    _job: unknown,
    callback: () => Promise<unknown>,
  ) => callback(),
}))

vi.mock("../src/integration/routing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/integration/routing")>()),
  resolveIncomingTextRouting: mockResolveIncomingTextRouting,
}))

// Every OTHER handler module worker.ts wires into its switch — none of them
// are exercised by the `incomingMessage` case, stubbed only so the module
// graph resolves.
vi.mock("../src/integration/handlers/ads-automatic-event", () => ({
  handleAdsAutomaticEvent: vi.fn(),
}))
vi.mock("../src/integration/handlers/ads-conversion/registry", () => ({
  dispatchAdsConversionJob: vi.fn(),
}))
vi.mock(
  "../src/integration/handlers/ads-conversion/send-conversion-event",
  () => ({
    handleSendConversionEvent: vi.fn(),
  }),
)
vi.mock("../src/integration/handlers/automated-response", () => ({
  processAutomatedResponse: vi.fn(),
}))
// Pulls the variable engine (and with it modules this test's partial worker-config mock cannot serve).
vi.mock(
  "../src/integration/handlers/google-ads/resolve-matching-templates",
  () => ({
    resolveMatchingTemplates: vi.fn(),
  }),
)
vi.mock("../src/integration/handlers/leaderboard-sources", () => ({
  awardCommentLeaderboard: vi.fn(),
  awardInboundMessageLeaderboard: vi.fn(),
  awardReactionLeaderboard: vi.fn(),
}))
vi.mock("../src/integration/handlers/channel-audience-event", () => ({
  processChannelAudienceEvent: vi.fn(),
}))
vi.mock("../src/integration/handlers/challenge", () => ({
  runChallenge: vi.fn(),
}))
vi.mock("../src/integration/handlers/coexist/attachment-download", () => ({
  coexistAttachmentDownload: vi.fn(),
}))
vi.mock("../src/integration/handlers/coexist/instagram-sync", () => ({
  coexistInstagramSync: vi.fn(),
}))
vi.mock("../src/integration/handlers/coexist/messenger-sync", () => ({
  coexistMessengerSync: vi.fn(),
}))
vi.mock("../src/integration/handlers/coexist/whatsapp-buffer", () => ({
  coexistWhatsappBuffer: vi.fn(),
}))
vi.mock("../src/integration/handlers/coexist/whatsapp-flush", () => ({
  coexistWhatsappFlush: vi.fn(),
}))
vi.mock("../src/integration/handlers/comment-automation", () => ({
  processCommentAutomation: vi.fn(),
}))
vi.mock("../src/integration/handlers/comment-automation/ai-reply", () => ({
  processCommentAIReply: vi.fn(),
}))
vi.mock(
  "../src/integration/handlers/comment-automation/deferred-private-reply",
  () => ({ runDeferredCommentPrivateReply: vi.fn() }),
)
vi.mock("../src/integration/handlers/tiktok-high-intent-comment", () => ({
  receiveTiktokHighIntentComment: vi.fn(),
}))
vi.mock("../src/integration/handlers/contact/update-avatar", () => ({
  updateContactAvatar: vi.fn(),
}))
vi.mock("../src/integration/handlers/contact-scan/engine", () => ({
  runContactScan: vi.fn(),
}))
vi.mock("../src/integration/handlers/contact-sync/engine", () => ({
  runContactSync: vi.fn(),
}))
vi.mock("../src/integration/handlers/conversation", () => ({
  agentMarkAsRead: vi.fn(),
  contactMarkAsRead: vi.fn(),
}))
vi.mock("../src/integration/handlers/flow", () => ({
  runFlowNode: vi.fn(),
  runFlowPostback: vi.fn(),
  runFlowQuickReply: vi.fn(),
}))
vi.mock("../src/integration/handlers/follow-up", () => ({
  runFollowUpResume: vi.fn(),
}))
vi.mock("../src/integration/handlers/inbox_labels", () => ({
  handleChannelLabelWebhook: vi.fn(),
}))
vi.mock("../src/integration/handlers/lead-ads", () => ({
  processLeadgen: vi.fn(),
}))
vi.mock("../src/integration/handlers/message-status", () => ({
  handleMessageStatus: vi.fn(),
}))
vi.mock("../src/integration/handlers/send-email", () => ({
  recordEmailTrackingTransition: vi.fn(),
}))
vi.mock(
  "../src/integration/handlers/meta-conversions/send-meta-capi-event",
  () => ({ handleSendMetaCapiEvent: vi.fn() }),
)
vi.mock("../src/integration/handlers/ref", () => ({
  runRef: vi.fn(),
}))
vi.mock("../src/integration/handlers/sequence-flow", () => ({
  handleSendSequenceFlow: vi.fn(),
}))
vi.mock("../src/integration/handlers/story-reply-automation", () => ({
  processStoryReplyAutomation: vi.fn(),
}))
vi.mock("../src/integration/handlers/template-flow-response", () => ({
  captureTemplateFlowResponse: vi.fn(),
}))
vi.mock("../src/integration/handlers/wait-resume", () => ({
  runWaitResume: vi.fn(),
}))
vi.mock("../src/integration/handlers/whatsapp-call-transcribe", () => ({
  handleWhatsappCallTranscribe: vi.fn(),
}))
vi.mock("../src/integration/handlers/thread-control", () => ({
  receiveThreadControlEvent: mockReceiveThreadControlEvent,
  releaseOwnedThread: mockReleaseOwnedThread,
}))

// ---------------------------------------------------------------------------
// receiveMessage's own dependencies — deliberately NOT mocking
// `../src/integration/handlers/received-message` itself (that is the module
// under test here), mirroring `received-message.test.ts`'s mock surface so
// the real pipeline — including the new post-save profile refresh call —
// runs for real.
// ---------------------------------------------------------------------------

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: mockCreateMessageRepository,
  contactInboxRepository: {
    findWithContact: mockFindContactInbox,
  },
}))

vi.mock("@chatbotx.io/automated-response", () => ({
  automatedResponseService: {
    enqueue: mockAutomatedResponseEnqueue,
    enqueueFlowAction: vi.fn().mockResolvedValue(undefined),
    enqueueHandoffReentry: vi.fn().mockResolvedValue(undefined),
  },
  isKeywordMediaFileType: (fileType: string) =>
    ["image", "gif", "video", "audio"].includes(fileType),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    update: mockDbUpdate,
    query: { contactInboxModel: { findFirst: mockFindContactInbox } },
    $count: mockDbCount,
    transaction: mockDbTransaction,
  },
  eq: vi.fn((col: unknown, val: unknown) => ({ __eq: [col, val] })),
  findOrFail: vi.fn(),
  isUniqueViolationError: mockIsUniqueViolationError,
}))

vi.mock("@chatbotx.io/database/schema", () => {
  const schema = { pick: vi.fn(() => schema) }
  return {
    createSelectSchema: vi.fn(() => schema),
    integrationWebchatModel: {},
    CONTACT_INBOX_SOURCE_ID_KEY: "ContactInbox_inboxId_sourceId_key",
    CONTACT_INBOX_SOURCE_USER_ID_KEY: "ContactInbox_inboxId_sourceUserId_key",
    contactInboxModel: {
      id: "id",
      lastMessageAt: "lastMessageAt",
      lastIncomingMessageAt: "lastIncomingMessageAt",
    },
    contactModel: { id: "id" },
    conversationModel: {
      id: "id",
      lastActivityAt: "lastActivityAt",
      sourceId: "sourceId",
      workspaceId: "workspaceId",
    },
  }
})

// Mirror of the real capability table
// (packages/business/src/contact/profile-refresh/rules.ts), matching the
// convention already used in received-message.test.ts.
const CONTACT_PROFILE_NAME_CAPABILITIES: Record<
  string,
  { inbound: "payload" | "channelApi" | null; onDemand: boolean }
> = {
  messenger: { inbound: "channelApi", onDemand: true },
  instagram: { inbound: "channelApi", onDemand: true },
  zalo: { inbound: "channelApi", onDemand: true },
  telegram: { inbound: "channelApi", onDemand: true },
  whatsapp: { inbound: "payload", onDemand: false },
  tiktok: { inbound: null, onDemand: false },
  api: { inbound: "payload", onDemand: false },
  webchat: { inbound: null, onDemand: false },
  smtp: { inbound: null, onDemand: false },
  omnichannel: { inbound: null, onDemand: false },
}

// The ai and WhatsApp packages import these by subpath, which the barrel mock
// below does not intercept.
vi.mock("@chatbotx.io/business/ai-agent/service", () => ({
  aiAgentService: {},
}))
vi.mock("@chatbotx.io/business/ai-file/service", () => ({
  aiFileService: {},
}))
vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  withPlatformOperation: (_context: unknown, run: () => Promise<unknown>) =>
    run(),
}))
vi.mock("@chatbotx.io/business/contact-custom-field", () => ({
  contactCustomFieldService: {},
}))
vi.mock("@chatbotx.io/business/whatsapp-call/voip-signaling-service", () => ({
  whatsappVoipSignalingService: {},
}))

const mockRecordWebhookStrict = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)

vi.mock("@chatbotx.io/business", () => ({
  adsAttributionHints: () => ({}),
  enqueueAdsAttributionRecountForTouches: vi.fn(),
  isAdsAttributionEnabled: () => false,
  hasMessageWebhookSubscribers: vi.fn().mockResolvedValue(false),
  recordMessageWebhookEvent: mockRecordWebhookStrict,
  recordMessageWebhookEventBestEffort: vi.fn().mockResolvedValue(undefined),
  // Ads-eligible channels store the contactReplied occurrence with the
  // persisted message; these tests are about routing, not that occurrence.
  adsConversionService: {
    recordReplyOccurrence: vi.fn(),
  },
  appointmentService: { cancelAppointmentByToken: vi.fn() },
  pendingAdClickService: { record: vi.fn(), settleStoredMessage: vi.fn() },
  // Mirror of the real pure helper — the module is fully mocked here.
  getContactInputAttachments: (message: {
    contentAttributes?: unknown
    attachments?: unknown[] | null
  }) =>
    (message.contentAttributes as { type?: unknown } | null)?.type ===
    "whatsapp_flow_response"
      ? []
      : (message.attachments ?? []),
  flushAllPendingWorkspaceRealtimeEvents: vi.fn(),
  // Pass-through: the real resolver signs proxy URLs for the realtime payload.
  messageService: {
    withResolvedAttachmentUrls: vi.fn(async (message: unknown) => message),
  },
  publishWorkspaceRealtimeEvent: vi.fn(),
  queueWorkspaceRealtimeEvent: mockPublishToWorkspaceParty,
  queueMessageCreatedEvent: (
    workspaceId: string,
    data: unknown,
    conversation: {
      assignedInboxTeamId?: string | null
      assignedUserId?: string | null
      inboxId?: string | null
    },
  ) =>
    mockPublishToWorkspaceParty(workspaceId, {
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
  buildContext: mockBuildContext,
  resolveTenantSettings: mockresolveTenantSettings,
  updateContactFromMessage: mockUpdateContactFromMessage,
  hasOnDemandProfileApi: (channel: string) =>
    CONTACT_PROFILE_NAME_CAPABILITIES[channel]?.onDemand ?? false,
  resolveInboundProfileNameSource: (channel: string) =>
    CONTACT_PROFILE_NAME_CAPABILITIES[channel]?.inbound ?? null,
  hasEmptyProfileName: (contact: {
    firstName?: string | null
    lastName?: string | null
  }) => !(contact.firstName?.trim() || contact.lastName?.trim()),
  contactProfileRefreshService: { refresh: mockContactProfileRefresh },
  isMissingLateProfileDetails: () => false,
  whatsappCallPermissionService: { recordReply: mockRecordCallPermissionReply },
  recordProfileRefreshFailure: vi.fn().mockResolvedValue(undefined),
  syncExistingContactIdentity: async (props: {
    contact: unknown
    contactInbox: unknown
    incomingContact: unknown
    matchedBy: string
  }) => {
    const sync = await mockSyncScopedIdentity({
      contactInbox: props.contactInbox,
      incomingContact: props.incomingContact,
      matchedBy: props.matchedBy,
    })
    return {
      contactInbox: sync.contactInbox,
      contact: props.contact,
      learnedPrimaryIdentity: sync.learnedPrimaryIdentity,
    }
  },
  contactInboxService: {
    updateTracking: vi
      .fn()
      .mockResolvedValue({ cacheTags: ["contacts:contact-1:contact-inboxes"] }),
    invalidateTracking: vi.fn().mockResolvedValue(undefined),
    syncScopedIdentity: mockSyncScopedIdentity,
  },
  contactService: {
    unblockIfBlocked: mockContactUnblockIfBlocked,
    update: mockContactUpdate,
  },
  conversationService: {
    findOrCreate: mockConversationFindOrCreate,
    ensureActive: vi.fn().mockResolvedValue(true),
    reopenOnContactMessage: vi.fn().mockResolvedValue(undefined),
    recordInboundActivity: vi.fn().mockResolvedValue({
      trackingInvalidation: {
        cacheTags: ["contacts:contact-1:contact-inboxes"],
      },
      archivedAt: null,
    }),
  },
  workspaceService: {
    find: vi.fn(),
    findById: vi.fn().mockResolvedValue({
      isActive: true,
      startTime: null,
      endTime: null,
      timezone: "UTC",
    }),
    isActiveNow: mockWorkspaceIsActiveNow,
  },
  quotaEnforcementService: {
    increment: vi.fn().mockResolvedValue(undefined),
    createNewContactWithMac: vi.fn(),
  },
  userQuotaService: {
    isLimitReached: vi.fn().mockResolvedValue(false),
    increment: vi.fn().mockResolvedValue(undefined),
  },
  messageCleanupService: {
    cancelByInboxSource: vi.fn().mockResolvedValue(undefined),
  },
  threadControlService: {
    recordInboundDelivery: mockRecordInboundDelivery,
    promoteStandbyDelivery: vi.fn().mockResolvedValue(false),
  },
  THREAD_CONTROL_DELIVERY_KEY: "threadControlDelivery",
  THREAD_CONTROL_STANDBY_DELIVERY: "standby",
}))

const lockAcquisitionError = (key: string) =>
  Object.assign(new Error("lock acquisition timed out"), {
    name: "LockAcquisitionError",
    code: "LOCK_ACQUISITION_FAILED",
    key,
  })

vi.mock("@chatbotx.io/redis", async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    distributedLock: { runExclusive: mockDistributedLockRunExclusive },
  }
})

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/events", () => ({
  emitContactCreated: vi.fn().mockResolvedValue(undefined),
  setWebhookExecutionContext: vi.fn(),
}))

vi.mock("@chatbotx.io/realtime-protocol", () => ({
  RealtimeEventType: { messageCreated: "messageCreated" },
  routeForConversation: vi.fn(),
}))

vi.mock("@chatbotx.io/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/sdk")>()),
  contentTypes: { enum: { text: "text", location: "location" } },
  echoOrigins: { enum: { firstParty: "firstParty", thirdParty: "thirdParty" } },
  resolveSourceScopedIdentityMatch: async <T>(
    identity: { sourceId: string; sourceUserId?: string | null },
    lookup: (
      where: { sourceId: string } | { sourceUserId: string },
    ) => Promise<T | undefined>,
  ) => {
    const bySourceId = await lookup({ sourceId: identity.sourceId })
    if (bySourceId || !identity.sourceUserId) {
      return bySourceId
        ? { row: bySourceId, matchedBy: "sourceId" as const }
        : undefined
    }
    const bySourceUserId = await lookup({
      sourceUserId: identity.sourceUserId,
    })
    return bySourceUserId
      ? { row: bySourceUserId, matchedBy: "sourceUserId" as const }
      : undefined
  },
  messageTypes: { enum: { incoming: "incoming", outgoing: "outgoing" } },
  SdkException: class SdkException extends Error {},
  isSourceUserIdKeyedIdentity: (identity: {
    sourceId: string
    sourceUserId?: string | null
  }) =>
    Boolean(identity.sourceUserId) &&
    identity.sourceId === identity.sourceUserId,
  getStoryReply: () => undefined,
  getWhatsappCallPermissionReply: mockGetWhatsappCallPermissionReply,
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: vi.fn(() => "test-id") }
})

vi.mock("@chatbotx.io/flow-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/flow-config")>()
  return { ...actual }
})

vi.mock("@chatbotx.io/encryption", () => ({
  parseAppointmentCancelPostback: vi.fn().mockReturnValue(null),
  verifyAppointmentCancelPostback: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  // The real job builder: the tests assert what producers actually enqueue.
  buildResolveStepInputJob: (
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  ).buildResolveStepInputJob,
  // heavy-step-runner builds its outcome schema from this at import time.
  heavyStepOutputValueSchema: await import("zod").then(({ z }) =>
    z.object({ customFieldId: z.string(), value: z.string() }),
  ),
  isNoRedisEnv: () => true,
  defaultWorkerOptions: {
    concurrency: 5,
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  },
  getRedisConnection: () => ({}),
  getQueueConnection: () => ({}),
  closeAllQueueEvents: vi.fn().mockResolvedValue(undefined),
  getHeavyJobCompletionWaitTimeoutMs: vi.fn().mockReturnValue(10 * 60 * 1000),
  queueNames: {
    enum: { integration: "integration", chat: "chat", low: "low" },
  },
  HeavyJobAction: { aiGenerateImage: "aiGenerateImage" },
  ChatJobAction: { sendChatMessage: "sendChatMessage" },
  chatQueue: {
    add: vi.fn().mockResolvedValue(undefined),
    getJobCounts: vi.fn().mockResolvedValue({}),
  },
  lowQueue: { getJobCounts: vi.fn().mockResolvedValue({}) },
  IntegrationJobAction: {
    incomingMessage: "incomingMessage",
    incomingMessageEcho: "incomingMessageEcho",
    runFlowPostback: "runFlowPostback",
    runFlowQuickReply: "runFlowQuickReply",
    resolveStepInput: "resolveStepInput",
    runRef: "runRef",
    threadControlEvent: "threadControlEvent",
    threadControlAction: "threadControlAction",
  },
  integrationQueue: {
    add: vi.fn().mockResolvedValue(undefined),
    getJob: vi.fn().mockResolvedValue(undefined),
    getJobCounts: vi.fn().mockResolvedValue({}),
  },
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

vi.mock("../src/lib/db", () => ({
  detectFlowVersion: vi.fn(),
}))

vi.mock("../src/services/integrations", () => ({
  allIntegrations: {
    messenger: { runChannelHandler: mockRunChannelHandler },
  },
  integrationService: {
    identifyInboxAndIntegrationAuthFromIdentifier: vi.fn(),
  },
  isInstagramViaFacebook: (row: { type?: string }) => row.type === "facebook",
  resolveIntegrationContextFromContactInbox:
    mockResolveIntegrationContextFromContactInbox,
}))

// ---------------------------------------------------------------------------
// Boot the real worker (side effect of importing worker.ts) and fixtures
// ---------------------------------------------------------------------------

await import("../src/integration/worker")
// The integration worker process boots three BullMQ workers: the shared
// `integration` queue, the rate-limited `callTranscription` queue, and the
// dedicated `whatsappVoipSignaling` queue.
await vi.waitFor(() => {
  expect(workerState.capturedWorkers).toHaveLength(3)
})
const findIntegrationWorker = () => {
  const captured = workerState.capturedWorkers.find(
    (worker) => worker.queueName === "integration",
  )
  if (!captured) {
    throw new Error("integration worker was not registered")
  }
  return captured
}
const { integrationService } = await import("../src/services/integrations")

const fakeInbox = {
  id: "inbox-1",
  workspaceId: "ws-1",
  channel: "messenger",
} as unknown as import("@chatbotx.io/database/types").InboxModel

const fakeIntegrationRow = {
  id: "integration-1",
  auth: {},
  inboxId: "inbox-1",
} as unknown as { id: string; auth: unknown; inboxId: string }

const fakeContactInbox = {
  id: "ci-1",
  contactId: "contact-1",
  inboxId: "inbox-1",
  sourceId: "psid-123",
  channel: "messenger",
  source: "messenger",
} as unknown as import("@chatbotx.io/database/types").ContactInboxModel

// Nameless — eligible for the post-save refresh (`hasEmptyProfileName`).
const fakeContact = {
  id: "contact-1",
  workspaceId: "ws-1",
  firstName: null,
  lastName: null,
  blockedAt: null,
} as unknown as import("@chatbotx.io/database/types").ContactModel

const fakeConversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
} as unknown as import("@chatbotx.io/database/types").ConversationModel

const fakeCreatedMessage = {
  id: "msg-created",
  sourceId: "msg-src-1",
  conversationId: "conv-1",
  contactInboxId: "ci-1",
  workspaceId: "ws-1",
  messageType: "incoming",
  contentType: "text",
  senderType: "contact",
  text: "hello",
  contentAttributes: {},
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("integration worker — incomingMessage case: profile refresh vs. automated-response dispatch ordering", () => {
  beforeEach(() => {
    mockCreateOrUpdate.mockReset()
    mockRunChannelHandler.mockReset()
    mockFindContactInbox.mockReset()
    mockContactProfileRefresh.mockReset()
    mockResolveIntegrationContextFromContactInbox.mockReset()
    mockResolveIncomingTextRouting.mockReset()
    mockAutomatedResponseEnqueue.mockClear()
    mockDbTransaction.mockClear()
    mockContactUpdate.mockClear()
    mockConversationFindOrCreate.mockReset()
    mockGetWhatsappCallPermissionReply.mockReset()
    mockRecordCallPermissionReply.mockClear()
    mockDistributedLockRunExclusive.mockReset()
    mockDistributedLockRunExclusive.mockImplementation(
      async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
    )
    mockPublishToWorkspaceParty.mockClear()

    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    mockCreateMessageRepository.mockResolvedValue({
      createOrUpdate: mockCreateOrUpdate,
      createOrUpdateWithAttachments: vi.fn(),
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })
    // The channel already parsed a plain inbound text message, no
    // postback/quickReply/ref/referral — the simplest path into
    // `resolveIncomingTextRouting`.
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Jane", lastName: "Doe" })
        }
        return Promise.resolve({
          message: {
            sourceId: "msg-src-1",
            messageType: "incoming",
            text: "hello",
            contentType: "text",
            contentAttributes: {},
            attachments: [],
          },
          contact: { sourceId: "psid-123" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockResolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: { runChannelHandler: mockRunChannelHandler },
      ctx: { workspaceId: "ws-1" },
    })
    // The real `contactProfileRefreshService.refresh` — mocked here, as
    // received-message.test.ts does — resolves `contactService.update`
    // (the marker this bullet cares about) as part of a successful
    // channelApi fetch, matching Task 1's real "updated" outcome.
    mockContactProfileRefresh.mockImplementation(async (input) => {
      await input.fetchProfile()
      await mockContactUpdate({ id: input.contactId }, {})
      return { status: "updated", contact: { id: input.contactId } }
    })
    mockResolveIncomingTextRouting.mockResolvedValue({
      type: "automatedResponse",
      conversation: fakeConversation,
    })
  })

  test("the refresh's contactService.update resolves before automatedResponseService.enqueue is invoked", async () => {
    const integrationWorker = findIntegrationWorker()

    await integrationWorker?.processor({
      data: {
        type: "incomingMessage",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          payload: {},
        },
      },
    })

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ contactId: "contact-1", source: "channelApi" }),
    )
    expect(mockAutomatedResponseEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "ci-1" }),
    )
    // The refresh (and the `contactService.update` write inside it) is
    // awaited to completion inside `receiveMessage`, strictly before
    // `worker.ts`'s `incomingMessage` case goes on to call
    // `resolveIncomingTextRouting` and `automatedResponseService.enqueue` —
    // both invocation order AND resolution order are proven by these two
    // independent mocks only ever being called in this sequence.
    expect(mockContactUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      mockAutomatedResponseEnqueue.mock.invocationCallOrder[0],
    )
    expect(mockContactProfileRefresh.mock.invocationCallOrder[0]).toBeLessThan(
      mockResolveIncomingTextRouting.mock.invocationCallOrder[0],
    )
  })

  test("a named contact skips the refresh entirely but automated-response dispatch still runs", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: { ...fakeContact, firstName: "Already Named" },
    })
    const integrationWorker = findIntegrationWorker()

    await integrationWorker?.processor({
      data: {
        type: "incomingMessage",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          payload: {},
        },
      },
    })

    expect(mockContactProfileRefresh).not.toHaveBeenCalled()
    expect(mockAutomatedResponseEnqueue).toHaveBeenCalled()
    expect(mockRecordCallPermissionReply).not.toHaveBeenCalled()
  })

  test("a Click-to-Messenger ad tap whose text is only in referral.text is stored as text and dispatched to automations", async () => {
    const adText = "Register to visit the project"
    const { integration: messengerIntegration } = await import(
      "@chatbotx.io/integration-messenger"
    )
    // Parse with the REAL Messenger handler so the channel payload shape,
    // not a hand-built parsed message, is what reaches the worker.
    mockRunChannelHandler.mockImplementation(
      (domain: string, action: string, props: { data: unknown }) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Jane", lastName: "Doe" })
        }
        return messengerIntegration.runChannelHandler(domain, action, {
          ...props,
          ctx: { auth: { metadata: { pageId: "page-1" } } },
        } as never)
      },
    )
    const integrationWorker = findIntegrationWorker()

    await integrationWorker?.processor({
      data: {
        type: "incomingMessage",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          payload: {
            object: "page",
            entry: [
              {
                id: "page-1",
                time: 1,
                messaging: [
                  {
                    sender: { id: "psid-123" },
                    recipient: { id: "page-1" },
                    timestamp: 1,
                    message: {
                      mid: "msg-src-1",
                      referral: {
                        ad_id: "ad-1",
                        source: "ADS",
                        type: "OPEN_THREAD",
                        text: adText,
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    })

    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ text: adText }),
    )
    expect(mockResolveIncomingTextRouting).toHaveBeenCalled()
    expect(mockAutomatedResponseEnqueue).toHaveBeenCalled()
  })

  test("a contact's call permission reply is recorded and never dispatched to automations", async () => {
    // Keyed on the message content, not the channel — the harness channel is fine.
    mockGetWhatsappCallPermissionReply.mockReturnValue({
      type: "whatsapp_call_permission_reply",
      response: "accept",
      isPermanent: false,
      expirationTimestamp: 1_789_000_000,
    })
    const integrationWorker = findIntegrationWorker()

    await integrationWorker?.processor({
      data: {
        type: "incomingMessage",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          payload: {},
        },
      },
    })

    expect(mockRecordCallPermissionReply).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      response: "accept",
      isPermanent: false,
      expirationTimestamp: 1_789_000_000,
      respondedAt: fakeCreatedMessage.createdAt,
    })
    expect(mockAutomatedResponseEnqueue).not.toHaveBeenCalled()
  })

  test("a permission reply without an isPermanent flag is stored as temporary", async () => {
    mockGetWhatsappCallPermissionReply.mockReturnValue({
      type: "whatsapp_call_permission_reply",
      response: "reject",
    })
    const integrationWorker = findIntegrationWorker()

    await integrationWorker?.processor({
      data: {
        type: "incomingMessage",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          payload: {},
        },
      },
    })

    expect(mockRecordCallPermissionReply).toHaveBeenCalledWith(
      expect.objectContaining({ response: "reject", isPermanent: false }),
    )
  })

  // ---------------------------------------------------------------------
  // Step 3a regression: `saveAndBroadcastMessage` serializes its insert →
  // broadcast critical section per conversation via `distributedLock`, and
  // degrades to unlocked processing (never drops the message) when the
  // lock cannot be acquired.
  // ---------------------------------------------------------------------

  test("wraps message persistence in the per-conversation ingress lock", async () => {
    const [integrationWorker] = workerState.capturedWorkers

    await integrationWorker?.processor({
      data: {
        type: "incomingMessage",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          payload: {},
        },
      },
    })

    expect(mockDistributedLockRunExclusive).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "ingress:conv:conv-1",
        timeoutInSeconds: 30,
        retryTimeoutInSeconds: 10,
        fn: expect.any(Function),
      }),
    )
    // The insert and the realtime broadcast both happen inside the locked
    // section: the default pass-through mock only calls `mockCreateOrUpdate`
    // and `mockPublishToWorkspaceParty` via its `fn`, so their having run
    // at all proves they executed inside `runExclusive`, not around it.
    expect(mockCreateOrUpdate).toHaveBeenCalledOnce()
    expect(mockPublishToWorkspaceParty).toHaveBeenCalledOnce()
    expect(
      mockDistributedLockRunExclusive.mock.invocationCallOrder[0],
    ).toBeLessThan(mockCreateOrUpdate.mock.invocationCallOrder[0])
  })

  test("degrades to unlocked processing and still persists + broadcasts exactly once when the lock cannot be acquired", async () => {
    mockDistributedLockRunExclusive.mockRejectedValueOnce(
      lockAcquisitionError("ingress:conv:conv-1"),
    )
    const [integrationWorker] = workerState.capturedWorkers

    await integrationWorker?.processor({
      data: {
        type: "incomingMessage",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          payload: {},
        },
      },
    })

    expect(mockDistributedLockRunExclusive).toHaveBeenCalledOnce()
    expect(mockCreateOrUpdate).toHaveBeenCalledOnce()
    expect(mockPublishToWorkspaceParty).toHaveBeenCalledOnce()
  })

  test("propagates a persist() failure instead of re-running unlocked, even though it surfaces through the same runExclusive rejection path", async () => {
    // Regression: the lock-degrade catch must only degrade on an actual
    // lock-acquisition failure. A failure inside `fn` itself (DB error,
    // conflict, etc.) after the lock was already held looks identical to a
    // rejected `runExclusive` from the call site's perspective — without the
    // isLockAcquisitionError guard, this would silently retry persist()
    // unlocked and duplicate the insert/broadcast/notification/event side
    // effects instead of letting BullMQ retry the job.
    const persistError = new Error("db write failed")
    mockCreateOrUpdate.mockRejectedValueOnce(persistError)
    const [integrationWorker] = workerState.capturedWorkers

    await expect(
      integrationWorker?.processor({
        data: {
          type: "incomingMessage",
          data: {
            integrationType: "messenger",
            integrationIdentifier: "inbox-1",
            payload: {},
          },
        },
      }),
    ).rejects.toThrow(persistError)

    expect(mockCreateOrUpdate).toHaveBeenCalledOnce()
    expect(mockPublishToWorkspaceParty).not.toHaveBeenCalled()
  })

  test("propagates a nested repository lock failure without broadcasting", async () => {
    const innerLockError = lockAcquisitionError("msg:upsert:conv-1:source-1")
    mockCreateOrUpdate.mockRejectedValueOnce(innerLockError)
    const [integrationWorker] = workerState.capturedWorkers

    await expect(
      integrationWorker?.processor({
        data: {
          type: "incomingMessage",
          data: {
            integrationType: "messenger",
            integrationIdentifier: "inbox-1",
            payload: {},
          },
        },
      }),
    ).rejects.toBe(innerLockError)

    expect(mockDistributedLockRunExclusive).toHaveBeenCalledOnce()
    expect(mockCreateOrUpdate).toHaveBeenCalledOnce()
    expect(mockPublishToWorkspaceParty).not.toHaveBeenCalled()
  })
})

describe("integration worker — conversation routing (thread control)", () => {
  const parsedMessage = (threadControl?: {
    delivery: "owner" | "standby"
  }) => ({
    message: {
      sourceId: "wamid.1",
      messageType: "incoming",
      text: "hello",
      contentType: "text",
      contentAttributes: {},
      attachments: [],
    },
    contact: { sourceId: "psid-123" },
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    ...(threadControl ? { threadControl } : {}),
  })

  const runJob = (data: { type: string; data: unknown }, attemptsMade = 0) =>
    findIntegrationWorker().processor({ data, attemptsMade })

  const incomingJob = {
    type: "incomingMessage",
    data: {
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      payload: {},
    },
  }

  beforeEach(() => {
    mockRunChannelHandler.mockReset()
    mockResolveIncomingTextRouting.mockReset()
    mockAutomatedResponseEnqueue.mockClear()
    mockRecordInboundDelivery.mockClear()
    mockReceiveThreadControlEvent.mockClear()
    mockReleaseOwnedThread.mockClear()
    mockGetWhatsappCallPermissionReply.mockReset()
    mockRecordCallPermissionReply.mockClear()
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: { ...fakeContact, firstName: "Named" },
    })
    mockResolveIncomingTextRouting.mockResolvedValue({
      type: "automatedResponse",
      conversation: fakeConversation,
    })
  })

  test("T-5: a standby delivery is stored but never reaches routing or keyword automation", async () => {
    mockRunChannelHandler.mockResolvedValue(
      parsedMessage({ delivery: "standby" }),
    )

    await runJob(incomingJob)

    expect(mockCreateOrUpdate).toHaveBeenCalled()
    expect(mockRecordInboundDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ delivery: "standby" }),
    )
    expect(mockResolveIncomingTextRouting).not.toHaveBeenCalled()
    expect(mockAutomatedResponseEnqueue).not.toHaveBeenCalled()
  })

  describe("a step's Skip button tap", () => {
    const skipTap = () => ({
      ...parsedMessage(),
      message: { ...parsedMessage().message, text: "Skip" },
      postbackAction: "STEP_INPUT_SKIP|11612473309626368",
    })

    test("is resolved by its own job and never routed to the pending challenge as a typed reply", async () => {
      mockRunChannelHandler.mockResolvedValue(skipTap())

      await runJob(incomingJob)

      expect(mockCreateOrUpdate).toHaveBeenCalled()
      expect(mockResolveIncomingTextRouting).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueue).not.toHaveBeenCalled()
    })

    test("a standby delivery of the tap is stored but resolves nothing", async () => {
      mockRunChannelHandler.mockResolvedValue({
        ...skipTap(),
        threadControl: { delivery: "standby" },
      })

      await runJob(incomingJob)

      expect(mockResolveIncomingTextRouting).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueue).not.toHaveBeenCalled()
    })

    test("an ordinary typed message still routes as before (regression)", async () => {
      mockRunChannelHandler.mockResolvedValue(parsedMessage())

      await runJob(incomingJob)

      expect(mockResolveIncomingTextRouting).toHaveBeenCalled()
    })
  })

  test("a standby delivery with no persistable message still records ownership", async () => {
    // e.g. a Messenger standby postback without a message id: message is null,
    // but the standby still proves another app owns the thread.
    mockRunChannelHandler.mockResolvedValue({
      ...parsedMessage({ delivery: "standby" }),
      message: null,
    })

    await runJob(incomingJob)

    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
    expect(mockRecordInboundDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ delivery: "standby" }),
    )
  })

  test("a call-permission answer on a standby delivery is still recorded, and nothing is routed", async () => {
    mockGetWhatsappCallPermissionReply.mockReturnValue({
      type: "whatsapp_call_permission_reply",
      response: "accept",
      isPermanent: true,
    })
    mockRunChannelHandler.mockResolvedValue(
      parsedMessage({ delivery: "standby" }),
    )

    await runJob(incomingJob)

    expect(mockRecordCallPermissionReply).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInboxId: "ci-1",
        response: "accept",
        isPermanent: true,
      }),
    )
    expect(mockResolveIncomingTextRouting).not.toHaveBeenCalled()
    expect(mockAutomatedResponseEnqueue).not.toHaveBeenCalled()
  })

  test("T-1: an owner delivery is routed to automation exactly like today", async () => {
    mockRunChannelHandler.mockResolvedValue(
      parsedMessage({ delivery: "owner" }),
    )

    await runJob(incomingJob)

    expect(mockResolveIncomingTextRouting).toHaveBeenCalledTimes(1)
    expect(mockAutomatedResponseEnqueue).toHaveBeenCalledTimes(1)
  })

  describe("a voice note with no text", () => {
    const audioMessage = {
      ...fakeCreatedMessage,
      text: null,
      attachments: [
        {
          fileType: "audio",
          mimeType: "audio/ogg",
          originPath: "public/space/ws-1/conversations/conv-1/voice-note",
          size: 1024,
        },
      ],
    }

    beforeEach(async () => {
      // A message with attachments is saved through
      // `createOrUpdateWithAttachments`, which returns `{ result, isNew }`.
      const repository = await mockCreateMessageRepository()
      repository.createOrUpdateWithAttachments.mockResolvedValue({
        result: audioMessage,
        isNew: true,
      })
    })

    test("reaches the Keywords route as keyword media and is enqueued with its file type", async () => {
      mockRunChannelHandler.mockResolvedValue({
        ...parsedMessage({ delivery: "owner" }),
        message: {
          ...parsedMessage().message,
          text: undefined,
          attachments: audioMessage.attachments,
        },
      })

      await runJob(incomingJob)

      expect(mockResolveIncomingTextRouting).toHaveBeenCalledWith(
        expect.objectContaining({
          hasActionableInput: true,
          hasText: false,
          hasKeywordMedia: true,
        }),
      )
      expect(mockAutomatedResponseEnqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          messageId: "msg-created",
          attachmentFileTypes: ["audio"],
        }),
      )
    })
  })

  test("an incomingMessageEcho still on the integration queue (drain) is ingested like an incoming message", async () => {
    mockRunChannelHandler.mockResolvedValue(parsedMessage())

    await runJob({ ...incomingJob, type: "incomingMessageEcho" })

    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockResolveIncomingTextRouting).toHaveBeenCalledTimes(1)
  })

  test("no routing info on the parse result: a delivery never touches thread control", async () => {
    mockRunChannelHandler.mockResolvedValue(parsedMessage())

    await runJob(incomingJob)

    expect(mockRecordInboundDelivery).not.toHaveBeenCalled()
    expect(mockAutomatedResponseEnqueue).toHaveBeenCalledTimes(1)
  })

  test("dispatches the routing webhook job to its handler", async () => {
    const data = {
      integrationType: "whatsapp",
      integrationIdentifier: "phone-1",
      payload: { kind: "handover", body: {} },
    }

    await runJob({ type: "threadControlEvent", data })

    expect(mockReceiveThreadControlEvent).toHaveBeenCalledWith(data, {
      isRetry: false,
    })
  })

  test("tells the routing handler when BullMQ is retrying the job", async () => {
    const data = {
      integrationType: "whatsapp",
      integrationIdentifier: "phone-1",
      payload: { kind: "handover", body: {} },
    }

    await runJob({ type: "threadControlEvent", data }, 1)

    expect(mockReceiveThreadControlEvent).toHaveBeenCalledWith(data, {
      isRetry: true,
    })
  })

  describe("message_received recording of a stored duplicate", () => {
    const storedDuplicate = () => {
      mockRunChannelHandler.mockResolvedValue(parsedMessage())
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })
    }

    test("a first attempt records nothing for an already stored message", async () => {
      storedDuplicate()
      mockRecordWebhookStrict.mockClear()

      await runJob(incomingJob)

      expect(mockRecordWebhookStrict).not.toHaveBeenCalled()
    })

    test.each([
      ["a retried attempt", { attemptsMade: 1, stalledCounter: 0 }],
      ["a stalled-job recovery", { attemptsMade: 0, stalledCounter: 1 }],
    ])("%s records it (deduped by event id)", async (_name, job) => {
      storedDuplicate()
      mockRecordWebhookStrict.mockClear()

      await findIntegrationWorker().processor({ data: incomingJob, ...job })

      expect(mockRecordWebhookStrict).toHaveBeenCalledWith(
        expect.objectContaining({ event: "received" }),
      )
    })
  })

  test("treats a stalled-job recovery (stalledCounter) as a retry", async () => {
    const data = {
      integrationType: "whatsapp",
      integrationIdentifier: "phone-1",
      payload: { kind: "handover", body: {} },
    }

    // A worker crash is recovered by BullMQ's stalled checker, which bumps
    // stalledCounter but NOT attemptsMade — the resume flow must still start.
    await findIntegrationWorker().processor({
      data: { type: "threadControlEvent", data },
      attemptsMade: 0,
      stalledCounter: 1,
    })

    expect(mockReceiveThreadControlEvent).toHaveBeenCalledWith(data, {
      isRetry: true,
    })
  })

  test("dispatches the archive-release job to its handler", async () => {
    const data = {
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      action: "release",
    }

    await runJob({ type: "threadControlAction", data })

    expect(mockReleaseOwnedThread).toHaveBeenCalledWith(data)
  })
})
