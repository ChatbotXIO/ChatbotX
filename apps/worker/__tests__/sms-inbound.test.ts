import { beforeEach, describe, expect, test, vi } from "vitest"

const mockContactInfoCaptureAdd = vi.hoisted(() => vi.fn())

const mockLockContentionPolicy = vi.hoisted(() => ({
  lockWaitSeconds: 10,
  maxDeferrals: 8,
  baseDelayMs: 2000,
  maxDelayMs: 30_000,
}))

// ---------------------------------------------------------------------------
// Hoist mock references
// ---------------------------------------------------------------------------

const {
  mockCreateOrUpdate,
  mockCreateOrUpdateWithAttachments,
  mockFindLastByConversation,
  mockCreateMessageRepository,
  mockFindContactInbox,
  mockRunChannelHandler,
  mockBroadcast,
  mockEmit,
  mockBuildContext,
  mockresolveTenantSettings,
  mockUpdateContactFromMessage,
  mockContactUnblockIfBlocked,
  mockConversationFindOrCreate,
  mockAutomatedResponseEnqueueFlowAction,
  mockIntegrationQueueAdd,
  mockCreateNewContactWithMac,
  mockWorkspaceFind,
  mockQuotaIncrement,
  mockContactUpdate,
  mockAdoptPhoneNumberIfSafe,
  mockSetAvatarIfEmptyOrSentinel,
  mockUpdateTracking,
  mockInvalidateTracking,
  mockRecordInboundActivity,
  mockWorkspaceIsActiveNow,
  mockAppointmentCancelByToken,
  mockParseAppointmentCancelPostback,
  mockVerifyAppointmentCancelPostback,
  mockChatQueueAdd,
  mockSyncScopedIdentity,
  mockSyncExistingContactIdentity,
  mockIsUniqueViolationError,
  mockDetectFlowVersion,
  mockContactProfileRefresh,
  mockRecordProfileRefreshFailure,
  mockResolveIntegrationContextFromContactInbox,
  mockUploaderPutObject,
  mockMarkReadByOutbound,
  mockRecordInboundDelivery,
  mockPromoteStandbyDelivery,
  mockDistributedLockRunExclusive,
  mockResolveChannelPostForComment,
  mockRecordContactInboxPostComment,
  mockEmitPostCommentTriggers,
  mockRecordPhoneComment,
  mockRecordWebhookComment,
  mockMarkReadBySkippedPost,
} = vi.hoisted(() => {
  const mockFindContactInbox = vi.fn()

  const mockRunChannelHandler = vi.fn()

  const mockCreateOrUpdate = vi.fn()
  const mockCreateOrUpdateWithAttachments = vi.fn()
  const mockFindLastByConversation = vi.fn().mockResolvedValue([])
  const mockCreateMessageRepository = vi.fn().mockResolvedValue({
    createOrUpdate: mockCreateOrUpdate,
    createOrUpdateWithAttachments: mockCreateOrUpdateWithAttachments,
    findLastByConversation: mockFindLastByConversation,
  })
  const mockAdoptPhoneNumberIfSafe = vi.fn().mockResolvedValue(undefined)
  const mockSyncScopedIdentity = vi.fn(
    async ({ contactInbox }: { contactInbox: unknown }) => ({
      contactInbox,
      learnedPrimaryIdentity: undefined,
    }),
  )
  const mockSyncExistingContactIdentity = vi.fn(
    async (props: {
      contact: unknown
      contactInbox: unknown
      incomingContact: unknown
      matchedBy: string
      workspaceId: string
    }) => {
      const sync = await mockSyncScopedIdentity({
        contactInbox: props.contactInbox,
        incomingContact: props.incomingContact,
        matchedBy: props.matchedBy,
      })
      if (sync.phoneTransition) {
        const updated = await mockAdoptPhoneNumberIfSafe({
          workspaceId: props.workspaceId,
          id: (props.contact as { id: string }).id,
          previousPhone: sync.phoneTransition.previousPhone,
          newPhone: sync.phoneTransition.newPhone,
        })
        return {
          contactInbox: sync.contactInbox,
          contact: updated ?? props.contact,
          learnedPrimaryIdentity: undefined,
        }
      }
      return {
        contactInbox: sync.contactInbox,
        contact: props.contact,
        learnedPrimaryIdentity: sync.learnedPrimaryIdentity,
      }
    },
  )

  return {
    mockCreateOrUpdate,
    mockCreateOrUpdateWithAttachments,
    mockFindLastByConversation,
    mockCreateMessageRepository,
    mockFindContactInbox,
    mockRunChannelHandler,
    mockBroadcast: vi.fn(),
    mockEmit: vi.fn().mockResolvedValue(undefined),
    mockBuildContext: vi.fn().mockResolvedValue({ workspaceId: "ws-1" }),
    mockresolveTenantSettings: vi
      .fn()
      .mockResolvedValue({ storageUrl: "https://files.example.test" }),
    mockUpdateContactFromMessage: vi.fn().mockResolvedValue({}),
    mockContactUnblockIfBlocked: vi.fn().mockResolvedValue(null),
    mockContactUpdate: vi.fn().mockResolvedValue({}),
    mockAdoptPhoneNumberIfSafe,
    mockSetAvatarIfEmptyOrSentinel: vi.fn().mockResolvedValue(undefined),
    mockConversationFindOrCreate: vi.fn(),
    mockAutomatedResponseEnqueueFlowAction: vi
      .fn()
      .mockResolvedValue(undefined),
    mockIntegrationQueueAdd: vi.fn().mockResolvedValue(undefined),
    mockCreateNewContactWithMac: vi.fn(),
    mockWorkspaceFind: vi.fn().mockResolvedValue(null),
    mockWorkspaceIsActiveNow: vi.fn().mockReturnValue(true),
    mockQuotaIncrement: vi.fn().mockResolvedValue(undefined),
    mockUpdateTracking: vi
      .fn()
      .mockResolvedValue({ cacheTags: ["contacts:contact-1:contact-inboxes"] }),
    mockInvalidateTracking: vi.fn().mockResolvedValue(undefined),
    // `conversationService.recordInboundActivity` now owns the transaction
    // that used to be `contactInboxService.updateTracking` + a raw
    // `db.transaction`/`db.update` on Conversation.lastActivityAt (see
    // `persistNewMessageSideEffects`/`recordInboundActivity` in
    // packages/business/src/conversation/service.ts). Default resolves a
    // tracking invalidation handle so `contactInboxService.invalidateTracking`
    // is exercised the same way the real code path does.
    mockRecordInboundActivity: vi
      .fn()
      .mockResolvedValue({ cacheTags: ["contacts:contact-1:contact-inboxes"] }),
    mockAppointmentCancelByToken: vi.fn().mockResolvedValue({
      cancellable: true,
    }),
    mockParseAppointmentCancelPostback: vi.fn().mockReturnValue(null),
    mockVerifyAppointmentCancelPostback: vi.fn(),
    mockChatQueueAdd: vi.fn().mockResolvedValue(undefined),
    // Pass-through by default: returns the matched contactInbox unchanged so
    // existing (pre-BSUID) tests keep their exact expected shape.
    mockSyncScopedIdentity,
    mockSyncExistingContactIdentity,
    mockIsUniqueViolationError: vi.fn().mockReturnValue(false),
    mockDetectFlowVersion: vi.fn(),
    // Default: a safe no-op result that never invokes `fetchProfile`, so
    // unrelated tests (most of which now have a nameless `fakeContact` and
    // therefore ARE eligible per `shouldRefreshContactProfile`) never
    // trigger a Graph call or touch `resolveIntegrationContextFromContactInbox`
    // unless a test explicitly overrides this mock to exercise the wiring.
    mockContactProfileRefresh: vi
      .fn()
      .mockResolvedValue({ status: "skipped", reason: "profileComplete" }),
    mockRecordProfileRefreshFailure: vi.fn().mockResolvedValue(undefined),
    mockResolveIntegrationContextFromContactInbox: vi.fn().mockResolvedValue({
      integration: { runChannelHandler: mockRunChannelHandler },
      ctx: { workspaceId: "ws-1" },
    }),
    mockUploaderPutObject: vi.fn().mockResolvedValue(undefined),
    mockMarkReadByOutbound: vi.fn().mockResolvedValue(true),
    mockRecordInboundDelivery: vi.fn().mockResolvedValue(null),
    mockPromoteStandbyDelivery: vi.fn().mockResolvedValue(false),
    // Pass-through by default: `saveAndBroadcastMessage` wraps its critical
    // section in this lock; tests exercise persistence behavior, not lock
    // contention, unless they explicitly override this mock.
    mockDistributedLockRunExclusive: vi.fn(
      async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
    ),
    mockRecordPhoneComment: vi.fn().mockResolvedValue(undefined),
    mockRecordWebhookComment: vi.fn().mockResolvedValue(undefined),
    mockMarkReadBySkippedPost: vi.fn().mockResolvedValue(true),
    mockResolveChannelPostForComment: vi.fn().mockResolvedValue({
      id: "post-row-1",
      settings: {
        hideComments: false,
        hidePhoneComments: false,
        skipComments: false,
      },
    }),
    mockRecordContactInboxPostComment: vi
      .fn()
      .mockResolvedValue({ status: "inserted" }),
    mockEmitPostCommentTriggers: vi.fn().mockResolvedValue(undefined),
  }
})

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: mockCreateMessageRepository,
  contactInboxRepository: {
    findWithContact: mockFindContactInbox,
  },
}))

vi.mock("@chatbotx.io/automated-response", () => ({
  automatedResponseService: {
    enqueueFlowAction: mockAutomatedResponseEnqueueFlowAction,
    enqueue: mockAutomatedResponseEnqueue,
  },
  isKeywordMediaFileType: () => false,
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: { putObject: mockUploaderPutObject },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  isUniqueViolationError: mockIsUniqueViolationError,
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  CONTACT_INBOX_SOURCE_ID_KEY: "ContactInbox_inboxId_sourceId_key",
  CONTACT_INBOX_SOURCE_PARENT_USER_ID_KEY:
    "ContactInbox_inboxId_sourceParentUserId_key",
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
}))

// Mirror of the real capability table
// (packages/business/src/contact/profile-refresh/rules.ts) — pure, so
// re-implemented here rather than partially importing the real (heavy)
// `@chatbotx.io/business` barrel, matching this file's existing convention
// for `@chatbotx.io/sdk`'s pure helpers above.
//
// Tried switching to `vi.mock("@chatbotx.io/business", async (importOriginal)
// => ...)` (as done in contact-profile-refresh.test.ts, which has no
// `@chatbotx.io/database/schema` mock to conflict with) — it breaks here: the
// real barrel's module graph reaches `ads-conversion/schema.ts`, which calls
// `createSelectSchema` from `@chatbotx.io/database/schema` at import time,
// and this file's `@chatbotx.io/database/schema` mock above is deliberately
// minimal (a handful of table shapes) and has no such export. Keeping the
// mirror here rather than widening that mock (and whatever else the real
// barrel transitively touches) to stay a small, scoped fix.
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

const mockReserveLiveCommentWindow = vi.hoisted(() => vi.fn())
// The gated Google click lookup has its own suite (google-click-lookup.test.ts);
// here it is a seam that returns what the lookup persisted.
const mockPersistNewContactGoogleClick = vi.hoisted(() =>
  vi.fn(async () => undefined),
)
const mockLookupAndPersistGoogleClick = vi.hoisted(() =>
  vi.fn(async () => undefined),
)
vi.mock("../src/integration/handlers/google-click-lookup", () => ({
  lookupAndPersistGoogleClick: mockLookupAndPersistGoogleClick,
  persistNewContactGoogleClick: mockPersistNewContactGoogleClick,
}))
const mockResolveInboundProducts = vi.hoisted(() => vi.fn())
const mockEmitShoppingCartSent = vi.hoisted(() => vi.fn())
const mockEmitUserAskedAboutProduct = vi.hoisted(() => vi.fn())
const mockEnqueueStoredImageOptimizations = vi.hoisted(() =>
  vi.fn(async () => undefined),
)
// Pass-through unless a test sets a resolver: the real one signs proxy URLs.
const mockWithResolvedAttachmentUrls = vi.hoisted(() =>
  vi.fn(async (message: unknown) => message),
)
const mockFindMessageWithAttachments = vi.hoisted(() =>
  vi.fn(async (_params: unknown): Promise<unknown> => null),
)

const mockRecordReplyOccurrence = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)
const mockHasIncomingBefore = vi.hoisted(() => vi.fn())

const mockFindByPhone = vi.hoisted(() => vi.fn())
const mockSetSmsOptIn = vi.hoisted(() => vi.fn())
const mockOptOutSmsByPhone = vi.hoisted(() => vi.fn(async () => []))
const mockCreateForContact = vi.hoisted(() => vi.fn())
const mockAutomatedResponseEnqueue = vi.hoisted(() => vi.fn())
const mockResolveIncomingTextRouting = vi.hoisted(() => vi.fn())

// The real module reaches the channel registry, which pulls in packages
// (analytics) whose schema imports this file's narrow schema mock lacks.
vi.mock("../src/integration/handlers/coexist/ad-conversation-resync", () => ({
  scheduleAdConversationResync: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../src/integration/routing", () => ({
  resolveIncomingTextRouting: mockResolveIncomingTextRouting,
}))
vi.mock("../src/integration/story-automation-dispatch", () => ({
  dispatchStoryAutomation: vi.fn().mockResolvedValue(false),
}))
vi.mock("../src/integration/handlers/whatsapp-call-permission-reply", () => ({
  recordWhatsappCallPermissionReply: vi.fn().mockResolvedValue(false),
}))

vi.mock("@chatbotx.io/business", () => ({
  adsAttributionHints: () => ({}),
  enqueueAdsAttributionRecountForTouches: vi.fn(),
  isAdsAttributionEnabled: () => false,
  recordStoredMessageWebhookEventBestEffort: vi
    .fn()
    .mockResolvedValue(undefined),
  recordMessageWebhookEventBestEffort: vi.fn().mockResolvedValue(undefined),
  recordMessageWebhookEvent: vi.fn().mockResolvedValue(undefined),
  adsConversionService: {
    recordReplyOccurrence: mockRecordReplyOccurrence,
  },
  chargeCommentActionOnce: vi.fn().mockResolvedValue(true),
  isMissingLateProfileDetails: () => false,
  messageUsageService: { hasRoom: vi.fn().mockResolvedValue(true) },
  productMessageService: {
    resolveInboundProducts: mockResolveInboundProducts,
  },
  messageService: {
    withResolvedAttachmentUrls: mockWithResolvedAttachmentUrls,
    findWithAttachments: mockFindMessageWithAttachments,
    hasIncomingBefore: mockHasIncomingBefore,
  },
  commentAutomationService: {
    reserveLiveCommentWindow: mockReserveLiveCommentWindow,
  },
  appointmentService: {
    cancelAppointmentByToken: mockAppointmentCancelByToken,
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
  buildContext: mockBuildContext,
  resolveTenantSettings: mockresolveTenantSettings,
  updateContactFromMessage: mockUpdateContactFromMessage,
  hasOnDemandProfileApi: (channel: string) =>
    CONTACT_PROFILE_NAME_CAPABILITIES[channel]?.onDemand ?? false,
  hasRealAvatar: (avatar: string | null | undefined) =>
    !!avatar && !avatar.startsWith("public/img/no_avatar.jpg?time="),
  resolveInboundProfileNameSource: (channel: string) =>
    CONTACT_PROFILE_NAME_CAPABILITIES[channel]?.inbound ?? null,
  hasEmptyProfileName: (contact: {
    firstName?: string | null
    lastName?: string | null
  }) => !(contact.firstName?.trim() || contact.lastName?.trim()),
  contactProfileRefreshService: { refresh: mockContactProfileRefresh },
  recordProfileRefreshFailure: mockRecordProfileRefreshFailure,
  syncExistingContactIdentity: mockSyncExistingContactIdentity,
  contactInboxService: {
    updateTracking: mockUpdateTracking,
    invalidateTracking: mockInvalidateTracking,
    syncScopedIdentity: mockSyncScopedIdentity,
    createForContact: mockCreateForContact,
  },
  getContactInputAttachments: () => [],
  channelPostService: {
    resolveForCommentWithSettings: mockResolveChannelPostForComment,
    recordPhoneComment: mockRecordPhoneComment,
    recordWebhookComment: mockRecordWebhookComment,
  },
  contactInboxPostService: {
    recordCommentOutcome: mockRecordContactInboxPostComment,
  },
  getContactInboxIdentityConflictConstraint: (error: unknown) => {
    const constraints = [
      "ContactInbox_inboxId_sourceId_key",
      "ContactInbox_inboxId_sourceUserId_key",
      "ContactInbox_inboxId_sourceParentUserId_key",
    ] as const
    return constraints.find((constraint) =>
      mockIsUniqueViolationError(error, constraint),
    )
  },
  contactService: {
    adoptPhoneNumberIfSafe: mockAdoptPhoneNumberIfSafe,
    unblockIfBlocked: mockContactUnblockIfBlocked,
    update: mockContactUpdate,
    updateWithInfo: mockContactUpdate,
    setAvatarIfEmptyOrSentinel: mockSetAvatarIfEmptyOrSentinel,
    findByPhoneVariants: mockFindByPhone,
    setSmsOptIn: mockSetSmsOptIn,
    optOutSmsByPhone: mockOptOutSmsByPhone,
    // Mirrors the service: the contact, then every contact with the phone.
    recordSmsOptOut: async (input: {
      workspaceId: string
      contactId?: string
      phoneNumber: string
      source: string
    }) => {
      if (input.contactId) {
        await mockSetSmsOptIn({
          workspaceId: input.workspaceId,
          id: input.contactId,
          value: false,
          source: input.source,
        })
      }
      return await mockOptOutSmsByPhone({
        workspaceId: input.workspaceId,
        phoneNumber: input.phoneNumber,
        source: input.source,
      })
    },
  },
  conversationService: {
    findOrCreate: mockConversationFindOrCreate,
    markReadByOutbound: mockMarkReadByOutbound,
    markReadBySkippedPost: mockMarkReadBySkippedPost,
    recordInboundActivity: mockRecordInboundActivity,
    ensureActive: vi.fn().mockResolvedValue(true),
    reopenOnContactMessage: vi.fn().mockResolvedValue(undefined),
  },
  workspaceService: {
    find: mockWorkspaceFind,
    findById: vi.fn().mockResolvedValue({
      isActive: true,
      startTime: null,
      endTime: null,
      timezone: "UTC",
    }),
    isActiveNow: mockWorkspaceIsActiveNow,
  },
  quotaEnforcementService: {
    increment: mockQuotaIncrement,
    createNewContactWithMac: mockCreateNewContactWithMac,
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
    promoteStandbyDelivery: mockPromoteStandbyDelivery,
  },
  THREAD_CONTROL_DELIVERY_KEY: "threadControlDelivery",
  THREAD_CONTROL_STANDBY_DELIVERY: "standby",
  // Same pure rule as the service: a standby copy not yet promoted.
  isUnpromotedStandbyCopy: (message: {
    contentAttributes?: Record<string, unknown> | null
  }) =>
    message.contentAttributes?.threadControlDelivery === "standby" &&
    message.contentAttributes?.threadControlPromoted === undefined,
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: { runExclusive: mockDistributedLockRunExclusive },
  isLockAcquisitionError: () => false,
  // `resolveLiveComment` remembers Facebook live posts here; no post is known
  // live in these tests.
  distributedStore: {
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: mockEmit,
}))

vi.mock("@chatbotx.io/events", () => ({
  emitContactCreated: vi.fn().mockResolvedValue(undefined),
  emitShoppingCartSent: mockEmitShoppingCartSent,
  emitUserAskedAboutProduct: mockEmitUserAskedAboutProduct,
  setWebhookExecutionContext: vi.fn(),
}))

vi.mock("@chatbotx.io/realtime-protocol", () => ({
  RealtimeEventType: { messageCreated: "messageCreated" },
  routeForConversation: vi.fn(),
}))

vi.mock("@chatbotx.io/sdk", () => ({
  contentTypes: { enum: { text: "text", location: "location" } },
  // Mirror of the real pure helper — `resolveLastUserInputTracking` calls it.
  isStoryMention: (contentAttributes: unknown) =>
    (contentAttributes as { type?: unknown } | null)?.type === "story_mention",
  isReelShare: (contentAttributes: unknown) =>
    (contentAttributes as { type?: unknown } | null)?.type === "reel_share",
  // Mirror of the real pure helper — the module is fully mocked here.
  toKeepOriginal: (attachment: {
    fileType: string
    isPhotoMessage?: boolean
  }) => (attachment.fileType === "image" ? !attachment.isPhotoMessage : null),
  // Mirror of the real pure helper — `resolveFlowFiles` reads a response through it.
  getWhatsappFlowResponse: (contentAttributes: unknown) =>
    (contentAttributes as { type?: unknown } | null)?.type ===
    "whatsapp_flow_response"
      ? contentAttributes
      : undefined,
  // Mirror of the real pure helper — the module is fully mocked here.
  resolveSourceScopedIdentityMatch: async <T>(
    identity: {
      sourceId: string
      sourceUserId?: string | null
      sourceParentUserId?: string | null
    },
    lookup: (
      where:
        | { sourceId: string }
        | { sourceUserId: string }
        | { sourceParentUserId: string },
    ) => Promise<T | undefined>,
  ) => {
    const bySourceId = await lookup({ sourceId: identity.sourceId })
    if (bySourceId) {
      return { row: bySourceId, matchedBy: "sourceId" as const }
    }
    if (identity.sourceUserId) {
      const bySourceUserId = await lookup({
        sourceUserId: identity.sourceUserId,
      })
      if (bySourceUserId) {
        return { row: bySourceUserId, matchedBy: "sourceUserId" as const }
      }
    }
    if (identity.sourceParentUserId) {
      const bySourceParentUserId = await lookup({
        sourceParentUserId: identity.sourceParentUserId,
      })
      if (bySourceParentUserId) {
        return {
          row: bySourceParentUserId,
          matchedBy: "sourceParentUserId" as const,
        }
      }
    }
    return
  },
  // Mirrors of the real pure readers — the module is fully mocked here.
  getInboundOrder: (
    contentAttributes: { inboundOrder?: { items?: unknown } } | null,
  ) =>
    contentAttributes?.inboundOrder &&
    Array.isArray(contentAttributes.inboundOrder.items)
      ? contentAttributes.inboundOrder
      : undefined,
  getReferredProduct: (
    contentAttributes: {
      referredProduct?: { catalogReference?: unknown }
    } | null,
  ) =>
    contentAttributes?.referredProduct?.catalogReference
      ? contentAttributes.referredProduct
      : undefined,
  messageTypes: { enum: { incoming: "incoming", outgoing: "outgoing" } },
  echoOrigins: { enum: { firstParty: "firstParty", thirdParty: "thirdParty" } },
  SdkException: class SdkException extends Error {},
  // Mirror of the real pure predicate — the module is fully mocked, so the
  // actual one-liner is restated here.
  isSourceUserIdKeyedIdentity: (identity: {
    sourceId: string
    sourceUserId?: string | null
  }) =>
    Boolean(identity.sourceUserId) &&
    identity.sourceId === identity.sourceUserId,
  getStoryReply: (contentAttributes: unknown) => {
    if (!contentAttributes || typeof contentAttributes !== "object") {
      return
    }
    const attrs = contentAttributes as {
      type?: string
      story?: { id: string; url?: string }
      storyReply?: { id: string; url?: string }
    }
    return attrs.type === "story_reply" ? attrs.story : attrs.storyReply
  },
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
  parseAppointmentCancelPostback: mockParseAppointmentCancelPostback,
  verifyAppointmentCancelPostback: mockVerifyAppointmentCancelPostback,
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  // The real job builder: the tests assert what producers actually enqueue.
  buildResolveStepInputJob: (
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  ).buildResolveStepInputJob,
  // `logProviderError` short-circuits on this, as `defaultQueue` does.
  isNoRedisEnv: () => true,
  enqueueStoredImageOptimizations: mockEnqueueStoredImageOptimizations,
  ChatJobAction: {
    sendChatMessage: "sendChatMessage",
    checkOutboundAutomatedResponse: "checkOutboundAutomatedResponse",
    changeChannelMessageState: "changeChannelMessageState",
  },
  chatQueue: {
    add: mockChatQueueAdd,
  },
  // Must never be touched by receiveMessage: the capture is handed over by the
  // event listener, not by this path.
  contactInfoCaptureQueue: { add: mockContactInfoCaptureAdd },
  IntegrationJobAction: {
    runFlowPostback: "runFlowPostback",
    runFlowQuickReply: "runFlowQuickReply",
    runRef: "runRef",
    processCommentAutomation: "processCommentAutomation",
    replyToInboundCart: "replyToInboundCart",
    captureTemplateFlowResponse: "captureTemplateFlowResponse",
    resolveStepInput: "resolveStepInput",
  },
  getInboundCartReplyJobId: (messageId: string) =>
    `inbound-cart-reply-${messageId}`,
  integrationQueue: {
    add: mockIntegrationQueueAdd,
    getJob: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("../src/lib/lock-contention-deferral", () => ({
  LOCK_CONTENTION_POLICY: mockLockContentionPolicy,
}))

vi.mock("../src/lib/db", () => ({
  detectFlowVersion: mockDetectFlowVersion,
}))

vi.mock("../src/services/integrations", () => ({
  allIntegrations: {
    messenger: {
      runChannelHandler: mockRunChannelHandler,
      // Messenger comment path fetches the comment attachment; no attachment here.
      runAction: vi.fn((action: string) =>
        Promise.resolve(
          action === "getPostDetails"
            ? { created_time: "2026-01-01T00:00:00.000Z" }
            : undefined,
        ),
      ),
    },
    telegram: {
      runChannelHandler: mockRunChannelHandler,
    },
    whatsapp: {
      runChannelHandler: mockRunChannelHandler,
    },
    zalo: {
      runChannelHandler: mockRunChannelHandler,
    },
    instagram: {
      runChannelHandler: mockRunChannelHandler,
      runAction: vi.fn(),
    },
    instagramFacebook: {
      runChannelHandler: mockRunChannelHandler,
      runAction: vi.fn(),
    },
    tiktok: {
      runChannelHandler: mockRunChannelHandler,
    },
    webchat: {
      runChannelHandler: mockRunChannelHandler,
    },
    api: {
      runChannelHandler: mockRunChannelHandler,
    },
    voice: {
      runChannelHandler: mockRunChannelHandler,
    },
    sms: {
      runChannelHandler: mockRunChannelHandler,
    },
  },
  integrationService: {
    identifyInboxAndIntegrationAuthFromIdentifier: vi.fn(),
  },
  // Mirror of the real one-liner (apps/worker/src/services/integrations.ts).
  isInstagramViaFacebook: (row: { type?: string }) => row.type === "facebook",
  resolveIntegrationContextFromContactInbox:
    mockResolveIntegrationContextFromContactInbox,
}))

const mockResolveTiktokCommenterIdentity = vi.fn()
const mockWithholdTiktokComment = vi.fn()
const mockFindTiktokCommentToRecheck = vi.fn()
const mockSettleTiktokRecheck = vi.fn()
const mockRememberTiktokOwnerIdentifier = vi.fn()
// `resolveTiktokAuthorship` lives in its own module and stays real.
vi.mock("../src/integration/handlers/tiktok-comment-identity", () => ({
  resolveTiktokCommenterIdentity: mockResolveTiktokCommenterIdentity,
  withholdTiktokComment: mockWithholdTiktokComment,
  findTiktokCommentToRecheck: mockFindTiktokCommentToRecheck,
  settleTiktokRecheck: mockSettleTiktokRecheck,
  rememberTiktokOwnerIdentifier: mockRememberTiktokOwnerIdentifier,
}))

const mockFetchThreadsCommentAttachments = vi.fn().mockResolvedValue([])
const mockDownloadCommentMediaAttachment = vi.fn()
vi.mock("../src/integration/handlers/comment-media-attachment", () => ({
  downloadCommentMediaAttachment: mockDownloadCommentMediaAttachment,
  fetchThreadsCommentAttachments: mockFetchThreadsCommentAttachments,
}))

const mockSyncAdLabelsIfAdReferred = vi.fn().mockResolvedValue(undefined)
const mockTagAdReferralOnlyContact = vi.fn().mockResolvedValue(undefined)
vi.mock("../src/integration/handlers/sync-ad-labels", () => ({
  syncAdLabelsIfAdReferred: (...args: unknown[]) =>
    mockSyncAdLabelsIfAdReferred(...args),
  tagAdReferralOnlyContact: (...args: unknown[]) =>
    mockTagAdReferralOnlyContact(...args),
}))

const mockProcessCommentAutomation = vi.fn().mockResolvedValue(undefined)
vi.mock("../src/integration/handlers/comment-automation", async () => {
  const matching = await vi.importActual<
    typeof import("../src/integration/handlers/comment-automation/automation-matching")
  >("../src/integration/handlers/comment-automation/automation-matching")
  return {
    processCommentAutomation: mockProcessCommentAutomation,
    isCommentReply: matching.isCommentReply,
  }
})

const mockClaimFirstCommentWinner = vi.fn().mockResolvedValue(undefined)

vi.mock("../src/integration/handlers/post-comment-trigger", () => ({
  claimFirstCommentWinnerBestEffort: mockClaimFirstCommentWinner,
  emitPostCommentTriggersBestEffort: mockEmitPostCommentTriggers,
}))

const mockAwardCommentLeaderboard = vi.fn().mockResolvedValue(undefined)
const mockAwardInboundMessageLeaderboard = vi.fn().mockResolvedValue(undefined)
const mockAwardReactionLeaderboard = vi.fn().mockResolvedValue(undefined)
vi.mock("../src/integration/handlers/leaderboard-sources", () => ({
  awardCommentLeaderboard: mockAwardCommentLeaderboard,
  awardInboundMessageLeaderboard: mockAwardInboundMessageLeaderboard,
  awardReactionLeaderboard: mockAwardReactionLeaderboard,
}))

const mockRunAsMissedCommentReplay = vi.fn((callback: () => Promise<unknown>) =>
  callback(),
)
vi.mock(
  "../src/integration/handlers/comment-automation/replay-priority",
  () => ({
    runAsMissedCommentReplay: mockRunAsMissedCommentReplay,
    // Outside a replay the options pass through untouched.
    withReplayPriority: <Options>(options?: Options) => options,
  }),
)

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

const { receiveMessage } = await import(
  "../src/integration/handlers/received-message"
)
const { processIncomingMessage } = await import(
  "../src/integration/handlers/incoming-message"
)
const { logger } = await import("../src/lib/logger")
const { integrationService } = await import("../src/services/integrations")

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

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

const fakeContact = {
  id: "contact-1",
  workspaceId: "ws-1",
  blockedAt: new Date("2026-01-01T00:00:00Z"),
} as unknown as import("@chatbotx.io/database/types").ContactModel

const fakeConversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
  createdAt: new Date("2026-11-18T08:00:00.000Z"),
} as unknown as import("@chatbotx.io/database/types").ConversationModel

const baseIncomingMessage = {
  sourceId: "msg-src-1",
  messageType: "incoming" as const,
  text: "hello",
  contentType: "text" as const,
  contentAttributes: {},
  attachments: undefined,
}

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

type CreateNewContactWithMacArgs = {
  create: (tx: {
    insert: (model: unknown) => {
      values: (row: Record<string, unknown>) => {
        returning: () => Promise<Record<string, unknown>[]>
      }
    }
  }) => Promise<unknown>
}

const runCapturedNewContactCreate = async () => {
  const rows: Record<string, unknown>[] = []
  const args = mockCreateNewContactWithMac.mock.calls.at(-1)?.[0] as
    | CreateNewContactWithMacArgs
    | undefined
  if (!args) {
    throw new Error("Expected createNewContactWithMac to be called")
  }

  await args.create({
    insert: () => ({
      values: (row) => {
        rows.push(row)
        return {
          returning: () =>
            Promise.resolve([
              {
                id:
                  "source" in row
                    ? "ci-from-callback"
                    : "contact-from-callback",
                contactId: "contact-from-callback",
                createdAt: new Date("2026-06-21T00:00:00Z"),
                workspaceId: "ws-1",
                ...row,
              },
            ]),
        }
      },
    }),
  })

  return rows
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const smsInbox = {
  id: "inbox-sms",
  workspaceId: "ws-1",
  channel: "sms",
} as unknown as import("@chatbotx.io/database/types").InboxModel

const smsProps = {
  integrationType: "sms",
  integrationIdentifier: "inbox-sms",
  payload: {},
}

const smsMessage = (text: string, sourceId = "SM-1") => ({
  ...baseIncomingMessage,
  sourceId,
  text,
  attachments: [],
})

const parsedSms = (
  text: string,
  options: {
    smsConsent?: "optIn" | "optOut" | null
    sourceId?: string
    from?: string
  } = {},
) => ({
  message: smsMessage(text, options.sourceId),
  contact: {
    sourceId: options.from ?? "+15551234567",
    phoneNumber: options.from ?? "+15551234567",
  },
  postbackAction: null,
  quickReplyAction: null,
  ref: null,
  smsConsent: options.smsConsent ?? null,
})

describe("receiveMessage — SMS inbound", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      inboxId: "inbox-sms",
      channel: "sms",
      sourceId: "+15551234567",
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: smsInbox,
      integrationRow: { ...fakeIntegrationRow, inboxId: "inbox-sms" },
    } as never)
    mockBuildContext.mockResolvedValue({ workspaceId: "ws-1" })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://files.example.test",
    })
    mockCreateMessageRepository.mockResolvedValue({
      createOrUpdate: mockCreateOrUpdate,
      createOrUpdateWithAttachments: mockCreateOrUpdateWithAttachments,
      findLastByConversation: mockFindLastByConversation,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      isNew: true,
      result: { ...fakeCreatedMessage, attachments: [] },
    })
    mockEmit.mockResolvedValue(undefined)
    mockBroadcast.mockReturnValue(undefined)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockParseAppointmentCancelPostback.mockReturnValue(null)
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockContactUnblockIfBlocked.mockResolvedValue(null)
    mockSetSmsOptIn.mockResolvedValue({ previous: false, current: false })
    mockFindByPhone.mockResolvedValue(undefined)
    mockAutomatedResponseEnqueue.mockResolvedValue(true)
  })

  describe("consent keywords", () => {
    test("STOP stores the message, sets smsOptIn false and enqueues no automated response", async () => {
      mockRunChannelHandler.mockResolvedValue(
        parsedSms("STOP", { smsConsent: "optOut" }),
      )

      await processIncomingMessage(smsProps as never)

      expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
      expect(mockSetSmsOptIn).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        id: "contact-1",
        value: false,
        source: "keyword",
      })
      expect(
        mockCreateOrUpdate.mock.invocationCallOrder[0] as number,
      ).toBeLessThan(mockSetSmsOptIn.mock.invocationCallOrder[0] as number)
      // Every other contact with this phone is opted out too.
      expect(mockOptOutSmsByPhone).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        phoneNumber: expect.any(String),
        source: "keyword",
      })
      expect(mockResolveIncomingTextRouting).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueue).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
    })

    test("START sets smsOptIn true and runs no Default Reply", async () => {
      mockSetSmsOptIn.mockResolvedValue({ previous: false, current: true })
      mockRunChannelHandler.mockResolvedValue(
        parsedSms("START", { smsConsent: "optIn" }),
      )

      const result = await receiveMessage(smsProps as never)

      expect(mockSetSmsOptIn).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        id: "contact-1",
        value: true,
        source: "keyword",
      })
      expect(result?.suppressAutomation).toBe(true)
      expect(mockOptOutSmsByPhone).not.toHaveBeenCalled()

      await processIncomingMessage(smsProps as never)
      expect(mockAutomatedResponseEnqueue).not.toHaveBeenCalled()
    })

    test("YES from an already opted-in contact is an ordinary message and routes normally", async () => {
      mockSetSmsOptIn.mockResolvedValue({ previous: true, current: true })
      mockRunChannelHandler.mockResolvedValue(
        parsedSms("YES", { smsConsent: "optIn" }),
      )
      mockResolveIncomingTextRouting.mockResolvedValue({
        type: "automatedResponse",
        conversation: fakeConversation,
      })

      const result = await receiveMessage(smsProps as never)
      expect(result?.suppressAutomation).toBe(false)

      await processIncomingMessage(smsProps as never)
      expect(mockAutomatedResponseEnqueue).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "msg-created" }),
      )
    })

    test("plain text from an opted-out contact still routes to automatedResponse", async () => {
      mockRunChannelHandler.mockResolvedValue(parsedSms("hello there"))
      mockResolveIncomingTextRouting.mockResolvedValue({
        type: "automatedResponse",
        conversation: fakeConversation,
      })

      await processIncomingMessage(smsProps as never)

      expect(mockSetSmsOptIn).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueue).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "msg-created" }),
      )
    })

    test("a failed opt-out write is logged, keeps the stored message and fails the job for retry", async () => {
      mockRunChannelHandler.mockResolvedValue(
        parsedSms("STOP", { smsConsent: "optOut" }),
      )
      const failure = new Error("db down")
      mockSetSmsOptIn.mockRejectedValueOnce(failure)

      await expect(receiveMessage(smsProps as never)).rejects.toThrow("db down")

      expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: failure }),
        expect.any(String),
      )

      // The retry finds the stored message (not new) and still applies the opt-out.
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })
      await receiveMessage(smsProps as never)
      expect(mockSetSmsOptIn).toHaveBeenCalledTimes(2)
    })
  })

  describe("contact attach by phone", () => {
    const newContactRow = {
      ...fakeContact,
      id: "contact-new",
      blockedAt: null,
      createdAt: new Date("2026-06-21T00:00:00Z"),
    }

    beforeEach(() => {
      mockFindContactInbox.mockResolvedValue(undefined)
      mockWorkspaceFind.mockResolvedValue({ id: "ws-1", ownerId: "owner-1" })
    })

    test("attaches an inbound SMS to the contact whose phone matches by digits", async () => {
      mockRunChannelHandler.mockResolvedValue(parsedSms("hi"))
      mockFindByPhone.mockResolvedValue({
        ...fakeContact,
        id: "contact-existing",
      })
      mockCreateForContact.mockResolvedValue({
        ...fakeContactInbox,
        id: "ci-attached",
        contactId: "contact-existing",
        inboxId: "inbox-sms",
        channel: "sms",
        sourceId: "+15551234567",
        contact: { ...fakeContact, id: "contact-existing" },
      })

      const result = await receiveMessage(smsProps as never)

      expect(mockFindByPhone).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        phoneNumber: "+15551234567",
      })
      expect(mockCreateForContact).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          inboxId: "inbox-sms",
          contactId: "contact-existing",
          channel: "sms",
          sourceId: "+15551234567",
        }),
      )
      expect(mockCreateNewContactWithMac).not.toHaveBeenCalled()
      expect(result?.conversation).toBeDefined()
    })

    test("a phone matching no contact creates a new contact with phoneNumber = From", async () => {
      mockRunChannelHandler.mockResolvedValue(parsedSms("hi"))
      mockCreateNewContactWithMac.mockResolvedValue({
        ok: true,
        value: {
          newContact: newContactRow,
          contactInbox: {
            ...fakeContactInbox,
            id: "ci-new",
            contactId: "contact-new",
          },
          conversation: fakeConversation,
        },
      })

      await receiveMessage(smsProps as never)

      expect(mockFindByPhone).toHaveBeenCalledTimes(1)
      expect(mockCreateForContact).not.toHaveBeenCalled()
      const rows = await runCapturedNewContactCreate()
      expect(rows[0]).toMatchObject({
        workspaceId: "ws-1",
        phoneNumber: "+15551234567",
      })
    })
  })

  test("a re-delivered MessageSid stores one message", async () => {
    mockRunChannelHandler.mockResolvedValue(parsedSms("hello", {}))
    mockCreateOrUpdate
      .mockResolvedValueOnce({ message: fakeCreatedMessage, isNew: true })
      .mockResolvedValueOnce({ message: fakeCreatedMessage, isNew: false })

    const first = await receiveMessage(smsProps as never)
    const second = await receiveMessage(smsProps as never)

    expect(first?.message).not.toBeNull()
    expect(second?.message).toBeNull()
    expect(
      mockCreateOrUpdate.mock.calls.every(
        ([row]) => (row as { sourceId: string }).sourceId === "SM-1",
      ),
    ).toBe(true)
  })
})
