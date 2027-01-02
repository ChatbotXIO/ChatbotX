import { UnrecoverableError } from "bullmq"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const AVATAR_STORAGE_PATH_PATTERN = /^public\/space\/ws-1\/avatars\//

const mockContactInfoCaptureAdd = vi.hoisted(() => vi.fn())

// The address check and the pinned request of the checked download path.
const mockNet = vi.hoisted(() => ({ check: vi.fn(), pinnedGet: vi.fn() }))
vi.mock("@chatbotx.io/utils/net/ssrf-guard", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/ssrf-guard")
  >()),
  checkSsrfSafety: (url: string) => mockNet.check(url),
}))
vi.mock("@chatbotx.io/utils/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/pinned-fetch")
  >()),
  pinnedGet: mockNet.pinnedGet,
}))
const { checkSsrfSafety: realCheckSsrfSafety } = await vi.importActual<
  typeof import("@chatbotx.io/utils/net/ssrf-guard")
>("@chatbotx.io/utils/net/ssrf-guard")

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
  mockFillEmptyPhoneNumber,
  mockSetAvatarIfEmptyOrSentinel,
  mockUpdateTracking,
  mockRecordPendingAdClick,
  mockSettleStoredMessage,
  mockInvalidateTracking,
  mockRecordInboundActivity,
  mockWorkspaceIsActiveNow,
  mockAppointmentCancelByToken,
  mockParseAppointmentCancelPostback,
  mockVerifyAppointmentCancelPostback,
  mockChatQueueAdd,
  mockSyncScopedIdentity,
  mockSyncExistingContactIdentity,
  mockRecordFollowsBusiness,
  mockIsUniqueViolationError,
  mockDetectFlowVersion,
  mockContactProfileRefresh,
  mockRecordProfileRefreshFailure,
  mockResolveIntegrationContextFromContactInbox,
  mockUploaderPutObject,
  mockMarkReadByOutbound,
  mockReopenOnContactMessage,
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
    mockFillEmptyPhoneNumber: vi.fn().mockResolvedValue(undefined),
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
    mockRecordPendingAdClick: vi.fn().mockResolvedValue(true),
    mockSettleStoredMessage: vi.fn().mockResolvedValue(undefined),
    // `conversationService.recordInboundActivity` now owns the transaction
    // that used to be `contactInboxService.updateTracking` + a raw
    // `db.transaction`/`db.update` on Conversation.lastActivityAt (see
    // `persistNewMessageSideEffects`/`recordInboundActivity` in
    // packages/business/src/conversation/service.ts). Default resolves a
    // tracking invalidation handle so `contactInboxService.invalidateTracking`
    // is exercised the same way the real code path does.
    mockRecordInboundActivity: vi.fn().mockResolvedValue({
      trackingInvalidation: {
        cacheTags: ["contacts:contact-1:contact-inboxes"],
      },
      archivedAt: null,
    }),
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
    mockRecordFollowsBusiness: vi.fn().mockResolvedValue(undefined),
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
    mockReopenOnContactMessage: vi.fn().mockResolvedValue(undefined),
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
  },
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
// Review anchoring: every existing comment is a post comment.
const mockFindCommentAnchor = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown> => ({ kind: "post" })),
)
const mockReviewUpsertFromEvent = vi.hoisted(() => vi.fn())
const mockReviewMarkDeleted = vi.hoisted(() => vi.fn())
const mockChannelPostExists = vi.hoisted(() => vi.fn(async () => false))
const mockFindDMByContact = vi.hoisted(() => vi.fn())
const mockUpdateTextBySourceId = vi.hoisted(() => vi.fn(async () => null))
const mockDeleteBySourceId = vi.hoisted(() => vi.fn())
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

const mockHasSubscribers = vi.hoisted(() => vi.fn().mockResolvedValue(false))
const mockRecordWebhookBestEffort = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)
const mockRecordWebhookStrict = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)

const mockRecordReplyOccurrence = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)
const mockHasIncomingBefore = vi.hoisted(() => vi.fn())
const mockAdsAttributionHints = vi.hoisted(() => vi.fn())
const mockEnqueueAdsRecount = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
)
const mockEmitChannelOrderCreated = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
)
const mockRecordContactActivity = vi.hoisted(() =>
  vi.fn(async (_input: unknown): Promise<boolean> => true),
)

vi.mock("@chatbotx.io/business", () => ({
  adsAttributionHints: mockAdsAttributionHints,
  enqueueAdsAttributionRecountForTouches: mockEnqueueAdsRecount,
  isAdsAttributionEnabled: () => true,
  hasMessageWebhookSubscribers: mockHasSubscribers,
  recordMessageWebhookEvent: mockRecordWebhookStrict,
  recordMessageWebhookEventBestEffort: mockRecordWebhookBestEffort,
  adsConversionService: {
    recordReplyOccurrence: mockRecordReplyOccurrence,
  },
  chargeCommentActionOnce: vi.fn().mockResolvedValue(true),
  messageUsageService: { hasRoom: vi.fn().mockResolvedValue(true) },
  productMessageService: {
    resolveInboundProducts: mockResolveInboundProducts,
  },
  messageService: {
    updateTextBySourceId: mockUpdateTextBySourceId,
    withResolvedAttachmentUrls: mockWithResolvedAttachmentUrls,
    findWithAttachments: mockFindMessageWithAttachments,
    hasIncomingBefore: mockHasIncomingBefore,
  },
  commentAutomationService: {
    reserveLiveCommentWindow: mockReserveLiveCommentWindow,
  },
  contactActivityService: { record: mockRecordContactActivity },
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
  isMissingLateProfileDetails: (
    _channel: string,
    contact: { gender?: string | null },
  ) => contact.gender === null,
  recordProfileRefreshFailure: mockRecordProfileRefreshFailure,
  syncExistingContactIdentity: mockSyncExistingContactIdentity,
  pendingAdClickService: {
    record: mockRecordPendingAdClick,
    settleStoredMessage: mockSettleStoredMessage,
  },
  contactInboxService: {
    updateTracking: mockUpdateTracking,
    invalidateTracking: mockInvalidateTracking,
    syncScopedIdentity: mockSyncScopedIdentity,
    recordFollowsBusiness: mockRecordFollowsBusiness,
  },
  reviewService: {
    findCommentAnchor: mockFindCommentAnchor,
    upsertFromEvent: mockReviewUpsertFromEvent,
    markDeleted: mockReviewMarkDeleted,
  },
  channelPostService: {
    existsByExternalId: mockChannelPostExists,
    findLiveStatus: vi.fn().mockResolvedValue(null),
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
    fillEmptyPhoneNumber: mockFillEmptyPhoneNumber,
    unblockIfBlocked: mockContactUnblockIfBlocked,
    update: mockContactUpdate,
    updateWithInfo: mockContactUpdate,
    setAvatarIfEmptyOrSentinel: mockSetAvatarIfEmptyOrSentinel,
  },
  conversationService: {
    findDMByContact: mockFindDMByContact,
    findOrCreate: mockConversationFindOrCreate,
    markReadByOutbound: mockMarkReadByOutbound,
    reopenOnContactMessage: mockReopenOnContactMessage,
    markReadBySkippedPost: mockMarkReadBySkippedPost,
    recordInboundActivity: mockRecordInboundActivity,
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
  emitChannelOrderCreated: mockEmitChannelOrderCreated,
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
    messageStatus: "messageStatus",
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

const mockScheduleAdConversationResync = vi.fn().mockResolvedValue(undefined)
vi.mock("../src/integration/handlers/coexist/ad-conversation-resync", () => ({
  scheduleAdConversationResync: mockScheduleAdConversationResync,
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

const {
  deleteIncomingComment,
  getMessageActivityTracking,
  metaReferralToContactSource,
  receiveComment,
  receiveMessage,
  receiveReview,
  updateIncomingComment,
} = await import("../src/integration/handlers/received-message")
const {
  addQuickReplySourcePayloads,
  encodeButtonPayload,
  encodeTemplateFlowToken,
  extractMessengerFlowButtons,
  TemplateFlowOrigin,
} = await import("@chatbotx.io/flow-config")
const { buildMessengerTemplateComponents } = await import(
  "../../../integrations/messenger/src/handlers/message/outgoing-message/send-messenger-template"
)
const { convertFlowStepWaTemplate } = await import(
  "../../../integrations/whatsapp/src/handlers/message/outgoing-message/send-wa-template"
)
const { readTemplateButtonReply } = await import(
  "../../../integrations/whatsapp/src/handlers/message/incoming-reply"
)
const { logger } = await import("../src/lib/logger")
const { allIntegrations, integrationService } = await import(
  "../src/services/integrations"
)

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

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

const baseProps = {
  integrationType: "messenger",
  integrationIdentifier: "inbox-1",
  payload: {},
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

/** Every saved live message carries the Conversation Intelligence acceptance stamp. */
const liveIntelligenceStamp = {
  _conversationIntelligence: expect.objectContaining({ origin: "live" }),
}

describe("receiveMessage — message repository branch", () => {
  beforeEach(() => {
    vi.clearAllMocks()

    // Setup: existing contact inbox → skip transaction contact creation
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)

    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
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
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      result: { ...fakeCreatedMessage, attachments: [] },
      isNew: true,
    })
    mockEmit.mockResolvedValue(undefined)
    mockBroadcast.mockReturnValue(undefined)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockAppointmentCancelByToken.mockResolvedValue({ cancellable: true })
    mockParseAppointmentCancelPostback.mockReturnValue(null)
    mockVerifyAppointmentCancelPostback.mockResolvedValue({
      workspaceId: "ws-1",
      appointmentId: "appointment-1",
      contactId: "contact-1",
      contactInboxId: "ci-1",
    })
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockMarkReadByOutbound.mockResolvedValue(true)
  })

  test("skips without failing the job when the channel parser returns nothing to store", async () => {
    mockRunChannelHandler.mockResolvedValue(null)

    await expect(receiveMessage(baseProps)).resolves.toBeNull()

    expect(mockFindContactInbox).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
    expect(mockCreateOrUpdateWithAttachments).not.toHaveBeenCalled()
    expect(mockEmit).not.toHaveBeenCalled()
  })

  test("calls repository.createOrUpdate() when message has no attachments", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdateWithAttachments).not.toHaveBeenCalled()
  })

  test("scores a NEW inbound message for leaderboards with the saved row", async () => {
    const referral = { ctwaClid: "clid-1" }
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      referral,
    })

    await receiveMessage(baseProps)

    expect(mockAwardInboundMessageLeaderboard).toHaveBeenCalledWith({
      inbox: fakeInbox,
      contactId: "contact-1",
      message: expect.objectContaining({
        id: fakeCreatedMessage.id,
        createdAt: fakeCreatedMessage.createdAt,
      }),
      referral,
    })
  })

  test("a NEW inbound message hands its referral to the ad thread read-back", async () => {
    const referral = { source: "ADS", adId: "ad-1" }
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      referral,
    })

    await receiveMessage(baseProps)

    expect(mockScheduleAdConversationResync).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: fakeInbox.workspaceId,
        contactInbox: expect.objectContaining({ contactId: "contact-1" }),
        referral,
      }),
    )
  })

  describe("ads conversion contactReplied occurrence", () => {
    const deliver = (
      isNew: boolean,
      contactInbox: Record<string, unknown> = {},
    ) => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        ...contactInbox,
        contact: fakeContact,
      })
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew,
      })
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })
    }

    const capturedHasEarlierReply = (): (() => Promise<boolean>) => {
      const call = mockRecordReplyOccurrence.mock.calls[0]
      if (!call) {
        throw new Error("the occurrence was not recorded")
      }
      return call[0].hasEarlierReply
    }

    const receive = async () => {
      const received = await receiveMessage(baseProps)
      if (!received) {
        throw new Error("expected the message to be received")
      }
      return received
    }

    test("stores nothing until the caller runs the last step, then stores the message's id and time", async () => {
      deliver(true)

      const received = await receive()
      expect(mockRecordReplyOccurrence).not.toHaveBeenCalled()

      await received.recordConversionOccurrences()

      expect(mockRecordReplyOccurrence).toHaveBeenCalledTimes(1)
      expect(mockRecordReplyOccurrence).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          contactId: "contact-1",
          contactInboxId: "ci-1",
          // The message's own time and id, never the worker's clock.
          message: expect.objectContaining({
            id: fakeCreatedMessage.id,
            createdAt: fakeCreatedMessage.createdAt,
          }),
        }),
      )
    })

    test("tells the engine whether the stored message is a comment, so a comment is never a first reply", async () => {
      deliver(true)
      const dm = await receive()
      await dm.recordConversionOccurrences()
      expect(mockRecordReplyOccurrence.mock.calls[0]?.[0].isComment).toBe(false)

      mockCreateOrUpdate.mockResolvedValue({
        message: { ...fakeCreatedMessage, type: "comment" },
        isNew: true,
      })
      const comment = await receive()
      await comment.recordConversionOccurrences()
      expect(mockRecordReplyOccurrence.mock.calls[1]?.[0].isComment).toBe(true)
    })

    test("the step exists for a redelivered message too (the message id keys it), so a failed first attempt is recovered", async () => {
      deliver(false)

      const received = await receive()
      await received.recordConversionOccurrences()

      expect(mockRecordReplyOccurrence).toHaveBeenCalledTimes(1)
    })

    test("a failed store retries the job: every side effect ran exactly once overall and the occurrence is stored on the retry", async () => {
      mockRecordReplyOccurrence.mockRejectedValueOnce(new Error("db down"))

      // First attempt: the message is new, its side effects run, then the
      // last step fails.
      deliver(true)
      const first = await receive()
      await expect(first.recordConversionOccurrences()).rejects.toThrow(
        "db down",
      )
      expect(mockAwardInboundMessageLeaderboard).toHaveBeenCalledTimes(1)

      // Retry: the message is already stored, so the isNew-gated side effects
      // are skipped, but the step is still returned and now succeeds.
      deliver(false)
      const retry = await receive()
      await retry.recordConversionOccurrences()

      expect(mockAwardInboundMessageLeaderboard).toHaveBeenCalledTimes(1)
      expect(mockRecordReplyOccurrence).toHaveBeenCalledTimes(2)
    })

    test("a contact with no incoming message yet has no earlier reply, without reading the stored messages", async () => {
      deliver(true, { lastIncomingMessageAt: null })
      const received = await receive()
      await received.recordConversionOccurrences()

      const hasEarlierReply = capturedHasEarlierReply()

      await expect(hasEarlierReply()).resolves.toBe(false)
      expect(mockHasIncomingBefore).not.toHaveBeenCalled()
    })

    test("on a retry the contact's timestamps are already advanced, so an earlier reply is read off the stored messages and a non-first reply is not first", async () => {
      deliver(false, { lastIncomingMessageAt: fakeCreatedMessage.createdAt })
      mockHasIncomingBefore.mockResolvedValue(true)
      const received = await receive()
      await received.recordConversionOccurrences()

      const hasEarlierReply = capturedHasEarlierReply()

      await expect(hasEarlierReply()).resolves.toBe(true)
      expect(mockHasIncomingBefore).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          contactInboxId: "ci-1",
          conversationId: fakeCreatedMessage.conversationId,
          before: expect.objectContaining({ id: fakeCreatedMessage.id }),
        }),
      )
    })

    test("on a retry of the very first reply, nothing earlier is stored: it is still the first", async () => {
      deliver(false, { lastIncomingMessageAt: fakeCreatedMessage.createdAt })
      mockHasIncomingBefore.mockResolvedValue(false)
      const received = await receive()
      await received.recordConversionOccurrences()

      const hasEarlierReply = capturedHasEarlierReply()

      await expect(hasEarlierReply()).resolves.toBe(false)
    })

    test("a failed read of the stored messages is an error, never read as 'no earlier reply'", async () => {
      deliver(false, { lastIncomingMessageAt: fakeCreatedMessage.createdAt })
      mockHasIncomingBefore.mockRejectedValue(new Error("shard down"))
      const received = await receive()
      await received.recordConversionOccurrences()

      const hasEarlierReply = capturedHasEarlierReply()

      await expect(hasEarlierReply()).rejects.toThrow("shard down")
    })

    test("stores nothing for an outgoing echo", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: { ...fakeCreatedMessage, messageType: "outgoing" },
        isNew: true,
      })
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          messageType: "outgoing",
          attachments: [],
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })

      const received = await receive()
      await received.recordConversionOccurrences()

      expect(mockRecordReplyOccurrence).not.toHaveBeenCalled()
    })
  })

  test("does not score a redelivered (already stored) message", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockAwardInboundMessageLeaderboard).not.toHaveBeenCalled()
  })

  describe("one-click payment confirmation redelivery", () => {
    const paymentEntity = {
      type: "whatsapp_payment_method",
      paymentMethod: "offsite_card_pay",
      lastFourDigits: "5235",
      credentialId: "cred-1",
      raw: { payment_method: "offsite_card_pay" },
    }

    const deliverPayment = (isNew: boolean) => {
      mockCreateOrUpdate.mockResolvedValue({
        message: { ...fakeCreatedMessage, contentAttributes: paymentEntity },
        isNew,
      })
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          text: "Customer confirmed card payment ending 5235 (not charged yet)",
          contentAttributes: paymentEntity,
          attachments: [],
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })
    }

    test("is stored once, keyed by the Meta message id, with its structured entity", async () => {
      deliverPayment(true)

      await receiveMessage(baseProps)

      expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
      expect(mockCreateOrUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: "msg-src-1",
          contentAttributes: { ...paymentEntity, ...liveIntelligenceStamp },
        }),
      )
    })

    test("a Meta retry of the same webhook is not treated as a new message", async () => {
      deliverPayment(true)
      await receiveMessage(baseProps)
      mockAwardInboundMessageLeaderboard.mockClear()

      deliverPayment(false)
      await receiveMessage(baseProps)

      expect(mockCreateOrUpdate).toHaveBeenLastCalledWith(
        expect.objectContaining({ sourceId: "msg-src-1" }),
      )
      expect(mockAwardInboundMessageLeaderboard).not.toHaveBeenCalled()
    })
  })

  describe("Google click referral persistence", () => {
    const googleReferral = {
      gclid: "ABCDEFGHIJ1234567890",
      gbraid: null,
      googleCampaignId: "123",
      googleAdGroupId: "456",
      googleAdId: "789",
      googleClickReceivedAt: "2026-06-21T00:00:00.000Z",
    }

    test("passes the six Google keys in tracking.referral to recordInboundActivity", async () => {
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: googleReferral,
      })

      await receiveMessage(baseProps)

      expect(mockRecordInboundActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          tracking: expect.objectContaining({
            referral: expect.objectContaining(googleReferral),
          }),
        }),
      )
    })

    test("persists the Google keys via updateTracking when message is null", async () => {
      mockRunChannelHandler.mockResolvedValue({
        message: null,
        contact: { sourceId: "psid-123" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: googleReferral,
      })

      await receiveMessage(baseProps)

      expect(mockUpdateTracking).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { referral: expect.objectContaining(googleReferral) },
        }),
      )
    })

    test("keys a referral-only ad touch by the provider's own delivery time", async () => {
      const occurredAt = new Date("2026-10-20T08:00:00.000Z")
      mockRunChannelHandler.mockResolvedValue({
        message: null,
        contact: { sourceId: "psid-123" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: googleReferral,
        occurredAt,
      })

      await receiveMessage(baseProps)

      expect(mockUpdateTracking).toHaveBeenCalledWith(
        expect.objectContaining({
          referralOccurrence: {
            occurredAt,
            eventKey: String(occurredAt.getTime()),
          },
        }),
      )
    })

    test("asks for a recount from the stored touch time after a referral-only touch", async () => {
      const occurredAt = new Date("2026-10-20T08:00:00.000Z")
      const clickedAt = new Date("2026-10-19T08:00:00.000Z")
      mockRunChannelHandler.mockResolvedValue({
        message: null,
        contact: { sourceId: "psid-123" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: googleReferral,
        occurredAt,
      })
      mockUpdateTracking.mockImplementationOnce(
        (props: { onAdActivity?: (entries: unknown[]) => void }) => {
          props.onAdActivity?.([{ occurredAt: clickedAt }])
          return Promise.resolve(null)
        },
      )

      await receiveMessage(baseProps)

      expect(mockEnqueueAdsRecount).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactId: "contact-1",
        contactInboxId: "ci-1",
        touches: [{ occurredAt: clickedAt }],
      })
    })

    test("asks for no recount when no touch was recorded", async () => {
      mockRunChannelHandler.mockResolvedValue({
        message: null,
        contact: { sourceId: "psid-123" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: googleReferral,
      })

      await receiveMessage(baseProps)

      expect(mockEnqueueAdsRecount).toHaveBeenCalledWith(
        expect.objectContaining({ touches: [] }),
      )
    })

    test("logs no ad touch for a referral-only delivery without a provider time", async () => {
      mockRunChannelHandler.mockResolvedValue({
        message: null,
        contact: { sourceId: "psid-123" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: googleReferral,
      })

      await receiveMessage(baseProps)

      expect(mockUpdateTracking).toHaveBeenCalledWith(
        expect.objectContaining({ referralOccurrence: undefined }),
      )
    })

    test("does not enqueue runRef when ref is null for a Google referral", async () => {
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: googleReferral,
      })

      await receiveMessage(baseProps)

      expect(mockIntegrationQueueAdd).not.toHaveBeenCalledWith(
        "runRef",
        expect.anything(),
      )
    })
  })

  describe("tracking-link ref and the automation gate", () => {
    const deliverRef = (ref: string) =>
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref,
        threadControl: { delivery: "standby" },
      })
    const queuedRefs = () =>
      mockIntegrationQueueAdd.mock.calls
        .filter(([action]) => action === "runRef")
        .map(([, job]) => (job as { data: { ref: string } }).data.ref)

    test("a standby delivery still queues a tracking-link ref (attribution only)", async () => {
      deliverRef("at_2bX9")

      await receiveMessage(baseProps)

      expect(queuedRefs()).toEqual(["at_2bX9"])
    })

    test("a standby delivery queues no other ref, nor a malformed tracking ref", async () => {
      deliverRef("summer_sale")
      await receiveMessage(baseProps)
      deliverRef("at_!!")
      await receiveMessage(baseProps)

      expect(queuedRefs()).toEqual([])
    })

    test("an inactive workspace queues no tracking-link ref", async () => {
      mockWorkspaceIsActiveNow.mockReturnValueOnce(false)
      deliverRef("at_2bX9")

      await receiveMessage(baseProps)

      expect(queuedRefs()).toEqual([])
    })
  })

  test("auto-unblocks on inbound messages using the loaded contact", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockContactUnblockIfBlocked).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "contact-1" },
      fakeContact,
    )
  })

  test("calls repository.createOrUpdateWithAttachments() when message has attachments", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        attachments: [
          {
            fileType: "image/jpeg",
            fileName: "img.jpg",
            originPath: "uploads/img.jpg",
            fileSize: 10_000,
            sourceUrl: "https://example.com/img.jpg",
          },
        ],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockCreateOrUpdateWithAttachments).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
  })

  test("publishes the realtime message with resolved attachment URLs, never the raw provider URL", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        attachments: [
          {
            fileType: "image",
            mimeType: "image/jpeg",
            originPath: "https://scontent.example/photo.jpg",
            size: 0,
          },
        ],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      result: {
        ...fakeCreatedMessage,
        attachments: [
          { id: "att-1", originPath: "https://scontent.example/photo.jpg" },
        ],
      },
      isNew: true,
    })
    mockWithResolvedAttachmentUrls.mockImplementationOnce(
      async (message: { attachments: object[] }) => ({
        ...message,
        attachments: [
          {
            ...message.attachments[0],
            url: "https://app.example.com/media/attachment/token",
          },
        ],
      }),
    )

    await receiveMessage(baseProps)

    expect(mockWithResolvedAttachmentUrls).toHaveBeenCalledWith(
      expect.objectContaining({ id: fakeCreatedMessage.id }),
      { channel: expect.any(String), workspaceId: "ws-1" },
    )
    expect(mockBroadcast).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        eventType: "messageCreated",
        data: expect.objectContaining({
          attachments: [
            expect.objectContaining({
              url: "https://app.example.com/media/attachment/token",
            }),
          ],
        }),
      }),
    )
  })

  test("stores a lazily-ingested photo as a pending row with no provider id", async () => {
    const pendingUrl = "https://scontent.xx.fbcdn.net/v/t1/photo.jpg?sig=abc"
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        attachments: [
          {
            sourceId: null,
            fileType: "image",
            mimeType: "image/jpeg",
            originPath: pendingUrl,
            size: 0,
            isPhotoMessage: true,
          },
        ],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      result: {
        ...fakeCreatedMessage,
        attachments: [
          {
            id: "att-1",
            originPath: pendingUrl,
            createdAt: new Date(),
            messageCreatedAt: new Date(),
          },
        ],
      },
      isNew: true,
    })

    await receiveMessage(baseProps)

    const [, attachmentInputs] = mockCreateOrUpdateWithAttachments.mock
      .calls[0] as [unknown, Record<string, unknown>[]]
    expect(attachmentInputs[0]).toMatchObject({
      sourceId: null,
      originPath: pendingUrl,
      keepOriginal: false,
    })
  })

  test("persists keepOriginal from the channel's isPhotoMessage flag", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        attachments: [
          {
            fileType: "image",
            mimeType: "image/jpeg",
            originPath: "uploads/photo",
            size: 10,
            isPhotoMessage: true,
          },
          {
            fileType: "image",
            mimeType: "image/png",
            originPath: "uploads/scan",
            size: 10,
            isPhotoMessage: false,
          },
          {
            fileType: "video",
            mimeType: "video/mp4",
            originPath: "uploads/clip",
            size: 10,
          },
        ],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    const [, attachmentInputs] = mockCreateOrUpdateWithAttachments.mock
      .calls[0] as [unknown, Record<string, unknown>[]]
    expect(attachmentInputs.map((input) => input.keepOriginal)).toEqual([
      false,
      true,
      null,
    ])
    expect(attachmentInputs[0]).not.toHaveProperty("isPhotoMessage")
  })

  test("queues the background re-encode only for photos the channel did not already encode", async () => {
    const savedAttachment = (originPath: string) => ({
      id: `att-${originPath}`,
      originPath,
      createdAt: new Date("2026-10-14T00:00:00.000Z"),
      messageCreatedAt: new Date("2026-10-14T00:00:00.000Z"),
    })
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        attachments: [
          {
            fileType: "image",
            mimeType: "image/jpeg",
            originPath: "uploads/encoded",
            size: 10,
            isPhotoMessage: true,
            optimized: true,
          },
          {
            fileType: "image",
            mimeType: "image/jpeg",
            originPath: "uploads/raw",
            size: 10,
            isPhotoMessage: true,
          },
        ],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      result: {
        ...fakeCreatedMessage,
        attachments: [
          savedAttachment("uploads/encoded"),
          savedAttachment("uploads/raw"),
        ],
      },
      isNew: true,
    })

    await receiveMessage(baseProps)

    const [, attachmentInputs] = mockCreateOrUpdateWithAttachments.mock
      .calls[0] as [unknown, Record<string, unknown>[]]
    expect(attachmentInputs[0]).not.toHaveProperty("optimized")
    expect(mockEnqueueStoredImageOptimizations).toHaveBeenCalledTimes(1)
    expect(mockEnqueueStoredImageOptimizations).toHaveBeenCalledWith([
      expect.objectContaining({ objectKey: "uploads/raw" }),
    ])
  })

  test("records activity without marking read when an inbound message is new", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })

    await receiveMessage(baseProps)

    // `recordInboundActivity` owns the transaction that used to be a
    // standalone `contactInboxService.updateTracking` call plus a raw
    // `db.update(conversationModel).set({ lastActivityAt })` — both are now
    // internal to the service, so assert the equivalent arguments were
    // passed to it (same ids, same tracking values, same activity time).
    expect(mockRecordInboundActivity).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      tracking: {
        firstInteractionAt: fakeCreatedMessage.createdAt,
        lastMessageAt: fakeCreatedMessage.createdAt,
        lastIncomingMessageAt: fakeCreatedMessage.createdAt,
        lastUserInput: "hello",
        lastUserInputType: "text",
      },
      contactLocation: null,
      referralEventKey: fakeCreatedMessage.sourceId,
      at: fakeCreatedMessage.createdAt,
      contactRepliedAt: fakeCreatedMessage.createdAt,
      origin: { conversation: expect.objectContaining({ id: "conv-1" }) },
    })
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  describe("pending ad click", () => {
    const adReferral = { adId: "ad-1", source: "ADS" }
    beforeEach(() => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        contact: fakeContact,
      })
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: true,
      })
    })

    const runWith = async (overrides: {
      message?: Record<string, unknown>
      referral?: Record<string, unknown> | null
    }) => {
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          attachments: [],
          ...overrides.message,
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        referral: overrides.referral,
      })
      await receiveMessage(baseProps)
    }

    test("remembers the click before the message is saved", async () => {
      await runWith({ referral: adReferral })

      expect(mockRecordPendingAdClick).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactInboxId: "ci-1",
        sourceId: "msg-src-1",
        referral: adReferral,
      })
      expect(mockRecordPendingAdClick.mock.invocationCallOrder[0]).toBeLessThan(
        mockCreateOrUpdate.mock.invocationCallOrder[0],
      )
    })

    test("logs the touch of a stored message itself, with the stored key and time", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })

      await runWith({ referral: adReferral })

      expect(mockSettleStoredMessage).toHaveBeenCalledTimes(1)
      expect(mockSettleStoredMessage).toHaveBeenCalledWith({
        row: expect.objectContaining({
          workspaceId: "ws-1",
          contactInboxId: "ci-1",
          sourceId: fakeCreatedMessage.sourceId ?? fakeCreatedMessage.id,
          referral: adReferral,
        }),
        messageCreatedAt: fakeCreatedMessage.createdAt,
      })
    })

    test("settles nothing for a stored message whose referral holds no ad", async () => {
      mockRecordPendingAdClick.mockResolvedValueOnce(false)
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })

      await runWith({ referral: adReferral })

      expect(mockSettleStoredMessage).not.toHaveBeenCalled()
    })

    test("leaves the touch of a new message to the live path", async () => {
      await runWith({ referral: adReferral })

      expect(mockSettleStoredMessage).not.toHaveBeenCalled()
    })

    test("leaves a message with no source id, no referral or an outgoing type as it was", async () => {
      await runWith({ referral: adReferral, message: { sourceId: undefined } })
      await runWith({ referral: null })
      await runWith({
        referral: adReferral,
        message: { messageType: "outgoing" },
      })

      expect(mockRecordPendingAdClick).not.toHaveBeenCalled()
      expect(mockSettleStoredMessage).not.toHaveBeenCalled()
    })
  })

  test("emits message:received with origin: 'inbound' and isFirstIncomingMessage: true for a contact's first inbound message", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      lastIncomingMessageAt: null,
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockEmit).toHaveBeenCalledWith(
      "message:received",
      expect.objectContaining({
        workspaceId: "ws-1",
        contactId: "contact-1",
        contactInboxId: "ci-1",
        channel: "messenger",
        inboxId: "inbox-1",
        origin: "inbound",
        messageId: fakeCreatedMessage.id,
        isFirstIncomingMessage: true,
      }),
    )
  })

  test("hands the contact inbox's earlier last incoming time to the attribution hints and emits them", async () => {
    const lastIncomingMessageAt = new Date("2025-12-31T00:00:00Z")
    mockAdsAttributionHints.mockReturnValue({
      mayStartConversation: true,
      hasPhone: true,
    })
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      lastIncomingMessageAt,
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockAdsAttributionHints).toHaveBeenCalledWith(
      expect.objectContaining({ lastIncomingMessageAt }),
    )
    expect(mockEmit).toHaveBeenCalledWith(
      "message:received",
      expect.objectContaining({ mayStartConversation: true, hasPhone: true }),
    )
  })

  test("the attribution hints read nothing, so a failing workspace read after the save cannot stop message:received", async () => {
    const { workspaceService } = await import("@chatbotx.io/business")
    const workspaceRow = {
      isActive: true,
      startTime: null,
      endTime: null,
      timezone: "UTC",
    }
    // The first read is the handler's own; any later one fails.
    vi.mocked(workspaceService.findById)
      .mockResolvedValueOnce(workspaceRow as never)
      .mockRejectedValue(new Error("workspace read failed"))
    mockAdsAttributionHints.mockReturnValue({ mayStartConversation: true })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    try {
      await receiveMessage(baseProps)
    } finally {
      vi.mocked(workspaceService.findById).mockResolvedValue(
        workspaceRow as never,
      )
    }

    expect(mockEmit).toHaveBeenCalledWith(
      "message:received",
      expect.objectContaining({ mayStartConversation: true }),
    )
  })

  test("emits isFirstIncomingMessage: false when the contact already has a prior inbound message", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      lastIncomingMessageAt: new Date("2025-12-31T00:00:00Z"),
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockEmit).toHaveBeenCalledWith(
      "message:received",
      expect.objectContaining({
        origin: "inbound",
        isFirstIncomingMessage: false,
      }),
    )
  })

  describe("contactInfoCapture on message:received", () => {
    const receiveWithText = async (text: string) => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        lastIncomingMessageAt: null,
        contact: fakeContact,
      })
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, text, attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })
      await receiveMessage(baseProps)
    }

    const receivedEvents = () =>
      mockEmit.mock.calls.filter(([type]) => type === "message:received")

    test("carries the info kinds and conversation, never the value", async () => {
      mockUpdateContactFromMessage.mockResolvedValueOnce({
        phoneNumber: "+84901234567",
        email: "a@example.com",
      })

      await receiveWithText("0901234567 a@example.com")

      expect(mockUpdateContactFromMessage).toHaveBeenCalledTimes(1)
      expect(receivedEvents()).toHaveLength(1)
      const payload = receivedEvents()[0]?.[1]
      expect(payload.contactInfoCapture).toEqual({
        infoTypes: ["phone", "email"],
        conversationId: fakeCreatedMessage.conversationId,
        conversationCreatedAt: fakeConversation.createdAt.toISOString(),
      })
      const serialized = JSON.stringify(payload)
      expect(serialized).not.toContain("84901234567")
      expect(serialized).not.toContain("a@example.com")
    })

    test("a failed contact write still records the inbound activity and reports no capture", async () => {
      mockUpdateContactFromMessage.mockRejectedValueOnce(new Error("db down"))

      await receiveWithText("call me 0912345678")

      expect(mockRecordInboundActivity).toHaveBeenCalledTimes(1)
      expect(receivedEvents()[0]?.[1].contactInfoCapture).toBeUndefined()
    })

    test("carries a single kind when only one was extracted", async () => {
      mockUpdateContactFromMessage.mockResolvedValueOnce({
        email: "a@example.com",
      })

      await receiveWithText("a@example.com")

      expect(receivedEvents()[0]?.[1].contactInfoCapture?.infoTypes).toEqual([
        "email",
      ])
    })

    test("costs the same DB, service and queue calls with or without a phone/email; only the event payload differs", async () => {
      const mocks: Record<string, ReturnType<typeof vi.fn>> = {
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
      }
      const counts = () =>
        Object.fromEntries(
          Object.entries(mocks).map(([name, mock]) => [
            name,
            mock.mock.calls.length,
          ]),
        )

      mockUpdateContactFromMessage.mockResolvedValueOnce({})
      await receiveWithText("just chatting here")
      const withoutInfo = counts()
      const eventWithoutInfo = receivedEvents()[0]?.[1]

      vi.clearAllMocks()
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        lastIncomingMessageAt: null,
        contact: fakeContact,
      })
      mockUpdateContactFromMessage.mockResolvedValueOnce({
        phoneNumber: "+84901234567",
        email: "a@example.com",
      })
      await receiveWithText("0901234567 a@example.com")
      const withInfo = counts()
      const eventWithInfo = receivedEvents()[0]?.[1]

      expect(withInfo).toEqual(withoutInfo)
      expect(mockContactInfoCaptureAdd).not.toHaveBeenCalled()
      expect(eventWithoutInfo.contactInfoCapture).toBeUndefined()
      expect(eventWithInfo.contactInfoCapture).toBeDefined()
      expect({ ...eventWithInfo, contactInfoCapture: undefined }).toEqual({
        ...eventWithoutInfo,
        contactInfoCapture: undefined,
      })
    })

    test("omits the field when nothing was extracted, with the same single extractor call", async () => {
      mockUpdateContactFromMessage.mockResolvedValueOnce({})

      await receiveWithText("just chatting here")

      expect(mockUpdateContactFromMessage).toHaveBeenCalledTimes(1)
      expect(receivedEvents()).toHaveLength(1)
      expect(receivedEvents()[0]?.[1].contactInfoCapture).toBeUndefined()
    })

    test("an extraction failure still saves the message and emits it without the field", async () => {
      mockUpdateContactFromMessage.mockRejectedValueOnce(new Error("db down"))

      await receiveWithText("0901234567")

      expect(receivedEvents()).toHaveLength(1)
      expect(receivedEvents()[0]?.[1].contactInfoCapture).toBeUndefined()
      expect(receivedEvents()[0]?.[1].origin).toBe("inbound")
    })
  })

  describe("outbound webhook event of an echo", () => {
    beforeEach(() => {
      mockHasSubscribers.mockResolvedValue(true)
    })

    afterEach(() => {
      mockHasSubscribers.mockResolvedValue(false)
      mockFindLastByConversation.mockReset()
      mockFindLastByConversation.mockResolvedValue([])
    })

    const receiveEcho = async () => {
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          messageType: "outgoing",
          attachments: [],
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })
      mockCreateOrUpdate.mockResolvedValue({
        message: { ...fakeCreatedMessage, messageType: "outgoing" },
        isNew: true,
      })
      const received = await receiveMessage(baseProps)
      await received?.recordWebhookEvent()
    }

    test("an echo no own send matches is announced as message_sent from `external`", async () => {
      mockFindLastByConversation.mockResolvedValue([])

      await receiveEcho()

      expect(mockRecordWebhookBestEffort).toHaveBeenCalledTimes(1)
      expect(mockRecordWebhookBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "sent",
          sender: { type: "external", userId: null },
        }),
      )
    })

    test("an echo of our own send whose row already has a provider id is not announced", async () => {
      mockFindLastByConversation.mockResolvedValue([
        {
          id: "msg-own-send",
          sourceId: "provider-id",
          text: fakeCreatedMessage.text,
        },
      ])

      await receiveEcho()

      expect(mockRecordWebhookBestEffort).not.toHaveBeenCalled()
    })

    test("an echo whose own-send match throws is not announced", async () => {
      mockFindLastByConversation.mockRejectedValue(new Error("db down"))

      await receiveEcho()

      expect(mockRecordWebhookBestEffort).not.toHaveBeenCalled()
    })

    test("reads nothing extra when no webhook listens to message_sent", async () => {
      mockHasSubscribers.mockResolvedValueOnce(false)
      mockFindLastByConversation.mockResolvedValue([])

      await receiveEcho()

      expect(mockRecordWebhookBestEffort).not.toHaveBeenCalled()
    })
  })

  test("marks a new outgoing echo read when no recent outgoing row matches", async () => {
    mockFindLastByConversation.mockResolvedValueOnce([])
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockContactUnblockIfBlocked).not.toHaveBeenCalled()
    expect(mockRecordInboundActivity).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      tracking: {
        firstInteractionAt: fakeCreatedMessage.createdAt,
        lastMessageAt: fakeCreatedMessage.createdAt,
      },
      contactLocation: null,
      referralEventKey: fakeCreatedMessage.sourceId,
      at: fakeCreatedMessage.createdAt,
      // Native-app echo closes the waiting window as an external human reply.
      isExternalHumanEcho: true,
    })
    expect(mockRecordInboundActivity).not.toHaveBeenCalledWith(
      expect.objectContaining({
        tracking: expect.objectContaining({
          lastIncomingMessageAt: expect.any(Date),
        }),
      }),
    )
    expect(mockRecordInboundActivity).not.toHaveBeenCalledWith(
      expect.objectContaining({ contactRepliedAt: expect.any(Date) }),
    )
    // An outgoing webhook echo (e.g. an agent's native-app reply synced back
    // in) is not a genuine contact-authored message, so it must not carry the
    // `origin: "inbound"` discriminant the ads-conversion contactReplied
    // listener keys off of.
    expect(mockEmit).toHaveBeenCalledWith(
      "message:received",
      expect.not.objectContaining({ origin: "inbound" }),
    )
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: fakeCreatedMessage.createdAt,
    })
    expect(mockBroadcast).toHaveBeenCalledWith("ws-1", {
      eventType: "messageCreated",
      data: expect.objectContaining({
        id: fakeCreatedMessage.id,
        messageType: "outgoing",
      }),
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("keeps the conversation unread for a Business-AI standby reply (records activity, no mark-read)", async () => {
    mockFindLastByConversation.mockResolvedValueOnce([])
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      // Business AI reply arriving on standby.
      threadControl: { delivery: "standby", ownerRole: "ai_agent" },
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await receiveMessage(baseProps)

    // Activity is still recorded, but the conversation stays unread so a human
    // agent is nudged to monitor the AI (Integration Guide §5.3).
    expect(mockRecordInboundActivity).toHaveBeenCalled()
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  describe("outgoing echo and the human reply window", () => {
    const mockEcho = (extra: Record<string, unknown>) => {
      mockFindLastByConversation.mockResolvedValueOnce([])
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        contact: fakeContact,
      })
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          messageType: "outgoing",
          attachments: [],
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        ...extra,
      })
      mockCreateOrUpdate.mockResolvedValue({
        message: { ...fakeCreatedMessage, messageType: "outgoing" },
        isNew: true,
      })
    }

    test("a first-party native-app echo closes the window", async () => {
      mockEcho({ echoOrigin: "firstParty" })

      await receiveMessage(baseProps)

      expect(mockRecordInboundActivity).toHaveBeenCalledWith(
        expect.objectContaining({ isExternalHumanEcho: true }),
      )
    })

    test("a Business-AI standby echo (keepUnread) does not close the window", async () => {
      mockEcho({
        threadControl: { delivery: "standby", ownerRole: "ai_agent" },
      })

      await receiveMessage(baseProps)

      expect(mockRecordInboundActivity).toHaveBeenCalledWith(
        expect.objectContaining({ isExternalHumanEcho: false }),
      )
    })

    test("a third-party app echo does not close the window", async () => {
      mockEcho({ echoOrigin: "thirdParty" })

      await receiveMessage(baseProps)

      expect(mockRecordInboundActivity).toHaveBeenCalledWith(
        expect.objectContaining({ isExternalHumanEcho: false }),
      )
    })
  })

  describe("reopening an archived conversation", () => {
    const stage = (overrides: { messageType?: string; isNew?: boolean }) => {
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          messageType: overrides.messageType ?? "incoming",
          attachments: [],
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })
      mockCreateOrUpdate.mockResolvedValue({
        message: {
          ...fakeCreatedMessage,
          messageType: overrides.messageType ?? "incoming",
        },
        isNew: overrides.isNew ?? true,
      })
    }

    test("a new contact message goes through the one reopen rule with the conversation and the message time", async () => {
      stage({})

      await receiveMessage(baseProps)

      expect(mockReopenOnContactMessage).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        conversation: { id: fakeConversation.id, archivedAt: null },
        messageCreatedAt: fakeCreatedMessage.createdAt,
        messageDatedByPlatform: false,
        triggerContext: expect.objectContaining({
          triggerHandler: "received-message",
        }),
      })
    })

    test("decides on the archivedAt the activity write observed, not the handler's early snapshot", async () => {
      stage({})
      // The snapshot the handler loaded is an OLD archive; the write saw a
      // later one, made after the message row was built.
      const snapshotArchivedAt = new Date(
        fakeCreatedMessage.createdAt.getTime() - 60_000,
      )
      const observedArchivedAt = new Date(
        fakeCreatedMessage.createdAt.getTime() + 500,
      )
      mockRecordInboundActivity.mockResolvedValueOnce({
        trackingInvalidation: null,
        archivedAt: observedArchivedAt,
      })

      await receiveMessage({
        ...baseProps,
        conversation: { ...fakeConversation, archivedAt: snapshotArchivedAt },
      })

      // Archived after the row was built (observedArchivedAt > createdAt): the
      // DM is still handed to the reopen rule, which skips the date guard.
      expect(mockReopenOnContactMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          conversation: {
            id: fakeConversation.id,
            archivedAt: observedArchivedAt,
          },
          messageCreatedAt: fakeCreatedMessage.createdAt,
          messageDatedByPlatform: false,
        }),
      )
    })

    test("runs activity, then reopen, then realtime, then message:received", async () => {
      stage({})
      const order: string[] = []
      mockRecordInboundActivity.mockImplementationOnce(() => {
        order.push("activity")
        return Promise.resolve({ trackingInvalidation: null, archivedAt: null })
      })
      mockReopenOnContactMessage.mockImplementationOnce(() => {
        order.push("reopen")
        return Promise.resolve()
      })
      mockBroadcast.mockImplementation(
        (_workspaceId: string, event: { eventType?: string }) => {
          if (event.eventType === "messageCreated") {
            order.push("realtime")
          }
          return Promise.resolve()
        },
      )
      mockEmit.mockImplementation((event: string) => {
        if (event === "message:received") {
          order.push("message:received")
        }
      })

      await receiveMessage(baseProps)

      expect(order).toEqual([
        "activity",
        "reopen",
        "realtime",
        "message:received",
      ])
    })

    test("a replayed comment is dated by the platform: the reopen rule keeps its date guard", async () => {
      await receiveComment({
        integrationType: "instagram",
        integrationIdentifier: "inbox-1",
        replay: { automationId: "automation-9" },
        commentData: {
          commentId: "comment-reopen-replay",
          fromId: "commenter-1",
          fromName: "Commenter",
          message: "hello",
          postId: "post-1",
          createdTime: 1_700_000_000,
        },
      })

      expect(mockReopenOnContactMessage).toHaveBeenCalledWith(
        expect.objectContaining({ messageDatedByPlatform: true }),
      )
    })

    test("a live comment is dated by this worker: no date guard", async () => {
      await receiveComment({
        integrationType: "instagram",
        integrationIdentifier: "inbox-1",
        commentData: {
          commentId: "comment-reopen-live",
          fromId: "commenter-1",
          fromName: "Commenter",
          message: "hello",
          postId: "post-1",
          createdTime: 0,
        },
      })

      expect(mockReopenOnContactMessage).toHaveBeenCalledWith(
        expect.objectContaining({ messageDatedByPlatform: false }),
      )
    })

    test("a redelivered message does not reopen", async () => {
      stage({ isNew: false })

      await receiveMessage(baseProps)

      expect(mockReopenOnContactMessage).not.toHaveBeenCalled()
    })

    test.each([
      ["an outgoing echo", "outgoing"],
      ["an activity row", "activity"],
    ])("%s does not reopen", async (_name, messageType) => {
      stage({ messageType })

      await receiveMessage(baseProps)

      expect(mockReopenOnContactMessage).not.toHaveBeenCalled()
    })

    test("a new comment goes through the same rule", async () => {
      await receiveComment({
        integrationType: "instagram",
        integrationIdentifier: "inbox-1",
        commentData: {
          commentId: "comment-reopen-1",
          fromId: "commenter-1",
          fromName: "Commenter",
          message: "hello",
          postId: "post-1",
          createdTime: 0,
        },
      })

      expect(mockReopenOnContactMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          messageCreatedAt: fakeCreatedMessage.createdAt,
        }),
      )
    })
  })

  test("logs and swallows mark-read failures for outgoing echoes", async () => {
    const error = new Error("database unavailable")
    mockFindLastByConversation.mockResolvedValueOnce([])
    mockMarkReadByOutbound.mockRejectedValueOnce(error)
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await expect(receiveMessage(baseProps)).resolves.toBeDefined()

    expect(logger.warn).toHaveBeenCalledWith(
      {
        err: error,
        workspaceId: "ws-1",
        conversationId: "conv-1",
        inboxId: "inbox-1",
        readAt: fakeCreatedMessage.createdAt,
      },
      "markReadByOutbound after an outgoing echo failed",
    )
  })

  test("treats matching text with a provider source id as a native outgoing echo", async () => {
    mockFindLastByConversation.mockResolvedValue([
      {
        id: "msg-native-send",
        sourceId: "provider-message-id",
        text: fakeCreatedMessage.text,
      },
    ])
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).toHaveBeenCalledTimes(1)
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: fakeCreatedMessage.createdAt,
    })
    expect(mockBroadcast).toHaveBeenCalledWith("ws-1", {
      eventType: "messageCreated",
      data: expect.objectContaining({
        id: fakeCreatedMessage.id,
        messageType: "outgoing",
      }),
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("skips activity and mark-read for a pending own media send with the same attachment types", async () => {
    mockFindLastByConversation.mockResolvedValue([
      {
        id: "msg-media-send",
        sourceId: null,
        text: null,
        attachments: [{ fileType: "image" }],
      },
    ])
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        text: undefined,
        contentType: "image",
        attachments: [{ url: "https://cdn.example/echo.jpg", type: "image" }],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      result: {
        ...fakeCreatedMessage,
        messageType: "outgoing",
        text: null,
        contentType: "image",
        attachments: [{ fileType: "image" }],
      },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).not.toHaveBeenCalled()
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
    expect(mockBroadcast).not.toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({ eventType: "messageCreated" }),
    )
  })

  test("treats a media echo whose attachment types differ from the pending own send as native", async () => {
    mockFindLastByConversation.mockResolvedValue([
      {
        id: "msg-media-send",
        sourceId: null,
        text: null,
        attachments: [{ fileType: "video" }],
      },
    ])
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        text: undefined,
        contentType: "image",
        attachments: [{ url: "https://cdn.example/echo.jpg", type: "image" }],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      result: {
        ...fakeCreatedMessage,
        messageType: "outgoing",
        text: null,
        contentType: "image",
        attachments: [{ fileType: "image" }],
      },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).toHaveBeenCalledTimes(1)
    expect(mockMarkReadByOutbound).toHaveBeenCalledTimes(1)
  })

  test("treats matching null text without attachments as a native outgoing echo", async () => {
    mockFindLastByConversation.mockResolvedValue([
      { id: "msg-media-send", sourceId: null, text: null, attachments: [] },
    ])
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        text: undefined,
        contentType: "image",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: {
        ...fakeCreatedMessage,
        messageType: "outgoing",
        text: null,
        contentType: "image",
      },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).toHaveBeenCalledTimes(1)
    expect(mockMarkReadByOutbound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: fakeCreatedMessage.createdAt,
    })
  })

  test("skips activity and mark-read for matching text with no provider source id", async () => {
    const matchingOwnSend = {
      id: "msg-chatbotx-send",
      sourceId: null,
      text: fakeCreatedMessage.text,
    }
    mockFindLastByConversation
      .mockResolvedValueOnce([matchingOwnSend])
      .mockResolvedValueOnce([matchingOwnSend])
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.any(String),
        messageType: "outgoing",
      }),
    )
    expect(mockRecordInboundActivity).not.toHaveBeenCalled()
    expect(mockInvalidateTracking).not.toHaveBeenCalled()
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
    expect(mockBroadcast).not.toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({ eventType: "messageCreated" }),
    )
  })

  test("does not mark the conversation read for a duplicate outgoing echo", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: false,
    })

    await receiveMessage(baseProps)

    expect(mockFindLastByConversation).not.toHaveBeenCalled()
    expect(mockRecordInboundActivity).not.toHaveBeenCalled()
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  test("does not mark the conversation read for an outgoing comment echo", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        type: "comment",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: {
        ...fakeCreatedMessage,
        messageType: "outgoing",
        type: "comment",
      },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).toHaveBeenCalledTimes(1)
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
  })

  test("logs a self-send lookup failure, keeps activity, and fails closed on mark-read", async () => {
    const error = new Error("shard unavailable")
    mockFindLastByConversation.mockRejectedValueOnce(error)
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await expect(receiveMessage(baseProps)).resolves.toBeDefined()

    expect(mockRecordInboundActivity).toHaveBeenCalledTimes(1)
    expect(mockMarkReadByOutbound).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        err: error,
        workspaceId: "ws-1",
        conversationId: "conv-1",
        messageId: fakeCreatedMessage.id,
      },
      "Unable to match outgoing echo to an own send",
    )
  })

  test("an inbound story reply records the story id on the contact inbox", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        contentAttributes: {
          type: "story_reply",
          story: { id: "story-1", url: "https://example.com/story-1" },
        },
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        tracking: expect.objectContaining({ lastStoryId: "story-1" }),
      }),
    )
  })

  test("an inbound story reply with a blank story id leaves the stored story id alone", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        contentAttributes: {
          type: "story_reply",
          story: { id: "", url: "https://example.com/story-1" },
        },
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })

    await receiveMessage(baseProps)

    const [{ tracking }] = mockRecordInboundActivity.mock.calls[0] as [
      { tracking: Record<string, unknown> },
    ]
    expect(tracking).not.toHaveProperty("lastStoryId")
  })

  test("an agent's outgoing story-reply echo does not overwrite the story id", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        contentAttributes: {
          type: "story_reply",
          story: { id: "story-1", url: "https://example.com/story-1" },
        },
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await receiveMessage(baseProps)

    const [{ tracking }] = mockRecordInboundActivity.mock.calls[0] as [
      { tracking: Record<string, unknown> },
    ]
    expect(tracking).not.toHaveProperty("lastStoryId")
  })

  test("a plain inbound message leaves the story id untouched", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })

    await receiveMessage(baseProps)

    const [{ tracking }] = mockRecordInboundActivity.mock.calls[0] as [
      { tracking: Record<string, unknown> },
    ]
    expect(tracking).not.toHaveProperty("lastStoryId")
  })

  test("a contact comment also stamps contactRepliedAt on its comment-thread conversation", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, type: "comment", attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        contactRepliedAt: fakeCreatedMessage.createdAt,
      }),
    )
  })

  test("does not flip an outgoing story-reply echo for an already-known contact", async () => {
    // Only a brand-new contact's outgoing story reply is corrected (see the
    // "flips an outgoing story-reply echo..." test in the new-contact
    // describe block). An agent genuinely replying to an existing contact's
    // story via the native Instagram app must stay outgoing — flipping it
    // would make story-reply automation auto-reply to the agent's own
    // message.
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        contentAttributes: {
          type: "story_reply",
          story: { id: "story-1", url: "https://example.com/story-1" },
        },
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, messageType: "outgoing" },
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        messageType: "outgoing",
        senderType: "user",
        senderId: null,
      }),
    )
  })

  test("does NOT update lastMessageAt when isNew=false", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })

    await receiveMessage(baseProps)

    expect(mockRecordInboundActivity).not.toHaveBeenCalled()
    expect(mockUpdateTracking).not.toHaveBeenCalled()
    expect(mockBroadcast).not.toHaveBeenCalled()
  })

  test("does NOT call createMessageRepository when message is null", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: null,
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(result.message).toBeNull()
  })

  test("drops garbage postback action and returns it as null", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: "foreign-postback",
      quickReplyAction: null,
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(result.postbackAction).toBeNull()
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        kind: "postback",
        integrationType: "messenger",
        integrationIdentifier: "inbox-1",
        action: "foreign-postback",
      },
      "Dropping undecodable flow action from channel webhook",
    )
  })

  test("treats a native phone quick reply (payload equals text) as a typed reply, not a bare flow ID", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        text: "8490123456789",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: "8490123456789",
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(result.quickReplyAction).toBeNull()
    expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "quickReply" }),
    )
  })

  test("replaces a shortened Show Hint title with the full value from the payload", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        text: "taubancam171995.1@g…",
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction:
        "GET_USER_DATA_CONTACT_HINT|taubancam171995.1@gmail.com",
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(result.quickReplyAction).toBeNull()
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "taubancam171995.1@gmail.com" }),
    )
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "quickReply" }),
      expect.anything(),
    )
  })

  test("keeps a bare flow ID quick reply whose payload differs from the text", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, text: "Get started", attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: "1234567890123",
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(result.quickReplyAction).toBe("1234567890123")
  })

  test("keeps valid postback action and enqueues the postback flow job", async () => {
    const postbackAction = encodeButtonPayload({ flowId: "42" })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction,
      quickReplyAction: null,
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(result.postbackAction).toBe(postbackAction)
    expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledWith({
      kind: "postback",
      data: expect.objectContaining({ action: postbackAction }),
    })
  })

  describe("a step's Skip button tap", () => {
    const CHALLENGE_ID = "11612473309626368"
    const SKIP_PAYLOAD = `STEP_INPUT_SKIP|${CHALLENGE_ID}`
    const stepChallenge = {
      type: "step",
      data: {
        flowId: "flow-1",
        flowVersionId: "fv-1",
        nodeId: "node-1",
        stepId: "step-1",
        attempts: 1,
        lastAttemptAt: new Date(),
        challengeId: CHALLENGE_ID,
      },
    }

    function skipJob() {
      return mockIntegrationQueueAdd.mock.calls.find(
        ([action]) => action === "resolveStepInput",
      )
    }

    function mockSkipTap(overrides: Record<string, unknown> = {}) {
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, text: "Skip", attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        ...overrides,
      })
    }

    function pendingStepChallengeOnConversation() {
      mockConversationFindOrCreate.mockResolvedValue({
        ...fakeConversation,
        additionalAttributes: { challenge: stepChallenge },
      })
      mockDetectFlowVersion.mockResolvedValue({
        flowVersion: {
          id: "fv-1",
          nodes: [
            {
              id: "node-1",
              data: {
                details: {
                  steps: [
                    {
                      id: "step-1",
                      stepType: "getUserData",
                      skipButtonLabel: "Bỏ qua",
                    },
                  ],
                },
              },
            },
          ],
        },
        useLatestFlowVersion: false,
      })
    }

    test.each([
      [
        "a quick reply (Messenger, Instagram)",
        { quickReplyAction: SKIP_PAYLOAD },
      ],
      [
        "a postback (WhatsApp, Telegram, Zalo, TikTok)",
        { postbackAction: SKIP_PAYLOAD },
      ],
    ])("%s is resolved by its own job, not as a flow action", async (_label, tap) => {
      mockSkipTap(tap)

      const result = await receiveMessage(baseProps)

      expect(result.stepInputSkipHandled).toBe(true)
      expect(result.postbackAction).toBeNull()
      expect(result.quickReplyAction).toBeNull()
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.anything(),
        "Dropping undecodable flow action from channel webhook",
      )
      expect(skipJob()).toEqual([
        "resolveStepInput",
        {
          type: "resolveStepInput",
          data: {
            conversationId: "conv-1",
            contactInboxId: expect.any(String),
            challengeId: CHALLENGE_ID,
            reason: "user_skipped",
            messageId: fakeCreatedMessage.id,
            messageCreatedAt: fakeCreatedMessage.createdAt,
          },
        },
        // Active-only dedup, never a fixed jobId.
        { deduplication: { id: `step-input-conv-1-${CHALLENGE_ID}` } },
      ])
    })

    test("a workspace that is no longer active resolves nothing, but the text is still not routed as a reply", async () => {
      mockWorkspaceIsActiveNow.mockReturnValue(false)
      mockSkipTap({ postbackAction: SKIP_PAYLOAD })

      const result = await receiveMessage(baseProps)

      expect(skipJob()).toBeUndefined()
      expect(result.stepInputSkipHandled).toBe(true)
    })

    test("a standby (listen-only) delivery resolves nothing", async () => {
      mockSkipTap({
        postbackAction: SKIP_PAYLOAD,
        threadControl: { delivery: "standby", ownerRole: "ai_agent" },
      })

      const result = await receiveMessage(baseProps)

      expect(skipJob()).toBeUndefined()
      expect(result.suppressAutomation).toBe(true)
    })

    test("a redelivered tap (message already stored) still enqueues the idempotent resolution, so a first failed enqueue is recoverable", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })
      mockSkipTap({ postbackAction: SKIP_PAYLOAD })

      await receiveMessage(baseProps)

      // Safe to repeat: the dedup id collapses it while a job is active and
      // the challenge claim settles it once. No flow action is re-run.
      expect(skipJob()).toBeDefined()
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
    })

    test("a failed enqueue fails the job so the webhook is retried, and the retry then enqueues it", async () => {
      mockSkipTap({ postbackAction: SKIP_PAYLOAD })
      mockIntegrationQueueAdd.mockRejectedValueOnce(new Error("redis down"))

      await expect(receiveMessage(baseProps)).rejects.toThrow("redis down")

      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })
      mockIntegrationQueueAdd.mockClear()
      await receiveMessage(baseProps)

      expect(skipJob()).toBeDefined()
    })

    test.each([
      ["a non-numeric id", "STEP_INPUT_SKIP|abc"],
      ["an oversized id", "STEP_INPUT_SKIP|99999999999999999999"],
    ])("%s is dropped like any undecodable payload", async (_label, payload) => {
      mockSkipTap({ postbackAction: payload })

      const result = await receiveMessage(baseProps)

      expect(result.stepInputSkipHandled).toBe(false)
      expect(result.postbackAction).toBeNull()
      expect(skipJob()).toBeUndefined()
    })

    test("a channel that sends the button title keeps it and reads no flow", async () => {
      pendingStepChallengeOnConversation()
      mockDetectFlowVersion.mockClear()
      mockSkipTap({ postbackAction: SKIP_PAYLOAD, buttonTitle: "Skip" })

      await receiveMessage(baseProps)

      expect(mockDetectFlowVersion).not.toHaveBeenCalled()
      expect(mockCreateOrUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Skip" }),
      )
    })

    test.each([
      ["Telegram (bare payload as text)", "telegram", SKIP_PAYLOAD],
      ["Zalo (prefixed payload as text)", "zalo", `postback_${SKIP_PAYLOAD}`],
    ])("%s is stored with the label the contact pressed", async (_label, integrationType, text) => {
      pendingStepChallengeOnConversation()
      mockSkipTap({
        postbackAction: SKIP_PAYLOAD,
        message: { ...baseIncomingMessage, text, attachments: [] },
      })

      await receiveMessage({ ...baseProps, integrationType })

      expect(mockCreateOrUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Bỏ qua" }),
      )
      expect(skipJob()).toBeDefined()
    })

    test("keeps the raw text, without failing the save, when the challenge or flow is gone", async () => {
      mockDetectFlowVersion.mockRejectedValue(
        new Error("FlowVersion not found"),
      )
      mockConversationFindOrCreate.mockResolvedValue({
        ...fakeConversation,
        additionalAttributes: { challenge: stepChallenge },
      })
      mockSkipTap({
        postbackAction: SKIP_PAYLOAD,
        message: {
          ...baseIncomingMessage,
          text: SKIP_PAYLOAD,
          attachments: [],
        },
      })

      await receiveMessage({ ...baseProps, integrationType: "telegram" })

      expect(mockCreateOrUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ text: SKIP_PAYLOAD }),
      )
      expect(skipJob()).toBeDefined()
    })
  })

  describe("a form response carrying uploaded files", () => {
    const FILE_PATH = "public/whatsapp/ws-1/int-1/2026/10/06/111-pass.pdf"
    const flowResponse = {
      flow_token: "token",
      docs: [{ id: "111", file_name: "Pass.pdf" }],
    }
    const storedFile = {
      status: "stored",
      mediaId: "111",
      fileName: "Pass.pdf",
      mimeType: "application/pdf",
      size: 10,
    }
    const failedFile = {
      status: "failed",
      mediaId: "111",
      fileName: "Pass.pdf",
      mimeType: "application/pdf",
      reason: "download_failed",
    }
    const flowResponseAttributes = (files?: Record<string, unknown>) => ({
      type: "whatsapp_flow_response",
      name: "flow",
      flowResponse,
      flowToken: "token",
      decoded: null,
      ...(files ? { files } : {}),
    })
    const storedAttachment = {
      id: "att-1",
      sourceId: "111",
      originPath: FILE_PATH,
      createdAt: new Date(),
      messageCreatedAt: new Date(),
    }
    const expectedFlowFiles = {
      docs: [
        {
          mediaId: "111",
          fileName: "Pass.pdf",
          mimeType: "application/pdf",
          size: 10,
          url: `https://files.example.test/${FILE_PATH}`,
        },
      ],
    }
    const postbackAction = encodeButtonPayload({ flowId: "42", buttonId: "7" })

    const incomingAttachment = {
      sourceId: "111",
      fileType: "file",
      mimeType: "application/pdf",
      originPath: FILE_PATH,
      size: 10,
      name: "Pass.pdf",
    }

    /** The delivery the channel parsed, with the attachments it stored. */
    const deliver = (
      files: Record<string, unknown> | undefined,
      options: {
        attachments?: unknown[]
        action?: Record<string, unknown>
      } = {},
    ) =>
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          text: "Sent",
          contentAttributes: flowResponseAttributes(files),
          attachments: options.attachments ?? [],
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        ...(options.action ?? { postbackAction }),
      })

    /**
     * The saved copy the repository returns. A delivery with attachments is
     * saved with them (rows included); one without goes through the plain
     * upsert, which returns the row without its attachments.
     */
    const saved = (
      files: Record<string, unknown> | undefined,
      attachments: unknown[],
    ) => {
      const message = {
        ...fakeCreatedMessage,
        contentAttributes: flowResponseAttributes(files),
      }
      mockCreateOrUpdateWithAttachments.mockResolvedValue({
        result: { ...message, attachments },
        isNew: true,
      })
      mockCreateOrUpdate.mockResolvedValue({ message, isNew: true })
    }

    const postbackPayload = () =>
      (
        mockAutomatedResponseEnqueueFlowAction.mock.calls.at(-1)?.[0] as {
          data: { payload: unknown }
        }
      ).data.payload

    test("the postback job carries the saved files with their public URLs", async () => {
      deliver({ docs: [storedFile] }, { attachments: [incomingAttachment] })
      saved({ docs: [storedFile] }, [storedAttachment])

      await receiveMessage(baseProps)

      expect(postbackPayload()).toEqual({
        waFlowResponse: flowResponse,
        flowFiles: expectedFlowFiles,
      })
      expect(mockFindMessageWithAttachments).not.toHaveBeenCalled()
    })

    test("the template-button job carries them too", async () => {
      deliver(
        { docs: [storedFile] },
        {
          attachments: [incomingAttachment],
          action: { templateFlowToken: "template-token" },
        },
      )
      saved({ docs: [storedFile] }, [storedAttachment])

      await receiveMessage(baseProps)

      expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
        "captureTemplateFlowResponse",
        expect.objectContaining({
          data: expect.objectContaining({
            templateFlowToken: "template-token",
            flowResponse,
            flowFiles: expectedFlowFiles,
          }),
        }),
        { jobId: "template-flow-response-msg-created" },
      )
    })

    /** A copy stored by an earlier delivery: the upsert finds it, `isNew` false. */
    const savedEarlier = (
      files: Record<string, unknown>,
      extraAttributes: Record<string, unknown> = {},
    ) => {
      const message = {
        ...fakeCreatedMessage,
        contentAttributes: {
          ...flowResponseAttributes(files),
          ...extraAttributes,
        },
      }
      mockCreateOrUpdateWithAttachments.mockResolvedValue({
        result: { ...message, attachments: [] },
        isNew: false,
      })
      mockCreateOrUpdate.mockResolvedValue({ message, isNew: false })
    }

    test("a plain redelivery of a stored response enqueues nothing again", async () => {
      deliver({ docs: [storedFile] })
      savedEarlier({ docs: [storedFile] })

      await receiveMessage(baseProps)

      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
    })

    test("the saved copy decides: the owner delivery of a standby copy keeps its stored files", async () => {
      // The standby copy saved earlier has the file; this owner delivery could
      // not download it again. The saved row comes back without attachments.
      deliver(
        { docs: [failedFile] },
        { action: { postbackAction, threadControl: { delivery: "owner" } } },
      )
      savedEarlier({ docs: [storedFile] }, { threadControlDelivery: "standby" })
      mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
      mockFindMessageWithAttachments.mockResolvedValueOnce({
        ...fakeCreatedMessage,
        attachments: [storedAttachment],
      })

      await receiveMessage(baseProps)

      expect(mockFindMessageWithAttachments).toHaveBeenCalledWith({
        id: fakeCreatedMessage.id,
        createdAt: fakeCreatedMessage.createdAt,
        conversationId: "conv-1",
        workspaceId: "ws-1",
      })
      expect(postbackPayload()).toEqual({
        waFlowResponse: flowResponse,
        flowFiles: expectedFlowFiles,
      })
    })

    test("a file that could not be kept leaves its answer empty, not raw, without a lookup", async () => {
      deliver({ docs: [failedFile] })
      saved({ docs: [failedFile] }, [])

      await receiveMessage(baseProps)

      expect(postbackPayload()).toEqual({
        waFlowResponse: flowResponse,
        flowFiles: { docs: [] },
      })
      expect(mockFindMessageWithAttachments).not.toHaveBeenCalled()
    })

    test("a response without files adds no file field to the job", async () => {
      deliver(undefined)
      saved(undefined, [])

      await receiveMessage(baseProps)

      expect(postbackPayload()).toEqual({ waFlowResponse: flowResponse })
      expect(mockFindMessageWithAttachments).not.toHaveBeenCalled()
    })
  })

  test("replaces a raw postback payload echo with the flow button label", async () => {
    const postbackAction = encodeButtonPayload({ flowId: "42", buttonId: "77" })
    mockDetectFlowVersion.mockResolvedValue({
      flowVersion: {
        id: "fv-1",
        nodes: [
          {
            id: "node-1",
            data: {
              details: {
                steps: [
                  {
                    buttons: [
                      {
                        id: "77",
                        label: "Xem sản phẩm",
                        buttonType: "nextStep",
                        beforeStep: null,
                        steps: [],
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
      useLatestFlowVersion: true,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        text: `postback_${postbackAction}`,
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "zalo" })

    expect(mockDetectFlowVersion).toHaveBeenCalledWith({
      flowId: "42",
      flowVersionId: undefined,
      workspaceId: "ws-1",
    })
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Xem sản phẩm" }),
    )
    expect(mockRecordInboundActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        tracking: expect.objectContaining({ lastBtnTitle: "Xem sản phẩm" }),
      }),
    )
    expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledWith({
      kind: "postback",
      data: expect.objectContaining({ action: postbackAction }),
    })
  })

  test("keeps the raw postback text when the flow can no longer be resolved", async () => {
    const postbackAction = encodeButtonPayload({ flowId: "42", buttonId: "77" })
    mockDetectFlowVersion.mockRejectedValue(new Error("FlowVersion not found"))
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        text: `postback_${postbackAction}`,
        attachments: [],
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "zalo" })

    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ text: `postback_${postbackAction}` }),
    )
  })

  test("does not rewrite text when the channel already supplies a button title", async () => {
    const postbackAction = encodeButtonPayload({ flowId: "42", buttonId: "77" })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction,
      quickReplyAction: null,
      buttonTitle: "Nút Messenger",
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockDetectFlowVersion).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "hello" }),
    )
  })

  describe("button tap in the message_received event (D3)", () => {
    const tap = async (overrides: Record<string, unknown>) => {
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        ...overrides,
      })
      const received = await receiveMessage(baseProps)
      await received?.recordWebhookEvent()
    }

    test("a postback tap with a visible title is announced as its title only", async () => {
      await tap({
        postbackAction: encodeButtonPayload({ flowId: "42", buttonId: "77" }),
        buttonTitle: "Nút Messenger",
      })

      expect(mockRecordWebhookStrict).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "received",
          tap: { title: "Nút Messenger" },
        }),
      )
    })

    test("a quick reply tap uses the visible text", async () => {
      await tap({
        quickReplyAction: encodeButtonPayload({ flowId: "42", buttonId: "7" }),
      })

      expect(mockRecordWebhookStrict).toHaveBeenCalledWith(
        expect.objectContaining({ tap: { title: "hello" } }),
      )
    })

    test("a typed message has no tap", async () => {
      await tap({})

      expect(mockRecordWebhookStrict).toHaveBeenCalledWith(
        expect.objectContaining({ event: "received", tap: undefined }),
      )
    })
  })

  describe("template button clicks", () => {
    const FLOW_ID = "11612473309626368"
    const BUTTON_ID = "11612473309626370"
    const BROADCAST_ID = "11612473309626380"
    const SEQUENCE_STEP_ID = "11612473309626381"
    const COMMENT_AUTOMATION_ID = "11612473309626382"
    const THREAD_TIME = new Date("2026-09-29T09:00:00.000Z")
    const CLICK_REPORT_FAILED =
      "Could not report a button click; the tap is not counted"
    const standbyCopy = {
      ...fakeCreatedMessage,
      contentAttributes: { threadControlDelivery: "standby" },
    }
    const flowResponse = { screen_0_choice: "yes" }

    const sources = {
      broadcast: { broadcastId: BROADCAST_ID },
      "sequence step": { sequenceStepId: SEQUENCE_STEP_ID },
      "comment automation": { commentAutomationId: COMMENT_AUTOMATION_ID },
    } as const

    const flowlessOf = (source: Record<string, string>) =>
      encodeButtonPayload({ flowId: "", buttonId: BUTTON_ID, ...source })
    const flowActionOf = (source: Record<string, string>) =>
      encodeButtonPayload({ flowId: FLOW_ID, buttonId: BUTTON_ID, ...source })

    const clickEvents = () =>
      mockEmit.mock.calls.filter(([type]) => type === "flow:clicked")

    /** Only the click report fails; the other events of the job still go out. */
    const failClickReport = () =>
      mockEmit.mockImplementation((type: string) =>
        type === "flow:clicked"
          ? Promise.reject(new Error("redis down"))
          : Promise.resolve(undefined),
      )

    const deliver = (
      overrides: Record<string, unknown> = {},
      message: Record<string, unknown> = {},
    ) =>
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          text: "Interested",
          attachments: [],
          ...message,
        },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        buttonTitle: "Interested",
        ...overrides,
      })

    const expectedClick = (
      source: Record<string, string>,
      clickType = "button",
    ) => [
      "flow:clicked",
      {
        context: {
          workspaceId: "ws-1",
          contactId: "contact-1",
          conversationId: "conv-1",
          channel: "messenger",
          contactInboxId: "ci-1",
        },
        action: { sequenceStepId: "", clickType, ...source },
        occurredAt: expect.any(Date),
      },
    ]

    beforeEach(() => {
      mockAutomatedResponseEnqueueFlowAction.mockReset()
      mockAutomatedResponseEnqueueFlowAction.mockResolvedValue(undefined)
      mockPromoteStandbyDelivery.mockReset()
      mockPromoteStandbyDelivery.mockResolvedValue(false)
    })

    test.each(
      Object.entries(sources),
    )("a tap on a button the Messenger sender wrote for a %s with no active flow is counted", async (_source, source) => {
      const [button] = extractMessengerFlowButtons([
        {
          type: "BUTTONS",
          buttons: [
            { type: "POSTBACK", text: "Interested", payload: "reply_{{1}}" },
          ],
        },
      ])
      const [parameter] =
        buildMessengerTemplateComponents({}, "POSITIONAL", {
          flowId: "",
          flowButtons: [button],
          metadata: source,
        })[0]?.parameters ?? []
      const sentPayload = (parameter as { payload: string }).payload
      deliver({ postbackAction: sentPayload })

      await receiveMessage(baseProps)

      expect(clickEvents()).toEqual([expectedClick(source)])
    })

    describe("a quick reply the WhatsApp sender wrote", () => {
      const quickReplyTemplate = [
        {
          type: "BUTTONS",
          buttons: [
            { type: "URL", text: "Mở", url: "https://example.com" },
            { type: "QUICK_REPLY", text: "Interested" },
          ],
        },
        {
          type: "CAROUSEL",
          cards: [
            {
              card_index: 0,
              components: [
                {
                  type: "BUTTONS",
                  buttons: [{ type: "QUICK_REPLY", text: "Interested" }],
                },
              ],
            },
          ],
        },
      ] as never

      /** The payloads the sender put on the template's reply buttons, as Meta echoes them back. */
      const sentPayloads = (source: Record<string, string>) => {
        const params = addQuickReplySourcePayloads({
          params: { carousel: [{ card_index: 0 }] },
          components: quickReplyTemplate,
          metadata: source,
        })
        const [message] = [
          ...convertFlowStepWaTemplate({
            data: {
              flowId: "",
              metadata: source,
              step: {
                id: FLOW_ID,
                template: { name: "promo", language: "vi", params },
              },
            },
            ctx: {},
          } as never),
        ]
        const components = (
          message as {
            template: {
              components: {
                type: string
                parameters?: { payload?: string }[]
                cards?: {
                  components: { parameters: { payload?: string }[] }[]
                }[]
              }[]
            }
          }
        ).template.components
        return {
          topLevel: components.find(({ type }) => type === "button")
            ?.parameters?.[0]?.payload,
          card: components.find(({ type }) => type === "carousel")?.cards?.[0]
            ?.components[0]?.parameters[0]?.payload,
        }
      }

      test.each(
        Object.entries(sources),
      )("counts a tap on the %s's button once", async (_source, source) => {
        const { topLevel } = sentPayloads(source)
        deliver({
          postbackAction: readTemplateButtonReply({
            payload: topLevel as string,
            text: "Interested",
          }).postbackAction,
        })

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([expectedClick(source)])
      })

      test("counts a tap on a carousel card's button", async () => {
        const { card } = sentPayloads(sources.broadcast)
        deliver({
          postbackAction: readTemplateButtonReply({
            payload: card as string,
            text: "Interested",
          }).postbackAction,
        })

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([expectedClick(sources.broadcast)])
      })
    })

    describe("a tap that names its send but no flow", () => {
      test.each(
        Object.entries(sources),
      )("credits its %s once, to the contact inbox it came from", async (_source, source) => {
        deliver({ postbackAction: flowlessOf(source) })

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([expectedClick(source)])
      })

      test("a quick reply is reported as a quick reply", async () => {
        deliver({ quickReplyAction: flowlessOf(sources.broadcast) })

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([
          expectedClick(sources.broadcast, "quick_reply"),
        ])
      })

      test("still routes as a plain message: no flow job, no tap announced, no warning", async () => {
        deliver({ postbackAction: flowlessOf(sources.broadcast) })

        const result = await receiveMessage(baseProps)
        await result?.recordWebhookEvent()

        // Both stay null, so the caller routes the label like any typed
        // message: keywords and AI answer, or nothing does, exactly as before.
        expect(result?.postbackAction).toBeNull()
        expect(result?.quickReplyAction).toBeNull()
        expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
        expect(mockRecordWebhookStrict).toHaveBeenCalledWith(
          expect.objectContaining({ event: "received", tap: undefined }),
        )
        expect(logger.warn).not.toHaveBeenCalledWith(
          expect.anything(),
          "Dropping undecodable flow action from channel webhook",
        )
        expect(mockCreateOrUpdate).toHaveBeenCalledWith(
          expect.objectContaining({ text: "Interested" }),
        )
      })

      test("a failed click report still routes the tap as a message", async () => {
        deliver({ postbackAction: flowlessOf(sources.broadcast) })
        failClickReport()

        const result = await receiveMessage(baseProps)

        expect(result?.message).not.toBeNull()
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ err: expect.any(Error) }),
          CLICK_REPORT_FAILED,
        )
      })

      test("a redelivered webhook counts nothing again", async () => {
        deliver({ postbackAction: flowlessOf(sources.broadcast) })
        mockCreateOrUpdate.mockResolvedValue({
          message: fakeCreatedMessage,
          isNew: false,
        })

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([])
      })

      test("an outgoing copy of the message is not a tap", async () => {
        deliver(
          { postbackAction: flowlessOf(sources.broadcast) },
          { messageType: "outgoing" },
        )

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([])
      })

      test("a standby copy counts nothing; the owner delivery that promotes it counts once", async () => {
        deliver({
          postbackAction: flowlessOf(sources.broadcast),
          threadControl: { delivery: "standby", occurredAt: THREAD_TIME },
        })
        await receiveMessage(baseProps)
        expect(clickEvents()).toEqual([])

        deliver({
          postbackAction: flowlessOf(sources.broadcast),
          threadControl: { delivery: "owner", occurredAt: THREAD_TIME },
        })
        mockCreateOrUpdate.mockResolvedValue({
          message: standbyCopy,
          isNew: false,
        })
        mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
        await receiveMessage(baseProps)
        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([expectedClick(sources.broadcast)])
      })
    })

    test("an ad payload (bare flow id) counts nothing here and still starts its flow", async () => {
      deliver({ quickReplyAction: FLOW_ID })

      await receiveMessage(baseProps)

      expect(clickEvents()).toEqual([])
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledOnce()
    })

    test("a source that is not an id counts nothing and is dropped as before", async () => {
      deliver({ postbackAction: "::1:abc" })

      await receiveMessage(baseProps)

      expect(clickEvents()).toEqual([])
      expect(logger.warn).toHaveBeenCalledWith(
        expect.anything(),
        "Dropping undecodable flow action from channel webhook",
      )
    })

    describe("a tap bound to a flow", () => {
      test.each(
        Object.entries(sources),
      )("is counted by the flow job, never here, when automation runs (%s)", async (_source, source) => {
        deliver({ postbackAction: flowActionOf(source) })

        await receiveMessage(baseProps)

        expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledOnce()
        expect(clickEvents()).toEqual([])
      })

      describe("in an inactive workspace, where no flow job runs", () => {
        beforeEach(() => {
          mockWorkspaceIsActiveNow.mockReturnValue(false)
        })

        test.each(
          Object.entries(sources),
        )("is counted here, once (%s)", async (_source, source) => {
          deliver({ postbackAction: flowActionOf(source) })

          await receiveMessage(baseProps)

          expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
          expect(clickEvents()).toEqual([expectedClick(source)])
        })

        test("a quick reply is counted as a quick reply", async () => {
          deliver({ quickReplyAction: flowActionOf(sources.broadcast) })

          await receiveMessage(baseProps)

          expect(clickEvents()).toEqual([
            expectedClick(sources.broadcast, "quick_reply"),
          ])
        })

        test("a flow action that names no source counts nothing", async () => {
          deliver({ postbackAction: flowActionOf({}) })

          await receiveMessage(baseProps)

          expect(clickEvents()).toEqual([])
        })

        test("a tap with no flow is counted once and sends no reply", async () => {
          deliver({ postbackAction: flowlessOf(sources.broadcast) })

          await receiveMessage(baseProps)

          expect(clickEvents()).toEqual([expectedClick(sources.broadcast)])
          expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
          expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
        })
      })

      test("is not counted for a standby copy", async () => {
        deliver({
          postbackAction: flowActionOf(sources.broadcast),
          threadControl: { delivery: "standby", occurredAt: THREAD_TIME },
        })

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([])
      })

      test("a redelivered webhook counts nothing again", async () => {
        mockWorkspaceIsActiveNow.mockReturnValue(false)
        deliver({ postbackAction: flowActionOf(sources.broadcast) })
        mockCreateOrUpdate.mockResolvedValue({
          message: fakeCreatedMessage,
          isNew: false,
        })

        await receiveMessage(baseProps)

        expect(clickEvents()).toEqual([])
      })
    })

    describe("a WhatsApp Flow submission", () => {
      const whatsappProps = { ...baseProps, integrationType: "whatsapp" }
      const broadcastToken = encodeTemplateFlowToken({
        origin: TemplateFlowOrigin.Broadcast,
        broadcastId: BROADCAST_ID,
        buttonIndex: 0,
      })
      const flowStepToken = (source: Record<string, string>) =>
        encodeTemplateFlowToken({
          origin: TemplateFlowOrigin.FlowStep,
          flowId: FLOW_ID,
          stepId: BUTTON_ID,
          buttonIndex: 0,
          ...source,
        })

      const submit = (
        templateFlowToken: string | null,
        overrides: Record<string, unknown> = {},
      ) =>
        deliver(
          { templateFlowToken, ...overrides },
          {
            contentAttributes: {
              type: "whatsapp_flow_response",
              name: "flow",
              flowResponse,
              flowToken: templateFlowToken,
              decoded: null,
            },
          },
        )

      const expectedWhatsappClick = (source: Record<string, string>) => {
        const [type, event] = expectedClick(source) as [
          string,
          { context: Record<string, unknown> },
        ]
        return [
          type,
          { ...event, context: { ...event.context, channel: "whatsapp" } },
        ]
      }

      beforeEach(() => {
        mockFindContactInbox.mockResolvedValue({
          ...fakeContactInbox,
          channel: "whatsapp",
          contact: fakeContact,
        })
      })

      test("of a broadcast template is credited to the broadcast and still captured", async () => {
        submit(broadcastToken)

        await receiveMessage(whatsappProps)

        expect(clickEvents()).toEqual([
          expectedWhatsappClick(sources.broadcast),
        ])
        expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
          "captureTemplateFlowResponse",
          expect.anything(),
          expect.anything(),
        )
      })

      test.each(
        Object.entries(sources),
      )("of a flow step is credited to its %s", async (_source, source) => {
        submit(flowStepToken(source))

        await receiveMessage(whatsappProps)

        expect(clickEvents()).toEqual([expectedWhatsappClick(source)])
      })

      test("of a flow step older than its source ids is not counted", async () => {
        submit(flowStepToken({}))

        await receiveMessage(whatsappProps)

        expect(clickEvents()).toEqual([])
        expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
          "captureTemplateFlowResponse",
          expect.anything(),
          expect.anything(),
        )
      })

      test("without a response, or with a token that is not ours, counts nothing", async () => {
        mockRunChannelHandler.mockResolvedValue({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "psid-123", firstName: "Test" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
          templateFlowToken: broadcastToken,
        })
        await receiveMessage(whatsappProps)

        submit("watf:not-a-token")
        await receiveMessage(whatsappProps)

        expect(clickEvents()).toEqual([])
      })

      test("is not counted for a redelivery or a standby copy", async () => {
        submit(broadcastToken)
        mockCreateOrUpdate.mockResolvedValue({
          message: fakeCreatedMessage,
          isNew: false,
        })
        await receiveMessage(whatsappProps)

        submit(broadcastToken, {
          threadControl: { delivery: "standby", occurredAt: THREAD_TIME },
        })
        mockCreateOrUpdate.mockResolvedValue({
          message: fakeCreatedMessage,
          isNew: true,
        })
        await receiveMessage(whatsappProps)

        expect(clickEvents()).toEqual([])
      })

      test("in an inactive workspace is counted once and captures nothing", async () => {
        mockWorkspaceIsActiveNow.mockReturnValue(false)
        submit(broadcastToken)

        await receiveMessage(whatsappProps)

        expect(clickEvents()).toEqual([
          expectedWhatsappClick(sources.broadcast),
        ])
        expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
      })

      test("a failed click report still queues the capture and returns the message for routing", async () => {
        submit(broadcastToken)
        failClickReport()

        const result = await receiveMessage(whatsappProps)

        expect(result?.message).not.toBeNull()
        expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
          "captureTemplateFlowResponse",
          expect.anything(),
          expect.anything(),
        )
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({
            err: expect.any(Error),
            conversationId: "conv-1",
            contactInboxId: "ci-1",
            messageId: "msg-created",
          }),
          CLICK_REPORT_FAILED,
        )
      })
    })
  })

  test("sends Vietnamese feedback instead of going silent when an appointment cancel token is invalid", async () => {
    mockParseAppointmentCancelPostback.mockReturnValue("cancel-token")
    mockVerifyAppointmentCancelPostback.mockRejectedValue(
      new Error("token expired"),
    )
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test", language: "vi" },
      postbackAction: "cancel-token",
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockAppointmentCancelByToken).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).toHaveBeenCalledWith("sendChatMessage", {
      type: "sendChatMessage",
      data: expect.objectContaining({
        conversation: expect.objectContaining({ id: fakeConversation.id }),
        contactInbox: expect.objectContaining({ id: fakeContactInbox.id }),
        text: "Liên kết hủy lịch đã hết hạn hoặc không còn khả dụng.",
      }),
    })
  })

  test("sends English feedback for appointment cancel postbacks when the workspace is inactive", async () => {
    mockParseAppointmentCancelPostback.mockReturnValue("cancel-token")
    mockWorkspaceIsActiveNow.mockReturnValue(false)
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test", language: "en" },
      postbackAction: "cancel-token",
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockAppointmentCancelByToken).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).toHaveBeenCalledWith("sendChatMessage", {
      type: "sendChatMessage",
      data: expect.objectContaining({
        conversation: expect.objectContaining({ id: fakeConversation.id }),
        contactInbox: expect.objectContaining({ id: fakeContactInbox.id }),
        text: "This appointment cannot be cancelled because the workspace is currently inactive.",
      }),
    })
  })

  test("falls back to English feedback when an appointment cancel token is valid but no longer cancellable", async () => {
    mockParseAppointmentCancelPostback.mockReturnValue("cancel-token")
    mockAppointmentCancelByToken.mockResolvedValue({ cancellable: false })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test", language: "xx" },
      postbackAction: "cancel-token",
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockAppointmentCancelByToken).toHaveBeenCalled()
    expect(mockChatQueueAdd).toHaveBeenCalledWith("sendChatMessage", {
      type: "sendChatMessage",
      data: expect.objectContaining({
        conversation: expect.objectContaining({ id: fakeConversation.id }),
        contactInbox: expect.objectContaining({ id: fakeContactInbox.id }),
        text: "This cancellation link has expired or is no longer available.",
      }),
    })
  })

  test("drops garbage quick reply action and returns it as null", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: "foreign-quick-reply",
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(result.quickReplyAction).toBeNull()
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        kind: "quickReply",
        integrationType: "messenger",
        integrationIdentifier: "inbox-1",
        action: "foreign-quick-reply",
      },
      "Dropping undecodable flow action from channel webhook",
    )
  })

  test("keeps valid quick reply action and enqueues the quick reply flow job", async () => {
    const quickReplyAction = encodeButtonPayload({ flowId: "42" })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction,
      ref: null,
    })

    const result = await receiveMessage(baseProps)

    expect(result.quickReplyAction).toBe(quickReplyAction)
    expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledWith({
      kind: "quickReply",
      data: expect.objectContaining({ action: quickReplyAction }),
    })
  })

  test("a voice digits payload with a quick-reply postback runs the quick reply flow action", async () => {
    const quickReplyAction = encodeButtonPayload({
      flowId: "42",
      buttonId: "7",
    })
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "voice" },
      integrationRow: fakeIntegrationRow,
    } as never)
    // The shape the voice integration's receiveMessage returns for a menu key.
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        sourceId: "CA123:digits-hash",
        text: "1",
        attachments: [],
      },
      contact: { sourceId: "+15550001111", phoneNumber: "+15550001111" },
      postbackAction: null,
      quickReplyAction,
      ref: null,
    })

    const result = await receiveMessage({
      integrationType: "voice",
      integrationIdentifier: "inbox-1",
      payload: {
        kind: "digits",
        provider: "twilio",
        callId: "CA123",
        from: "+15550001111",
        digits: "1",
        quickReplyPostback: quickReplyAction,
        at: 1_764_000_000_000,
      },
    })

    expect(result?.quickReplyAction).toBe(quickReplyAction)
    expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledWith({
      kind: "quickReply",
      data: expect.objectContaining({ action: quickReplyAction }),
    })
  })

  test("throws for unsupported integration type", async () => {
    await expect(
      receiveMessage({
        ...baseProps,
        integrationType: "unknown_channel" as never,
      }),
    ).rejects.toThrow("Unsupported integration")
  })
})

describe("receiveMessage — new contact MAC gate", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // No existing contact inbox → new-contact creation path.
    mockFindContactInbox.mockResolvedValue(undefined)
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockBuildContext.mockResolvedValue({ workspaceId: "ws-1" })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://files.example.test",
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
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
  })

  test("rejects with a non-retryable error and creates no message when the MAC limit is reached", async () => {
    mockCreateNewContactWithMac.mockResolvedValue({ ok: false, level: "user" })

    // Must be UnrecoverableError so BullMQ fails the job once without retrying —
    // a deterministic billing cap must never dead-letter (drop) the inbound message.
    await expect(receiveMessage(baseProps)).rejects.toBeInstanceOf(
      UnrecoverableError,
    )
    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(mockQuotaIncrement).not.toHaveBeenCalled()
  })

  test("creates the contact via the atomic helper (which records contacts itself)", async () => {
    const newContact = {
      id: "contact-new",
      workspaceId: "ws-1",
      firstName: "Test",
      phoneNumber: null,
      email: null,
      blockedAt: null,
      createdAt: new Date("2026-06-21T00:00:00Z"),
    }
    const contactInbox = {
      ...fakeContactInbox,
      id: "ci-new",
      contactId: "contact-new",
    }
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      isNew: true,
      result: { ...fakeCreatedMessage, attachments: [] },
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: { newContact, contactInbox, conversation: fakeConversation },
    })

    await receiveMessage(baseProps)

    expect(mockContactUnblockIfBlocked).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "contact-new" },
      newContact,
    )
    expect(mockCreateNewContactWithMac).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: "owner-1",
        workspaceId: "ws-1",
        lockWaitSeconds: mockLockContentionPolicy.lockWaitSeconds,
      }),
    )
    // `contacts` is recorded inside createNewContactWithMac now, so the handler
    // must not increment it separately (avoids double-counting).
    expect(mockQuotaIncrement).not.toHaveBeenCalled()
    // Threads the freshly-created ContactInbox id — not merely the contact
    // id — so a Trigger action reacting to newContact attributes to THIS
    // channel instead of falling back to most-recent-inbox.
    const { emitContactCreated } = await import("@chatbotx.io/events")
    expect(emitContactCreated).toHaveBeenCalledWith(
      "ws-1",
      "contact-new",
      "Test",
      undefined,
      undefined,
      "ci-new",
    )
  })

  test("skips a third-party echo for an unknown contact without creating a contact, fetching a profile, or writing a message", async () => {
    // A third-party tool broadcasting from the same page fans out one echo
    // per recipient. Creating a contact for each costs a Graph profile call
    // plus three inserts and backed up the queue, so an echo the channel
    // classified as third-party for a contact this inbox has never seen is
    // dropped; the contact is created on their first inbound message instead.
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Should not be fetched" })
        }
        return Promise.resolve({
          message: {
            ...baseIncomingMessage,
            messageType: "outgoing",
            attachments: [],
          },
          contact: { sourceId: "psid-123" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
          echoOrigin: "thirdParty",
        })
      },
    )

    const result = await receiveMessage(baseProps)

    expect(result).toBeNull()
    expect(mockRunChannelHandler).not.toHaveBeenCalledWith(
      "contact",
      "getProfile",
      expect.anything(),
    )
    expect(mockCreateNewContactWithMac).not.toHaveBeenCalled()
    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
  })

  test("still creates the contact for a first-party echo (echoOrigin: firstParty) to an unknown contact", async () => {
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Agent Thread" })
        }
        return Promise.resolve({
          message: {
            ...baseIncomingMessage,
            messageType: "outgoing",
            attachments: [],
          },
          contact: { sourceId: "psid-123" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
          echoOrigin: "firstParty",
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          firstName: "Agent Thread",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })
    const result = await receiveMessage(baseProps)

    expect(result).not.toBeNull()
    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      expect.objectContaining({
        data: expect.objectContaining({ sourceId: "psid-123" }),
      }),
    )
    expect(mockCreateNewContactWithMac).toHaveBeenCalled()
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "outgoing" }),
    )
  })

  describe("parser → worker contract with the real Messenger parser", () => {
    const messengerEchoPayload = (appId: number) => ({
      object: "page",
      entry: [
        {
          id: "page-1",
          time: 1,
          messaging: [
            {
              sender: { id: "page-1" },
              recipient: { id: "psid-123" },
              timestamp: 1,
              message: {
                mid: "mid-echo-1",
                is_echo: true,
                app_id: appId,
                text: "hi",
              },
            },
          ],
        },
      ],
    })

    beforeEach(async () => {
      const { receiveMessage: parseMessengerMessage } = await import(
        "../../../integrations/messenger/src/handlers/message/incoming-message"
      )
      mockBuildContext.mockResolvedValue({
        workspaceId: "ws-1",
        auth: { metadata: { pageId: "page-1" } },
      })
      mockRunChannelHandler.mockImplementation(
        (_domain: string, action: string, props: unknown) => {
          if (action === "receiveMessage") {
            return parseMessengerMessage(props as never)
          }
          if (action === "getProfile") {
            return Promise.resolve({ firstName: "Page Inbox Agent" })
          }
          return Promise.resolve(undefined)
        },
      )
      mockCreateNewContactWithMac.mockResolvedValue({
        ok: true,
        value: {
          newContact: {
            ...fakeContact,
            id: "contact-new",
            blockedAt: null,
            createdAt: new Date("2026-06-21T00:00:00Z"),
          },
          contactInbox: {
            ...fakeContactInbox,
            id: "ci-new",
            contactId: "contact-new",
          },
          conversation: fakeConversation,
        },
      })
    })

    test("a real Page Inbox echo (app_id 26390203743090) still creates the contact", async () => {
      const result = await receiveMessage({
        ...baseProps,
        payload: messengerEchoPayload(26_390_203_743_090),
      })

      expect(result).not.toBeNull()
      expect(mockCreateNewContactWithMac).toHaveBeenCalled()
      expect(mockCreateOrUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ messageType: "outgoing", text: "hi" }),
      )
    })

    test("a real third-party echo for an unknown contact is dropped", async () => {
      const result = await receiveMessage({
        ...baseProps,
        payload: messengerEchoPayload(1_517_776_481_860_111),
      })

      expect(result).toBeNull()
      expect(mockCreateNewContactWithMac).not.toHaveBeenCalled()
      expect(mockCreateOrUpdate).not.toHaveBeenCalled()
    })
  })

  test("still creates the contact for an unclassified outgoing echo (channel parser sets no echoOrigin)", async () => {
    // Channels that do not classify echoes (e.g. a Zalo OA send) keep the
    // create path; the harness only registers messenger + telegram, so
    // telegram stands in for them.
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "telegram" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "tg-user-1" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    const result = await receiveMessage({
      ...baseProps,
      integrationType: "telegram",
    })

    expect(result).not.toBeNull()
    expect(mockCreateNewContactWithMac).toHaveBeenCalled()
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "outgoing" }),
    )
  })

  test("still processes a third-party echo when the contact already exists", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      echoOrigin: "thirdParty",
    })

    const result = await receiveMessage(baseProps)

    expect(result).not.toBeNull()
    expect(mockCreateNewContactWithMac).not.toHaveBeenCalled()
    // The gate's lookup is reused by contact detection: one query, not two.
    expect(mockFindContactInbox).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "outgoing" }),
    )
  })

  test("passes a pre-resolved parent identity match through as one match object", async () => {
    const parentMatchedContactInbox = {
      ...fakeContactInbox,
      sourceId: "84900000099",
      sourceParentUserId: "parent.bsuid-1",
      sourceUserId: "user.bsuid-old",
      contact: fakeContact,
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(parentMatchedContactInbox)
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: {
        sourceId: "84900000099",
        sourceParentUserId: "parent.bsuid-1",
        sourceUserId: "user.bsuid-new",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      echoOrigin: "thirdParty",
    })

    await receiveMessage(baseProps)

    expect(mockFindContactInbox).toHaveBeenCalledTimes(3)
    expect(mockSyncScopedIdentity).toHaveBeenCalledWith(
      expect.objectContaining({ matchedBy: "sourceParentUserId" }),
    )
  })

  test("still creates the contact for a third-party story-reply echo (direction is flipped to incoming)", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        contentAttributes: {
          type: "story_reply",
          story: { id: "story-1", url: "https://example.com/story-1" },
        },
        attachments: [],
      },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      echoOrigin: "thirdParty",
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    const result = await receiveMessage(baseProps)

    expect(result).not.toBeNull()
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "incoming" }),
    )
  })

  test("flips an outgoing story-reply echo to incoming when it creates a brand-new contact", async () => {
    // Meta has been observed sending a real customer's first-ever story
    // reply as an is_echo:true message with sender.id === the page's own
    // id. A page can't have proactively DM'd a contact it never talked to,
    // so this combination (new contact + outgoing + storyReply) must be
    // corrected to incoming — otherwise story-reply automation never fires
    // (see apps/worker/src/integration/worker.ts's `isFromContact` gate).
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        contentAttributes: {
          type: "story_reply",
          story: { id: "story-1", url: "https://example.com/story-1" },
        },
        attachments: [],
      },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    const contactInbox = {
      ...fakeContactInbox,
      id: "ci-new",
      contactId: "contact-new",
    }
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          id: "contact-new",
          workspaceId: "ws-1",
          firstName: null,
          phoneNumber: null,
          email: null,
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox,
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        messageType: "incoming",
        senderType: "contact",
        senderId: "contact-new",
      }),
    )
  })

  test("creates the contact without profile data when getProfile rejects (e.g. consent error)", async () => {
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.reject(
            new Error("(#230) User consent is required to access user profile"),
          )
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "psid-123" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          id: "contact-new",
          workspaceId: "ws-1",
          firstName: null,
          phoneNumber: null,
          email: null,
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    await expect(receiveMessage(baseProps)).resolves.toBeDefined()
    expect(mockCreateMessageRepository).toHaveBeenCalled()
  })

  test("writes inboundMessage as the source for plain inbound DMs", async () => {
    const newContact = {
      id: "contact-new",
      workspaceId: "ws-1",
      firstName: "Test",
      phoneNumber: null,
      email: null,
      blockedAt: null,
      createdAt: new Date("2026-06-21T00:00:00Z"),
    }
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact,
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({ source: "inboundMessage" }),
    )
  })

  test("writes mapped Meta referral source for inbound DMs with referral", async () => {
    const newContact = {
      id: "contact-new",
      workspaceId: "ws-1",
      firstName: "Test",
      phoneNumber: null,
      email: null,
      blockedAt: null,
      createdAt: new Date("2026-06-21T00:00:00Z"),
    }
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: "m.me-link",
      referralSource: "SHORTLINK",
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact,
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(expect.objectContaining({ source: "botLink" }))
  })

  describe("contact source with a Google click", () => {
    const runWith = async (extra: Record<string, unknown>) => {
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: { sourceId: "psid-123", firstName: "Test" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        ...extra,
      })
      mockCreateNewContactWithMac.mockResolvedValue({
        ok: true,
        value: {
          newContact: {
            id: "contact-new",
            workspaceId: "ws-1",
            firstName: "Test",
            phoneNumber: null,
            email: null,
            blockedAt: null,
            createdAt: new Date("2026-06-21T00:00:00Z"),
          },
          contactInbox: {
            ...fakeContactInbox,
            id: "ci-new",
            contactId: "contact-new",
          },
          conversation: fakeConversation,
        },
      })
      await receiveMessage(baseProps)
      return runCapturedNewContactCreate()
    }

    test("uses ads for a gclid referral even when referralSource is SHORTLINK", async () => {
      const rows = await runWith({
        referralSource: "SHORTLINK",
        referral: { gclid: "ABCDEFGHIJ1234567890", gbraid: null },
      })
      expect(rows).toContainEqual(expect.objectContaining({ source: "ads" }))
    })

    test("uses ads for a gbraid referral even when referralSource is SHORTLINK", async () => {
      const rows = await runWith({
        referralSource: "SHORTLINK",
        referral: { gclid: null, gbraid: "ABCDEFGHIJ1234567890" },
      })
      expect(rows).toContainEqual(expect.objectContaining({ source: "ads" }))
    })

    test("uses ads for a Google click with no Meta referralSource", async () => {
      const rows = await runWith({
        referralSource: null,
        referral: { gclid: "ABCDEFGHIJ1234567890" },
      })
      expect(rows).toContainEqual(expect.objectContaining({ source: "ads" }))
    })

    test("keeps botLink for SHORTLINK without a Google click", async () => {
      const rows = await runWith({
        referralSource: "SHORTLINK",
        referral: { gclid: null, gbraid: null },
      })
      expect(rows).toContainEqual(
        expect.objectContaining({ source: "botLink" }),
      )
    })

    test("keeps ads for ADS without a Google click", async () => {
      const rows = await runWith({
        referralSource: "ADS",
        referral: { adId: "ad-1" },
      })
      expect(rows).toContainEqual(expect.objectContaining({ source: "ads" }))
    })

    test("defaults to inboundMessage with no referral at all", async () => {
      const rows = await runWith({ referralSource: null, referral: null })
      expect(rows).toContainEqual(
        expect.objectContaining({ source: "inboundMessage" }),
      )
    })
  })

  test("derives WhatsApp locale, timezone, and language from the wa_id phone country", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "whatsapp" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "84901234567", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
          channel: "whatsapp",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({
        locale: "vi_VN",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    )
    expect(rows).toContainEqual(expect.objectContaining({ language: "vi" }))
  })

  test("writes Telegram language_code to ContactInbox.language without region", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "telegram" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ sourceId: "tg-1", locale: "zh-CN" })
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "tg-1", locale: "zh-CN" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
          channel: "telegram",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage({ ...baseProps, integrationType: "telegram" })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(expect.objectContaining({ locale: "zh_CN" }))
    expect(rows).toContainEqual(expect.objectContaining({ language: "zh" }))
  })

  test("keeps provided channel profile values while deriving only missing language", async () => {
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({
            sourceId: "psid-123",
            locale: "ja-JP",
            timezone: "Asia/Tokyo",
          })
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "psid-123", locale: "en-US" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({
        locale: "ja_JP",
        timezone: "Asia/Tokyo",
      }),
    )
    expect(rows).toContainEqual(expect.objectContaining({ language: "ja" }))
  })

  test("inserts the profile's full name next to its first and last name for a new contact", async () => {
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({
            sourceId: "psid-123",
            firstName: "Bence",
            lastName: "Nagy",
            displayName: "Nagy Laszlo Bence",
          })
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "psid-123" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
      }),
    )
  })

  test("persists inbound payload tracking in the same activity update", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        attachments: [],
        contentType: "location",
        contentAttributes: { latitude: 10.75, longitude: 106.66 },
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: "launch",
      referralSource: "ADS",
      referral: {
        ref: "launch",
        adTitle: "Launch ad",
      },
      buttonTitle: "Choose plan",
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    // The location write is now internal to `recordInboundActivity` (see
    // `packages/business/src/conversation/service.ts`), which persists the
    // tracking fields AND `Contact.location` in one transaction — assert the
    // equivalent arguments were passed to it, rather than reaching into the
    // service's own internal `contactService.update` call.
    expect(mockRecordInboundActivity).toHaveBeenCalledTimes(1)
    expect(mockRecordInboundActivity).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-new",
      contactId: "contact-new",
      tracking: {
        firstInteractionAt: fakeCreatedMessage.createdAt,
        lastMessageAt: fakeCreatedMessage.createdAt,
        lastIncomingMessageAt: fakeCreatedMessage.createdAt,
        lastUserInput: null,
        lastUserInputType: "location",
        referral: {
          ref: "launch",
          adTitle: "Launch ad",
        },
        lastBtnTitle: "Choose plan",
      },
      contactLocation: { latitude: 10.75, longitude: 106.66 },
      referralEventKey: fakeCreatedMessage.sourceId,
      at: fakeCreatedMessage.createdAt,
      contactRepliedAt: fakeCreatedMessage.createdAt,
      origin: { conversation: expect.objectContaining({ id: "conv-1" }) },
    })
  })

  test("does not persist location from outgoing channel echoes", async () => {
    // Echoes for unknown contacts are dropped outright (see the skip test
    // above), so exercise the known-contact path to cover location handling.
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
        contentType: "location",
        contentAttributes: { latitude: 10.75, longitude: 106.66 },
      },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    expect(mockContactUpdate).not.toHaveBeenCalled()
    expect(mockRecordInboundActivity).toHaveBeenCalledWith(
      expect.objectContaining({ contactLocation: null }),
    )
  })
})

describe("receiveMessage — referral-only events", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  beforeEach(() => {
    vi.clearAllMocks()

    // Existing contact inbox (returning contact receiving a standalone
    // `messaging_referrals` webhook on an already-open thread) — no new
    // contact/MAC gate involved.
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)

    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
    } as never)

    mockBuildContext.mockResolvedValue({ workspaceId: "ws-1" })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://files.example.test",
    })
    mockWorkspaceIsActiveNow.mockReturnValue(true)
  })

  test("persists ContactInbox.referral without creating a Message row", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: null,
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: "ad-ref",
      referralSource: "ADS",
      referral: {
        ref: "ad-ref",
        source: "ADS",
        type: "OPEN_THREAD",
        adId: "ad-9",
      },
    })

    const result = await receiveMessage(baseProps)

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(result.message).toBeNull()
    expect(mockUpdateTracking).toHaveBeenCalledWith({
      contactInboxId: "ci-1",
      contactId: "contact-1",
      workspaceId: "ws-1",
      data: {
        referral: {
          ref: "ad-ref",
          source: "ADS",
          type: "OPEN_THREAD",
          adId: "ad-9",
        },
      },
      onAdActivity: expect.any(Function),
    })
    // Distinguishes this call from the `persistNewMessageSideEffects` path,
    // which always passes `tx` — this call runs standalone and
    // self-invalidates the tracking cache.
    expect(mockUpdateTracking).not.toHaveBeenCalledWith(
      expect.objectContaining({ tx: expect.anything() }),
    )
  })

  test("propagates a referral-only tracking persist failure instead of swallowing it", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: null,
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: "ad-ref",
      referralSource: "ADS",
      referral: {
        ref: "ad-ref",
        source: "ADS",
        type: "OPEN_THREAD",
        adId: "ad-9",
      },
    })
    mockUpdateTracking.mockRejectedValueOnce(new Error("db unavailable"))

    // A transient `updateTracking` failure here must fail the BullMQ job so
    // it retries — otherwise CTM/CTID referral attribution is silently lost
    // forever (the job "succeeds" with no persisted referral). It must NOT
    // be caught and downgraded to a warning.
    await expect(receiveMessage(baseProps)).rejects.toThrow("db unavailable")
  })

  test("does not persist tracking when there is no referral and no message", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: null,
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockUpdateTracking).not.toHaveBeenCalled()
  })

  test("still enqueues the ref job for a referral-only event on an active workspace", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: null,
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: "ad-ref",
      referralSource: "ADS",
      referral: { ref: "ad-ref", source: "ADS", type: "OPEN_THREAD" },
    })

    await receiveMessage(baseProps)

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "runRef",
      expect.objectContaining({
        type: "runRef",
        data: expect.objectContaining({ ref: "ad-ref" }),
      }),
      expect.anything(),
    )
  })

  // Payload shapes observed in production: one ad click, a `messaging_referrals`
  // delivery, then the customer's message repeating the same ad referral.
  const deliverRef = async (props: {
    ref: string
    source: string
    mid?: string
  }) => {
    mockRunChannelHandler.mockResolvedValue({
      message: props.mid
        ? {
            sourceId: props.mid,
            messageType: "incoming",
            contentType: "text",
            text: "hello",
          }
        : null,
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: props.ref,
      referralSource: props.source,
      referral: {
        ref: props.ref,
        source: props.source,
        type: "OPEN_THREAD",
        ...(props.source === "ADS" ? { adId: "ad-9" } : {}),
      },
    })
    mockIntegrationQueueAdd.mockClear()
    await receiveMessage(baseProps)
    const call = mockIntegrationQueueAdd.mock.calls.find(
      ([name]) => name === "runRef",
    )
    expect(call).toBeDefined()
    return call?.[2]
  }

  test("an ad click delivered as a referral and again on the message shares one 10s ref run", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })
    const referralOnly = await deliverRef({ ref: "ad-ref", source: "ADS" })
    const onMessage = await deliverRef({
      ref: "ad-ref",
      source: "ADS",
      mid: "m_1",
    })

    expect(referralOnly).toEqual({
      deduplication: { id: "run-ref-ci-1-ad-ref", ttl: 10_000 },
    })
    expect(onMessage).toEqual(referralOnly)
  })

  test("another ref of an ad runs on its own", async () => {
    const first = await deliverRef({ ref: "ad-ref", source: "ADS" })
    const second = await deliverRef({ ref: "other-ref", source: "ADS" })

    expect(second.deduplication.id).not.toBe(first.deduplication.id)
  })

  test("a link opened again runs its ref every time", async () => {
    await expect(
      deliverRef({ ref: "bot-link", source: "SHORTLINK" }),
    ).resolves.toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Existing-contact profile refresh — post-save, all channels (Task 2 of
// .superpowers/sdd/2026-08-31-messenger-ctm-profile-backfill). The business
// rules (capability table, cooldown) are Task 1's, tested in
// packages/business/__tests__/contact-profile-refresh.test.ts; this suite
// only exercises the WORKER's wiring through the real `receiveMessage`
// pipeline: eligibility, fetcher selection per channel, and the never-throws
// guarantee.
// ---------------------------------------------------------------------------

describe("receiveMessage — ad label sync (Meta auto labels on CTM referrals)", () => {
  const adsReferral = { source: "ADS", type: "OPEN_THREAD", adId: "ad-9" }

  const parsed = (overrides: Record<string, unknown> = {}) => ({
    message: baseIncomingMessage,
    contact: { sourceId: "psid-123" },
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    referralSource: "ADS",
    referral: adsReferral,
    ...overrides,
  })

  beforeEach(() => {
    vi.clearAllMocks()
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
    mockEmit.mockResolvedValue(undefined)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
    mockWorkspaceIsActiveNow.mockReturnValue(true)
  })

  test("hands the newly stored message to the ad label sync, inline (no queue job)", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed())

    await receiveMessage(baseProps)

    expect(mockSyncAdLabelsIfAdReferred).toHaveBeenCalledTimes(1)
    expect(mockSyncAdLabelsIfAdReferred).toHaveBeenCalledWith({
      canAutomate: true,
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
      referral: adsReferral,
      newMessageType: "incoming",
      sourceId: "psid-123",
      listLabels: expect.any(Function),
    })
    const queuedJobNames = mockIntegrationQueueAdd.mock.calls.map(
      (call) => call[0],
    )
    expect(queuedJobNames).not.toContain("syncAdLabels")
  })

  test("passes no new message for a redelivered (already stored) message", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })
    mockRunChannelHandler.mockResolvedValue(parsed())

    await receiveMessage(baseProps)

    expect(mockSyncAdLabelsIfAdReferred).toHaveBeenCalledWith(
      expect.objectContaining({ newMessageType: undefined }),
    )
  })

  test("passes no new message for the referral-only webhook", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed({ message: null }))

    await receiveMessage(baseProps)

    expect(mockSyncAdLabelsIfAdReferred).toHaveBeenCalledWith(
      expect.objectContaining({ newMessageType: undefined }),
    )
  })

  test("tags the contact with the ad for the referral-only webhook", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed({ message: null }))

    await receiveMessage(baseProps)

    expect(mockTagAdReferralOnlyContact).toHaveBeenCalledWith({
      canAutomate: true,
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
      referral: adsReferral,
      isReferralOnly: true,
      contactInbox: {
        id: fakeContactInbox.id,
        contactId: fakeContactInbox.contactId,
      },
    })
  })

  test("tags the contact before the ref job is enqueued", async () => {
    mockRunChannelHandler.mockResolvedValue(
      parsed({ message: null, ref: "promo" }),
    )

    await receiveMessage(baseProps)

    const runRefCall = mockIntegrationQueueAdd.mock.calls.findIndex(
      (call) => call[0] === "runRef",
    )
    expect(runRefCall).toBeGreaterThanOrEqual(0)
    expect(
      mockTagAdReferralOnlyContact.mock.invocationCallOrder[0],
    ).toBeLessThan(mockIntegrationQueueAdd.mock.invocationCallOrder[runRefCall])
  })

  test("marks a delivery with a message as not referral-only", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed())

    await receiveMessage(baseProps)

    expect(mockTagAdReferralOnlyContact).toHaveBeenCalledWith(
      expect.objectContaining({ isReferralOnly: false }),
    )
  })

  test("passes canAutomate false for an expired workspace", async () => {
    mockWorkspaceIsActiveNow.mockReturnValue(false)
    mockRunChannelHandler.mockResolvedValue(parsed())

    await receiveMessage(baseProps)

    expect(mockSyncAdLabelsIfAdReferred).toHaveBeenCalledWith(
      expect.objectContaining({ canAutomate: false }),
    )
  })

  test("listLabels reads the person's labels through the channel handler with the given deadline", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed())

    await receiveMessage(baseProps)

    const { listLabels } = mockSyncAdLabelsIfAdReferred.mock.calls[0][0] as {
      listLabels: (requestTimeoutMs: number) => Promise<unknown>
    }
    mockRunChannelHandler.mockResolvedValueOnce([])
    await listLabels(5000)
    expect(mockRunChannelHandler).toHaveBeenLastCalledWith(
      "bot",
      "listLabels",
      expect.objectContaining({
        data: { sourceId: "psid-123", requestTimeoutMs: 5000 },
      }),
    )
  })
})

describe("receiveMessage — existing contact profile refresh (post-save)", () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)

    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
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
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockResolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: { runChannelHandler: mockRunChannelHandler },
      ctx: { workspaceId: "ws-1" },
    })
  })

  test("named contact without details, first direct message → refreshed before any automation", async () => {
    const order: string[] = []
    mockContactProfileRefresh.mockImplementationOnce(() => {
      order.push("refresh")
      return Promise.resolve({ status: "unavailable" })
    })
    mockIntegrationQueueAdd.mockImplementation((name: string) => {
      order.push(name)
      return Promise.resolve()
    })
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "messenger",
      lastIncomingMessageAt: null,
      contact: { ...fakeContact, firstName: "Jane", gender: null },
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: "promo",
    })

    await receiveMessage(baseProps)

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        contactId: "contact-1",
        source: "channelApi",
      }),
    )
    expect(order.indexOf("refresh")).toBeLessThan(order.indexOf("runRef"))
  })

  describe("a follow flag carried on the message", () => {
    const withFollowFlag = (followsBusiness: boolean | null) =>
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: {
          sourceId: "psid-123",
          profileSnapshot: {
            followsBusiness,
            businessFollowsContact: null,
            accountVerified: null,
            followerCount: null,
          },
        },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })

    test("a changed value is stored with the time it was seen", async () => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        followsBusiness: false,
        contact: { ...fakeContact, firstName: "Jane" },
      })
      withFollowFlag(true)

      await receiveMessage(baseProps)

      expect(mockRecordFollowsBusiness).toHaveBeenCalledWith({
        contactInboxId: fakeContactInbox.id,
        inboxId: fakeInbox.id,
        followsBusiness: true,
        observedAt: expect.any(Date),
        known: expect.objectContaining({ followsBusiness: false }),
      })
    })

    test("the event's own time is used when the payload has one", async () => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        followsBusiness: false,
        contact: { ...fakeContact, firstName: "Jane" },
      })
      mockRunChannelHandler.mockResolvedValue({
        message: { ...baseIncomingMessage, attachments: [] },
        contact: {
          sourceId: "psid-123",
          profileSnapshot: {
            followsBusiness: true,
            businessFollowsContact: null,
            accountVerified: null,
            followerCount: null,
            observedAt: "2026-12-20T10:00:00.000Z",
          },
        },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
      })

      await receiveMessage(baseProps)

      expect(mockRecordFollowsBusiness).toHaveBeenCalledWith(
        expect.objectContaining({
          observedAt: new Date("2026-12-20T10:00:00.000Z"),
        }),
      )
    })

    test("the loaded row goes to the writer, which skips an equal value only when its stamp is not older than the event", async () => {
      const stamp = new Date("2026-12-20T09:00:00.000Z")
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        followsBusiness: true,
        followsBusinessObservedAt: stamp,
        contact: { ...fakeContact, firstName: "Jane" },
      })
      withFollowFlag(true)

      await receiveMessage(baseProps)

      expect(mockRecordFollowsBusiness).toHaveBeenCalledWith(
        expect.objectContaining({
          known: expect.objectContaining({
            followsBusiness: true,
            followsBusinessObservedAt: stamp,
          }),
        }),
      )
    })

    test("nothing is written when the message does not say", async () => {
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        followsBusiness: true,
        contact: { ...fakeContact, firstName: "Jane" },
      })
      withFollowFlag(null)

      await receiveMessage(baseProps)

      expect(mockRecordFollowsBusiness).not.toHaveBeenCalled()
    })

    test("a failed write never fails the message", async () => {
      mockRecordFollowsBusiness.mockRejectedValueOnce(new Error("db down"))
      mockFindContactInbox.mockResolvedValue({
        ...fakeContactInbox,
        followsBusiness: null,
        contact: { ...fakeContact, firstName: "Jane" },
      })
      withFollowFlag(false)

      await expect(receiveMessage(baseProps)).resolves.not.toThrow()
    })
  })

  test("named contact (has a name already) → refresh not called", async () => {
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: { ...fakeContact, firstName: "Jane" },
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockContactProfileRefresh).not.toHaveBeenCalled()
  })

  test("outgoing echo on an existing nameless contact → refresh not called", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: {
        ...baseIncomingMessage,
        messageType: "outgoing",
        attachments: [],
      },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockContactProfileRefresh).not.toHaveBeenCalled()
  })

  test("channel with inbound: null (webchat) → refresh not called even for a nameless existing contact", async () => {
    const webchatInbox = { ...fakeInbox, channel: "webchat" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: webchatInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "webchat",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "webchat" })

    expect(mockContactProfileRefresh).not.toHaveBeenCalled()
    expect(mockResolveIntegrationContextFromContactInbox).not.toHaveBeenCalled()
  })

  test("unknown/legacy channel string on the inbox row → message still persists, refresh not called, receiveMessage never throws", async () => {
    // Simulates a legacy/unknown `Inbox.channel` value (a plain text()
    // column) reaching the capability table — regression guard for
    // resolveInboundProfileNameSource/hasOnDemandProfileApi throwing a
    // TypeError on an unrecognized channel and rejecting the whole receive
    // job (which BullMQ would then retry, replaying postback/quickReply/
    // runRef enqueue for an already-saved message).
    const legacyInbox = { ...fakeInbox, channel: "legacy" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: legacyInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "legacy",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    // `integrationType` (webhook dispatch key) stays a registered value —
    // only `Inbox.channel` (the capability-table lookup key) is the
    // legacy/unknown string, matching how a real corrupted/legacy row would
    // reach `shouldRefreshContactProfile` independent of webhook routing.
    await receiveMessage(baseProps)

    expect(mockCreateOrUpdate).toHaveBeenCalled()
    expect(mockContactProfileRefresh).not.toHaveBeenCalled()
    expect(mockResolveIntegrationContextFromContactInbox).not.toHaveBeenCalled()
  })

  test("tiktok nameless existing contact → refresh not called (inbound: null); a sourceId is never treated as a name", async () => {
    const tiktokInbox = { ...fakeInbox, channel: "tiktok" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: tiktokInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "tiktok",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "tiktok-openid-1" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "tiktok" })

    expect(mockContactProfileRefresh).not.toHaveBeenCalled()
  })

  test("whatsapp payload with contacts[0].profile.name → applies it directly, no integration resolution and no Graph call", async () => {
    const whatsappInbox = { ...fakeInbox, channel: "whatsapp" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: whatsappInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      // The channel already parsed contacts[0].profile.name into the SDK
      // IncomingContact — this is the payload the fetcher must apply as-is.
      contact: { sourceId: "psid-123", firstName: "Maria" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockContactProfileRefresh.mockImplementation(async (input) => {
      const profile = await input.fetchProfile()
      return profile?.firstName
        ? { status: "updated", contact: {} }
        : { status: "unavailable" }
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ source: "payload" }),
    )
    expect(mockResolveIntegrationContextFromContactInbox).not.toHaveBeenCalled()
    expect(mockRunChannelHandler).not.toHaveBeenCalledWith(
      "contact",
      "getProfile",
      expect.anything(),
    )
  })

  test("whatsapp payload without a name → unavailable, no local cooldown gate; a later message tries again", async () => {
    const whatsappInbox = { ...fakeInbox, channel: "whatsapp" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: whatsappInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" }, // no name in the payload
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockContactProfileRefresh.mockResolvedValue({ status: "unavailable" })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })
    expect(mockContactProfileRefresh).toHaveBeenCalledTimes(1)

    // The worker adds no gate of its own — a later message is still a
    // candidate; the service (Task 1, tested there) owns the cooldown.
    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })
    expect(mockContactProfileRefresh).toHaveBeenCalledTimes(2)
  })

  test("api channel: payload source, same as whatsapp", async () => {
    const apiInbox = { ...fakeInbox, channel: "api" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: apiInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "api",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "API Contact" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "api" })

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ source: "payload" }),
    )
    expect(mockResolveIntegrationContextFromContactInbox).not.toHaveBeenCalled()
  })

  test("telegram nameless existing contact → getProfile (getChat) called with the contactInbox's own sourceId, ignoring any name on the payload", async () => {
    const telegramInbox = { ...fakeInbox, channel: "telegram" }
    const telegramContactInbox = {
      ...fakeContactInbox,
      channel: "telegram",
      sourceId: "tg-chat-1",
    }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: telegramInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...telegramContactInbox,
      contact: fakeContact,
    })
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Alex" })
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          // A group-chat callback query names the clicking user here, not
          // the chat's own identity — the payload source must never be
          // used for telegram (capability table: inbound = "channelApi").
          contact: { sourceId: "tg-chat-1", firstName: "Whoever Clicked" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockContactProfileRefresh.mockImplementation(async (input) => {
      await input.fetchProfile()
      return { status: "updated", contact: {} }
    })

    await receiveMessage({ ...baseProps, integrationType: "telegram" })

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ source: "channelApi" }),
    )
    expect(mockResolveIntegrationContextFromContactInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInbox: expect.objectContaining({ sourceId: "tg-chat-1" }),
    })
    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      {
        ctx: { workspaceId: "ws-1" },
        data: expect.objectContaining({ sourceId: "tg-chat-1" }),
      },
    )
  })

  test("instagram: the channelApi fetcher delegates registry dispatch to resolveIntegrationContextFromContactInbox (direct vs via-Facebook is invisible here)", async () => {
    const instagramInbox = { ...fakeInbox, channel: "instagram" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: instagramInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "instagram",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    // Standing in for `resolveIntegrationContextFromContactInbox` picking
    // the `instagramFacebook` registry (its own existing, unit-tested
    // behaviour) — this test only proves our fetcher uses whatever it
    // resolves rather than re-implementing the dispatch itself.
    const instagramFacebookRunChannelHandler = vi
      .fn()
      .mockResolvedValue({ firstName: "Via FB" })
    mockResolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: { runChannelHandler: instagramFacebookRunChannelHandler },
      ctx: { workspaceId: "ws-1" },
    })
    mockContactProfileRefresh.mockImplementation(async (input) => {
      await input.fetchProfile()
      return { status: "updated", contact: {} }
    })

    await receiveMessage({ ...baseProps, integrationType: "instagram" })

    expect(mockResolveIntegrationContextFromContactInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInbox: expect.objectContaining({ channel: "instagram" }),
    })
    expect(instagramFacebookRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      expect.objectContaining({
        data: expect.objectContaining({ sourceId: "psid-123" }),
      }),
    )
  })

  describe("Google click lookup (zalo)", () => {
    const lookedUpReferral = {
      gclid: "EAIaIQobChMI7P_9z568iAMV1234567890",
      gbraid: null,
      googleCampaignId: null,
      googleAdGroupId: null,
      googleAdId: null,
      googleClickReceivedAt: "2026-10-25T00:00:00.000Z",
    }
    const zaloInbox = { ...fakeInbox, channel: "zalo" }
    const zaloMessage = {
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    }

    const useZaloInbox = () =>
      vi
        .mocked(
          integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
        )
        .mockResolvedValue({
          inbox: zaloInbox,
          integrationRow: fakeIntegrationRow,
        } as never)

    test("an existing contact's inbound message runs the gated lookup before the message is saved", async () => {
      useZaloInbox()
      mockRunChannelHandler.mockResolvedValue(zaloMessage)

      await receiveMessage({ ...baseProps, integrationType: "zalo" })

      expect(mockLookupAndPersistGoogleClick).toHaveBeenCalledWith({
        inbox: zaloInbox,
        contactInbox: expect.objectContaining({ id: "ci-1" }),
        incomingMessage: expect.objectContaining({
          sourceId: baseIncomingMessage.sourceId,
        }),
      })
      expect(
        mockLookupAndPersistGoogleClick.mock.invocationCallOrder[0],
      ).toBeLessThan(mockCreateOrUpdate.mock.invocationCallOrder[0])
    })

    test("a lookup never changes the message tracking (the click is saved by the lookup itself)", async () => {
      useZaloInbox()
      mockRunChannelHandler.mockResolvedValue(zaloMessage)

      await receiveMessage({ ...baseProps, integrationType: "zalo" })

      const [{ tracking }] = mockRecordInboundActivity.mock.calls.at(-1) as [
        { tracking: Record<string, unknown> },
      ]
      expect(tracking).not.toHaveProperty("referral")
    })

    test("a referral-only delivery (no message) never runs the lookup", async () => {
      useZaloInbox()
      mockRunChannelHandler.mockResolvedValue({ ...zaloMessage, message: null })

      await receiveMessage({ ...baseProps, integrationType: "zalo" })

      expect(mockLookupAndPersistGoogleClick).not.toHaveBeenCalled()
    })

    const newZaloContactInserts = async (profile: Record<string, unknown>) => {
      useZaloInbox()
      mockFindContactInbox.mockResolvedValue(undefined)
      mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
      mockRunChannelHandler.mockImplementation(
        (_domain: string, action: string) =>
          Promise.resolve(action === "getProfile" ? profile : zaloMessage),
      )
      const inserted: Record<string, unknown>[] = []
      const tx = {
        insert: () => ({
          values: (values: Record<string, unknown>) => {
            inserted.push(values)
            return { returning: () => Promise.resolve([values]) }
          },
        }),
      }
      mockCreateNewContactWithMac.mockImplementation(
        async (input: {
          create: (tx: unknown) => Promise<{ value: unknown }>
        }) => ({
          ok: true,
          value: (await input.create(tx)).value,
        }),
      )

      await receiveMessage({ ...baseProps, integrationType: "zalo" })

      return { contactRow: inserted[0], contactInboxRow: inserted[1] }
    }

    test("a new contact with a click is an ads contact, and the click is saved after the commit, not in the insert", async () => {
      const { contactRow, contactInboxRow } = await newZaloContactInserts({
        firstName: "Zalo Contact",
        referral: lookedUpReferral,
      })

      expect(contactInboxRow).toMatchObject({ source: "ads" })
      expect(contactInboxRow).not.toHaveProperty("referral")
      expect(contactRow).not.toHaveProperty("referral")
      expect(mockPersistNewContactGoogleClick).toHaveBeenCalledWith({
        inbox: zaloInbox,
        contactInbox: expect.objectContaining({ source: "ads" }),
        referral: lookedUpReferral,
        trackingLinkRef: null,
      })
      expect(mockLookupAndPersistGoogleClick).not.toHaveBeenCalled()
    })

    test("a tracking-link ref read by the profile call is handed over after the commit and never stored on the contact", async () => {
      const { contactRow, contactInboxRow } = await newZaloContactInserts({
        firstName: "Zalo Contact",
        trackingLinkRef: "at_15",
      })

      expect(contactRow).not.toHaveProperty("trackingLinkRef")
      expect(contactInboxRow).not.toHaveProperty("trackingLinkRef")
      expect(mockPersistNewContactGoogleClick).toHaveBeenCalledWith(
        expect.objectContaining({ trackingLinkRef: "at_15" }),
      )
    })

    test("a new contact whose profile call succeeded closes the lookup session", async () => {
      await newZaloContactInserts({ firstName: "Zalo Contact" })

      expect(mockPersistNewContactGoogleClick).toHaveBeenCalledWith({
        inbox: zaloInbox,
        contactInbox: expect.anything(),
        referral: null,
        trackingLinkRef: null,
      })
    })

    test("a new contact whose profile call failed leaves the session open", async () => {
      useZaloInbox()
      mockFindContactInbox.mockResolvedValue(undefined)
      mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
      mockRunChannelHandler.mockImplementation(
        (_domain: string, action: string) =>
          action === "getProfile"
            ? Promise.reject(new Error("zalo down"))
            : Promise.resolve(zaloMessage),
      )
      mockCreateNewContactWithMac.mockImplementation(
        async (input: {
          create: (tx: unknown) => Promise<{ value: unknown }>
        }) => ({
          ok: true,
          value: (
            await input.create({
              insert: () => ({
                values: (values: Record<string, unknown>) => ({
                  returning: () => Promise.resolve([values]),
                }),
              }),
            })
          ).value,
        }),
      )

      await receiveMessage({ ...baseProps, integrationType: "zalo" })

      expect(mockPersistNewContactGoogleClick).not.toHaveBeenCalled()
    })

    test("a new contact without a click keeps its resolved source and stores no referral", async () => {
      const { contactInboxRow } = await newZaloContactInserts({
        firstName: "Zalo Contact",
      })

      expect(contactInboxRow.source).not.toBe("ads")
      expect(contactInboxRow).not.toHaveProperty("referral")
    })
  })

  test("zalo nameless existing contact → getProfile called, display_name applied", async () => {
    const zaloInbox = { ...fakeInbox, channel: "zalo" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: zaloInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "zalo",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          // The zalo integration maps `display_name` onto `firstName`.
          return Promise.resolve({ firstName: "Nguyen Van A" })
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "psid-123" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockContactProfileRefresh.mockImplementation(async (input) => {
      const profile = await input.fetchProfile()
      return profile?.firstName
        ? { status: "updated", contact: {} }
        : { status: "unavailable" }
    })

    await receiveMessage({ ...baseProps, integrationType: "zalo" })

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ source: "channelApi" }),
    )
    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      {
        ctx: { workspaceId: "ws-1" },
        data: expect.objectContaining({ sourceId: "psid-123" }),
      },
    )
  })

  test("zalo display_name blank → unavailable (cooldown remains the service's responsibility)", async () => {
    const zaloInbox = { ...fakeInbox, channel: "zalo" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: zaloInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "zalo",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockContactProfileRefresh.mockResolvedValue({ status: "unavailable" })

    await receiveMessage({ ...baseProps, integrationType: "zalo" })

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ source: "channelApi" }),
    )
  })

  test("duplicate webhook (isNewMessage === false) → the service is still called (owner decision)", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage(baseProps)

    expect(mockContactProfileRefresh).toHaveBeenCalled()
  })

  test("a new contact created by a text message whose creation-path getProfile failed still gets a refresh attempt in the same job (owner decision)", async () => {
    mockFindContactInbox.mockResolvedValue(undefined)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.reject(new Error("consent required"))
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "psid-123" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          id: "contact-new",
          workspaceId: "ws-1",
          firstName: null,
          lastName: null,
          phoneNumber: null,
          email: null,
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, contactInboxId: "ci-new" },
      isNew: true,
    })

    await receiveMessage(baseProps)

    // The creation-path failure is attributed by the channel-side id alone:
    // there is no `Contact` row yet, so `sourceId` is the row's only identity.
    expect(mockRecordProfileRefreshFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "psid-123",
        workspaceId: "ws-1",
      }),
    )
    expect(
      mockRecordProfileRefreshFailure.mock.calls[0]?.[0],
    ).not.toHaveProperty("contactId")
    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ contactId: "contact-new" }),
    )
  })

  test("if the profile-refresh service throws unexpectedly, receiveMessage still resolves and a warning is logged", async () => {
    mockContactProfileRefresh.mockRejectedValue(new Error("boom"))
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await expect(receiveMessage(baseProps)).resolves.toBeDefined()
    expect(logger.warn).toHaveBeenCalled()
  })

  test("two concurrent inbound messages from the same nameless contact → both persist, refresh runs for both (no lock)", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockContactProfileRefresh.mockImplementation(async (input) => {
      await input.fetchProfile()
      return { status: "updated", contact: {} }
    })

    await Promise.all([receiveMessage(baseProps), receiveMessage(baseProps)])

    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(2)
    expect(mockContactProfileRefresh).toHaveBeenCalledTimes(2)
  })

  test("no worker-side cooldown gate: the service is called on every eligible message, even immediately after a failed/cooling-down attempt", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockContactProfileRefresh
      .mockResolvedValueOnce({ status: "failed" })
      .mockResolvedValueOnce({ status: "skipped", reason: "coolingDown" })
      .mockResolvedValueOnce({ status: "updated", contact: {} })

    await receiveMessage(baseProps)
    await receiveMessage(baseProps)
    await receiveMessage(baseProps)

    expect(mockContactProfileRefresh).toHaveBeenCalledTimes(3)
  })

  test.each([
    ["by default the picture is left for later", undefined, false],
    ["with the flag emptied the picture is fetched at creation", "", true],
  ])("instagram: a referral-only event still fetches getProfile at creation time via hasOnDemandProfileApi (replaces canGetUserProfileIfNeeded) — %s", async (_label, avatarFlag, includeAvatar) => {
    if (avatarFlag !== undefined) {
      vi.stubEnv("LIVE_AVATAR_LAZY_CHANNELS", avatarFlag)
    }
    const instagramInbox = { ...fakeInbox, channel: "instagram" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: instagramInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindContactInbox.mockResolvedValue(undefined)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "IG Contact" })
        }
        return Promise.resolve({
          message: null,
          contact: { sourceId: "ig-psid-1" },
          postbackAction: null,
          quickReplyAction: null,
          ref: "ad-ref",
          referralSource: "ADS",
          referral: { ref: "ad-ref", source: "ADS", type: "OPEN_THREAD" },
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          id: "contact-ig-new",
          workspaceId: "ws-1",
          firstName: "IG Contact",
          phoneNumber: null,
          email: null,
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-ig-new",
          contactId: "contact-ig-new",
          channel: "instagram",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage({ ...baseProps, integrationType: "instagram" })

    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      expect.objectContaining({
        data: {
          includeAvatar,
          includeProfileSnapshot: true,
          sourceId: "ig-psid-1",
        },
      }),
    )
  })

  describe("instagram: profile snapshot and handle persisted on the new contact inbox", () => {
    const newInstagramContactInboxInsert = async (
      profileResult: Record<string, unknown>,
      onProfileLookup?: () => Promise<void>,
    ) => {
      const instagramInbox = { ...fakeInbox, channel: "instagram" }
      vi.mocked(
        integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
      ).mockResolvedValue({
        inbox: instagramInbox,
        integrationRow: fakeIntegrationRow,
      } as never)
      mockFindContactInbox.mockResolvedValue(undefined)
      mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
      mockRunChannelHandler.mockImplementation(
        (_domain: string, action: string) => {
          if (action === "getProfile") {
            return (onProfileLookup?.() ?? Promise.resolve()).then(
              () => profileResult,
            )
          }
          return Promise.resolve({
            message: { ...baseIncomingMessage, attachments: [] },
            contact: { sourceId: "ig-psid-1" },
            postbackAction: null,
            quickReplyAction: null,
            ref: null,
          })
        },
      )
      const inserted: Record<string, unknown>[] = []
      const tx = {
        insert: () => ({
          values: (values: Record<string, unknown>) => {
            inserted.push(values)
            return { returning: () => Promise.resolve([values]) }
          },
        }),
      }
      mockCreateNewContactWithMac.mockImplementation(
        async (input: {
          create: (tx: unknown) => Promise<{ value: unknown }>
        }) => ({
          ok: true,
          value: (await input.create(tx)).value,
        }),
      )
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: true,
      })

      await receiveMessage({ ...baseProps, integrationType: "instagram" })

      // inserted[0] is the Contact row, inserted[1] the ContactInbox row.
      return inserted[1]
    }

    test("stamps the follow state with the time the lookup STARTED, so an event that lands while the contact is created is newer", async () => {
      let lookupStartedAt = 0
      const contactInboxInsert = await newInstagramContactInboxInsert(
        {
          firstName: "IG Contact",
          profileSnapshot: {
            followsBusiness: true,
            businessFollowsContact: null,
            accountVerified: null,
            followerCount: null,
          },
        },
        async () => {
          lookupStartedAt = Date.now()
          await new Promise((resolve) => setTimeout(resolve, 40))
        },
      )

      const stamp = (
        contactInboxInsert?.followsBusinessObservedAt as Date
      ).getTime()
      expect(stamp).toBeLessThanOrEqual(lookupStartedAt + 10)
      expect(stamp).toBeLessThan(Date.now() - 30)
    })

    test("stores the snapshot columns and the handle from the profile lookup", async () => {
      const contactInboxInsert = await newInstagramContactInboxInsert({
        firstName: "IG Contact",
        sourceUsername: "ig_handle",
        profileSnapshot: {
          followsBusiness: true,
          businessFollowsContact: false,
          accountVerified: false,
          followerCount: 0,
          username: "snapshot_handle",
        },
      })

      expect(contactInboxInsert).toMatchObject({
        sourceUsername: "ig_handle",
        followsBusiness: true,
        businessFollowsContact: false,
        accountVerified: false,
        followerCount: 0,
      })
    })

    test("keeps the handle from the snapshot when the profile lookup failed", async () => {
      const contactInboxInsert = await newInstagramContactInboxInsert({
        sourceId: "ig-psid-1",
        profileSnapshot: {
          followsBusiness: false,
          businessFollowsContact: false,
          accountVerified: true,
          followerCount: 12,
          username: "snapshot_handle",
        },
      })

      expect(contactInboxInsert).toMatchObject({
        sourceUsername: "snapshot_handle",
        followerCount: 12,
        accountVerified: true,
      })
    })

    test("writes null (unknown) for every snapshot column when none was returned", async () => {
      const contactInboxInsert = await newInstagramContactInboxInsert({
        firstName: "IG Contact",
        profileSnapshot: null,
      })

      expect(contactInboxInsert).toMatchObject({
        sourceUsername: null,
        followsBusiness: null,
        businessFollowsContact: null,
        accountVerified: null,
        followerCount: null,
      })
    })
  })

  test("zalo: a new contact creation still fetches getProfile at creation time via hasOnDemandProfileApi", async () => {
    mockFindContactInbox.mockResolvedValue(undefined)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    const zaloInbox = { ...fakeInbox, channel: "zalo" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: zaloInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Zalo Contact" })
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "zalo-psid-1" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          id: "contact-zalo-new",
          workspaceId: "ws-1",
          firstName: "Zalo Contact",
          phoneNumber: null,
          email: null,
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-zalo-new",
          contactId: "contact-zalo-new",
          channel: "zalo",
        },
        conversation: fakeConversation,
      },
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, contactInboxId: "ci-zalo-new" },
      isNew: true,
    })

    await receiveMessage({ ...baseProps, integrationType: "zalo" })

    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      expect.objectContaining({
        data: {
          includeAvatar: true,
          // Zalo reports the follow fact in the same user/detail answer.
          includeProfileSnapshot: true,
          sourceId: "zalo-psid-1",
        },
      }),
    )
  })

  test("telegram: a new contact creation still fetches getProfile at creation time via hasOnDemandProfileApi", async () => {
    mockFindContactInbox.mockResolvedValue(undefined)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    const telegramInbox = { ...fakeInbox, channel: "telegram" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: telegramInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Telegram Contact" })
        }
        return Promise.resolve({
          message: { ...baseIncomingMessage, attachments: [] },
          contact: { sourceId: "telegram-chat-1" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          id: "contact-telegram-new",
          workspaceId: "ws-1",
          firstName: "Telegram Contact",
          phoneNumber: null,
          email: null,
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-telegram-new",
          contactId: "contact-telegram-new",
          channel: "telegram",
        },
        conversation: fakeConversation,
      },
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: { ...fakeCreatedMessage, contactInboxId: "ci-telegram-new" },
      isNew: true,
    })

    await receiveMessage({ ...baseProps, integrationType: "telegram" })

    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      expect.objectContaining({
        data: {
          includeAvatar: true,
          includeProfileSnapshot: false,
          sourceId: "telegram-chat-1",
        },
      }),
    )
  })

  test("CTM sequence: a referral-only creation whose getProfile fetch failed, then a text message from the same PSID triggers the refresh after the message is persisted", async () => {
    // --- Call 1: referral-only event, brand-new contact -------------------
    mockFindContactInbox.mockResolvedValueOnce(undefined)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.reject({
            code: 2_018_218,
            message: "consent required",
          })
        }
        return Promise.resolve({
          message: null,
          contact: { sourceId: "psid-ctm" },
          postbackAction: null,
          quickReplyAction: null,
          ref: "ad-ref",
          referralSource: "ADS",
          referral: {
            ref: "ad-ref",
            source: "ADS",
            type: "OPEN_THREAD",
            adId: "ad-1",
          },
        })
      },
    )
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          id: "contact-ctm",
          workspaceId: "ws-1",
          firstName: null,
          lastName: null,
          phoneNumber: null,
          email: null,
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-ctm",
          contactId: "contact-ctm",
          sourceId: "psid-ctm",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage(baseProps)

    // No message on a referral-only event → the `if (incomingMessage)`
    // block (where the refresh call lives) never runs; only the
    // creation-path failure is recorded, with no cooldown possible from
    // this path (the service, and therefore the cooldown, is never called).
    expect(mockContactProfileRefresh).not.toHaveBeenCalled()
    expect(mockRecordProfileRefreshFailure).toHaveBeenCalled()

    // --- Call 2: a real text message from the same PSID --------------------
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      id: "ci-ctm",
      contactId: "contact-ctm",
      sourceId: "psid-ctm",
      contact: {
        id: "contact-ctm",
        workspaceId: "ws-1",
        firstName: null,
        lastName: null,
      },
    })
    mockRunChannelHandler.mockImplementation(
      (_domain: string, action: string) => {
        if (action === "getProfile") {
          return Promise.resolve({ firstName: "Jane", lastName: "Doe" })
        }
        return Promise.resolve({
          message: {
            ...baseIncomingMessage,
            sourceId: "msg-ctm-2",
            attachments: [],
          },
          contact: { sourceId: "psid-ctm" },
          postbackAction: null,
          quickReplyAction: null,
          ref: null,
        })
      },
    )
    mockCreateOrUpdate.mockResolvedValue({
      message: {
        ...fakeCreatedMessage,
        id: "msg-ctm-2",
        contactInboxId: "ci-ctm",
      },
      isNew: true,
    })
    mockContactProfileRefresh.mockImplementation(async (input) => {
      await input.fetchProfile()
      return {
        status: "updated",
        contact: { id: "contact-ctm", firstName: "Jane", lastName: "Doe" },
      }
    })

    await receiveMessage(baseProps)

    expect(mockContactProfileRefresh).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "contact-ctm",
        source: "channelApi",
      }),
    )
    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      {
        ctx: { workspaceId: "ws-1" },
        data: expect.objectContaining({ sourceId: "psid-ctm" }),
      },
    )
    // The message row is persisted before the refresh runs — both happen
    // inside the same `receiveMessage` call, and the refresh is awaited
    // before it returns, so `receiveMessage` resolving already proves the
    // refresh (and therefore the mocked `contactService.update` inside it)
    // completed before anything `worker.ts`'s `incomingMessage` case does
    // afterwards (e.g. enqueueing `processAutomatedResponse`) — see
    // apps/worker/src/integration/worker.ts:82-160.
    expect(mockCreateOrUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      mockContactProfileRefresh.mock.invocationCallOrder[0],
    )
  })
})

describe("contact source taxonomy", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindContactInbox.mockResolvedValue(undefined)
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockBuildContext.mockResolvedValue({ workspaceId: "ws-1" })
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
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
        },
        conversation: fakeConversation,
      },
    })
    vi.mocked(allIntegrations.messenger?.runAction)?.mockImplementation(
      (action: string) =>
        Promise.resolve(
          action === "getPostDetails"
            ? { created_time: "2026-01-01T00:00:00.000Z" }
            : undefined,
        ),
    )
    mockResolveChannelPostForComment.mockResolvedValue({
      id: "post-row-1",
      settings: {
        hideComments: false,
        hidePhoneComments: false,
        skipComments: false,
      },
    })
    mockRecordContactInboxPostComment.mockResolvedValue({ status: "inserted" })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("maps Meta referral source buckets", () => {
    expect(metaReferralToContactSource("ADS")).toBe("ads")
    expect(metaReferralToContactSource("SHORTLINK")).toBe("botLink")
    expect(metaReferralToContactSource("CUSTOMER_CHAT_PLUGIN")).toBe(
      "chatPlugin",
    )
    expect(metaReferralToContactSource("UNKNOWN")).toBeUndefined()
    expect(metaReferralToContactSource()).toBeUndefined()
  })

  test("inserts a commenter's full name as given", async () => {
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-1",
        fromId: "commenter-1",
        fromName: "Nagy Laszlo Bence",
        fromDisplayName: "Nagy Laszlo Bence",
        message: "hello",
        postId: "post-1",
        createdTime: 0,
      },
    })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({ displayName: "Nagy Laszlo Bence" }),
    )
  })

  test.each([
    [
      "the profile display_name",
      "Ada Lovelace",
      "Ada Lovelace",
      "Ada Lovelace",
    ],
    ["no full name (username only)", undefined, "adal", undefined],
  ])("inserts a TikTok commenter with %s", async (_label, displayName, firstName, expectedDisplayName) => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue({
      displayName,
      username: "adal",
      isOwner: false,
    })

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-name-1",
        fromId: "+ABc1D2/E0fGhijkl",
        message: "hello",
        postId: "video-1",
        createdTime: 0,
      },
    })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({ firstName, displayName: expectedDisplayName }),
    )
  })

  test("writes comments as the source for feed comment contacts", async () => {
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "post-1",
        createdTime: 0,
      },
    })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(expect.objectContaining({ source: "comments" }))
    expect(mockRecordInboundActivity).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-new",
      contactId: "contact-new",
      tracking: {
        firstInteractionAt: fakeCreatedMessage.createdAt,
        lastMessageAt: fakeCreatedMessage.createdAt,
        lastCommentMessageId: fakeCreatedMessage.id,
        lastCommentMessageAt: fakeCreatedMessage.createdAt,
      },
      contactLocation: undefined,
      referralEventKey: fakeCreatedMessage.sourceId,
      at: fakeCreatedMessage.createdAt,
      contactRepliedAt: fakeCreatedMessage.createdAt,
      origin: { conversation: expect.objectContaining({ id: "conv-1" }) },
    })
    expect(mockResolveChannelPostForComment).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "messenger",
        workspaceId: "ws-1",
      }),
    )
    expect(mockRecordContactInboxPostComment).toHaveBeenCalledWith(
      expect.objectContaining({
        commentedAt: new Date(0),
        contactInboxId: "ci-new",
        postId: "post-row-1",
        workspaceId: "ws-1",
      }),
    )
  })

  test("stores the internal post id on the comment and hands it to the automation job", async () => {
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "provider-post-1",
        createdTime: 0,
      },
    })

    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: expect.objectContaining({
          postId: "provider-post-1",
          channelPostId: "post-row-1",
        }),
      }),
    )
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.objectContaining({
        data: expect.objectContaining({ channelPostId: "post-row-1" }),
      }),
      expect.anything(),
    )
  })

  test("a comment on an untracked post carries no internal post id", async () => {
    mockResolveChannelPostForComment.mockResolvedValueOnce(null)

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "provider-post-1",
        createdTime: 0,
      },
    })

    const [message] = mockCreateOrUpdate.mock.calls[0] ?? []
    expect(message.contentAttributes).not.toHaveProperty("channelPostId")
    expect(mockIntegrationQueueAdd.mock.calls[0]?.[1].data.channelPostId).toBe(
      undefined,
    )
  })

  describe.each([
    "threads",
    "tiktok",
  ] as const)("%s comments go through post tracking", (channel) => {
    const settings = (
      overrides: Partial<{ hideComments: boolean; skipComments: boolean }>,
    ) => ({
      id: "post-row-1",
      settings: {
        hideComments: false,
        hidePhoneComments: false,
        skipComments: false,
        ...overrides,
      },
    })
    const comment = (parentId?: string) => ({
      integrationType: channel,
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        parentId,
        postId: "post-1",
        createdTime: 0,
      },
    })
    const hideCalls = () =>
      mockChatQueueAdd.mock.calls.filter(
        ([action]) => action === "changeChannelMessageState",
      )

    beforeEach(() => {
      vi.mocked(
        integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
      ).mockResolvedValue({
        inbox: { ...fakeInbox, channel },
        integrationRow: fakeIntegrationRow,
      } as never)
      mockResolveTiktokCommenterIdentity.mockResolvedValue({
        displayName: "Commenter",
        username: "commenter",
        isOwner: false,
      })
    })

    test("resolves the post for the channel and records the workspace-scoped contact row exactly once", async () => {
      await receiveComment(comment())

      expect(mockResolveChannelPostForComment).toHaveBeenCalledTimes(1)
      expect(mockResolveChannelPostForComment).toHaveBeenCalledWith(
        expect.objectContaining({
          channel,
          externalPostId: "post-1",
          workspaceId: "ws-1",
        }),
      )
      expect(mockRecordContactInboxPostComment).toHaveBeenCalledTimes(1)
      expect(mockRecordContactInboxPostComment).toHaveBeenCalledWith(
        expect.objectContaining({
          postId: "post-row-1",
          workspaceId: "ws-1",
        }),
      )
    })

    test("post details are fetched through the channel's getPostDetails handler", async () => {
      const details = { caption: "A post", permalink: "https://x.example/p" }
      mockRunChannelHandler.mockResolvedValue(details)
      mockResolveChannelPostForComment.mockImplementationOnce(
        async ({ fetchDetails }) => {
          await expect(fetchDetails()).resolves.toBe(details)
          return settings({})
        },
      )

      await receiveComment(comment())

      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
      expect(mockRunChannelHandler).toHaveBeenCalledWith(
        "contact",
        "getPostDetails",
        { ctx: { workspaceId: "ws-1" }, data: { postId: "post-1" } },
      )
    })

    test("a new comment fires the post-comment triggers once, with the recorded outcome", async () => {
      await receiveComment(comment())

      expect(mockEmitPostCommentTriggers).toHaveBeenCalledTimes(1)
      expect(mockEmitPostCommentTriggers).toHaveBeenCalledWith(
        expect.objectContaining({
          channelPostId: "post-row-1",
          outcome: { status: "inserted" },
        }),
      )
    })

    test("a redelivered comment still resolves the outcome of the stored row, never a second insert", async () => {
      mockRecordContactInboxPostComment.mockResolvedValue({
        status: "existing",
        commentedAt: new Date(0),
      })

      await receiveComment(comment())

      expect(mockRecordContactInboxPostComment).toHaveBeenCalledTimes(1)
      expect(mockEmitPostCommentTriggers).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: { status: "existing", commentedAt: new Date(0) },
        }),
      )
    })

    test("the webhook counter receives the tracked post id exactly once", async () => {
      await receiveComment(comment())

      expect(mockRecordWebhookComment).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          channelPostId: "post-row-1",
          externalPostId: "post-1",
          workspaceId: "ws-1",
        }),
      )
    })

    test("a post that skips comments marks the conversation read", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ skipComments: true }),
      )

      await receiveComment(comment())

      expect(mockMarkReadBySkippedPost).toHaveBeenCalledTimes(1)
    })

    test("a post that hides comments queues one hide for a top-level comment", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ hideComments: true }),
      )

      await receiveComment(comment())

      expect(hideCalls()).toHaveLength(1)
      expect(hideCalls()[0]?.[2]).toMatchObject({
        jobId: "post-hide-comment-comment-1",
      })
    })

    test("a post that hides comments hides a nested reply only where the channel can", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ hideComments: true }),
      )

      mockCreateMessageRepository.mockResolvedValue({
        createOrUpdate: mockCreateOrUpdate,
        createOrUpdateWithAttachments: mockCreateOrUpdateWithAttachments,
        findLastByConversation: mockFindLastByConversation,
        findBySourceId: vi.fn().mockResolvedValue(null),
      })

      await receiveComment(comment("parent-comment-1"))

      // Threads can hide top-level replies only; TikTok hides replies too.
      expect(hideCalls()).toHaveLength(channel === "threads" ? 0 : 1)
    })
  })

  describe("per-post comment settings", () => {
    const settings = (
      overrides: Partial<{
        hideComments: boolean
        hidePhoneComments: boolean
        skipComments: boolean
      }>,
    ) => ({
      id: "post-row-1",
      settings: {
        hideComments: false,
        hidePhoneComments: false,
        skipComments: false,
        ...overrides,
      },
    })
    const comment = (message: string) => ({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message,
        postId: "post-1",
        createdTime: 0,
      },
    })
    const hideCalls = () =>
      mockChatQueueAdd.mock.calls.filter(
        ([action]) => action === "changeChannelMessageState",
      )
    const automationData = () =>
      mockIntegrationQueueAdd.mock.calls.find(
        ([action]) => action === "processCommentAutomation",
      )?.[1]?.data

    test("a post that hides all comments queues one hide and tells the automation", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ hideComments: true }),
      )

      await receiveComment(comment("hello"))

      expect(hideCalls()).toHaveLength(1)
      expect(hideCalls()[0]?.[2]).toMatchObject({
        jobId: "post-hide-comment-comment-1",
      })
      expect(hideCalls()[0]?.[1].data).toMatchObject({
        hidden: true,
        message: { id: fakeCreatedMessage.id },
      })
      expect(automationData()).toMatchObject({ postHidesComment: true })
    })

    test("a comment with a phone number is hidden by the phone switch only when it has one", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ hidePhoneComments: true }),
      )

      await receiveComment(comment("call me 0912 345 678"))
      expect(hideCalls()).toHaveLength(1)

      mockChatQueueAdd.mockClear()
      mockIntegrationQueueAdd.mockClear()
      await receiveComment(comment("hello there"))
      expect(hideCalls()).toHaveLength(0)
      expect(automationData()).not.toHaveProperty("postHidesComment", true)
    })

    test("counts a new comment with a phone number even with every switch off", async () => {
      await receiveComment(comment("my number is 0912 345 678"))

      expect(mockRecordPhoneComment).toHaveBeenCalledWith({
        comment: {
          createdAt: fakeCreatedMessage.createdAt,
          id: fakeCreatedMessage.id,
        },
        id: "post-row-1",
        workspaceId: "ws-1",
      })
      expect(hideCalls()).toHaveLength(0)
    })

    test("a phone comment is still counted when the workspace is inactive, with no hide and no read marker", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ hideComments: true, skipComments: true }),
      )
      mockWorkspaceIsActiveNow.mockReturnValueOnce(false)

      await receiveComment(comment("my number is 0912 345 678"))

      expect(mockRecordPhoneComment).toHaveBeenCalledWith({
        comment: {
          createdAt: fakeCreatedMessage.createdAt,
          id: fakeCreatedMessage.id,
        },
        id: "post-row-1",
        workspaceId: "ws-1",
      })
      expect(hideCalls()).toHaveLength(0)
      expect(mockMarkReadBySkippedPost).not.toHaveBeenCalled()
      expect(automationData()).toBeUndefined()
    })

    test("an ordinary comment on a post with no switches costs no extra work", async () => {
      await receiveComment(comment("hello"))

      expect(mockRecordPhoneComment).not.toHaveBeenCalled()
      expect(mockMarkReadBySkippedPost).not.toHaveBeenCalled()
      expect(hideCalls()).toHaveLength(0)
      expect(automationData()).not.toHaveProperty("postHidesComment", true)
    })

    test("skipping comments marks the new comment as read at its own time", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ skipComments: true }),
      )

      await receiveComment(comment("hello"))

      expect(mockMarkReadBySkippedPost).toHaveBeenCalledWith({
        conversationId: "conv-1",
        readAt: fakeCreatedMessage.createdAt,
        workspaceId: "ws-1",
      })
      expect(automationData()).toBeDefined()
    })

    test("a failing read marker never fails the comment", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ skipComments: true }),
      )
      mockMarkReadBySkippedPost.mockRejectedValueOnce(new Error("db down"))

      await expect(receiveComment(comment("hello"))).resolves.toBeUndefined()
      expect(automationData()).toBeDefined()
    })

    test("every stored comment is offered to the webhook counter, with the post's root id and the stored comment", async () => {
      await receiveComment(comment("hello"))

      expect(mockRecordWebhookComment).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          channelPostId: "post-row-1",
          comment: {
            createdAt: fakeCreatedMessage.createdAt,
            id: fakeCreatedMessage.id,
          },
          externalPostId: "post-1",
          workspaceId: "ws-1",
        }),
      )
    })

    test("a redelivered comment asks the webhook counter again; its mark keeps the count to one", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        isNew: false,
        message: fakeCreatedMessage,
      })
      mockCreateOrUpdateWithAttachments.mockResolvedValue({
        isNew: false,
        result: { ...fakeCreatedMessage, attachments: [] },
      })

      await receiveComment(comment("hello"))

      expect(mockRecordWebhookComment).toHaveBeenCalledTimes(1)
    })

    test("a failing webhook count never fails the job, so the steps that run once per new comment still run", async () => {
      mockRecordWebhookComment.mockRejectedValueOnce(new Error("db down"))

      await expect(receiveComment(comment("hello"))).resolves.toBeUndefined()
      expect(automationData()).toBeDefined()
    })

    test("a failing phone count never fails the job, so the steps that run once per new comment still run", async () => {
      mockRecordPhoneComment.mockRejectedValueOnce(new Error("db down"))

      await expect(
        receiveComment(comment("0912 345 678")),
      ).resolves.not.toThrow()
      expect(mockRecordPhoneComment).toHaveBeenCalledTimes(1)
    })

    test("a redelivered comment asks the counter again; its mark keeps the count to one", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        isNew: false,
        message: fakeCreatedMessage,
      })
      mockCreateOrUpdateWithAttachments.mockResolvedValue({
        isNew: false,
        result: { ...fakeCreatedMessage, attachments: [] },
      })

      await receiveComment(comment("my number is 0912 345 678"))

      expect(mockRecordPhoneComment).toHaveBeenCalledTimes(1)
    })

    test("a failed hide enqueue propagates so the job retries", async () => {
      mockResolveChannelPostForComment.mockResolvedValue(
        settings({ hideComments: true }),
      )
      mockChatQueueAdd.mockRejectedValueOnce(new Error("redis down"))

      await expect(receiveComment(comment("hello"))).rejects.toThrow(
        "redis down",
      )
    })
  })

  test("writes liveComments as the source for a Facebook live comment contact", async () => {
    vi.mocked(allIntegrations.messenger?.runAction)?.mockImplementation(
      (action: string) =>
        Promise.resolve(
          action === "getCommentAttachment"
            ? { liveState: "live" }
            : { created_time: "2026-01-01T00:00:00.000Z" },
        ),
    )

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-live-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello live",
        postId: "post-1",
        createdTime: 0,
      },
    })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({ source: "liveComments" }),
    )
  })

  test("writes liveComments as the source for an Instagram live comment contact", async () => {
    await receiveComment({
      integrationType: "instagram",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "ig-live-comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello live",
        postId: "live-media-1",
        createdTime: 0,
        isLive: true,
      },
    })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({ source: "liveComments" }),
    )
  })

  describe("comment conversation markers", () => {
    const comment = (
      integrationType: "messenger" | "instagram",
      overrides: Record<string, unknown> = {},
    ) => ({
      integrationType,
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-marker-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "post-1",
        createdTime: 0,
        ...overrides,
      },
    })
    const lookup = (result: unknown) => {
      const answer = () =>
        result instanceof Error
          ? Promise.reject(result)
          : Promise.resolve(result)
      vi.mocked(allIntegrations.messenger?.runAction)?.mockImplementation(
        (action: string) =>
          action === "getCommentAttachment"
            ? answer()
            : Promise.resolve({ created_time: "2026-01-01T00:00:00.000Z" }),
      )
    }
    const recordedLiveState = () =>
      mockRecordInboundActivity.mock.calls[0]?.[0].sourcePostLiveState

    test.each([
      ["a live broadcast", { liveState: "live" }, "live"],
      ["an ended live broadcast", { liveState: "ended" }, "live"],
      ["an ordinary post", { liveState: null }, "notLive"],
      ["a lookup that could not say", { liveState: "unknown" }, undefined],
      ["a failed lookup", new Error("graph down"), undefined],
    ])("a Facebook comment whose lookup read %s records %s", async (_name, result, expected) => {
      lookup(result)

      await receiveComment(comment("messenger"))

      expect(recordedLiveState()).toBe(expected)
    })

    test.each([
      [true, "live"],
      [false, "notLive"],
    ])("an Instagram comment flagged live=%s records %s", async (isLive, expected) => {
      await receiveComment(comment("instagram", { isLive }))

      expect(recordedLiveState()).toBe(expected)
    })
  })

  test("scores a new top-level comment for leaderboards with its own time", async () => {
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "page_post-1_comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "page_post-1",
        createdTime: 0,
      },
    })

    expect(mockAwardCommentLeaderboard).toHaveBeenCalledWith({
      inbox: fakeInbox,
      contactId: "contact-new",
      commentId: "page_post-1_comment-1",
      externalPostId: "page_post-1",
      channelPostId: "post-row-1",
      text: "hello",
      isLive: false,
      isReply: false,
      eventAt: fakeCreatedMessage.createdAt,
    })
  })

  test("scores a top-level Threads comment (parent is the post itself)", async () => {
    const threadsInbox = { ...fakeInbox, channel: "threads" }
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: threadsInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockCreateMessageRepository.mockResolvedValue({
      createOrUpdate: mockCreateOrUpdate,
      createOrUpdateWithAttachments: mockCreateOrUpdateWithAttachments,
      findLastByConversation: mockFindLastByConversation,
      findBySourceId: vi.fn().mockResolvedValue(null),
    })

    await receiveComment({
      integrationType: "threads",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "reply-1",
        parentId: "thread-post-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "thread-post-1",
        createdTime: 0,
      },
    })

    expect(mockAwardCommentLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({
        inbox: threadsInbox,
        commentId: "reply-1",
        isReply: false,
      }),
    )
  })

  test("flags a reply to a comment and skips an already stored comment", async () => {
    mockCreateMessageRepository.mockResolvedValue({
      createOrUpdate: mockCreateOrUpdate,
      createOrUpdateWithAttachments: mockCreateOrUpdateWithAttachments,
      findLastByConversation: mockFindLastByConversation,
      findBySourceId: vi.fn().mockResolvedValue(null),
    })
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "post-1_reply-2",
        parentId: "post-1_comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "reply",
        postId: "page_post-1",
        createdTime: 0,
      },
    })
    expect(mockAwardCommentLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({ isReply: true }),
    )

    mockAwardCommentLeaderboard.mockClear()
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "page_post-1_comment-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "page_post-1",
        createdTime: 0,
      },
    })
    expect(mockAwardCommentLeaderboard).not.toHaveBeenCalled()
  })

  test("propagates a post-persistence failure so the job retries", async () => {
    // A transient failure resolving/recording the commented post must propagate
    // (not be swallowed) so BullMQ retries the job. The writes are idempotent
    // and run before the message insert, so a retry records the relationship
    // exactly once. Matches plan §5 ("errors propagate; retry is idempotent").
    mockResolveChannelPostForComment.mockRejectedValueOnce(
      new Error("channel post lookup failed"),
    )

    await expect(
      receiveComment({
        integrationType: "messenger",
        integrationIdentifier: "inbox-1",
        commentData: {
          commentId: "comment-1",
          fromId: "commenter-1",
          fromName: "Commenter",
          message: "hello",
          postId: "post-1",
          createdTime: 0,
        },
      }),
    ).rejects.toThrow("channel post lookup failed")
  })

  test("fetches post details through the channel's neutral getPostDetails handler", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "instagram" },
      integrationRow: fakeIntegrationRow,
    } as never)
    const details = {
      caption: "A photo",
      mediaType: "IMAGE",
      permalink: "https://instagram.example/p/1",
      publishedAt: new Date("2026-01-01T00:00:00.000Z"),
      thumbnailUrl: "https://cdn.example/photo.jpg",
    }
    mockRunChannelHandler.mockResolvedValue(details)
    mockResolveChannelPostForComment.mockImplementationOnce(
      async ({ fetchDetails }) => {
        // The worker holds no vendor field mapping: whatever the channel
        // handler returns is passed through unchanged.
        await expect(fetchDetails()).resolves.toBe(details)
        return {
          id: "post-row-1",
          settings: {
            hideComments: false,
            hidePhoneComments: false,
            skipComments: false,
          },
        }
      },
    )

    await receiveComment({
      integrationType: "instagram",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-instagram-1",
        fromId: "commenter-1",
        postId: "post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockResolveIntegrationContextFromContactInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInbox: { channel: "instagram", inboxId: "inbox-1" },
    })
    expect(mockRunChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getPostDetails",
      { ctx: { workspaceId: "ws-1" }, data: { postId: "post-1" } },
    )
  })

  test("does not track posts for a channel outside postTrackingChannels", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "telegram" },
      integrationRow: fakeIntegrationRow,
    } as never)

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-untracked-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "post-1",
        createdTime: 0,
      },
    })

    expect(mockResolveChannelPostForComment).not.toHaveBeenCalled()
    expect(mockRecordContactInboxPostComment).not.toHaveBeenCalled()
  })

  describe("post comment triggers", () => {
    const comment = {
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-trig-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "I want one",
        postId: "post-1",
        createdTime: 0,
      },
    }

    test("a comment on a tracked post is handed to the trigger emitter with the recorded outcome", async () => {
      await receiveComment(comment)

      expect(mockEmitPostCommentTriggers).toHaveBeenCalledTimes(1)
      expect(mockEmitPostCommentTriggers).toHaveBeenCalledWith(
        expect.objectContaining({
          channelPostId: "post-row-1",
          commentId: "comment-trig-1",
          commentText: "I want one",
          conversationId: "conv-1",
          externalPostId: "post-1",
          outcome: { status: "inserted" },
          savedComment: expect.objectContaining({ conversationId: "conv-1" }),
        }),
      )
    })

    test("a repeat comment hands over the existing outcome", async () => {
      const firstAt = new Date(0)
      mockRecordContactInboxPostComment.mockResolvedValue({
        status: "existing",
        commentedAt: firstAt,
      })

      await receiveComment(comment)

      expect(mockEmitPostCommentTriggers).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: { status: "existing", commentedAt: firstAt },
        }),
      )
    })

    test("a channel that does not track posts fires nothing", async () => {
      vi.mocked(
        integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
      ).mockResolvedValue({
        inbox: { ...fakeInbox, channel: "telegram" },
        integrationRow: fakeIntegrationRow,
      } as never)

      await receiveComment(comment)

      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()
    })

    test("a replayed missed comment fires nothing", async () => {
      await receiveComment({
        ...comment,
        replay: { automationId: "automation-9" },
      })

      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()
    })

    test("a workspace that is no longer active fires nothing", async () => {
      mockWorkspaceIsActiveNow.mockReturnValue(false)
      try {
        await receiveComment(comment)
      } finally {
        mockWorkspaceIsActiveNow.mockReturnValue(true)
      }

      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()
    })

    test("the page's own comment fires nothing", async () => {
      await receiveComment({
        ...comment,
        commentData: { ...comment.commentData, fromId: "inbox-1" },
      })

      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()
    })
  })

  test("saves a Facebook video comment with the webhook's video attached", async () => {
    mockDownloadCommentMediaAttachment.mockResolvedValueOnce({
      sourceId: "attachment-video-1",
      fileType: "video",
      mimeType: "video/mp4",
      originPath: "public/ws/ws-1/video",
      size: 3,
    })

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-video-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        postId: "post-1",
        videoUrl: "https://video.xx.fbcdn.test/comment-video.mp4",
      },
    })

    expect(mockDownloadCommentMediaAttachment).toHaveBeenCalledWith({
      url: "https://video.xx.fbcdn.test/comment-video.mp4",
      channel: "messenger",
      workspaceId: "ws-1",
      integrationId: "integration-1",
      commentId: "comment-video-1",
    })
    expect(mockCreateOrUpdateWithAttachments).toHaveBeenCalledTimes(1)
  })

  test("keeps the Graph attachment and skips the video URL when both exist", async () => {
    vi.mocked(allIntegrations.messenger?.runAction)?.mockImplementation(
      (action: string) =>
        Promise.resolve(
          action === "getCommentAttachment"
            ? {
                type: "photo",
                attachment: {
                  sourceId: "attachment-photo-1",
                  fileType: "image",
                  mimeType: "image/jpeg",
                  originPath: "public/ws/ws-1/photo",
                  size: 3,
                },
              }
            : { created_time: "2026-01-01T00:00:00.000Z" },
        ),
    )

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-photo-1",
        fromId: "commenter-1",
        postId: "post-1",
        videoUrl: "https://video.xx.fbcdn.test/comment-video.mp4",
      },
    })

    expect(mockDownloadCommentMediaAttachment).not.toHaveBeenCalled()
    expect(mockCreateOrUpdateWithAttachments).toHaveBeenCalledTimes(1)
  })

  test("still saves a Facebook video comment when the video download fails", async () => {
    mockDownloadCommentMediaAttachment.mockResolvedValueOnce(undefined)

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-video-fail-1",
        fromId: "commenter-1",
        postId: "post-1",
        videoUrl: "https://video.xx.fbcdn.test/comment-video.mp4",
      },
    })

    expect(mockCreateOrUpdateWithAttachments).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
  })

  // A retry of this job after the message save already committed always sees
  // `isNew: false`; skipping the enqueue there would silently drop the
  // auto-reply. De-duplication is the queue's job (`jobId` + retained
  // completed jobs), not this handler's.
  test("still enqueues comment automation when the save result is isNew=false (job retry)", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-dup-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello again",
        postId: "post-1",
      },
    })

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.objectContaining({ type: "processCommentAutomation" }),
      {
        jobId: "comment-auto-comment-dup-1",
        removeOnComplete: { age: 86_400 },
      },
    )
  })

  test("enqueues comment automation for new comments when save result isNew=true", async () => {
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-new-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      {
        type: "processCommentAutomation",
        data: {
          integrationType: "messenger",
          integrationIdentifier: "inbox-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-new",
          commentId: "comment-new-1",
          postId: "post-1",
          channelPostId: "post-row-1",
          parentId: undefined,
          fromId: "commenter-1",
          message: "hello",
          createdTime: 1_783_674_105,
        },
      },
      {
        jobId: "comment-auto-comment-new-1",
        removeOnComplete: { age: 86_400 },
      },
    )
  })

  test("a live Instagram comment is flagged and paced on the account's timeline", async () => {
    vi.useFakeTimers({ now: new Date("2026-10-01T00:00:00Z") })
    mockReserveLiveCommentWindow.mockResolvedValue(Date.now() + 400)
    try {
      await receiveComment({
        integrationType: "instagram",
        integrationIdentifier: "inbox-1",
        commentData: {
          commentId: "comment-live-1",
          fromId: "commenter-1",
          message: "price?",
          postId: "live-media-1",
          createdTime: 1_783_674_105,
          isLive: true,
        },
      })
    } finally {
      vi.useRealTimers()
    }

    expect(mockReserveLiveCommentWindow).toHaveBeenCalledWith({
      channelType: "instagram",
      integrationIdentifier: "inbox-1",
      spanMs: 50,
    })
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.objectContaining({
        data: expect.objectContaining({ isLive: true }),
      }),
      {
        jobId: "comment-auto-comment-live-1",
        removeOnComplete: { age: 86_400 },
        delay: 400,
      },
    )
  })

  test("a reel comment whose live state Facebook cannot confirm reaches the automations as a post comment", async () => {
    vi.mocked(allIntegrations.messenger?.runAction)?.mockImplementation(
      (action: string) =>
        Promise.resolve(
          action === "getCommentAttachment"
            ? { type: null, liveState: "unknown" }
            : { created_time: "2026-01-01T00:00:00.000Z" },
        ),
    )

    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-reel-1",
        fromId: "commenter-1",
        message: "price?",
        postId: "page_reel-1",
        createdTime: 1_783_674_105,
      },
    })

    const job = mockIntegrationQueueAdd.mock.calls.find(
      ([name]) => name === "processCommentAutomation",
    )
    expect(job?.[1].data.commentId).toBe("comment-reel-1")
    expect(job?.[1].data.isLive).toBeUndefined()
  })

  test("a pacing failure processes the live comment immediately", async () => {
    mockReserveLiveCommentWindow.mockRejectedValue(new Error("redis down"))

    await receiveComment({
      integrationType: "instagram",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-live-2",
        fromId: "commenter-1",
        postId: "live-media-1",
        isLive: true,
      },
    })

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.anything(),
      {
        jobId: "comment-auto-comment-live-2",
        removeOnComplete: { age: 86_400 },
        delay: 0,
      },
    )
  })

  // A missed-comment replay already runs on the `low` queue, paced by its run:
  // it must date the message at the comment (so the source-id dedup finds the
  // webhook's row), run its one automation inline under the replay marker, and
  // never put a job on the `integration` queue.
  test("a missed-comment replay runs its one automation inline, off the integration queue", async () => {
    await receiveComment({
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-old-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello",
        postId: "post-1",
        createdTime: 1_783_674_105,
      },
      replay: { automationId: "automation-9" },
    })

    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "comment-old-1",
        createdAt: new Date(1_783_674_105 * 1000),
      }),
    )
    expect(mockRunAsMissedCommentReplay).toHaveBeenCalledTimes(1)
    expect(mockProcessCommentAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        commentId: "comment-old-1",
        onlyAutomationId: "automation-9",
      }),
    )
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.anything(),
      expect.anything(),
    )
  })

  test("uses attempts=1 when enqueueing Threads comment automation", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "threads" },
      integrationRow: fakeIntegrationRow,
    } as never)

    await receiveComment({
      integrationType: "threads",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-threads-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        message: "hello from threads",
        postId: "post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      {
        type: "processCommentAutomation",
        data: {
          integrationType: "threads",
          integrationIdentifier: "inbox-1",
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-new",
          commentId: "comment-threads-1",
          postId: "post-1",
          channelPostId: "post-row-1",
          parentId: undefined,
          fromId: "commenter-1",
          message: "hello from threads",
          createdTime: 1_783_674_105,
        },
      },
      {
        jobId: "comment-auto-comment-threads-1",
        removeOnComplete: { age: 86_400 },
        attempts: 1,
      },
    )
  })

  test("saves a Threads GIF reply with its GIF attached", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "threads" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFetchThreadsCommentAttachments.mockResolvedValueOnce([
      {
        sourceId: "attachment-1",
        fileType: "image",
        mimeType: "image/gif",
        originPath: "public/ws/ws-1/gif",
        size: 3,
      },
    ])

    await receiveComment({
      integrationType: "threads",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-threads-gif-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        postId: "post-1",
      },
    })

    expect(mockFetchThreadsCommentAttachments).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      commentId: "comment-threads-gif-1",
      integrationRow: fakeIntegrationRow,
    })
    expect(mockCreateOrUpdateWithAttachments).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
  })

  // TikTok's public reply is not idempotent either: a retry posts a second
  // visible reply under the same comment, with no id to resume from.
  test("uses attempts=1 when enqueueing TikTok comment automation", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue({
      displayName: "Commenter",
      username: "commenter",
      isOwner: false,
    })

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-1",
        fromId: "+ABc1D2/E0fGhijkl",
        fromName: "Commenter",
        message: "hello from tiktok",
        postId: "video-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.anything(),
      {
        jobId: "comment-auto-comment-tiktok-1",
        removeOnComplete: { age: 86_400 },
        attempts: 1,
      },
    )
  })

  test("saves a TikTok image comment with its image attached", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue({
      displayName: "Commenter",
      isOwner: false,
      imageUrl: "https://p16.tiktokcdn.test/comment-image.jpeg",
    })
    mockDownloadCommentMediaAttachment.mockResolvedValueOnce({
      sourceId: "attachment-1",
      fileType: "image",
      mimeType: "image/jpeg",
      originPath: "public/ws/ws-1/image",
      size: 3,
    })

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-image-1",
        fromId: "+ABc1D2/E0fGhijkl",
        postId: "video-1",
      },
    })

    expect(mockDownloadCommentMediaAttachment).toHaveBeenCalledWith({
      url: "https://p16.tiktokcdn.test/comment-image.jpeg",
      channel: "tiktok",
      workspaceId: "ws-1",
      integrationId: "integration-1",
      commentId: "comment-tiktok-image-1",
    })
    expect(mockCreateOrUpdateWithAttachments).toHaveBeenCalledTimes(1)
  })

  test("does not download anything for a TikTok comment without an image", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue({
      displayName: "Commenter",
      isOwner: false,
    })

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-text-1",
        fromId: "+ABc1D2/E0fGhijkl",
        message: "text only",
        postId: "video-1",
      },
    })

    expect(mockDownloadCommentMediaAttachment).not.toHaveBeenCalled()
    expect(mockCreateOrUpdateWithAttachments).not.toHaveBeenCalled()
  })

  // `owner` is the only self-authorship signal TikTok has — `fromId` and the
  // integration identifier are different id spaces and can never match. An
  // unresolved lookup therefore means "might be our own comment", and answering
  // it would have the account replying to itself on a channel where the reply
  // cannot be retracted by a retry policy.
  test("ingests the comment but withholds automation when the TikTok identity is unresolved", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue(undefined)

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-2",
        fromId: "+ABc1D2/E0fGhijkl",
        fromName: "Commenter",
        message: "hello from tiktok",
        postId: "video-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.anything(),
      expect.anything(),
    )
    // The comment itself still reaches the inbox — a missing display name must
    // not cost the workspace a comment.
    expect(mockCreateMessageRepository).toHaveBeenCalled()
    // …and it is looked at again later (#1715).
    expect(mockWithholdTiktokComment).toHaveBeenCalledWith(
      expect.objectContaining({
        integrationIdentifier: "inbox-1",
        commentData: expect.objectContaining({ commentId: "comment-tiktok-2" }),
      }),
    )
  })

  describe("TikTok post tracking while the commenter is unresolved", () => {
    const trackedComment = {
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-track-1",
        fromId: "+ABc1D2/E0fGhijkl",
        fromName: "Commenter",
        message: "hello from tiktok",
        postId: "video-1",
        createdTime: 1_783_674_105,
      },
    }
    const hideCalls = () =>
      mockChatQueueAdd.mock.calls.filter(
        ([action]) => action === "changeChannelMessageState",
      )

    beforeEach(() => {
      vi.mocked(
        integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
      ).mockResolvedValue({
        inbox: { ...fakeInbox, channel: "tiktok" },
        integrationRow: fakeIntegrationRow,
      } as never)
    })

    test("an unresolved author writes no contact-post row, no first-comment claim, no triggers and no hide", async () => {
      mockResolveChannelPostForComment.mockResolvedValue({
        id: "post-row-1",
        settings: {
          hideComments: true,
          hidePhoneComments: false,
          skipComments: false,
        },
      })
      mockResolveTiktokCommenterIdentity.mockResolvedValue(undefined)

      await receiveComment(trackedComment)

      // The post itself is still resolved, the commenter is not tied to it.
      expect(mockResolveChannelPostForComment).toHaveBeenCalledTimes(1)
      expect(mockRecordContactInboxPostComment).not.toHaveBeenCalled()
      expect(mockClaimFirstCommentWinner).not.toHaveBeenCalled()
      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()
      expect(hideCalls()).toHaveLength(0)
    })

    test("the re-check of a normal commenter records the row once and fires the triggers once with the first-comment outcome", async () => {
      mockFindTiktokCommentToRecheck.mockResolvedValue(
        trackedComment.commentData,
      )
      mockResolveTiktokCommenterIdentity.mockResolvedValue({
        displayName: "Commenter",
        isOwner: false,
      })

      await receiveComment({
        ...trackedComment,
        tiktokIdentityRecheck: { source: "visibility" },
      })

      expect(mockRecordContactInboxPostComment).toHaveBeenCalledTimes(1)
      expect(mockClaimFirstCommentWinner).toHaveBeenCalledTimes(1)
      expect(mockEmitPostCommentTriggers).toHaveBeenCalledTimes(1)
      expect(mockEmitPostCommentTriggers).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: { status: "inserted" } }),
      )
    })

    test("a tracking failure during the re-check keeps the withheld mark, and the retry completes tracking once", async () => {
      mockFindTiktokCommentToRecheck.mockResolvedValue(
        trackedComment.commentData,
      )
      mockResolveTiktokCommenterIdentity.mockResolvedValue({
        displayName: "Commenter",
        isOwner: false,
      })
      mockRecordContactInboxPostComment.mockRejectedValueOnce(
        new Error("db down"),
      )
      const recheck = {
        ...trackedComment,
        tiktokIdentityRecheck: { source: "visibility" },
      }

      await expect(receiveComment(recheck)).rejects.toThrow("db down")
      expect(mockSettleTiktokRecheck).not.toHaveBeenCalled()
      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()

      await receiveComment(recheck)

      expect(mockRecordContactInboxPostComment).toHaveBeenCalledTimes(2)
      expect(mockEmitPostCommentTriggers).toHaveBeenCalledTimes(1)
      expect(mockSettleTiktokRecheck).toHaveBeenCalledTimes(1)
    })

    test("the re-check of the shop's own comment writes no row and fires nothing", async () => {
      mockFindTiktokCommentToRecheck.mockResolvedValue(
        trackedComment.commentData,
      )
      mockResolveTiktokCommenterIdentity.mockResolvedValue({ isOwner: true })

      await receiveComment({
        ...trackedComment,
        tiktokIdentityRecheck: { source: "visibility" },
      })

      expect(mockRecordContactInboxPostComment).not.toHaveBeenCalled()
      expect(mockClaimFirstCommentWinner).not.toHaveBeenCalled()
      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()
    })
  })

  // #1715: once the account's own unique_identifier is known, a lookup that
  // misses (photo posts) no longer withholds the reply.
  test("answers a TikTok comment whose lookup missed when the commenter is not the remembered account", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: {
        ...fakeIntegrationRow,
        auth: { metadata: { ownerUniqueIdentifier: "+Owner/Unique1" } },
      },
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue(undefined)

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-photo-1",
        fromId: "+ABc1D2/E0fGhijkl",
        message: "bac",
        postId: "photo-post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockWithholdTiktokComment).not.toHaveBeenCalled()
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.anything(),
      expect.objectContaining({ jobId: "comment-auto-comment-tiktok-photo-1" }),
    )
  })

  test("skips a TikTok comment whose lookup missed when it is the remembered account's own", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: {
        ...fakeIntegrationRow,
        auth: { metadata: { ownerUniqueIdentifier: "+Owner/Unique1" } },
      },
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue(undefined)

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-own-1",
        fromId: "+Owner/Unique1",
        message: "thanks!",
        postId: "photo-post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.anything(),
      expect.anything(),
    )
  })

  test("remembers the account's unique_identifier when the lookup says the comment is its own", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockResolveTiktokCommenterIdentity.mockResolvedValue({ isOwner: true })

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-own-2",
        fromId: "+Owner/Unique1",
        message: "thanks!",
        postId: "video-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(mockRememberTiktokOwnerIdentifier).toHaveBeenCalledWith({
      integrationRow: { id: "integration-1", auth: {} },
      workspaceId: "ws-1",
      uniqueIdentifier: "+Owner/Unique1",
    })
    expect(mockCreateMessageRepository).not.toHaveBeenCalled()
  })

  test("a TikTok re-check stops when the comment is no longer withheld", async () => {
    mockFindTiktokCommentToRecheck.mockResolvedValue(undefined)

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-3",
        fromId: "+ABc1D2/E0fGhijkl",
        postId: "video-1",
        createdTime: 1_783_674_105,
      },
      tiktokIdentityRecheck: { source: "visibility" },
    })

    expect(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).not.toHaveBeenCalled()
    expect(mockResolveTiktokCommenterIdentity).not.toHaveBeenCalled()
  })

  // `set_to_public` may arrive without the text; the automation matches on the
  // text stored when the comment was first withheld.
  test("a TikTok re-check runs on the stored comment and settles it once the commenter is known", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "tiktok" },
      integrationRow: fakeIntegrationRow,
    } as never)
    mockFindTiktokCommentToRecheck.mockResolvedValue({
      commentId: "comment-tiktok-4",
      fromId: "+ABc1D2/E0fGhijkl",
      message: "bac",
      postId: "photo-post-1",
      createdTime: 1_783_674_105,
    })
    mockResolveTiktokCommenterIdentity.mockResolvedValue({
      displayName: "Commenter",
      isOwner: false,
    })

    await receiveComment({
      integrationType: "tiktok",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-tiktok-4",
        fromId: "",
        postId: "photo-post-1",
        createdTime: 1_783_674_106,
      },
      tiktokIdentityRecheck: { source: "visibility" },
    })

    expect(mockSettleTiktokRecheck).toHaveBeenCalledWith({
      integrationIdentifier: "inbox-1",
      commentId: "comment-tiktok-4",
    })
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "processCommentAutomation",
      expect.objectContaining({
        data: expect.objectContaining({
          message: "bac",
          fromId: "+ABc1D2/E0fGhijkl",
        }),
      }),
      expect.anything(),
    )
  })

  test("downloads and re-hosts a Threads commenter's avatar from the webhook payload", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "threads" },
      integrationRow: {
        ...fakeIntegrationRow,
        auth: { tokens: { accessToken: "threads-token" } },
      },
    } as never)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
      ),
    )

    await receiveComment({
      integrationType: "threads",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-threads-avatar-1",
        fromId: "commenter-1",
        fromName: "Commenter",
        fromAvatarUrl: "https://scontent.cdninstagram.com/avatar.jpg",
        message: "hello from threads",
        postId: "post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(fetch).toHaveBeenCalledWith(
      "https://scontent.cdninstagram.com/avatar.jpg",
      expect.objectContaining({
        headers: {
          Authorization: "Bearer threads-token",
          "User-Agent": "node",
        },
      }),
    )
    expect(mockUploaderPutObject).toHaveBeenCalledWith(
      expect.stringMatching(AVATAR_STORAGE_PATH_PATTERN),
      expect.anything(),
      { ACL: "public-read", ContentLength: 3, ContentType: "image/jpeg" },
      // No cancellation signal: an avatar upload has no deadline.
      undefined,
    )
    expect(mockSetAvatarIfEmptyOrSentinel).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        avatar: expect.stringMatching(AVATAR_STORAGE_PATH_PATTERN),
      }),
    )
  })

  // The re-host is pure waste for a returning commenter:
  // `buildExistingContactMatch` never reads `incomingContact.avatar`, so every
  // repeat comment would leave one orphaned public object behind.
  test("does not re-host the avatar when the contact already has one", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "threads" },
      integrationRow: {
        ...fakeIntegrationRow,
        auth: { tokens: { accessToken: "threads-token" } },
      },
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: { ...fakeContact, avatar: "public/space/ws-1/avatars/existing" },
    })
    vi.stubGlobal("fetch", vi.fn())

    await receiveComment({
      integrationType: "threads",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-threads-avatar-2",
        fromId: "commenter-1",
        fromName: "Commenter",
        fromAvatarUrl: "https://scontent.cdninstagram.com/avatar.jpg",
        message: "hello again",
        postId: "post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(fetch).not.toHaveBeenCalled()
    expect(mockUploaderPutObject).not.toHaveBeenCalled()
  })

  test("re-hosts the avatar when the contact has a no-avatar sentinel", async () => {
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "threads" },
      integrationRow: {
        ...fakeIntegrationRow,
        auth: { tokens: { accessToken: "threads-token" } },
      },
    } as never)
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: {
        ...fakeContact,
        avatar: "public/img/no_avatar.jpg?time=1234",
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }),
      ),
    )

    await receiveComment({
      integrationType: "threads",
      integrationIdentifier: "inbox-1",
      commentData: {
        commentId: "comment-threads-avatar-sentinel",
        fromId: "commenter-1",
        fromName: "Commenter",
        fromAvatarUrl: "https://scontent.cdninstagram.com/avatar.jpg",
        message: "hello again",
        postId: "post-1",
        createdTime: 1_783_674_105,
      },
    })

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(mockUploaderPutObject).toHaveBeenCalledTimes(1)
    expect(mockSetAvatarIfEmptyOrSentinel).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        avatar: expect.stringMatching(AVATAR_STORAGE_PATH_PATTERN),
      }),
    )
  })

  describe("commenter avatar download", () => {
    const PUBLIC_IP = "93.184.216.34"

    const receiveAvatarComment = (
      integrationType: "threads" | "tiktok",
      fromAvatarUrl: string,
    ) =>
      receiveComment({
        integrationType,
        integrationIdentifier: "inbox-1",
        commentData: {
          commentId: `comment-${integrationType}-avatar-download`,
          fromId: "commenter-1",
          fromName: "Commenter",
          fromAvatarUrl,
          message: "hello",
          postId: "post-1",
          createdTime: 1_783_674_105,
        },
      })

    const avatarResponse = (init: ResponseInit = {}) =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/jpeg" },
        status: 200,
        ...init,
      })

    beforeEach(() => {
      vi.mocked(
        integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
      ).mockResolvedValue({
        inbox: { ...fakeInbox, channel: "threads" },
        integrationRow: {
          ...fakeIntegrationRow,
          auth: { tokens: { accessToken: "threads-token" } },
        },
      } as never)
      mockNet.check.mockReset()
      mockNet.check.mockImplementation(async (url: string) =>
        new URL(url).hostname.endsWith(".example")
          ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
          : await realCheckSsrfSafety(url),
      )
      mockNet.pinnedGet.mockReset()
      mockNet.pinnedGet.mockImplementation(async () => avatarResponse())
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async () => avatarResponse()),
      )
    })

    test.each([
      "http://127.0.0.1/avatar.jpg",
      "http://10.0.0.5/avatar.jpg",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/avatar.jpg",
    ])("does not request %s and stores no avatar", async (url) => {
      await receiveAvatarComment("threads", url)

      expect(fetch).not.toHaveBeenCalled()
      expect(mockNet.pinnedGet).not.toHaveBeenCalled()
      expect(mockUploaderPutObject).not.toHaveBeenCalled()
      expect(mockSetAvatarIfEmptyOrSentinel).not.toHaveBeenCalled()
    })

    test("does not follow a redirect from Meta's CDN to a private address", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockImplementation(async () =>
            Response.redirect("http://127.0.0.1/secret", 302),
          ),
      )

      await receiveAvatarComment(
        "threads",
        "https://scontent.cdninstagram.com/avatar.jpg",
      )

      expect(mockNet.pinnedGet).not.toHaveBeenCalled()
      expect(mockUploaderPutObject).not.toHaveBeenCalled()
    })

    test("downloads an avatar on another public host without the Threads token", async () => {
      await receiveAvatarComment("threads", "https://other.example/avatar.jpg")

      expect(fetch).not.toHaveBeenCalled()
      expect(mockNet.pinnedGet).toHaveBeenCalledWith(
        expect.objectContaining({
          address: PUBLIC_IP,
          headers: { "User-Agent": "node" },
        }),
      )
      expect(mockUploaderPutObject).toHaveBeenCalledTimes(1)
    })

    test("downloads a TikTok commenter's avatar through the checked path", async () => {
      vi.mocked(
        integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
      ).mockResolvedValue({
        inbox: { ...fakeInbox, channel: "tiktok" },
        integrationRow: fakeIntegrationRow,
      } as never)
      mockResolveTiktokCommenterIdentity.mockResolvedValue({
        displayName: "Commenter",
        isOwner: false,
      })

      await receiveAvatarComment(
        "tiktok",
        "https://p16.tiktokcdn.example/a.jpg",
      )

      expect(mockNet.pinnedGet).toHaveBeenCalledWith(
        expect.objectContaining({ headers: { "User-Agent": "node" } }),
      )
      expect(mockUploaderPutObject).toHaveBeenCalledTimes(1)
    })

    test("stores no avatar when the answer is not OK", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async () => avatarResponse({ status: 404 })),
      )

      await receiveAvatarComment(
        "threads",
        "https://scontent.cdninstagram.com/avatar.jpg",
      )

      expect(mockUploaderPutObject).not.toHaveBeenCalled()
      expect(mockSetAvatarIfEmptyOrSentinel).not.toHaveBeenCalled()
    })

    test("stores no avatar over 10 MiB", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async () =>
          avatarResponse({
            headers: {
              "content-length": String(10 * 1024 * 1024 + 1),
              "content-type": "image/jpeg",
            },
          }),
        ),
      )

      await receiveAvatarComment(
        "threads",
        "https://scontent.cdninstagram.com/avatar.jpg",
      )

      expect(mockUploaderPutObject).not.toHaveBeenCalled()
    })
  })
})

// ---------------------------------------------------------------------------
// WhatsApp Business-Scoped User ID (BSUID) support
// ---------------------------------------------------------------------------

describe("receiveMessage — BSUID resolver chain (D3)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "whatsapp" },
      integrationRow: fakeIntegrationRow,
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
  })

  test("falls back to matching by sourceUserId when the sourceId lookup misses (returning username adopter)", async () => {
    const bsuidContactInbox = {
      ...fakeContactInbox,
      id: "ci-bsuid",
      contactId: "contact-bsuid",
      sourceId: "user.bsuid-1",
      sourceUserId: "user.bsuid-1",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-bsuid" },
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined) // resolveBySourceId miss
      .mockResolvedValueOnce(bsuidContactInbox) // resolveBySourceUserId hit
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84900000099",
        sourceUserId: "user.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({
      ...baseProps,
      integrationType: "whatsapp",
    })

    expect(mockFindContactInbox).toHaveBeenCalledTimes(2)
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "ci-bsuid" }),
    )
  })

  test("falls back to matching by sourceParentUserId after both earlier probes miss", async () => {
    const parentMatchedContactInbox = {
      ...fakeContactInbox,
      id: "ci-parent",
      contactId: "contact-parent",
      sourceId: "84900000099",
      sourceUserId: "user.bsuid-old",
      sourceParentUserId: "parent.bsuid-1",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-parent" },
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(parentMatchedContactInbox)
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84900000099",
        sourceUserId: "user.bsuid-new",
        sourceParentUserId: "parent.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockFindContactInbox).toHaveBeenCalledTimes(3)
    expect(mockSyncScopedIdentity).toHaveBeenCalledWith(
      expect.objectContaining({ matchedBy: "sourceParentUserId" }),
    )
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "ci-parent" }),
    )
  })

  test("adopts a parent-repaired phone transition with the observed old phone", async () => {
    const parentMatchedContactInbox = {
      ...fakeContactInbox,
      id: "ci-parent-phone",
      contactId: "contact-parent-phone",
      sourceId: "84900000001",
      sourceUserId: "user.bsuid-old",
      sourceParentUserId: "parent.bsuid-1",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-parent-phone" },
    }
    const repairedContactInbox = {
      ...parentMatchedContactInbox,
      sourceId: "84900000002",
      sourceUserId: "user.bsuid-new",
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(parentMatchedContactInbox)
    mockSyncScopedIdentity.mockResolvedValueOnce({
      contactInbox: repairedContactInbox,
      phoneTransition: {
        previousPhone: "84900000001",
        newPhone: "84900000002",
      },
    })
    mockAdoptPhoneNumberIfSafe.mockResolvedValueOnce({
      ...fakeContact,
      id: "contact-parent-phone",
      phoneNumber: "+84900000002",
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84900000002",
        sourceUserId: "user.bsuid-new",
        sourceParentUserId: "parent.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockAdoptPhoneNumberIfSafe).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-parent-phone",
      previousPhone: "84900000001",
      newPhone: "84900000002",
    })
    expect(mockContactUpdate).not.toHaveBeenCalled()
  })

  test("does not adopt a hidden BSUID after a parent-matched route repair", async () => {
    const parentMatchedContactInbox = {
      ...fakeContactInbox,
      id: "ci-parent-hidden",
      contactId: "contact-parent-hidden",
      sourceId: "84900000001",
      sourceUserId: "user.bsuid-old",
      sourceParentUserId: "parent.bsuid-1",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-parent-hidden" },
    }
    const repairedContactInbox = {
      ...parentMatchedContactInbox,
      sourceId: "user.bsuid-new",
      sourceUserId: "user.bsuid-new",
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(parentMatchedContactInbox)
    mockSyncScopedIdentity.mockResolvedValueOnce({
      contactInbox: repairedContactInbox,
      learnedPrimaryIdentity: undefined,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "user.bsuid-new",
        sourceUserId: "user.bsuid-new",
        sourceParentUserId: "parent.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockSyncScopedIdentity).toHaveBeenCalledWith(
      expect.objectContaining({ matchedBy: "sourceParentUserId" }),
    )
    expect(mockAdoptPhoneNumberIfSafe).not.toHaveBeenCalled()
    expect(mockContactUpdate).not.toHaveBeenCalled()
  })

  test.each([
    "conflict",
    "stale",
  ])("does not write Contact.phoneNumber after a parent-fallback D6 %s", async () => {
    const parentMatchedContactInbox = {
      ...fakeContactInbox,
      id: "ci-parent-failed-rotation",
      contactId: "contact-parent-failed-rotation",
      sourceId: "user.bsuid-old",
      sourceUserId: "user.bsuid-old",
      sourceParentUserId: "parent.bsuid-1",
      channel: "whatsapp",
      contact: {
        ...fakeContact,
        id: "contact-parent-failed-rotation",
      },
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(parentMatchedContactInbox)
    mockSyncScopedIdentity.mockResolvedValueOnce({
      contactInbox: parentMatchedContactInbox,
      learnedPrimaryIdentity: undefined,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84900000002",
        sourceUserId: "user.bsuid-new",
        sourceParentUserId: "parent.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockAdoptPhoneNumberIfSafe).not.toHaveBeenCalled()
    expect(mockContactUpdate).not.toHaveBeenCalled()
  })

  test("writes a revealed phone on a sourceUserId-keyed row with the main-branch update path", async () => {
    const bsuidMatchedContactInbox = {
      ...fakeContactInbox,
      id: "ci-bsuid-phone",
      contactId: "contact-bsuid-phone",
      sourceId: "user.bsuid-1",
      sourceUserId: "user.bsuid-1",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-bsuid-phone" },
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(bsuidMatchedContactInbox)
    mockSyncScopedIdentity.mockResolvedValueOnce({
      contactInbox: bsuidMatchedContactInbox,
      learnedPrimaryIdentity: { value: "84900000002" },
    })
    mockFillEmptyPhoneNumber.mockResolvedValueOnce({
      ...fakeContact,
      id: "contact-bsuid-phone",
      phoneNumber: "+84900000002",
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84900000002",
        sourceUserId: "user.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockFillEmptyPhoneNumber).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      existing: expect.objectContaining({ id: "contact-bsuid-phone" }),
      phoneNumber: "+84900000002",
    })
    expect(mockContactUpdate).not.toHaveBeenCalled()
    expect(mockAdoptPhoneNumberIfSafe).not.toHaveBeenCalled()
  })

  test("keeps an existing phone when Meta reveals the phone for a sourceUserId-keyed row", async () => {
    const bsuidMatchedContactInbox = {
      ...fakeContactInbox,
      id: "ci-bsuid-operator-phone",
      contactId: "contact-bsuid-operator-phone",
      sourceId: "user.bsuid-1",
      sourceUserId: "user.bsuid-1",
      channel: "whatsapp",
      contact: {
        ...fakeContact,
        id: "contact-bsuid-operator-phone",
        phoneNumber: "+84888888888",
      },
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(bsuidMatchedContactInbox)
    mockSyncScopedIdentity.mockResolvedValueOnce({
      contactInbox: bsuidMatchedContactInbox,
      learnedPrimaryIdentity: { value: "84900000002" },
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84900000002",
        sourceUserId: "user.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockFillEmptyPhoneNumber).not.toHaveBeenCalled()
    expect(mockContactUpdate).not.toHaveBeenCalled()
    expect(mockAdoptPhoneNumberIfSafe).not.toHaveBeenCalled()
  })

  test("logs and keeps processing when a revealed-phone update fails", async () => {
    const updateError = new Error("contact update failed")
    const bsuidMatchedContactInbox = {
      ...fakeContactInbox,
      id: "ci-bsuid-phone-failure",
      contactId: "contact-bsuid-phone-failure",
      sourceId: "user.bsuid-1",
      sourceUserId: "user.bsuid-1",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-bsuid-phone-failure" },
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(bsuidMatchedContactInbox)
    mockSyncScopedIdentity.mockResolvedValueOnce({
      contactInbox: bsuidMatchedContactInbox,
      learnedPrimaryIdentity: { value: "84900000002" },
    })
    mockFillEmptyPhoneNumber.mockRejectedValueOnce(updateError)
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84900000002",
        sourceUserId: "user.bsuid-1",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await expect(
      receiveMessage({ ...baseProps, integrationType: "whatsapp" }),
    ).resolves.toBeDefined()

    expect(logger.warn).toHaveBeenCalledWith(
      {
        err: updateError,
        contactId: "contact-bsuid-phone-failure",
        contactInboxId: "ci-bsuid-phone-failure",
      },
      "Contact.phoneNumber fill from the channel identity failed",
    )
  })

  test("never re-runs the sourceId lookup as sourceUserId — sourceId match wins first and short-circuits", async () => {
    mockFindContactInbox.mockResolvedValueOnce({
      ...fakeContactInbox,
      channel: "whatsapp",
      contact: fakeContact,
    })
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "psid-123",
        sourceUserId: "user.bsuid-2",
        firstName: "Test",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    // Only ONE lookup — resolveBySourceId hit, so resolveBySourceUserId never runs.
    expect(mockFindContactInbox).toHaveBeenCalledTimes(1)
  })

  test("backfills sourceUserId/sourceUsername onto the matched row via syncScopedIdentity", async () => {
    mockFindContactInbox.mockResolvedValueOnce({
      ...fakeContactInbox,
      channel: "whatsapp",
      sourceUserId: null,
      sourceUsername: null,
      contact: fakeContact,
    })
    const incomingContact = {
      sourceId: "psid-123",
      sourceUserId: "user.bsuid-3",
      sourceUsername: "@handle",
      firstName: "Test",
    }
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: incomingContact,
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockSyncScopedIdentity).toHaveBeenCalledWith(
      expect.objectContaining({
        incomingContact: expect.objectContaining({
          sourceUserId: "user.bsuid-3",
          sourceUsername: "@handle",
        }),
      }),
    )
  })
})

describe("receiveMessage — new BSUID-keyed contact creation (D2/D8/§8.1)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    mockWorkspaceFind.mockResolvedValue({ ownerId: "owner-1" })
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: { ...fakeInbox, channel: "whatsapp" },
      integrationRow: fakeIntegrationRow,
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
    mockFindContactInbox.mockResolvedValue(undefined)
  })

  test("creates a BSUID-keyed row (sourceId === sourceUserId) with both new columns set", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "user.bsuid-4",
        sourceUserId: "user.bsuid-4",
        sourceUsername: "@adopter",
        firstName: "Adopter",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
          sourceId: "user.bsuid-4",
          sourceUserId: "user.bsuid-4",
          sourceUsername: "@adopter",
          channel: "whatsapp",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({
        sourceId: "user.bsuid-4",
        sourceUserId: "user.bsuid-4",
        sourceUsername: "@adopter",
      }),
    )
  })

  test("persists sourceParentUserId when creating a contact inbox", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84901234567",
        sourceUserId: "user.bsuid-parent",
        sourceParentUserId: "parent.bsuid-parent",
        firstName: "Adopter",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
          sourceParentUserId: "parent.bsuid-parent",
          channel: "whatsapp",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({
        sourceParentUserId: "parent.bsuid-parent",
      }),
    )
  })

  test("does NOT infer locale/timezone from a BSUID-keyed sourceId, even one shaped like a phone number (§8.1)", async () => {
    // Deliberately picks a value that WOULD have been mis-parsed as a valid
    // Vietnamese phone number by the pre-fix code path (`inbox.channel ===
    // "whatsapp"` unconditionally used `sourceId` as the phone hint).
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84901234567",
        sourceUserId: "84901234567",
        firstName: "Adopter",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateNewContactWithMac.mockResolvedValue({
      ok: true,
      value: {
        newContact: {
          ...fakeContact,
          id: "contact-new",
          blockedAt: null,
          createdAt: new Date("2026-06-21T00:00:00Z"),
        },
        contactInbox: {
          ...fakeContactInbox,
          id: "ci-new",
          contactId: "contact-new",
          sourceId: "84901234567",
          sourceUserId: "84901234567",
          channel: "whatsapp",
        },
        conversation: fakeConversation,
      },
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    const rows = await runCapturedNewContactCreate()
    expect(rows).toContainEqual(
      expect.objectContaining({
        locale: undefined,
        timezone: undefined,
      }),
    )
  })

  test("recovers via the resolver chain when contact creation loses a unique-violation race (D8)", async () => {
    const winnerContactInbox = {
      ...fakeContactInbox,
      id: "ci-winner",
      contactId: "contact-winner",
      sourceId: "user.bsuid-5",
      sourceUserId: "user.bsuid-5",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-winner" },
    }
    // Initial resolver chain (both miss) already configured via the shared
    // `mockFindContactInbox.mockResolvedValue(undefined)` in beforeEach;
    // queue the recovery lookup's hit on top of it.
    mockFindContactInbox.mockResolvedValueOnce(undefined) // initial resolveBySourceId
    mockFindContactInbox.mockResolvedValueOnce(undefined) // initial resolveBySourceUserId
    mockFindContactInbox.mockResolvedValueOnce(winnerContactInbox) // recovery resolveBySourceId

    const raceError = Object.assign(new Error("duplicate key value"), {
      code: "23505",
    })
    mockCreateNewContactWithMac.mockRejectedValueOnce(raceError)
    mockIsUniqueViolationError.mockReturnValue(true)

    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "user.bsuid-5",
        sourceUserId: "user.bsuid-5",
        firstName: "Adopter",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({
      ...baseProps,
      integrationType: "whatsapp",
    })

    expect(mockIsUniqueViolationError).toHaveBeenCalled()
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "ci-winner" }),
    )
  })

  test("recovers when contact creation loses the sourceParentUserId unique-constraint race", async () => {
    const winnerContactInbox = {
      ...fakeContactInbox,
      id: "ci-parent-winner",
      contactId: "contact-parent-winner",
      sourceId: "84901234567",
      sourceUserId: "user.bsuid-new",
      sourceParentUserId: "parent.bsuid-shared",
      channel: "whatsapp",
      contact: { ...fakeContact, id: "contact-parent-winner" },
    }
    mockFindContactInbox
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(winnerContactInbox)
    const raceError = new Error("duplicate parent identity")
    mockCreateNewContactWithMac.mockRejectedValueOnce(raceError)
    mockIsUniqueViolationError.mockImplementation(
      (error: unknown, constraint?: string) =>
        error === raceError &&
        constraint === "ContactInbox_inboxId_sourceParentUserId_key",
    )
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: {
        sourceId: "84901234567",
        sourceUserId: "user.bsuid-new",
        sourceParentUserId: "parent.bsuid-shared",
        firstName: "Adopter",
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await receiveMessage({ ...baseProps, integrationType: "whatsapp" })

    expect(mockIsUniqueViolationError).toHaveBeenCalledWith(
      raceError,
      "ContactInbox_inboxId_sourceParentUserId_key",
    )
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "ci-parent-winner" }),
    )
  })

  test("rethrows a creation error that is not a unique-violation race", async () => {
    mockIsUniqueViolationError.mockReturnValue(false)
    mockCreateNewContactWithMac.mockRejectedValueOnce(
      new Error("connection reset"),
    )
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "user.bsuid-6", firstName: "Adopter" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })

    await expect(
      receiveMessage({ ...baseProps, integrationType: "whatsapp" }),
    ).rejects.toThrow("connection reset")
  })
})

describe("receiveMessage — outbound automated response on message echoes", () => {
  const echoMessage = {
    ...baseIncomingMessage,
    sourceId: "echo-src-1",
    messageType: "outgoing" as const,
    text: "shipping info",
    attachments: [],
  }

  const echoCreatedMessage = {
    ...fakeCreatedMessage,
    id: "msg-echo",
    sourceId: "echo-src-1",
    messageType: "outgoing",
    senderType: "user",
    text: "shipping info",
  }

  beforeEach(() => {
    vi.clearAllMocks()

    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)

    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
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
      message: echoCreatedMessage,
      isNew: true,
    })
    mockFindLastByConversation.mockResolvedValue([])
    mockParseAppointmentCancelPostback.mockReturnValue(null)
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockRunChannelHandler.mockResolvedValue({
      message: echoMessage,
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
  })

  const outboundCheckCalls = () =>
    mockChatQueueAdd.mock.calls.filter(
      ([action]) => action === "checkOutboundAutomatedResponse",
    )

  test("enqueues the check for an echo of a human agent's own reply", async () => {
    await receiveMessage(baseProps)

    expect(mockFindLastByConversation).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({
        messageTypes: ["outgoing"],
        workspaceId: "ws-1",
      }),
    )
    expect(outboundCheckCalls()).toHaveLength(1)
    expect(outboundCheckCalls()[0]?.[1]).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          message: { id: "msg-echo", text: "shipping info" },
        }),
      }),
    )
  })

  test("skips the check when the echo duplicates a message ChatbotX itself sent", async () => {
    // A sourceId dedupe miss: our own row is already there, so the echo was
    // inserted a second time. Running keyword automation over it would let an
    // outbound rule match the bot's own reply.
    mockFindLastByConversation.mockResolvedValue([
      { id: "msg-bot-send", text: "shipping info" },
    ])

    await receiveMessage(baseProps)

    expect(outboundCheckCalls()).toHaveLength(0)
  })

  test("does not treat the echo's own row as a duplicate of itself", async () => {
    mockFindLastByConversation.mockResolvedValue([
      { id: "msg-echo", text: "shipping info" },
      { id: "msg-other", text: "something else" },
    ])

    await receiveMessage(baseProps)

    expect(outboundCheckCalls()).toHaveLength(1)
  })

  test("fails closed when the self-send lookup throws", async () => {
    mockFindLastByConversation.mockRejectedValue(new Error("shard down"))

    await receiveMessage(baseProps)

    expect(outboundCheckCalls()).toHaveLength(0)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-1" }),
      "Skipped outbound automated response check after an error",
    )
  })

  test("does not run for inbound messages", async () => {
    mockRunChannelHandler.mockResolvedValue({
      message: { ...baseIncomingMessage, attachments: [] },
      contact: { sourceId: "psid-123", firstName: "Test" },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })

    await receiveMessage(baseProps)

    expect(mockFindLastByConversation).not.toHaveBeenCalled()
    expect(outboundCheckCalls()).toHaveLength(0)
  })

  test("does not run for an inactive workspace", async () => {
    mockWorkspaceIsActiveNow.mockReturnValue(false)

    await receiveMessage(baseProps)

    expect(mockFindLastByConversation).toHaveBeenCalledTimes(1)
    expect(outboundCheckCalls()).toHaveLength(0)
  })
})

describe("receiveMessage — channel orders (activity and event)", () => {
  const ORDER_TIME = new Date("2026-12-15T03:04:05.000Z")
  const channelOrder = {
    title: "sp1 description",
    amountText: "$124.00",
    createdAt: ORDER_TIME,
  }
  const parsedOrder = (overrides: Record<string, unknown> = {}) => ({
    message: {
      ...baseIncomingMessage,
      messageType: "outgoing",
      contentAttributes: {
        type: "channel_order",
        title: channelOrder.title,
        amountText: channelOrder.amountText,
      },
      attachments: [],
    },
    contact: { sourceId: "psid-123" },
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    echoOrigin: "firstParty",
    channelOrder,
    ...overrides,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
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
    mockFindLastByConversation.mockResolvedValue([])
    mockRecordContactActivity.mockResolvedValue(true)
    mockEmitChannelOrderCreated.mockReset()
    mockEmitChannelOrderCreated.mockResolvedValue(undefined)
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockRunChannelHandler.mockResolvedValue(parsedOrder())
  })

  test("records the order on the inbox at the channel's own time, then saves, then emits once on the receiving contact inbox", async () => {
    const callOrder: string[] = []
    mockRecordContactActivity.mockImplementation(() => {
      callOrder.push("recordActivity")
      return Promise.resolve(true)
    })
    mockCreateOrUpdate.mockImplementation(() => {
      callOrder.push("save")
      return Promise.resolve({ message: fakeCreatedMessage, isNew: true })
    })
    mockEmitChannelOrderCreated.mockImplementation(() => {
      callOrder.push("emit")
      return Promise.resolve()
    })

    await receiveMessage(baseProps)

    expect(mockRecordContactActivity).toHaveBeenCalledWith({
      entries: [
        {
          activityType: "channelOrderCreated",
          contactId: fakeContactInbox.contactId,
          occurredAt: ORDER_TIME,
          referenceId: fakeInbox.id,
          referenceType: "inbox",
        },
      ],
      workspaceId: fakeInbox.workspaceId,
    })
    expect(mockEmitChannelOrderCreated).toHaveBeenCalledTimes(1)
    expect(mockEmitChannelOrderCreated).toHaveBeenCalledWith(
      fakeInbox.workspaceId,
      fakeContactInbox.contactId,
      {
        channel: fakeInbox.channel,
        inboxId: fakeInbox.id,
        conversationId: fakeConversation.id,
        messageId: fakeCreatedMessage.id,
        title: "sp1 description",
        amountText: "$124.00",
      },
      fakeContactInbox.id,
    )
    expect(callOrder).toEqual(["recordActivity", "save", "emit"])
  })

  test("an order without a name carries no title", async () => {
    mockRunChannelHandler.mockResolvedValue(
      parsedOrder({
        channelOrder: { amountText: "₫111", createdAt: ORDER_TIME },
      }),
    )

    await receiveMessage(baseProps)

    const metadata = mockEmitChannelOrderCreated.mock.calls[0]?.[2]
    expect(metadata).toMatchObject({ amountText: "₫111" })
    expect(metadata?.title).toBeUndefined()
  })

  test("a failed activity write rethrows with nothing saved or emitted; the retry saves, records and emits exactly once", async () => {
    mockRecordContactActivity.mockRejectedValueOnce(new Error("db down"))

    await expect(receiveMessage(baseProps)).rejects.toThrow("db down")
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
    expect(mockEmitChannelOrderCreated).not.toHaveBeenCalled()

    await receiveMessage(baseProps)

    expect(mockRecordContactActivity).toHaveBeenCalledTimes(2)
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockEmitChannelOrderCreated).toHaveBeenCalledTimes(1)
  })

  test("a duplicate delivery repeats the idempotent write, saves nothing new and emits nothing", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })

    await receiveMessage(baseProps)

    expect(mockRecordContactActivity).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockEmitChannelOrderCreated).not.toHaveBeenCalled()
  })

  test("two overlapping deliveries of the same order give one message, one activity and one event", async () => {
    // A fake store that dedupes by source id, as the real repository does
    // under its per-(conversation, source id) lock and unique index.
    const stored = new Map<string, unknown>()
    mockCreateOrUpdate.mockImplementation(
      async (input: { sourceId: string }) => {
        await Promise.resolve()
        const existing = stored.get(input.sourceId)
        if (existing) {
          return { message: existing, isNew: false }
        }
        stored.set(input.sourceId, fakeCreatedMessage)
        return { message: fakeCreatedMessage, isNew: true }
      },
    )
    // Hold both calls at the activity write until both have reached it, so
    // neither can save before the other has written its activity.
    let reached = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mockRecordContactActivity.mockImplementation(async () => {
      reached += 1
      if (reached === 2) {
        release()
      }
      await gate
      return true
    })

    await Promise.all([receiveMessage(baseProps), receiveMessage(baseProps)])

    expect(stored.size).toBe(1)
    expect(mockRecordContactActivity).toHaveBeenCalledTimes(2)
    const keys = new Set(
      mockRecordContactActivity.mock.calls.flatMap(([input]) =>
        (
          input as {
            entries: {
              contactId: string
              activityType: string
              referenceType: string
              referenceId: string
            }[]
          }
        ).entries.map(
          (entry) =>
            `${entry.contactId}:${entry.activityType}:${entry.referenceType}:${entry.referenceId}`,
        ),
      ),
    )
    expect(keys.size).toBe(1)
    expect(mockEmitChannelOrderCreated).toHaveBeenCalledTimes(1)
  })

  test("the message is still saved, and the event emitted, when the activity write switch is off", async () => {
    mockRecordContactActivity.mockResolvedValue(false)

    const result = await receiveMessage(baseProps)

    expect(result).not.toBeNull()
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockEmitChannelOrderCreated).toHaveBeenCalledTimes(1)
  })

  test("a message that is not an order records nothing and emits nothing", async () => {
    mockRunChannelHandler.mockResolvedValue(parsedOrder({ channelOrder: null }))

    await receiveMessage(baseProps)

    expect(mockRecordContactActivity).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockEmitChannelOrderCreated).not.toHaveBeenCalled()
  })

  test("an inactive workspace still records and saves the order but emits nothing", async () => {
    mockWorkspaceIsActiveNow.mockReturnValue(false)

    await receiveMessage(baseProps)

    expect(mockRecordContactActivity).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockEmitChannelOrderCreated).not.toHaveBeenCalled()
  })

  test("a standby echo for a known contact records and saves the order but emits nothing", async () => {
    mockRunChannelHandler.mockResolvedValue(
      parsedOrder({
        echoOrigin: "thirdParty",
        threadControl: { delivery: "standby" },
      }),
    )

    await receiveMessage(baseProps)

    expect(mockRecordContactActivity).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockEmitChannelOrderCreated).not.toHaveBeenCalled()
  })

  test("a standby echo for an unknown contact is skipped, with no activity and no event", async () => {
    mockFindContactInbox.mockResolvedValue(undefined)
    mockRunChannelHandler.mockResolvedValue(
      parsedOrder({
        echoOrigin: "thirdParty",
        threadControl: { delivery: "standby" },
      }),
    )

    const result = await receiveMessage(baseProps)

    expect(result).toBeNull()
    expect(mockRecordContactActivity).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
    expect(mockEmitChannelOrderCreated).not.toHaveBeenCalled()
  })
})

describe("receiveMessage — conversation routing (thread control)", () => {
  const routingInbox = {
    ...fakeInbox,
    channel: "whatsapp",
    threadControlSeenAt: null,
  }
  const routingContactInbox = {
    ...fakeContactInbox,
    channel: "whatsapp",
    threadControlState: null,
    lastIncomingMessageAt: null,
  }
  const META_TIME = new Date("2026-09-29T09:00:00.000Z")
  const summary = { type: "summary" as const, text: "Wants a refund" }

  const parsed = (
    overrides: Record<string, unknown> = {},
    threadControl?: Record<string, unknown>,
  ) => ({
    message: { ...baseIncomingMessage, attachments: [] },
    contact: { sourceId: "psid-123", firstName: "Test" },
    postbackAction: encodeButtonPayload({ flowId: "42" }),
    quickReplyAction: null,
    ref: null,
    ...(threadControl ? { threadControl } : {}),
    ...overrides,
  })

  const whatsappProps = { ...baseProps, integrationType: "whatsapp" }

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindContactInbox.mockResolvedValue({
      ...routingContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: routingInbox,
      integrationRow: fakeIntegrationRow,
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
    mockFindLastByConversation.mockResolvedValue([])
    mockParseAppointmentCancelPostback.mockReturnValue(null)
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockRecordInboundDelivery.mockResolvedValue(null)
    mockAutomatedResponseEnqueueFlowAction.mockReset()
    mockAutomatedResponseEnqueueFlowAction.mockResolvedValue(undefined)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
  })

  describe("no routing info on the parse result (no threadControl)", () => {
    test("never touches conversation routing and keeps every automation", async () => {
      mockRunChannelHandler.mockResolvedValue(parsed())

      const result = await receiveMessage(whatsappProps)

      expect(mockRecordInboundDelivery).not.toHaveBeenCalled()
      expect(result?.suppressAutomation).toBe(false)
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledTimes(1)
    })
  })

  describe("T-1: owner delivery (we receive the customer message)", () => {
    test("records the owner delivery with Meta's timestamp and context before any automation", async () => {
      const callOrder: string[] = []
      mockRecordInboundDelivery.mockImplementation(() => {
        callOrder.push("recordInboundDelivery")
        return Promise.resolve(null)
      })
      mockAutomatedResponseEnqueueFlowAction.mockImplementation(() => {
        callOrder.push("automation")
        return Promise.resolve(undefined)
      })
      mockRunChannelHandler.mockResolvedValue(
        parsed(
          {},
          { delivery: "owner", context: summary, occurredAt: META_TIME },
        ),
      )

      const result = await receiveMessage(whatsappProps)

      expect(result?.suppressAutomation).toBe(false)
      expect(mockRecordInboundDelivery).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        inbox: routingInbox,
        contactInbox: expect.objectContaining({ id: "ci-1" }),
        conversationId: "conv-1",
        delivery: "owner",
        context: summary,
        occurredAt: META_TIME,
      })
      expect(callOrder).toEqual(["recordInboundDelivery", "automation"])
    })

    test("falls back to the receive time when the channel gave no timestamp", async () => {
      mockRunChannelHandler.mockResolvedValue(parsed({}, { delivery: "owner" }))

      await receiveMessage(whatsappProps)

      expect(mockRecordInboundDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          occurredAt: expect.any(Date),
          context: undefined,
        }),
      )
    })

    test("records the owner transition before the message is saved", async () => {
      const callOrder: string[] = []
      mockRecordInboundDelivery.mockImplementation(() => {
        callOrder.push("recordInboundDelivery")
        return Promise.resolve(null)
      })
      mockCreateOrUpdate.mockImplementation(() => {
        callOrder.push("save")
        return Promise.resolve({ message: fakeCreatedMessage, isNew: true })
      })
      mockRunChannelHandler.mockResolvedValue(parsed({}, { delivery: "owner" }))

      await receiveMessage(whatsappProps)

      expect(callOrder.slice(0, 2)).toEqual(["recordInboundDelivery", "save"])
    })

    test("a failed owner transition queues no automation and rethrows; the retry automates exactly once", async () => {
      mockRecordInboundDelivery.mockRejectedValueOnce(new Error("db down"))
      mockRunChannelHandler.mockResolvedValue(parsed({}, { delivery: "owner" }))

      // Attempt 1: nothing is saved, nothing is automated, the job fails.
      await expect(receiveMessage(whatsappProps)).rejects.toThrow("db down")
      expect(mockCreateOrUpdate).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error), delivery: "owner" }),
        expect.stringContaining("conversation routing state"),
      )

      // Attempt 2 (BullMQ retry): the message is still new.
      const result = await receiveMessage(whatsappProps)

      expect(result?.message).not.toBeNull()
      expect(mockRecordInboundDelivery).toHaveBeenCalledTimes(2)
      expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledTimes(1)
    })
  })

  describe("T-5: standby delivery (another responder owns the thread)", () => {
    const storedStandbyCopy = {
      ...fakeCreatedMessage,
      contentAttributes: { threadControlDelivery: "standby" },
    }

    test("a failed standby transition after the save rethrows; the retry records it and runs no automation", async () => {
      mockRecordInboundDelivery.mockRejectedValueOnce(new Error("db down"))
      mockCreateOrUpdate
        .mockResolvedValueOnce({ message: storedStandbyCopy, isNew: true })
        .mockResolvedValueOnce({ message: storedStandbyCopy, isNew: false })
      mockRunChannelHandler.mockResolvedValue(
        parsed({}, { delivery: "standby", occurredAt: META_TIME }),
      )

      // Attempt 1: stored, then the standby write fails and the job fails.
      await expect(receiveMessage(whatsappProps)).rejects.toThrow("db down")
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ delivery: "standby" }),
        expect.stringContaining("conversation routing state"),
      )

      // Attempt 2: the copy already exists, still standby and unpromoted.
      const retry = await receiveMessage(whatsappProps)

      expect(mockRecordInboundDelivery).toHaveBeenCalledTimes(2)
      expect(mockRecordInboundDelivery).toHaveBeenLastCalledWith(
        expect.objectContaining({ delivery: "standby", occurredAt: META_TIME }),
      )
      expect(retry?.suppressAutomation).toBe(true)
      expect(retry?.message).toBeNull()
      // The stored copy is handed back so the call-permission answer is
      // still recorded on the retry.
      expect(retry?.standbyCopy).toMatchObject(storedStandbyCopy)
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
      expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    })

    test("a plain standby redelivery goes through the guarded service call only (idempotent, no automation)", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: storedStandbyCopy,
        isNew: false,
      })
      mockRunChannelHandler.mockResolvedValue(
        parsed({}, { delivery: "standby", occurredAt: META_TIME }),
      )

      const result = await receiveMessage(whatsappProps)

      // The service returns null without a query for an already-standby thread.
      expect(mockRecordInboundDelivery).toHaveBeenCalledTimes(1)
      expect(result?.message).toBeNull()
      expect(mockPromoteStandbyDelivery).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
    })

    test("a standby redelivery of a message held as owner is never recorded", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: {
          ...fakeCreatedMessage,
          contentAttributes: {
            threadControlDelivery: "standby",
            threadControlPromoted: true,
          },
        },
        isNew: false,
      })
      mockRunChannelHandler.mockResolvedValue(
        parsed({}, { delivery: "standby" }),
      )

      const result = await receiveMessage(whatsappProps)

      expect(mockRecordInboundDelivery).not.toHaveBeenCalled()
      expect(result?.standbyCopy).toBeNull()
    })

    test("stores the message, records standby and runs no automation of any kind", async () => {
      mockRunChannelHandler.mockResolvedValue(
        parsed(
          {
            quickReplyAction: encodeButtonPayload({ flowId: "43" }),
            ref: "campaign-1",
          },
          { delivery: "standby", occurredAt: META_TIME },
        ),
      )

      const result = await receiveMessage(whatsappProps)

      expect(result?.suppressAutomation).toBe(true)
      expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
      expect(mockRecordInboundDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ delivery: "standby", occurredAt: META_TIME }),
      )
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
      expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    })

    test("a WhatsApp Flow response on standby starts no template-flow capture", async () => {
      mockRunChannelHandler.mockResolvedValue({
        ...parsed({ postbackAction: null }, { delivery: "standby" }),
        templateFlowToken: "token-1",
      })

      await receiveMessage(whatsappProps)

      expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    })

    test("a partner's standby echo starts no outbound keyword automation", async () => {
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          sourceId: "wamid.echo",
          messageType: "outgoing" as const,
          text: "shipping info",
          attachments: [],
        },
        contact: { sourceId: "psid-123" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        echoOrigin: "thirdParty",
        threadControl: { delivery: "standby" },
      })
      mockCreateOrUpdate.mockResolvedValue({
        message: {
          ...fakeCreatedMessage,
          messageType: "outgoing",
          senderType: "user",
          text: "shipping info",
        },
        isNew: true,
      })

      const result = await receiveMessage(whatsappProps)

      expect(result?.suppressAutomation).toBe(true)
      expect(
        mockChatQueueAdd.mock.calls.filter(
          ([action]) => action === "checkOutboundAutomatedResponse",
        ),
      ).toHaveLength(0)
    })

    test("a standby echo for a contact this inbox has never seen is dropped before any write", async () => {
      mockFindContactInbox.mockResolvedValue(undefined)
      mockRunChannelHandler.mockResolvedValue({
        message: {
          ...baseIncomingMessage,
          messageType: "outgoing" as const,
          attachments: [],
        },
        contact: { sourceId: "unknown" },
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        echoOrigin: "thirdParty",
        threadControl: { delivery: "standby" },
      })

      const result = await receiveMessage(whatsappProps)

      expect(result).toBeNull()
      expect(mockCreateOrUpdate).not.toHaveBeenCalled()
      expect(mockRecordInboundDelivery).not.toHaveBeenCalled()
    })
  })

  describe("T-7: standby then messages for the same wamid, both arrival orders", () => {
    const owner = parsed({}, { delivery: "owner", occurredAt: META_TIME })
    const standby = parsed({}, { delivery: "standby", occurredAt: META_TIME })
    const standbyCopy = {
      ...fakeCreatedMessage,
      contentAttributes: { threadControlDelivery: "standby" },
    }

    /**
     * Mirrors the service's guarded promotion: only a standby copy can be
     * promoted, and the promoted-key claim succeeds only once.
     */
    const installAtomicPromotion = () => {
      let isClaimed = false
      mockPromoteStandbyDelivery.mockImplementation(
        ({
          message,
        }: {
          message: { contentAttributes?: Record<string, unknown> }
        }) => {
          const isStandbyCopy =
            message.contentAttributes?.threadControlDelivery === "standby"
          if (!isStandbyCopy || isClaimed) {
            return Promise.resolve(false)
          }
          isClaimed = true
          return Promise.resolve(true)
        },
      )
    }

    beforeEach(() => {
      installAtomicPromotion()
    })

    test("standby first, then owner: the owner delivery is promoted, recorded and automated exactly once", async () => {
      mockCreateOrUpdate
        .mockResolvedValueOnce({ message: standbyCopy, isNew: true })
        .mockResolvedValueOnce({ message: standbyCopy, isNew: false })

      mockRunChannelHandler.mockResolvedValueOnce(standby)
      const first = await receiveMessage(whatsappProps)
      mockRunChannelHandler.mockResolvedValueOnce(owner)
      const second = await receiveMessage(whatsappProps)

      // The standby copy is stored with the marker the owner copy promotes.
      expect(mockCreateOrUpdate.mock.calls[0]?.[0]).toMatchObject({
        contentAttributes: { threadControlDelivery: "standby" },
      })
      expect(first?.suppressAutomation).toBe(true)
      expect(first?.message).not.toBeNull()
      expect(second?.suppressAutomation).toBe(false)
      // Promoted: worker.ts sees a message and runs keyword/AI routing once.
      expect(second?.message).not.toBeNull()
      expect(mockRecordInboundDelivery).toHaveBeenCalledTimes(3)
      expect(mockRecordInboundDelivery).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ delivery: "standby", occurredAt: META_TIME }),
      )
      // Pre-save owner record at the same second (loses the tie, a no-op in
      // the service), then the promotion at the standby copy's own time: the
      // event time is never advanced.
      expect(mockRecordInboundDelivery).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ delivery: "owner", occurredAt: META_TIME }),
      )
      expect(mockRecordInboundDelivery).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          delivery: "owner",
          occurredAt: META_TIME,
          // Applied by the dedicated write against the standby copy it promotes.
          supersedesStandbyAt: META_TIME,
        }),
      )
      // Only the supersede carries the guard; the plain owner record does not.
      expect(mockRecordInboundDelivery.mock.calls[1]?.[0]).not.toHaveProperty(
        "supersedesStandbyAt",
      )
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledTimes(1)
    })

    test("a supersede that loses to a later same-second handover still spends the promotion claim exactly once (no double processing)", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: standbyCopy,
        isNew: false,
      })
      mockRunChannelHandler.mockResolvedValue(owner)
      // The service rejects every owner write: the takeover (same second as
      // the standby copy) is authoritative, so the supersede is not applied.
      mockRecordInboundDelivery.mockResolvedValue({
        eventApplied: false,
        stateChanged: false,
        isRedelivery: false,
        row: null,
      })

      await receiveMessage(whatsappProps)
      await receiveMessage(whatsappProps)

      expect(mockRecordInboundDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ supersedesStandbyAt: META_TIME }),
      )
      // The claim is per-message, independent of the routing write.
      expect(mockPromoteStandbyDelivery).toHaveBeenCalledTimes(2)
    })

    test("take-back replay: after our own take the owner replay of an unpromoted standby copy automates exactly once, even when replayed twice", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: standbyCopy,
        isNew: false,
      })
      mockRunChannelHandler.mockResolvedValue(owner)
      // The thread is already ours (the take is later than the standby copy):
      // the service applies nothing for the replay, yet the one-time promotion
      // claim alone decides who automates.
      mockRecordInboundDelivery.mockResolvedValue({
        eventApplied: false,
        stateChanged: false,
        isRedelivery: false,
        row: null,
      })

      const first = await receiveMessage(whatsappProps)
      const second = await receiveMessage(whatsappProps)

      expect(first?.suppressAutomation).toBe(false)
      expect(first?.message).not.toBeNull()
      // The second replay (a retried or duplicated take-back job) loses the claim.
      expect(second?.message).toBeNull()
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledTimes(1)
    })

    test("owner first, then standby: automation runs exactly once, for the owner delivery", async () => {
      mockCreateOrUpdate
        .mockResolvedValueOnce({ message: fakeCreatedMessage, isNew: true })
        .mockResolvedValueOnce({ message: fakeCreatedMessage, isNew: false })

      mockRunChannelHandler.mockResolvedValueOnce(owner)
      const first = await receiveMessage(whatsappProps)
      mockRunChannelHandler.mockResolvedValueOnce(standby)
      const second = await receiveMessage(whatsappProps)

      expect(first?.suppressAutomation).toBe(false)
      expect(second?.suppressAutomation).toBe(true)
      expect(second?.message).toBeNull()
      // The owner copy was stored unmarked; a standby duplicate is never
      // recorded and never promotes anything.
      expect(mockCreateOrUpdate.mock.calls[0]?.[0]).not.toHaveProperty(
        "contentAttributes.threadControlDelivery",
      )
      expect(mockPromoteStandbyDelivery).not.toHaveBeenCalled()
      expect(mockRecordInboundDelivery).toHaveBeenCalledTimes(1)
      expect(mockRecordInboundDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ delivery: "owner" }),
      )
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledTimes(1)
    })

    test("a failed supersede record spends no promotion claim; the retry promotes and automates once", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: standbyCopy,
        isNew: false,
      })
      mockRunChannelHandler.mockResolvedValue(owner)
      mockRecordInboundDelivery
        .mockResolvedValueOnce(null) // pre-save owner record (tie no-op)
        .mockRejectedValueOnce(new Error("db down")) // supersede record

      await expect(receiveMessage(whatsappProps)).rejects.toThrow("db down")
      expect(mockPromoteStandbyDelivery).not.toHaveBeenCalled()
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()

      const retry = await receiveMessage(whatsappProps)

      expect(retry?.message).not.toBeNull()
      expect(mockPromoteStandbyDelivery).toHaveBeenCalledTimes(1)
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledTimes(1)
    })

    test("two concurrent owner redeliveries of a standby copy promote and automate exactly once", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: standbyCopy,
        isNew: false,
      })
      mockRunChannelHandler.mockResolvedValue(owner)

      const results = await Promise.all([
        receiveMessage(whatsappProps),
        receiveMessage(whatsappProps),
      ])

      expect(mockPromoteStandbyDelivery).toHaveBeenCalledTimes(2)
      expect(results.filter((result) => result?.message)).toHaveLength(1)
      expect(mockAutomatedResponseEnqueueFlowAction).toHaveBeenCalledTimes(1)
    })

    test("an owner redelivery of an owner-stored message is recorded (guarded) but automates nothing", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })
      mockRunChannelHandler.mockResolvedValue(owner)

      const result = await receiveMessage(whatsappProps)

      expect(result?.message).toBeNull()
      expect(mockRecordInboundDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ delivery: "owner", occurredAt: META_TIME }),
      )
      expect(mockAutomatedResponseEnqueueFlowAction).not.toHaveBeenCalled()
    })
  })
})

describe("receiveMessage — inbound commerce events", () => {
  const commerceInbox = { ...fakeInbox, channel: "whatsapp" }
  const whatsappProps = { ...baseProps, integrationType: "whatsapp" }

  const reference = (retailerId: string, productId: string | null) => ({
    catalogReference: { source: "metaCatalog", catalogId: "cat-1", retailerId },
    product: productId
      ? { productId, name: "Shoe", imageUrl: null, price: 10, currency: "USD" }
      : null,
  })
  const cart = {
    kind: "cartSent" as const,
    catalogId: "cat-1",
    note: "after 5pm",
    items: [
      {
        catalogId: "cat-1",
        retailerId: "sku-1",
        quantity: 2,
        itemPrice: 10,
        currency: "USD",
      },
      {
        catalogId: "cat-1",
        retailerId: "sku-9",
        quantity: 1,
        itemPrice: 3,
        currency: "USD",
      },
    ],
  }
  const inquiry = {
    kind: "productInquiry" as const,
    product: { catalogId: "cat-1", retailerId: "sku-1" },
  }

  const parsed = (
    commerce: unknown,
    overrides: Record<string, unknown> = {},
  ) => ({
    message: {
      ...baseIncomingMessage,
      attachments: [],
      contentAttributes: { catalog_id: "cat-1" },
    },
    contact: { sourceId: "psid-123", firstName: "Test" },
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    commerce,
    ...overrides,
  })

  const savedContentAttributes = () =>
    (
      mockCreateOrUpdate.mock.calls[0] as unknown as [
        { contentAttributes: Record<string, unknown> },
      ]
    )[0].contentAttributes

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      channel: "whatsapp",
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: commerceInbox,
      integrationRow: fakeIntegrationRow,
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
    // The saved row carries what was written, as the real repository returns it.
    mockCreateOrUpdate.mockImplementation(
      async (input: { contentAttributes: unknown }) => ({
        message: {
          ...fakeCreatedMessage,
          contentAttributes: input.contentAttributes,
        },
        isNew: true,
      }),
    )
    mockFindLastByConversation.mockResolvedValue([])
    mockParseAppointmentCancelPostback.mockReturnValue(null)
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockRecordInboundDelivery.mockResolvedValue(null)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
    mockResolveInboundProducts.mockImplementation(
      async ({ retailerIds }: { retailerIds: string[] }) =>
        retailerIds.map((retailerId) =>
          reference(retailerId, retailerId === "sku-1" ? "product-1" : null),
        ),
    )
    mockEmitShoppingCartSent.mockResolvedValue(undefined)
    mockEmitUserAskedAboutProduct.mockResolvedValue(undefined)
  })

  test("a cart is named before the save, stored beside the raw order, and announced once", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed(cart))

    await receiveMessage(whatsappProps)

    expect(mockResolveInboundProducts).toHaveBeenCalledTimes(1)
    expect(mockResolveInboundProducts).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "whatsapp",
      catalogId: "cat-1",
      retailerIds: ["sku-1", "sku-9"],
    })
    const items = [
      {
        ...reference("sku-1", "product-1"),
        quantity: 2,
        itemPrice: 10,
        currency: "USD",
      },
      {
        ...reference("sku-9", null),
        quantity: 1,
        itemPrice: 3,
        currency: "USD",
      },
    ]
    expect(savedContentAttributes()).toEqual({
      catalog_id: "cat-1",
      inboundOrder: { note: "after 5pm", items },
      ...liveIntelligenceStamp,
    })
    expect(mockEmitShoppingCartSent).toHaveBeenCalledTimes(1)
    expect(mockEmitShoppingCartSent).toHaveBeenCalledWith(
      "ws-1",
      fakeContactInbox.contactId,
      {
        channel: "whatsapp",
        conversationId: "conv-1",
        messageId: "msg-created",
        catalogId: "cat-1",
        note: "after 5pm",
        products: items,
      },
      "ci-1",
    )
    expect(mockEmitUserAskedAboutProduct).not.toHaveBeenCalled()
    // The stored cart is also answered with a CHECK OUT button, once.
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "replyToInboundCart",
      {
        type: "replyToInboundCart",
        data: {
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactId: fakeContactInbox.contactId,
          contactInboxId: "ci-1",
          messageId: "msg-created",
          cart: { note: "after 5pm", items },
        },
      },
      { jobId: "inbound-cart-reply-msg-created" },
    )
  })

  test("a product question is stored as the referred product and announced once", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed(inquiry))

    await receiveMessage(whatsappProps)

    expect(savedContentAttributes()).toEqual({
      catalog_id: "cat-1",
      referredProduct: reference("sku-1", "product-1"),
      ...liveIntelligenceStamp,
    })
    expect(mockEmitUserAskedAboutProduct).toHaveBeenCalledTimes(1)
    expect(mockEmitUserAskedAboutProduct).toHaveBeenCalledWith(
      "ws-1",
      fakeContactInbox.contactId,
      {
        channel: "whatsapp",
        conversationId: "conv-1",
        messageId: "msg-created",
        catalogId: "cat-1",
        product: reference("sku-1", "product-1"),
      },
      "ci-1",
    )
    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
  })

  test("a message without a catalog interaction costs no lookup and announces nothing", async () => {
    mockRunChannelHandler.mockResolvedValue(parsed(undefined))

    await receiveMessage(whatsappProps)

    expect(mockResolveInboundProducts).not.toHaveBeenCalled()
    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
    expect(mockEmitUserAskedAboutProduct).not.toHaveBeenCalled()
  })

  test("a redelivery (message already stored) announces nothing", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: false,
    })
    mockRunChannelHandler.mockResolvedValue(parsed(cart))

    await receiveMessage(whatsappProps)

    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
  })

  test("an inactive workspace still stores the cart but announces nothing", async () => {
    mockWorkspaceIsActiveNow.mockReturnValue(false)
    mockRunChannelHandler.mockResolvedValue(parsed(cart))

    await receiveMessage(whatsappProps)

    expect(savedContentAttributes()).toHaveProperty("inboundOrder")
    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
  })

  test("a standby copy keeps its standby marker beside the cart and announces nothing", async () => {
    mockRunChannelHandler.mockResolvedValue(
      parsed(cart, { threadControl: { delivery: "standby" } }),
    )

    await receiveMessage(whatsappProps)

    expect(savedContentAttributes()).toMatchObject({
      threadControlDelivery: "standby",
      inboundOrder: { note: "after 5pm" },
    })
    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
  })

  describe("standby copy promoted by its owner delivery", () => {
    const storedItems = [
      {
        ...reference("sku-1", "product-1"),
        quantity: 2,
        itemPrice: 10,
        currency: "USD",
      },
    ]
    const standbyCopy = (inboundOrder?: unknown) => ({
      ...fakeCreatedMessage,
      id: "msg-standby-copy",
      contentAttributes: {
        threadControlDelivery: "standby",
        ...(inboundOrder ? { inboundOrder } : {}),
      },
    })
    const ownerDelivery = () =>
      parsed(cart, { threadControl: { delivery: "owner" } })

    const redeliverOverStored = (message: unknown) =>
      mockCreateOrUpdate.mockResolvedValue({ message, isNew: false })

    test("announces the cart once, against the stored copy, when the promotion claim succeeds", async () => {
      redeliverOverStored(
        standbyCopy({ note: "stored note", items: storedItems }),
      )
      mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
      mockRunChannelHandler.mockResolvedValue(ownerDelivery())

      await receiveMessage(whatsappProps)

      expect(mockEmitShoppingCartSent).toHaveBeenCalledTimes(1)
      expect(mockEmitShoppingCartSent).toHaveBeenCalledWith(
        "ws-1",
        fakeContactInbox.contactId,
        expect.objectContaining({ messageId: "msg-standby-copy" }),
        "ci-1",
      )
    })

    test("announces what the stored copy says even when this delivery's lookup resolves differently", async () => {
      // The standby copy saved product-1; the owner delivery's own lookup finds
      // nothing, which must not change what the pinned conditions see.
      redeliverOverStored(
        standbyCopy({ note: "stored note", items: storedItems }),
      )
      mockResolveInboundProducts.mockResolvedValue([
        reference("sku-1", null),
        reference("sku-9", null),
      ])
      mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
      mockRunChannelHandler.mockResolvedValue(ownerDelivery())

      await receiveMessage(whatsappProps)

      expect(mockEmitShoppingCartSent).toHaveBeenCalledWith(
        "ws-1",
        fakeContactInbox.contactId,
        expect.objectContaining({
          catalogId: "cat-1",
          note: "stored note",
          products: storedItems,
        }),
        "ci-1",
      )
    })

    test("a stored copy that saved the cart unresolved stays unresolved even if this lookup recovers", async () => {
      const unresolvedItems = [
        {
          ...reference("sku-1", null),
          quantity: 2,
          itemPrice: 10,
          currency: "USD",
        },
      ]
      redeliverOverStored(standbyCopy({ note: null, items: unresolvedItems }))
      mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
      mockRunChannelHandler.mockResolvedValue(ownerDelivery())

      await receiveMessage(whatsappProps)

      expect(mockEmitShoppingCartSent).toHaveBeenCalledWith(
        "ws-1",
        fakeContactInbox.contactId,
        expect.objectContaining({ products: unresolvedItems }),
        "ci-1",
      )
    })

    test("a stored copy with no catalog interaction announces nothing", async () => {
      redeliverOverStored(standbyCopy())
      mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
      mockRunChannelHandler.mockResolvedValue(ownerDelivery())

      await receiveMessage(whatsappProps)

      expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
      expect(mockEmitUserAskedAboutProduct).not.toHaveBeenCalled()
    })

    test("announces only the kind this delivery reported, never another the stored copy holds", async () => {
      // A cart delivery over a copy that stored only a product question.
      redeliverOverStored({
        ...standbyCopy(),
        contentAttributes: {
          threadControlDelivery: "standby",
          referredProduct: reference("sku-1", "product-1"),
        },
      })
      mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
      mockRunChannelHandler.mockResolvedValue(ownerDelivery())

      await receiveMessage(whatsappProps)

      expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
      expect(mockEmitUserAskedAboutProduct).not.toHaveBeenCalled()
    })

    test("a stored copy holding both kinds announces only the reported one", async () => {
      redeliverOverStored({
        ...standbyCopy({ note: null, items: storedItems }),
        contentAttributes: {
          threadControlDelivery: "standby",
          inboundOrder: { note: null, items: storedItems },
          referredProduct: reference("sku-1", "product-1"),
        },
      })
      mockPromoteStandbyDelivery.mockResolvedValueOnce(true)
      mockRunChannelHandler.mockResolvedValue(
        parsed(inquiry, { threadControl: { delivery: "owner" } }),
      )

      await receiveMessage(whatsappProps)

      expect(mockEmitUserAskedAboutProduct).toHaveBeenCalledTimes(1)
      expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
    })

    test("announces nothing when the claim was already taken (replay or concurrent delivery)", async () => {
      redeliverOverStored(standbyCopy({ note: null, items: storedItems }))
      mockPromoteStandbyDelivery.mockResolvedValueOnce(false)
      mockRunChannelHandler.mockResolvedValue(ownerDelivery())

      await receiveMessage(whatsappProps)

      expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
    })
  })

  test("a delivery that reported no catalog interaction announces nothing, even if the saved attributes look like one", async () => {
    // Some channels (the public API channel) store caller-supplied
    // contentAttributes, so a forged `inboundOrder` must not fire anything.
    const forged = {
      inboundOrder: {
        note: null,
        items: [
          {
            ...reference("sku-1", "product-1"),
            quantity: 1,
            itemPrice: 10,
            currency: "USD",
          },
        ],
      },
    }
    mockRunChannelHandler.mockResolvedValue(
      parsed(undefined, {
        message: {
          ...baseIncomingMessage,
          attachments: [],
          contentAttributes: forged,
        },
      }),
    )

    await receiveMessage(whatsappProps)

    expect(mockResolveInboundProducts).not.toHaveBeenCalled()
    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
    expect(mockEmitUserAskedAboutProduct).not.toHaveBeenCalled()
  })

  test("an outgoing echo is never resolved or announced", async () => {
    mockRunChannelHandler.mockResolvedValue(
      parsed(cart, {
        message: {
          ...baseIncomingMessage,
          messageType: "outgoing",
          attachments: [],
        },
      }),
    )

    await receiveMessage(whatsappProps)

    expect(mockResolveInboundProducts).not.toHaveBeenCalled()
    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
  })

  test("a channel with no catalog source (no references) saves the message unchanged and announces nothing", async () => {
    mockResolveInboundProducts.mockResolvedValue([])
    mockRunChannelHandler.mockResolvedValue(parsed(cart))

    const result = await receiveMessage(whatsappProps)

    expect(result?.message).not.toBeNull()
    expect(savedContentAttributes()).toEqual({
      catalog_id: "cat-1",
      ...liveIntelligenceStamp,
    })
    expect(mockEmitShoppingCartSent).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Review threads: the comment pipeline with a review anchor
// ---------------------------------------------------------------------------

describe("review anchored comments", () => {
  const reviewRow = {
    id: "77",
    inboxId: "inbox-1",
    workspaceId: "ws-1",
    providerReviewKey: "page_story",
    reviewerExternalId: "reviewer-1",
    reviewerName: "Rita",
    text: "Great",
    deletedAt: null,
  }
  const commentProps = (overrides: Record<string, unknown> = {}) => ({
    integrationType: "messenger",
    integrationIdentifier: "inbox-1",
    commentData: {
      commentId: "page_story_c1",
      postId: "page_story",
      fromId: "commenter-1",
      fromName: "Commenter",
      message: "hello",
      createdTime: 1_783_674_105,
      anchor: "review" as const,
      ...overrides,
    },
  })
  const lookups = { ids: [] as string[] }
  const savedMessage = () =>
    (mockCreateOrUpdate.mock.calls[0]?.[0] ??
      mockCreateOrUpdateWithAttachments.mock.calls[0]?.[0]) as
      | Record<string, unknown>
      | undefined
  const infoEvents = () =>
    vi
      .mocked(logger.info)
      .mock.calls.map(([fields]) => (fields as { event?: string }).event)

  beforeEach(() => {
    vi.clearAllMocks()
    lookups.ids = []
    mockFindContactInbox.mockResolvedValue({
      ...fakeContactInbox,
      contact: fakeContact,
    })
    mockConversationFindOrCreate.mockResolvedValue(fakeConversation)
    vi.mocked(
      integrationService.identifyInboxAndIntegrationAuthFromIdentifier,
    ).mockResolvedValue({
      inbox: fakeInbox,
      integrationRow: fakeIntegrationRow,
    } as never)
    mockBuildContext.mockResolvedValue({ workspaceId: "ws-1" })
    mockresolveTenantSettings.mockResolvedValue({
      storageUrl: "https://files.example.test",
    })
    mockCreateMessageRepository.mockResolvedValue({
      createOrUpdate: mockCreateOrUpdate,
      createOrUpdateWithAttachments: mockCreateOrUpdateWithAttachments,
      findLastByConversation: mockFindLastByConversation,
      findBySourceId: vi.fn().mockResolvedValue(null),
      deleteBySourceId: mockDeleteBySourceId,
    })
    mockCreateOrUpdate.mockResolvedValue({
      message: fakeCreatedMessage,
      isNew: true,
    })
    mockCreateOrUpdateWithAttachments.mockResolvedValue({
      result: { ...fakeCreatedMessage, attachments: [] },
      isNew: true,
    })
    mockEmit.mockResolvedValue(undefined)
    mockBroadcast.mockReturnValue(undefined)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
    mockWorkspaceIsActiveNow.mockReturnValue(true)
    mockFindCommentAnchor.mockResolvedValue({
      kind: "review",
      review: reviewRow,
    })
    mockChannelPostExists.mockResolvedValue(false)
    mockFindDMByContact.mockResolvedValue(undefined)
    mockDeleteBySourceId.mockResolvedValue([])
    vi.mocked(allIntegrations.messenger?.runAction)?.mockImplementation(
      (action: string) => {
        lookups.ids.push(action)
        return Promise.resolve(undefined)
      },
    )
  })

  describe("a comment under a review", () => {
    test("asks for the anchor with the post id and whether the ratings field said so", async () => {
      await receiveComment(commentProps())

      expect(mockFindCommentAnchor).toHaveBeenCalledWith({
        inbox: fakeInbox,
        externalPostId: "page_story",
        viaReviewField: true,
      })
      await receiveComment(
        commentProps({ anchor: undefined, commentId: "feed-c" }),
      )
      expect(mockFindCommentAnchor).toHaveBeenLastCalledWith(
        expect.objectContaining({ viaReviewField: false }),
      )
    })

    test("lands in the review conversation with no post attributes", async () => {
      await receiveComment(commentProps())

      expect(mockFindContactInbox).toHaveBeenCalled()
      expect(mockConversationFindOrCreate).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: "review:77" }),
      )
      expect(savedMessage()).toEqual(
        expect.objectContaining({
          type: "comment",
          sourceId: "page_story_c1",
          contentAttributes: liveIntelligenceStamp,
        }),
      )
    })

    test("does not move the last post comment pointers or the live state", async () => {
      await receiveComment(commentProps())

      const [call] = mockRecordInboundActivity.mock.calls[0] as [
        { tracking: Record<string, unknown>; sourcePostLiveState?: unknown },
      ]
      expect(call.tracking).not.toHaveProperty("lastCommentMessageId")
      expect(call.tracking).not.toHaveProperty("lastCommentMessageAt")
      expect(call.sourcePostLiveState).toBeUndefined()
    })

    test("runs no post effect and enqueues no automation", async () => {
      await receiveComment(commentProps())

      expect(mockResolveChannelPostForComment).not.toHaveBeenCalled()
      expect(mockRecordContactInboxPostComment).not.toHaveBeenCalled()
      expect(mockRecordPhoneComment).not.toHaveBeenCalled()
      expect(mockRecordWebhookComment).not.toHaveBeenCalled()
      expect(mockEmitPostCommentTriggers).not.toHaveBeenCalled()
      expect(mockRecordReplyOccurrence).not.toHaveBeenCalled()
      expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    })

    test("looks the comment node up for its attachment, but not live state", async () => {
      await receiveComment(commentProps())

      expect(lookups.ids).toEqual(["getCommentAttachment"])
    })

    test("a post comment keeps the pointers (the anchor is the post)", async () => {
      mockFindCommentAnchor.mockResolvedValue({ kind: "post" })

      await receiveComment(commentProps({ anchor: undefined }))

      expect(mockRecordInboundActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          tracking: expect.objectContaining({
            lastCommentMessageId: fakeCreatedMessage.id,
          }),
        }),
      )
      expect(mockConversationFindOrCreate).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: "page_story" }),
      )
    })

    test.each([
      "reviewCommentOnDeletedReview",
      "reviewUnavailable",
    ])("%s drops the comment and logs the reason", async (reason) => {
      mockFindCommentAnchor.mockResolvedValue({ kind: "dropped", reason })

      await receiveComment(commentProps())

      expect(mockCreateOrUpdate).not.toHaveBeenCalled()
      expect(mockCreateOrUpdateWithAttachments).not.toHaveBeenCalled()
      expect(mockConversationFindOrCreate).not.toHaveBeenCalled()
      expect(infoEvents()).toContain(reason)
    })

    test("a redelivered comment saves nothing new and adds no side effect or telemetry", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })
      mockCreateOrUpdateWithAttachments.mockResolvedValue({
        result: { ...fakeCreatedMessage, attachments: [] },
        isNew: false,
      })
      mockChannelPostExists.mockResolvedValue(true)

      await receiveComment(commentProps())

      expect(mockRecordInboundActivity).not.toHaveBeenCalled()
      expect(infoEvents()).not.toContain("reviewCommentPostAnchorOverlap")
    })

    test("logs the overlap indicator when the review key was also seen as a post", async () => {
      mockChannelPostExists.mockResolvedValue(true)

      await receiveComment(commentProps())

      expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
        {
          event: "reviewCommentPostAnchorOverlap",
          inboxId: "inbox-1",
          reviewId: "77",
          commentId: "page_story_c1",
        },
        expect.any(String),
      )
    })
  })

  describe("the review root", () => {
    const rootProps = () =>
      commentProps({
        commentId: "page_story",
        fromId: "reviewer-1",
        message: "Great",
      })

    test("skips the Comment-node lookup (its id is a Post ID) and logs the reviewer match", async () => {
      await receiveComment(rootProps())

      expect(lookups.ids).toEqual([])
      expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
        {
          event: "reviewReviewerMatch",
          inboxId: "inbox-1",
          reviewId: "77",
          matchedIndependentDirect: false,
        },
        expect.any(String),
      )
    })

    test("reports when the reviewer already had a direct conversation", async () => {
      mockFindDMByContact.mockResolvedValue({ id: "dm-1" })

      await receiveComment(rootProps())

      expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
        expect.objectContaining({ matchedIndependentDirect: true }),
        expect.any(String),
      )
    })
  })

  describe("getMessageActivityTracking", () => {
    const input = {
      incomingMessage: {
        type: "comment",
        messageType: "incoming",
        contentType: "text",
        text: "hi",
      },
      message: fakeCreatedMessage,
      storageUrl: "https://files.example.test",
    } as unknown as Parameters<typeof getMessageActivityTracking>[0]

    test("a review comment leaves the post comment pointers alone", () => {
      expect(
        getMessageActivityTracking({ ...input, commentAnchor: "review" }),
      ).not.toHaveProperty("lastCommentMessageId")
    })

    test("a post comment records them", () => {
      expect(getMessageActivityTracking(input)).toMatchObject({
        lastCommentMessageId: fakeCreatedMessage.id,
      })
    })
  })

  describe("receiveReview", () => {
    const base = {
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
    }
    const addEvent = (fields: Record<string, unknown> = {}) => ({
      ...base,
      review: {
        providerReviewKey: "page_story",
        action: "add" as const,
        fields: {
          reviewerExternalId: "reviewer-1",
          reviewerName: "Rita",
          text: "Great",
          createdTime: 1_783_674_105,
          ...fields,
        },
      },
    })

    beforeEach(() => {
      mockReviewUpsertFromEvent.mockResolvedValue(reviewRow)
      mockReviewMarkDeleted.mockResolvedValue(reviewRow)
    })

    test("an add saves the root from the merged row in the reviewer's review conversation", async () => {
      mockReviewUpsertFromEvent.mockResolvedValue({
        ...reviewRow,
        text: "Merged text",
      })

      await receiveReview(addEvent({ text: undefined }))

      expect(mockReviewUpsertFromEvent).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        providerReviewKey: "page_story",
        provider: "facebook",
        action: "add",
        fields: {
          reviewerExternalId: "reviewer-1",
          reviewerName: "Rita",
          providerCreatedAt: new Date(1_783_674_105 * 1000),
        },
      })
      expect(mockFindCommentAnchor).toHaveBeenCalledWith(
        expect.objectContaining({
          externalPostId: "page_story",
          viaReviewField: true,
        }),
      )
      expect(savedMessage()).toEqual(
        expect.objectContaining({
          sourceId: "page_story",
          text: "Merged text",
          type: "comment",
        }),
      )
    })

    test("an add without a creation time leaves providerCreatedAt unset", async () => {
      await receiveReview(addEvent({ createdTime: undefined }))

      expect(mockReviewUpsertFromEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          fields: expect.not.objectContaining({
            providerCreatedAt: expect.anything(),
          }),
        }),
      )
      expect(savedMessage()).toBeDefined()
    })

    test("an add whose merged row has no reviewer stores the review without a thread", async () => {
      mockReviewUpsertFromEvent.mockResolvedValue({
        ...reviewRow,
        reviewerExternalId: null,
      })

      await receiveReview(addEvent({ reviewerExternalId: undefined }))

      expect(mockCreateOrUpdate).not.toHaveBeenCalled()
      expect(infoEvents()).toContain("reviewWithoutReviewer")
    })

    test("a deleted review ignores a later add and a later edit", async () => {
      mockReviewUpsertFromEvent.mockResolvedValue(null)

      await receiveReview(addEvent())
      await receiveReview({
        ...base,
        review: { providerReviewKey: "page_story", action: "edit" },
      })

      expect(mockCreateOrUpdate).not.toHaveBeenCalled()
      expect(mockUpdateTextBySourceId).not.toHaveBeenCalled()
    })

    test("an edit updates the stored root with the merged text and never creates a message", async () => {
      mockReviewUpsertFromEvent.mockResolvedValue({ ...reviewRow, text: null })

      await receiveReview({
        ...base,
        review: {
          providerReviewKey: "page_story",
          action: "edit",
          fields: { text: null },
        },
      })

      expect(mockUpdateTextBySourceId).toHaveBeenCalledWith({
        sourceId: "page_story",
        workspaceId: "ws-1",
        text: "",
      })
      expect(mockCreateOrUpdate).not.toHaveBeenCalled()
      expect(infoEvents()).toContain("reviewEditRootNotFound")
    })

    test("a removal marks the review deleted and soft-deletes the root like a removed comment", async () => {
      await receiveReview({
        ...base,
        review: { providerReviewKey: "page_story", action: "remove" },
      })

      expect(mockReviewMarkDeleted).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        providerReviewKey: "page_story",
        provider: "facebook",
      })
      expect(mockDeleteBySourceId).toHaveBeenCalledWith(
        "page_story",
        "ws-1",
        expect.any(Date),
      )
    })

    test("a redelivered add saves nothing new", async () => {
      mockCreateOrUpdate.mockResolvedValue({
        message: fakeCreatedMessage,
        isNew: false,
      })
      mockCreateOrUpdateWithAttachments.mockResolvedValue({
        result: { ...fakeCreatedMessage, attachments: [] },
        isNew: false,
      })

      await receiveReview(addEvent())

      expect(mockRecordInboundActivity).not.toHaveBeenCalled()
      expect(mockEmit).not.toHaveBeenCalled()
    })
  })

  describe("comment edits and removals from the ratings field", () => {
    const edit = {
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentId: "page_story_c1",
      newText: "edited",
    }
    const removal = {
      integrationType: "messenger",
      integrationIdentifier: "inbox-1",
      commentId: "page_story_c1",
    }

    test("an edit and a removal from ratings are applied", async () => {
      await updateIncomingComment({ ...edit })
      await deleteIncomingComment({ ...removal })

      expect(mockUpdateTextBySourceId).toHaveBeenCalledTimes(1)
      expect(mockDeleteBySourceId).toHaveBeenCalledTimes(1)
    })
  })
})
