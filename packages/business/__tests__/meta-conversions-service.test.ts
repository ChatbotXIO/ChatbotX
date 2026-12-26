import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"

const WHATSAPP_FLOW_SOURCE_KEY_PATTERN = /^flow:s1:c1:\d{8}$/
const MESSENGER_TRIGGER_SOURCE_KEY_PATTERN = /^trigger:t1:c1:.+$/

const mocks = vi.hoisted(() => ({
  enqueueIntegrationJob: vi.fn(),
  findBySourceKey: vi.fn(),
  findWorkspaceEvent: vi.fn(),
  insertIgnoreDuplicate: vi.fn(),
  insertOrAlreadySent: vi.fn(),
  messengerFindByInboxId: vi.fn(),
  messengerFindByInboxIdForWorkspace: vi.fn(),
  instagramFindByInboxId: vi.fn(),
  instagramFindByInboxIdForWorkspace: vi.fn(),
  messengerFindWorkspaceIntegration: vi.fn(),
  messengerClaimCapiScopeCacheRefresh: vi.fn(),
  messengerUpdateCapiScopeCache: vi.fn(),
  messengerUpdateDatasetIdIfNull: vi.fn(),
  messengerUpdateDatasetId: vi.fn(),
  messengerUpdateCapiTestEventCode: vi.fn(),
  messengerConnectCustomCapi: vi.fn(),
  instagramFindWorkspaceIntegration: vi.fn(),
  instagramClaimCapiScopeCacheRefresh: vi.fn(),
  instagramUpdateCapiScopeCache: vi.fn(),
  instagramUpdateDatasetIdIfNull: vi.fn(),
  instagramUpdateDatasetId: vi.fn(),
  instagramConnectCustomCapi: vi.fn(),
  whatsappFindByInboxIdForWorkspace: vi.fn(),
  whatsappFindByIdForWorkspace: vi.fn(),
  whatsappClaimCapiScopeCacheRefresh: vi.fn(),
  whatsappUpdateCapiScopeCache: vi.fn(),
  whatsappUpdateDatasetIdIfNull: vi.fn(),
  whatsappUpdateDatasetId: vi.fn(),
  whatsappResolveDatasetCreationTokens: vi.fn(),
  whatsappConnectCustomCapi: vi.fn(),
  whatsappSetCapiDisconnectedAt: vi.fn(),
  whatsappClearCapiDisconnectedAt: vi.fn(),
  whatsappBusinessAccountFindByWaba: vi.fn(),
  whatsappBusinessAccountUpdateScopeCache: vi.fn(),
  encryptedDataParse: vi.fn((value: unknown) => value),
  encryptObject: vi.fn(),
  decryptObject: vi.fn(),
  invalidateCacheByTags: vi.fn(),
  updateSetupAudit: vi.fn(),
  findNewestForDestination: vi.fn(),
  resolveIdByIdentifier: vi.fn(),
  lockForCreate: vi.fn(),
}))

vi.mock("../src/meta-conversions/delivery", () => ({
  deliverClaimedMetaCapiEvent: vi.fn(),
}))
vi.mock("@chatbotx.io/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/database/client")>()),
  db: { transaction: (run: (tx: undefined) => unknown) => run(undefined) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiDestinationRepository: {
    updateSetupAudit: mocks.updateSetupAudit,
    lockForCreate: mocks.lockForCreate,
  },
  contactInboxRepository: {
    findNewestForDestination: mocks.findNewestForDestination,
  },
  metaCapiEventRepository: {
    findBySourceKey: mocks.findBySourceKey,
    findWorkspaceEvent: mocks.findWorkspaceEvent,
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
    insertManyIgnoreDuplicateOrAlreadySent: mocks.insertOrAlreadySent,
  },
  integrationMessengerRepository: {
    updateCapiTestEventCode: mocks.messengerUpdateCapiTestEventCode,
    findWorkspaceIntegration: mocks.messengerFindWorkspaceIntegration,
    claimCapiScopeCacheRefresh: mocks.messengerClaimCapiScopeCacheRefresh,
    updateCapiScopeCache: mocks.messengerUpdateCapiScopeCache,
    updateDatasetIdIfNull: mocks.messengerUpdateDatasetIdIfNull,
    updateDatasetId: mocks.messengerUpdateDatasetId,
    connectCustomCapi: mocks.messengerConnectCustomCapi,
  },
  integrationInstagramRepository: {
    findWorkspaceIntegration: mocks.instagramFindWorkspaceIntegration,
    claimCapiScopeCacheRefresh: mocks.instagramClaimCapiScopeCacheRefresh,
    updateCapiScopeCache: mocks.instagramUpdateCapiScopeCache,
    updateDatasetIdIfNull: mocks.instagramUpdateDatasetIdIfNull,
    updateDatasetId: mocks.instagramUpdateDatasetId,
    connectCustomCapi: mocks.instagramConnectCustomCapi,
  },
  integrationWhatsappRepository: {
    findByIdForWorkspace: mocks.whatsappFindByIdForWorkspace,
    claimCapiScopeCacheRefresh: mocks.whatsappClaimCapiScopeCacheRefresh,
    updateCapiScopeCache: mocks.whatsappUpdateCapiScopeCache,
    updateDatasetIdIfNull: mocks.whatsappUpdateDatasetIdIfNull,
    updateDatasetId: mocks.whatsappUpdateDatasetId,
    connectCustomCapi: mocks.whatsappConnectCustomCapi,
    setCapiDisconnectedAt: mocks.whatsappSetCapiDisconnectedAt,
    clearCapiDisconnectedAt: mocks.whatsappClearCapiDisconnectedAt,
  },
  whatsappBusinessAccountRepository: {
    findByWaba: mocks.whatsappBusinessAccountFindByWaba,
    updateScopeCache: mocks.whatsappBusinessAccountUpdateScopeCache,
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    sendMetaCapiEvent: "sendMetaCapiEvent",
  },
  enqueueIntegrationJob: mocks.enqueueIntegrationJob,
}))

// manual-event.ts reads the inbox and the contact inbox; neither is under test here.
vi.mock("../src/inbox/service", () => ({ inboxService: {} }))
vi.mock("../src/contact-inbox/service", () => ({ contactInboxService: {} }))
vi.mock("../src/contact/service", () => ({
  contactService: { resolveIdByIdentifier: mocks.resolveIdByIdentifier },
}))
// The offline send (exported by the same barrel) reads the workspace and the store settings.
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: {},
}))

vi.mock("../src/integration-messenger/service", () => ({
  messengerIntegrationService: {
    findByInboxId: mocks.messengerFindByInboxId,
    findByInboxIdForWorkspace: mocks.messengerFindByInboxIdForWorkspace,
  },
}))

vi.mock("../src/integration-instagram/service", () => ({
  instagramIntegrationService: {
    findByInboxId: mocks.instagramFindByInboxId,
    findByInboxIdForWorkspace: mocks.instagramFindByInboxIdForWorkspace,
  },
}))

vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspace: mocks.whatsappFindByInboxIdForWorkspace,
    resolveDatasetCreationTokens: mocks.whatsappResolveDatasetCreationTokens,
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: mocks.invalidateCacheByTags,
}))

vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: mocks.encryptedDataParse },
  encryptUtils: {
    decryptObject: mocks.decryptObject,
    encryptObject: mocks.encryptObject,
  },
}))

const { connectCustomCapi } = await import(
  "../src/meta-conversions/capi-connection"
)
const {
  metaConversionsService,
  resolveCapiAccessToken,
  resolveCapiAccessTokenForChannel,
} = await import("../src/meta-conversions")

const messengerIntegration = {
  id: "im-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  pageId: "page-1",
  name: "Acme Page",
  auth: { tokens: { accessToken: "messenger-token" } },
  capiScopeCheckedAt: null,
  datasetId: null,
  capiAccessToken: null,
}

const instagramFacebookIntegration = {
  id: "ig-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  igId: "ig-user-1",
  pageId: "page-1",
  name: "Acme IG",
  auth: { tokens: { accessToken: "instagram-token" } },
  capiScopeCheckedAt: null,
  datasetId: null,
  capiAccessToken: null,
  type: "facebook",
}

const instagramBusinessLoginIntegration = {
  ...instagramFacebookIntegration,
  type: "instagram",
}

const whatsappIntegration = {
  id: "wa-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  wabaId: "waba-1",
  name: "Acme WABA",
  auth: { tokens: { accessToken: "whatsapp-token" } },
  capiScopeCheckedAt: null,
  datasetId: null,
  hasCapiScope: true,
  capiAccessToken: null,
}

// `test:<fresh id>` — the event_id a "Send test event" is posted with.
const TEST_EVENT_ID_PATTERN = /^test:/

// A messenger integration that has everything "Send test event" needs.
const testableMessengerIntegration = {
  ...messengerIntegration,
  capiTestEventCode: "TEST1",
  datasetId: "ds-1",
}

describe("MetaConversionsService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: false,
      datasetId: null,
    })
    mocks.enqueueIntegrationJob.mockResolvedValue(undefined)
    mocks.messengerFindByInboxId.mockResolvedValue(messengerIntegration)
    mocks.messengerFindByInboxIdForWorkspace.mockResolvedValue(
      messengerIntegration,
    )
    mocks.instagramFindByInboxId.mockResolvedValue(instagramFacebookIntegration)
    mocks.instagramFindByInboxIdForWorkspace.mockResolvedValue(
      instagramFacebookIntegration,
    )
    mocks.whatsappFindByInboxIdForWorkspace.mockResolvedValue(
      whatsappIntegration,
    )
    mocks.whatsappBusinessAccountFindByWaba.mockResolvedValue(null)
    mocks.whatsappClaimCapiScopeCacheRefresh.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...whatsappIntegration,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      }),
    )
    mocks.whatsappUpdateCapiScopeCache.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...whatsappIntegration,
        hasCapiScope: input.hasCapiScope,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      }),
    )
    mocks.insertIgnoreDuplicate.mockImplementation(
      async (values: Record<string, unknown>) => ({
        id: "event-1",
        attempt: 0,
        createdAt: new Date("2026-08-10T00:00:00.000Z"),
        updatedAt: new Date("2026-08-10T00:00:00.000Z"),
        ...values,
      }),
    )
    mocks.findBySourceKey.mockResolvedValue(null)
    mocks.decryptObject.mockResolvedValue({ accessToken: "manual-token" })
    mocks.encryptObject.mockResolvedValue({ encrypted: true })
    mocks.messengerClaimCapiScopeCacheRefresh.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...messengerIntegration,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      }),
    )
    mocks.instagramClaimCapiScopeCacheRefresh.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...instagramFacebookIntegration,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      }),
    )
    mocks.messengerUpdateCapiScopeCache.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...messengerIntegration,
        hasCapiScope: input.hasCapiScope,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      }),
    )
    mocks.instagramUpdateCapiScopeCache.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...instagramFacebookIntegration,
        hasCapiScope: input.hasCapiScope,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      }),
    )
    mocks.messengerUpdateDatasetId.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...messengerIntegration,
        datasetId: input.datasetId,
      }),
    )
    mocks.instagramUpdateDatasetId.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...instagramFacebookIntegration,
        datasetId: input.datasetId,
      }),
    )
  })

  test("resolves manual CAPI access token before OAuth auth", async () => {
    await expect(
      resolveCapiAccessToken({
        ...messengerIntegration,
        capiAccessToken: { encrypted: true },
      }),
    ).resolves.toEqual({
      accessToken: "manual-token",
      source: "manual",
    })

    expect(mocks.encryptedDataParse).toHaveBeenCalledWith({ encrypted: true })
    expect(mocks.decryptObject).toHaveBeenCalledWith(
      { encrypted: true },
      expect.any(Object),
    )
  })

  test("resolves OAuth CAPI access token when no manual token is saved", async () => {
    await expect(resolveCapiAccessToken(messengerIntegration)).resolves.toEqual(
      {
        accessToken: "messenger-token",
        source: "oauth",
      },
    )

    expect(mocks.decryptObject).not.toHaveBeenCalled()
  })

  test("a flow or trigger event for a destination the user disconnected stores nothing and queues nothing, without failing the step", async () => {
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: true,
      datasetId: null,
    })

    await expect(
      metaConversionsService.enqueueEvent({
        workspaceId: "ws-1",
        channel: "messenger",
        contactInboxId: "ci-1",
        inboxId: "inbox-1",
        sourceKey: "flow:step-1:ci-1:20260810",
        source: "flowStep",
      }),
    ).resolves.toBeNull()

    expect(mocks.lockForCreate).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "messenger", workspaceId: "ws-1" }),
      undefined,
    )
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("dedupe: same sourceKey re-enqueues the existing pending row with the same jobId", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValueOnce(null)
    mocks.findBySourceKey.mockResolvedValueOnce({
      id: "event-existing",
      workspaceId: "ws-1",
      capiStatus: "pending",
      attempt: 2,
    })

    await expect(
      metaConversionsService.enqueueEvent({
        workspaceId: "ws-1",
        channel: "messenger",
        contactInboxId: "ci-1",
        inboxId: "inbox-1",
        sourceKey: "flow:step-1:ci-1:20260810",
        source: "flowStep",
        occurredAt: new Date("2026-08-10T12:00:00.000Z"),
      }),
    ).resolves.toBeNull()

    expect(mocks.messengerFindByInboxIdForWorkspace).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      workspaceId: "ws-1",
    })
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledTimes(1)
    expect(mocks.findBySourceKey).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "messenger",
      sourceKey: "flow:step-1:ci-1:20260810",
    })
    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledWith(
      {
        type: "sendMetaCapiEvent",
        data: {
          metaCapiEventId: "event-existing",
          workspaceId: "ws-1",
          attempt: 2,
        },
      },
      { jobId: "meta-capi-send-event-existing-a2" },
    )
  })

  test("dedupe: a same-sourceKey duplicate of an event that already left pending enqueues nothing", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValueOnce(null)
    mocks.findBySourceKey.mockResolvedValueOnce({
      id: "event-existing",
      workspaceId: "ws-1",
      capiStatus: "sending",
      attempt: 0,
    })

    await expect(
      metaConversionsService.enqueueEvent({
        workspaceId: "ws-1",
        channel: "messenger",
        contactInboxId: "ci-1",
        inboxId: "inbox-1",
        sourceKey: "flow:step-1:ci-1:20260810",
        source: "flowStep",
        occurredAt: new Date("2026-08-10T12:00:00.000Z"),
      }),
    ).resolves.toBeNull()

    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("inserts a new event and enqueues one send job", async () => {
    await expect(
      metaConversionsService.enqueueEvent({
        workspaceId: "ws-1",
        channel: "messenger",
        contactInboxId: "ci-1",
        inboxId: "inbox-1",
        sourceKey: "flow:step-1:ci-1:20260810",
        source: "flowStep",
        occurredAt: new Date("2026-08-10T12:00:00.000Z"),
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        id: "event-1",
        channel: "messenger",
        integrationId: "im-1",
        eventName: "LeadSubmitted",
        capiStatus: "pending",
      }),
    )

    expect(mocks.messengerFindByInboxIdForWorkspace).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      workspaceId: "ws-1",
    })
    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledWith(
      {
        type: "sendMetaCapiEvent",
        data: { metaCapiEventId: "event-1", workspaceId: "ws-1", attempt: 0 },
      },
      { jobId: "meta-capi-send-event-1" },
    )
  })

  test("persists optional value and normalized currency on inserted events", async () => {
    await metaConversionsService.enqueueEvent({
      workspaceId: "ws-1",
      channel: "messenger",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      sourceKey: "flow:step-1:ci-1:20260810",
      source: "flowStep",
      value: "12.34",
      currency: "usd",
      occurredAt: new Date("2026-08-10T12:00:00.000Z"),
    })

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        value: "12.34",
        currency: "USD",
      }),
      undefined,
      { reserveKey: undefined },
    )
  })

  test("persists a trimmed orderId, and null when none is given", async () => {
    const base = {
      workspaceId: "ws-1",
      channel: "messenger" as const,
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      sourceKey: "manual:k1",
      source: "manual" as const,
      eventName: "OrderShipped",
    }
    await metaConversionsService.enqueueEvent({ ...base, orderId: " ORD-1 " })
    await metaConversionsService.enqueueEvent({
      ...base,
      sourceKey: "manual:k2",
    })

    expect(mocks.insertIgnoreDuplicate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ orderId: "ORD-1" }),
      undefined,
      { reserveKey: undefined },
    )
    expect(mocks.insertIgnoreDuplicate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ orderId: null }),
      undefined,
      { reserveKey: undefined },
    )
  })

  test("rejects an orderId over 200 characters", async () => {
    await expect(
      metaConversionsService.enqueueEvent({
        workspaceId: "ws-1",
        channel: "messenger",
        contactInboxId: "ci-1",
        inboxId: "inbox-1",
        sourceKey: "manual:k1",
        source: "manual",
        eventName: "OrderShipped",
        orderId: "x".repeat(201),
      }),
    ).rejects.toThrow()
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("defaults eventName and actionSource on the inserted row when omitted", async () => {
    await metaConversionsService.enqueueEvent({
      workspaceId: "ws-1",
      channel: "messenger",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      sourceKey: "flow:step-1:ci-1:20260810",
      source: "flowStep",
      occurredAt: new Date("2026-08-10T12:00:00.000Z"),
    })

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "LeadSubmitted",
        actionSource: "business_messaging",
        contentType: null,
        contentIds: null,
      }),
      undefined,
      { reserveKey: undefined },
    )
  })

  test("writes actionSource, contentType, and contentIds on the inserted row", async () => {
    await metaConversionsService.enqueueEvent({
      workspaceId: "ws-1",
      channel: "messenger",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      sourceKey: "flow:step-1:ci-1:20260810",
      source: "flowStep",
      eventName: "Purchase",
      actionSource: "email",
      contentType: "product",
      contentIds: "sku-1, sku-2",
      value: "19.99",
      currency: "usd",
      occurredAt: new Date("2026-08-10T12:00:00.000Z"),
    })

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "Purchase",
        actionSource: "email",
        contentType: "product",
        contentIds: ["sku-1", "sku-2"],
      }),
      undefined,
      { reserveKey: undefined },
    )
  })

  describe("oncePerOrder", () => {
    const orderEvent = {
      workspaceId: "ws-1",
      channel: "messenger" as const,
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      sourceKey: "flow:step-1:ci-1:20260810",
      source: "flowStep" as const,
      eventName: "Purchase",
      value: "10",
      currency: "usd",
      storeOrderId: "500",
      occurredAt: new Date("2026-08-10T12:00:00.000Z"),
    }

    const lockedFor = (orderEventDedup: "oncePerOrder" | "perSource") =>
      mocks.lockForCreate.mockResolvedValue({
        isDisconnected: false,
        datasetId: null,
        metaResourceId: "page-1",
        orderEventDedup,
      })

    test("an event of an order takes the ledger in the insert's transaction", async () => {
      lockedFor("oncePerOrder")
      mocks.insertOrAlreadySent.mockResolvedValue({
        inserted: [{ id: "mc-1", attempt: 0, capiStatus: "pending" }],
        alreadySent: new Map(),
      })

      const event = await metaConversionsService.enqueueEvent(orderEvent)

      expect(event).toMatchObject({ id: "mc-1" })
      expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
      const [, , options] = mocks.insertOrAlreadySent.mock.calls[0] ?? []
      expect([...options.orderOccurrences]).toEqual([
        [
          orderEvent.sourceKey,
          {
            metaResourceId: "page-1",
            eventType: "purchase",
            source: "flow",
          },
        ],
      ])
    })

    test("an occurrence another way of sending already holds stores and queues nothing", async () => {
      lockedFor("oncePerOrder")
      mocks.insertOrAlreadySent.mockResolvedValue({
        inserted: [],
        alreadySent: new Map([
          [
            orderEvent.sourceKey,
            { source: "manual", originStore: "metaCapi", originId: "4" },
          ],
        ]),
      })

      await expect(
        metaConversionsService.enqueueEvent(orderEvent),
      ).resolves.toBeNull()
      expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
    })

    test("perSource is the plain insert", async () => {
      lockedFor("perSource")

      await metaConversionsService.enqueueEvent(orderEvent)

      expect(mocks.insertOrAlreadySent).not.toHaveBeenCalled()
      expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledOnce()
    })

    test("a test event never takes the ledger", async () => {
      lockedFor("oncePerOrder")

      await metaConversionsService.enqueueEvent({
        ...orderEvent,
        source: "manualTest",
      })

      expect(mocks.insertOrAlreadySent).not.toHaveBeenCalled()
    })
  })

  test("does not enqueue when an existing event is no longer pending", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValueOnce(null)
    mocks.findBySourceKey.mockResolvedValueOnce(null)

    await metaConversionsService.enqueueEvent({
      workspaceId: "ws-1",
      channel: "messenger",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      sourceKey: "flow:step-1:ci-1:20260810",
      source: "flowStep",
    })

    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("throws before creating an event when inbox integration is outside the workspace", async () => {
    mocks.messengerFindByInboxIdForWorkspace.mockRejectedValueOnce(
      new Error("Messenger integration not found for workspace"),
    )

    await expect(
      metaConversionsService.enqueueEvent({
        workspaceId: "ws-other",
        channel: "messenger",
        contactInboxId: "ci-1",
        inboxId: "inbox-1",
        sourceKey: "flow:step-1:ci-1:20260810",
        source: "flowStep",
      }),
    ).rejects.toThrow("Messenger integration not found for workspace")

    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("dispatches readiness refresh through the messenger adapter", async () => {
    const now = new Date("2026-08-10T12:00:00.000Z")
    const checkScope = vi.fn().mockResolvedValue(true)

    await metaConversionsService.refreshCapiScopeCache({
      channel: "messenger",
      integration: messengerIntegration,
      checkScope,
      now,
    })

    expect(checkScope).toHaveBeenCalledWith({
      accessToken: "messenger-token",
      resourceId: "page-1",
    })
    expect(mocks.messengerUpdateCapiScopeCache).toHaveBeenCalledWith(
      {
        id: "im-1",
        workspaceId: "ws-1",
        hasCapiScope: true,
        capiScopeCheckedAt: now,
        expectedCapiScopeCheckedAt: now,
      },
      undefined,
    )
    expect(mocks.instagramUpdateCapiScopeCache).not.toHaveBeenCalled()
  })

  test("scope refresh failure restores the claim and rethrows a retryable error", async () => {
    const now = new Date("2026-08-10T12:00:00.000Z")
    const checkScope = vi.fn().mockRejectedValue(new Error("debug failed"))

    await expect(
      metaConversionsService.refreshCapiScopeCache({
        channel: "messenger",
        integration: { ...messengerIntegration, hasCapiScope: false },
        checkScope,
        now,
      }),
    ).rejects.toMatchObject({
      name: "CapiScopeRefreshError",
      retryable: true,
    })

    expect(mocks.messengerUpdateCapiScopeCache).toHaveBeenCalledWith(
      {
        id: "im-1",
        workspaceId: "ws-1",
        hasCapiScope: false,
        capiScopeCheckedAt: null,
        expectedCapiScopeCheckedAt: now,
      },
      undefined,
    )
  })

  test("restores the authoritative WABA scope cache after a failed refresh", async () => {
    const previousCheckedAt = new Date("2026-08-09T12:00:00.000Z")
    const claimAt = new Date("2026-08-10T12:00:00.000Z")
    let waba = {
      grantedScopes: ["business_management", "whatsapp_business_manage_events"],
      scopeCheckedAt: previousCheckedAt,
      revision: 7,
    }
    mocks.whatsappFindByIdForWorkspace.mockResolvedValue(whatsappIntegration)
    mocks.whatsappBusinessAccountFindByWaba.mockImplementation(async () => waba)
    mocks.whatsappBusinessAccountUpdateScopeCache.mockImplementation(
      (input: {
        grantedScopes: string[]
        scopeCheckedAt: Date
        expectedRevision: number
      }) => {
        if (input.expectedRevision !== waba.revision) {
          return null
        }
        waba = {
          grantedScopes: input.grantedScopes,
          scopeCheckedAt: input.scopeCheckedAt,
          revision: waba.revision + 1,
        }
        return waba
      },
    )

    await expect(
      metaConversionsService.refreshCapiScopeCache({
        channel: "whatsapp",
        integration: whatsappIntegration,
        checkScope: vi.fn().mockRejectedValue(new Error("debug failed")),
        now: claimAt,
      }),
    ).rejects.toMatchObject({ name: "CapiScopeRefreshError" })

    expect(waba).toEqual({
      grantedScopes: ["business_management", "whatsapp_business_manage_events"],
      scopeCheckedAt: previousCheckedAt,
      revision: 9,
    })

    const retryCheck = vi.fn().mockResolvedValue(true)
    await metaConversionsService.refreshCapiScopeCache({
      channel: "whatsapp",
      integration: whatsappIntegration,
      checkScope: retryCheck,
      now: new Date("2026-08-10T12:00:00.001Z"),
    })

    expect(retryCheck).toHaveBeenCalledTimes(1)
  })

  test("dispatches dataset provisioning through the instagram adapter", async () => {
    mocks.instagramUpdateDatasetIdIfNull.mockResolvedValueOnce({
      ...instagramFacebookIntegration,
      datasetId: "dataset-1",
    })
    const provisionDataset = vi.fn().mockResolvedValue("dataset-1")

    await expect(
      metaConversionsService.ensureDatasetId({
        channel: "instagram",
        integration: instagramFacebookIntegration,
        provisionDataset,
      }),
    ).resolves.toBe("dataset-1")

    expect(provisionDataset).toHaveBeenCalledWith({
      accessToken: "instagram-token",
      resourceId: "ig-user-1",
      resourceName: "Acme IG",
    })
    expect(mocks.instagramUpdateDatasetIdIfNull).toHaveBeenCalledWith(
      {
        id: "ig-1",
        workspaceId: "ws-1",
        datasetId: "dataset-1",
      },
      undefined,
    )
    expect(mocks.messengerUpdateDatasetIdIfNull).not.toHaveBeenCalled()
  })

  test("saves a manually entered dataset id after graph validation", async () => {
    const validate = vi.fn().mockResolvedValue("123456789")

    await expect(
      metaConversionsService.saveDatasetId({
        channel: "messenger",
        integration: messengerIntegration,
        datasetId: " 123456789 ",
        validate,
      }),
    ).resolves.toEqual(expect.objectContaining({ datasetId: "123456789" }))

    expect(validate).toHaveBeenCalledWith({
      datasetId: "123456789",
      accessToken: "messenger-token",
    })
    expect(mocks.messengerUpdateDatasetId).toHaveBeenCalledWith(
      {
        id: "im-1",
        workspaceId: "ws-1",
        datasetId: "123456789",
      },
      undefined,
    )
  })

  test("rejects instagram business-login rows for CAPI readiness", async () => {
    await expect(
      metaConversionsService.refreshCapiScopeCache({
        channel: "instagram",
        integration: instagramBusinessLoginIntegration,
        checkScope: vi.fn(),
      }),
    ).rejects.toThrow("Instagram Business Login integrations do not support")

    expect(mocks.instagramClaimCapiScopeCacheRefresh).not.toHaveBeenCalled()
  })

  test("resolves the whatsapp integration by inbox when enqueuing a lead event", async () => {
    await expect(
      metaConversionsService.enqueueEvent({
        workspaceId: "ws-1",
        channel: "whatsapp",
        contactInboxId: "ci-1",
        inboxId: "inbox-1",
        sourceKey: "flow:step-1:ci-1:20260810",
        source: "flowStep",
        occurredAt: new Date("2026-08-10T12:00:00.000Z"),
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        id: "event-1",
        channel: "whatsapp",
        integrationId: "wa-1",
      }),
    )

    expect(mocks.whatsappFindByInboxIdForWorkspace).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      workspaceId: "ws-1",
    })
    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledWith(
      {
        type: "sendMetaCapiEvent",
        data: { metaCapiEventId: "event-1", workspaceId: "ws-1", attempt: 0 },
      },
      { jobId: "meta-capi-send-event-1" },
    )
  })

  test("dispatches dataset provisioning through the whatsapp adapter", async () => {
    mocks.whatsappUpdateDatasetIdIfNull.mockResolvedValueOnce({
      ...whatsappIntegration,
      datasetId: "dataset-waba-1",
    })
    // The adapter picks the per-channel create token (WhatsApp's agency
    // system-user token) with the connect token as its fallback.
    mocks.whatsappResolveDatasetCreationTokens.mockResolvedValue({
      primaryToken: "wa-system-token",
      fallbackToken: "whatsapp-token",
    })
    const provisionDataset = vi.fn().mockResolvedValue("dataset-waba-1")

    await expect(
      metaConversionsService.ensureDatasetId({
        channel: "whatsapp",
        integration: whatsappIntegration,
        provisionDataset,
      }),
    ).resolves.toBe("dataset-waba-1")

    expect(mocks.whatsappResolveDatasetCreationTokens).toHaveBeenCalledWith({
      integration: whatsappIntegration,
      workspaceId: "ws-1",
      connectToken: "whatsapp-token",
    })
    expect(provisionDataset).toHaveBeenCalledWith({
      accessToken: "wa-system-token",
      fallbackAccessToken: "whatsapp-token",
      resourceId: "waba-1",
      resourceName: "Acme WABA",
    })
    expect(mocks.whatsappUpdateDatasetIdIfNull).toHaveBeenCalledWith(
      {
        id: "wa-1",
        workspaceId: "ws-1",
        datasetId: "dataset-waba-1",
      },
      undefined,
    )
  })

  test("retries whatsapp dataset creation with the fallback token on an auth error", async () => {
    mocks.whatsappUpdateDatasetIdIfNull.mockResolvedValueOnce({
      ...whatsappIntegration,
      datasetId: "dataset-waba-1",
    })
    mocks.whatsappResolveDatasetCreationTokens.mockResolvedValue({
      primaryToken: "wa-system-token",
      fallbackToken: "whatsapp-token",
    })
    // The System User token is rejected (#100), so the create is retried with
    // the connect token.
    const provisionDataset = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("(#100) Missing Permission"), {
          code: 100,
          httpStatusCode: 400,
        }),
      )
      .mockResolvedValueOnce("dataset-waba-1")

    await expect(
      metaConversionsService.ensureDatasetId({
        channel: "whatsapp",
        integration: whatsappIntegration,
        provisionDataset,
      }),
    ).resolves.toBe("dataset-waba-1")

    expect(provisionDataset).toHaveBeenNthCalledWith(1, {
      accessToken: "wa-system-token",
      fallbackAccessToken: "whatsapp-token",
      resourceId: "waba-1",
      resourceName: "Acme WABA",
    })
    expect(provisionDataset).toHaveBeenNthCalledWith(2, {
      accessToken: "whatsapp-token",
      fallbackAccessToken: "whatsapp-token",
      resourceId: "waba-1",
      resourceName: "Acme WABA",
    })
  })

  test("dispatches whatsapp readiness refresh through the send-path CAS adapter", async () => {
    const now = new Date("2026-08-10T12:00:00.000Z")
    const checkScope = vi.fn().mockResolvedValue(true)

    await metaConversionsService.refreshCapiScopeCache({
      channel: "whatsapp",
      integration: whatsappIntegration,
      checkScope,
      now,
    })

    expect(checkScope).toHaveBeenCalledWith({
      accessToken: "whatsapp-token",
      resourceId: "waba-1",
    })
    expect(mocks.whatsappUpdateCapiScopeCache).toHaveBeenCalledWith({
      id: "wa-1",
      workspaceId: "ws-1",
      hasCapiScope: true,
      capiScopeCheckedAt: now,
      expectedCapiScopeCheckedAt: now,
    })
  })

  test("refreshes a stale WABA scope cache without using the phone-row timestamp", async () => {
    const stale = new Date("2026-08-09T12:00:00.000Z")
    const now = new Date("2026-08-10T12:00:00.000Z")
    const waba = {
      revision: 4,
      grantedScopes: [] as string[],
      scopeCheckedAt: stale,
    }
    mocks.whatsappFindByIdForWorkspace.mockResolvedValue(whatsappIntegration)
    mocks.whatsappBusinessAccountFindByWaba.mockImplementation(async () => ({
      ...waba,
    }))
    mocks.whatsappBusinessAccountUpdateScopeCache.mockImplementation(
      (input: { grantedScopes: string[]; scopeCheckedAt: Date }) => {
        waba.grantedScopes = input.grantedScopes
        waba.scopeCheckedAt = input.scopeCheckedAt
        waba.revision += 1
        return { ...waba }
      },
    )

    const refreshed = await metaConversionsService.refreshCapiScopeCache({
      channel: "whatsapp",
      integration: whatsappIntegration,
      checkScope: vi.fn().mockResolvedValue(true),
      now,
    })

    expect(refreshed).toMatchObject({
      hasCapiScope: true,
      capiScopeCheckedAt: now,
    })
    expect(mocks.whatsappClaimCapiScopeCacheRefresh).not.toHaveBeenCalled()
    expect(
      mocks.whatsappBusinessAccountUpdateScopeCache,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        grantedScopes: ["whatsapp_business_manage_events"],
        expectedRevision: 5,
      }),
    )
  })

  test("resolves OAuth CAPI access token for whatsapp when no manual token is saved", async () => {
    await expect(resolveCapiAccessToken(whatsappIntegration)).resolves.toEqual({
      accessToken: "whatsapp-token",
      source: "oauth",
    })

    expect(mocks.decryptObject).not.toHaveBeenCalled()
  })

  test("resolves a shared WABA credential for a second WhatsApp number", async () => {
    mocks.whatsappBusinessAccountFindByWaba.mockResolvedValue({
      credential: { encrypted: true },
      grantedScopes: ["whatsapp_business_manage_events"],
      scopeCheckedAt: new Date("2026-09-08T00:00:00.000Z"),
    })
    mocks.decryptObject.mockResolvedValue({
      accessToken: "waba-token",
      apiVersion: "v23.0",
    })

    await expect(
      resolveCapiAccessTokenForChannel("whatsapp", whatsappIntegration),
    ).resolves.toEqual({
      accessToken: "waba-token",
      source: "waba",
    })
  })

  test("resolves manual CAPI access token for whatsapp before OAuth auth (v1.7 custom connection)", async () => {
    await expect(
      resolveCapiAccessToken({
        ...whatsappIntegration,
        capiAccessToken: { encrypted: true },
      }),
    ).resolves.toEqual({
      accessToken: "manual-token",
      source: "manual",
    })

    expect(mocks.decryptObject).toHaveBeenCalledWith(
      { encrypted: true },
      expect.any(Object),
    )
  })

  test("saves a manually entered dataset id for whatsapp through the send adapter", async () => {
    mocks.whatsappUpdateDatasetId.mockResolvedValueOnce({
      ...whatsappIntegration,
      datasetId: "123456789",
    })
    const validate = vi.fn().mockResolvedValue("123456789")

    await expect(
      metaConversionsService.saveDatasetId({
        channel: "whatsapp",
        integration: whatsappIntegration,
        datasetId: " 123456789 ",
        validate,
      }),
    ).resolves.toEqual(expect.objectContaining({ datasetId: "123456789" }))

    expect(validate).toHaveBeenCalledWith({
      datasetId: "123456789",
      accessToken: "whatsapp-token",
    })
    expect(mocks.whatsappUpdateDatasetId).toHaveBeenCalledWith(
      {
        id: "wa-1",
        workspaceId: "ws-1",
        datasetId: "123456789",
      },
      undefined,
    )
  })

  // v1.7 — WhatsApp is now a full CapiConnectChannel peer of messenger/
  // instagram (Custom connection + Disconnect). These calls now compile and
  // dispatch through the whatsapp connect adapter; there is no longer a
  // `@ts-expect-error` rejection for whatsapp on these methods.
  test("connects whatsapp custom CAPI: writes dataset id + encrypted token + clears disconnect atomically", async () => {
    const validate = vi.fn().mockResolvedValue("123456789")
    mocks.whatsappConnectCustomCapi.mockResolvedValueOnce({
      ...whatsappIntegration,
      datasetId: "123456789",
      capiAccessToken: { encrypted: true },
      capiDisconnectedAt: null,
    })

    await expect(
      connectCustomCapi({
        channel: "whatsapp",
        integration: whatsappIntegration,
        accessToken: " manual-token ",
        datasetId: " 123456789 ",
        validate,
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        datasetId: "123456789",
        capiAccessToken: { encrypted: true },
      }),
    )

    expect(validate).toHaveBeenCalledWith({
      datasetId: "123456789",
      accessToken: "manual-token",
    })
    expect(mocks.whatsappConnectCustomCapi).toHaveBeenCalledWith(
      {
        id: "wa-1",
        workspaceId: "ws-1",
        datasetId: "123456789",
        capiAccessToken: { encrypted: true },
        capiConnectionMethod: "customDataset",
      },
      undefined,
    )
  })

  test("disconnects whatsapp CAPI: sets the disconnect flag and clears the manual token", async () => {
    mocks.whatsappSetCapiDisconnectedAt.mockResolvedValueOnce({
      ...whatsappIntegration,
      capiAccessToken: null,
      capiDisconnectedAt: new Date("2026-08-14T00:00:00.000Z"),
    })

    await expect(
      metaConversionsService.disconnectCapi({
        channel: "whatsapp",
        integration: whatsappIntegration,
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        capiDisconnectedAt: new Date("2026-08-14T00:00:00.000Z"),
      }),
    )

    expect(mocks.whatsappSetCapiDisconnectedAt).toHaveBeenCalledWith(
      {
        id: "wa-1",
        workspaceId: "ws-1",
        capiDisconnectedAt: expect.any(Date),
      },
      undefined,
    )
  })

  test("reconnects whatsapp CAPI: clears the disconnect flag", async () => {
    mocks.whatsappClearCapiDisconnectedAt.mockResolvedValueOnce({
      ...whatsappIntegration,
      capiDisconnectedAt: null,
    })

    await expect(
      metaConversionsService.reconnectCapi({
        channel: "whatsapp",
        integration: whatsappIntegration,
      }),
    ).resolves.toEqual(expect.objectContaining({ capiDisconnectedAt: null }))

    expect(mocks.whatsappClearCapiDisconnectedAt).toHaveBeenCalledWith(
      {
        id: "wa-1",
        workspaceId: "ws-1",
      },
      undefined,
    )
  })

  describe("connectCapiWithToken", () => {
    test("creates the messenger dataset with the dedicated token, then stores dataset and token in one write", async () => {
      mocks.decryptObject.mockResolvedValueOnce({
        accessToken: "dedicated-token",
      })
      const provisionDataset = vi.fn().mockResolvedValue("ds-new")
      const validate = vi.fn().mockResolvedValue("ds-new")
      mocks.messengerConnectCustomCapi.mockResolvedValueOnce({
        ...messengerIntegration,
        datasetId: "ds-new",
        capiAccessToken: { encrypted: true },
      })

      await expect(
        metaConversionsService.connectCapiWithToken({
          channel: "messenger",
          integration: messengerIntegration,
          accessToken: " dedicated-token ",
          provisionDataset,
          validate,
        }),
      ).resolves.toEqual(expect.objectContaining({ datasetId: "ds-new" }))

      expect(mocks.encryptObject).toHaveBeenCalledWith({
        accessToken: "dedicated-token",
      })
      expect(provisionDataset).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: "dedicated-token",
          resourceId: "page-1",
          resourceName: "Acme Page",
        }),
      )
      expect(mocks.messengerConnectCustomCapi).toHaveBeenCalledTimes(1)
      expect(mocks.messengerConnectCustomCapi).toHaveBeenCalledWith(
        {
          id: "im-1",
          workspaceId: "ws-1",
          datasetId: "ds-new",
          capiAccessToken: { encrypted: true },
          capiConnectionMethod: "facebookLogin",
        },
        undefined,
      )
      expect(mocks.messengerUpdateDatasetId).not.toHaveBeenCalled()
    })

    test("creates the instagram dataset under the IG account with the dedicated token", async () => {
      mocks.decryptObject.mockResolvedValueOnce({
        accessToken: "dedicated-token",
      })
      const provisionDataset = vi.fn().mockResolvedValue("ds-ig")
      const validate = vi.fn().mockResolvedValue("ds-ig")
      mocks.instagramConnectCustomCapi.mockResolvedValueOnce({
        ...instagramFacebookIntegration,
        datasetId: "ds-ig",
      })

      await metaConversionsService.connectCapiWithToken({
        channel: "instagram",
        integration: instagramFacebookIntegration,
        accessToken: "dedicated-token",
        provisionDataset,
        validate,
      })

      expect(provisionDataset).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: "dedicated-token",
          resourceId: "ig-user-1",
        }),
      )
      expect(mocks.instagramConnectCustomCapi).toHaveBeenCalledWith(
        expect.objectContaining({ id: "ig-1", datasetId: "ds-ig" }),
        undefined,
      )
    })

    test("keeps the agency system user as the whatsapp dataset creator and the dedicated token as its fallback", async () => {
      mocks.decryptObject.mockResolvedValueOnce({
        accessToken: "dedicated-token",
      })
      mocks.whatsappResolveDatasetCreationTokens.mockResolvedValueOnce({
        primaryToken: "system-user-token",
        fallbackToken: "dedicated-token",
      })
      const provisionDataset = vi.fn().mockResolvedValue("ds-wa")
      const validate = vi.fn().mockResolvedValue("ds-wa")
      mocks.whatsappConnectCustomCapi.mockResolvedValueOnce({
        ...whatsappIntegration,
        datasetId: "ds-wa",
      })

      await metaConversionsService.connectCapiWithToken({
        channel: "whatsapp",
        integration: whatsappIntegration,
        accessToken: "dedicated-token",
        provisionDataset,
        validate,
      })

      expect(mocks.whatsappResolveDatasetCreationTokens).toHaveBeenCalledWith(
        expect.objectContaining({ connectToken: "dedicated-token" }),
      )
      expect(provisionDataset).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: "system-user-token",
          resourceId: "waba-1",
        }),
      )
      expect(mocks.whatsappConnectCustomCapi).toHaveBeenCalledWith(
        expect.objectContaining({ id: "wa-1", datasetId: "ds-wa" }),
        undefined,
      )
    })

    test("stores nothing when Meta refuses to create the dataset", async () => {
      const provisionDataset = vi
        .fn()
        .mockRejectedValue(new Error("(#200) permission"))
      const validate = vi.fn()

      await expect(
        metaConversionsService.connectCapiWithToken({
          channel: "messenger",
          integration: messengerIntegration,
          accessToken: "dedicated-token",
          provisionDataset,
          validate,
        }),
      ).rejects.toThrow("(#200) permission")

      expect(mocks.messengerConnectCustomCapi).not.toHaveBeenCalled()
    })

    test("rejects an Instagram Business Login integration before calling Meta", async () => {
      const provisionDataset = vi.fn()
      const validate = vi.fn()

      await expect(
        metaConversionsService.connectCapiWithToken({
          channel: "instagram",
          integration: instagramBusinessLoginIntegration,
          accessToken: "dedicated-token",
          provisionDataset,
          validate,
        }),
      ).rejects.toThrow(
        "Instagram Business Login integrations do not support Meta CAPI",
      )

      expect(provisionDataset).not.toHaveBeenCalled()
      expect(mocks.instagramConnectCustomCapi).not.toHaveBeenCalled()
    })

    test("rejects a blank token before encrypting or calling Meta", async () => {
      const provisionDataset = vi.fn()
      const validate = vi.fn()

      await expect(
        metaConversionsService.connectCapiWithToken({
          channel: "messenger",
          integration: messengerIntegration,
          accessToken: "   ",
          provisionDataset,
          validate,
        }),
      ).rejects.toThrow()

      expect(mocks.encryptObject).not.toHaveBeenCalled()
      expect(provisionDataset).not.toHaveBeenCalled()
    })

    describe("a dataset the row already stores", () => {
      const storedDataset = "999001"

      test.each([
        ["a timeout or network failure", { code: "metaConversionsError" }],
        ["a rate limit", { code: 4 }],
        ["a Meta server error", { code: 2 }],
      ])("is never replaced when checking it fails with %s", async (_label, fields) => {
        const provisionDataset = vi.fn()
        const validate = vi
          .fn()
          .mockRejectedValue(Object.assign(new Error("Meta failed"), fields))

        await expect(
          metaConversionsService.connectCapiWithToken({
            channel: "messenger",
            integration: { ...messengerIntegration, datasetId: storedDataset },
            accessToken: "dedicated-token",
            provisionDataset,
            validate,
          }),
        ).rejects.toThrow("Meta failed")

        expect(provisionDataset).not.toHaveBeenCalled()
        expect(mocks.messengerConnectCustomCapi).not.toHaveBeenCalled()
      })

      test("is kept, and only checked with the new token, when that token can read it", async () => {
        mocks.decryptObject.mockResolvedValueOnce({
          accessToken: "dedicated-token",
        })
        const provisionDataset = vi.fn()
        const validate = vi.fn().mockResolvedValue(storedDataset)
        mocks.messengerConnectCustomCapi.mockResolvedValueOnce({
          ...messengerIntegration,
          datasetId: storedDataset,
        })

        await metaConversionsService.connectCapiWithToken({
          channel: "messenger",
          integration: { ...messengerIntegration, datasetId: storedDataset },
          accessToken: " dedicated-token ",
          provisionDataset,
          validate,
        })

        expect(validate).toHaveBeenCalledWith({
          datasetId: storedDataset,
          accessToken: "dedicated-token",
        })
        expect(provisionDataset).not.toHaveBeenCalled()
        expect(mocks.messengerConnectCustomCapi).toHaveBeenCalledWith(
          expect.objectContaining({ datasetId: storedDataset }),
          undefined,
        )
      })

      test("is replaced by the dataset Meta has linked when the new token cannot read it", async () => {
        mocks.decryptObject.mockResolvedValueOnce({
          accessToken: "dedicated-token",
        })
        const provisionDataset = vi.fn().mockResolvedValue("ds-linked")
        const validate = vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error("(#100) no access"), { code: 100 }),
          )
        mocks.messengerConnectCustomCapi.mockResolvedValueOnce({
          ...messengerIntegration,
          datasetId: "ds-linked",
        })

        await metaConversionsService.connectCapiWithToken({
          channel: "messenger",
          integration: { ...messengerIntegration, datasetId: storedDataset },
          accessToken: "dedicated-token",
          provisionDataset,
          validate,
        })

        expect(provisionDataset).toHaveBeenCalledTimes(1)
        expect(mocks.messengerConnectCustomCapi).toHaveBeenCalledWith(
          expect.objectContaining({ datasetId: "ds-linked" }),
          undefined,
        )
      })

      test("stores nothing when the stored dataset is unreadable and Meta refuses to link one", async () => {
        const provisionDataset = vi
          .fn()
          .mockRejectedValue(new Error("(#200) permission"))
        const validate = vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error("(#100) no access"), { code: 100 }),
          )

        await expect(
          metaConversionsService.connectCapiWithToken({
            channel: "messenger",
            integration: { ...messengerIntegration, datasetId: storedDataset },
            accessToken: "dedicated-token",
            provisionDataset,
            validate,
          }),
        ).rejects.toThrow("(#200) permission")

        expect(mocks.messengerConnectCustomCapi).not.toHaveBeenCalled()
      })

      test("keeps a whatsapp dataset without asking the agency System User to create one", async () => {
        mocks.decryptObject.mockResolvedValueOnce({
          accessToken: "dedicated-token",
        })
        const provisionDataset = vi.fn()
        const validate = vi.fn().mockResolvedValue(storedDataset)
        mocks.whatsappConnectCustomCapi.mockResolvedValueOnce({
          ...whatsappIntegration,
          datasetId: storedDataset,
        })

        await metaConversionsService.connectCapiWithToken({
          channel: "whatsapp",
          integration: { ...whatsappIntegration, datasetId: storedDataset },
          accessToken: "dedicated-token",
          provisionDataset,
          validate,
        })

        expect(provisionDataset).not.toHaveBeenCalled()
        expect(
          mocks.whatsappResolveDatasetCreationTokens,
        ).not.toHaveBeenCalled()
      })
    })

    test("does not validate anything when the row has no dataset yet", async () => {
      const provisionDataset = vi.fn().mockResolvedValue("ds-new")
      const validate = vi.fn()
      mocks.messengerConnectCustomCapi.mockResolvedValueOnce({
        ...messengerIntegration,
        datasetId: "ds-new",
      })

      await metaConversionsService.connectCapiWithToken({
        channel: "messenger",
        integration: messengerIntegration,
        accessToken: "dedicated-token",
        provisionDataset,
        validate,
      })

      expect(validate).not.toHaveBeenCalled()
      expect(provisionDataset).toHaveBeenCalledTimes(1)
    })

    test("stamps the Facebook login method and the member who connected on every channel", async () => {
      mocks.instagramConnectCustomCapi.mockResolvedValueOnce({})
      await metaConversionsService.connectCapiWithToken({
        channel: "instagram",
        integration: instagramFacebookIntegration,
        accessToken: "dedicated-token",
        provisionDataset: vi.fn().mockResolvedValue("ds-ig"),
        validate: vi.fn(),
        capiSettingsUpdatedById: "user-7",
      })
      mocks.whatsappConnectCustomCapi.mockResolvedValueOnce({})
      await metaConversionsService.connectCapiWithToken({
        channel: "whatsapp",
        integration: whatsappIntegration,
        accessToken: "dedicated-token",
        provisionDataset: vi.fn().mockResolvedValue("ds-wa"),
        validate: vi.fn(),
      })

      expect(mocks.instagramConnectCustomCapi).toHaveBeenCalledWith(
        expect.objectContaining({
          capiConnectionMethod: "facebookLogin",
          capiSettingsUpdatedById: "user-7",
        }),
        undefined,
      )
      expect(mocks.whatsappConnectCustomCapi).toHaveBeenCalledWith(
        expect.objectContaining({ capiConnectionMethod: "facebookLogin" }),
        undefined,
      )
    })
  })

  describe("provisionDatasetNow", () => {
    test("overwrites a stale stored dataset id when Meta returns a different one", async () => {
      mocks.messengerUpdateDatasetId.mockResolvedValueOnce({
        ...messengerIntegration,
        datasetId: "new",
      })
      const provisionDataset = vi.fn().mockResolvedValue("new")

      await expect(
        metaConversionsService.provisionDatasetNow({
          channel: "messenger",
          integration: { ...messengerIntegration, datasetId: "old" },
          provisionDataset,
        }),
      ).resolves.toBe("new")

      expect(mocks.messengerUpdateDatasetId).toHaveBeenCalledWith(
        {
          id: "im-1",
          workspaceId: "ws-1",
          datasetId: "new",
        },
        undefined,
      )
      expect(mocks.messengerUpdateDatasetIdIfNull).not.toHaveBeenCalled()
    })

    test("does not write when Meta returns the same dataset id already stored", async () => {
      const provisionDataset = vi.fn().mockResolvedValue("same")

      await expect(
        metaConversionsService.provisionDatasetNow({
          channel: "messenger",
          integration: { ...messengerIntegration, datasetId: "same" },
          provisionDataset,
        }),
      ).resolves.toBe("same")

      // Meta is always asked — a stored id alone must never short-circuit this path.
      expect(provisionDataset).toHaveBeenCalledTimes(1)
      expect(mocks.messengerUpdateDatasetId).not.toHaveBeenCalled()
      expect(mocks.messengerUpdateDatasetIdIfNull).not.toHaveBeenCalled()
    })

    test("provisions a dataset when none is stored yet", async () => {
      mocks.messengerUpdateDatasetId.mockResolvedValueOnce({
        ...messengerIntegration,
        datasetId: "fresh",
      })
      const provisionDataset = vi.fn().mockResolvedValue("fresh")

      await expect(
        metaConversionsService.provisionDatasetNow({
          channel: "messenger",
          integration: messengerIntegration,
          provisionDataset,
        }),
      ).resolves.toBe("fresh")

      expect(mocks.messengerUpdateDatasetId).toHaveBeenCalledWith(
        {
          id: "im-1",
          workspaceId: "ws-1",
          datasetId: "fresh",
        },
        undefined,
      )
    })

    test("propagates a Meta error without writing the dataset id", async () => {
      const provisionDataset = vi
        .fn()
        .mockRejectedValue(new Error("dataset create failed"))

      await expect(
        metaConversionsService.provisionDatasetNow({
          channel: "messenger",
          integration: { ...messengerIntegration, datasetId: "old" },
          provisionDataset,
        }),
      ).rejects.toThrow("dataset create failed")

      expect(mocks.messengerUpdateDatasetId).not.toHaveBeenCalled()
      expect(mocks.messengerUpdateDatasetIdIfNull).not.toHaveBeenCalled()
    })

    test("retries whatsapp dataset provisioning with the fallback token on an auth error", async () => {
      mocks.whatsappUpdateDatasetId.mockResolvedValueOnce({
        ...whatsappIntegration,
        datasetId: "dataset-waba-2",
      })
      mocks.whatsappResolveDatasetCreationTokens.mockResolvedValue({
        primaryToken: "wa-system-token",
        fallbackToken: "whatsapp-token",
      })
      // The System User token is rejected (#100), so the create is retried
      // with the connect token — the "Create Dataset" path shares the same
      // fallback mechanics as the lazy send-path provisioning.
      const provisionDataset = vi
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error("(#100) Missing Permission"), {
            code: 100,
            httpStatusCode: 400,
          }),
        )
        .mockResolvedValueOnce("dataset-waba-2")

      await expect(
        metaConversionsService.provisionDatasetNow({
          channel: "whatsapp",
          integration: { ...whatsappIntegration, datasetId: "old-waba" },
          provisionDataset,
        }),
      ).resolves.toBe("dataset-waba-2")

      expect(provisionDataset).toHaveBeenNthCalledWith(1, {
        accessToken: "wa-system-token",
        fallbackAccessToken: "whatsapp-token",
        resourceId: "waba-1",
        resourceName: "Acme WABA",
      })
      expect(provisionDataset).toHaveBeenNthCalledWith(2, {
        accessToken: "whatsapp-token",
        fallbackAccessToken: "whatsapp-token",
        resourceId: "waba-1",
        resourceName: "Acme WABA",
      })
      expect(mocks.whatsappUpdateDatasetId).toHaveBeenCalledWith(
        {
          id: "wa-1",
          workspaceId: "ws-1",
          datasetId: "dataset-waba-2",
        },
        undefined,
      )
    })
  })

  describe("test events", () => {
    test("saveCapiTestEventCode trims and stores the code", async () => {
      mocks.messengerUpdateCapiTestEventCode.mockResolvedValue({
        ...messengerIntegration,
        capiTestEventCode: "TEST33520",
      })

      await expect(
        metaConversionsService.saveCapiTestEventCode({
          channel: "messenger",
          integration: messengerIntegration,
          testEventCode: "  TEST33520 ",
        }),
      ).resolves.toEqual(
        expect.objectContaining({ capiTestEventCode: "TEST33520" }),
      )
      expect(mocks.messengerUpdateCapiTestEventCode).toHaveBeenCalledWith(
        { id: "im-1", workspaceId: "ws-1", capiTestEventCode: "TEST33520" },
        undefined,
      )
    })

    test("saveCapiTestEventCode with null clears the code", async () => {
      mocks.messengerUpdateCapiTestEventCode.mockResolvedValue(
        messengerIntegration,
      )

      await metaConversionsService.saveCapiTestEventCode({
        channel: "messenger",
        integration: messengerIntegration,
        testEventCode: null,
      })

      expect(mocks.messengerUpdateCapiTestEventCode).toHaveBeenCalledWith(
        { id: "im-1", workspaceId: "ws-1", capiTestEventCode: null },
        undefined,
      )
    })

    test("saveCapiTestEventCode rejects a code with unexpected characters", async () => {
      await expect(
        metaConversionsService.saveCapiTestEventCode({
          channel: "messenger",
          integration: messengerIntegration,
          testEventCode: "TEST 123;",
        }),
      ).rejects.toThrow()
      expect(mocks.messengerUpdateCapiTestEventCode).not.toHaveBeenCalled()
    })

    test("sendTestEvent refuses to run without a saved test code", async () => {
      const send = vi.fn()

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: messengerIntegration,
          messagingId: "1001",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({
        name: "CapiTestEventError",
        reason: "testEventCodeRequired",
      })
      expect(send).not.toHaveBeenCalled()
    })

    test("sendTestEvent refuses to post for an integration whose CAPI was disconnected", async () => {
      const send = vi.fn()
      const provisionDataset = vi.fn()

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: {
            ...testableMessengerIntegration,
            capiDisconnectedAt: new Date("2026-09-01T00:00:00.000Z"),
          },
          messagingId: "1001",
          provisionDataset,
          send,
        }),
      ).rejects.toMatchObject({
        name: "CapiTestEventError",
        reason: "capiDisconnected",
      })
      expect(send).not.toHaveBeenCalled()
      expect(provisionDataset).not.toHaveBeenCalled()
    })

    test("sendTestEvent rejects a messaging id with unexpected characters", async () => {
      const send = vi.fn()

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          messagingId: "psid 1;",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({
        name: "CapiTestEventError",
        reason: "invalidMessagingId",
      })
      expect(send).not.toHaveBeenCalled()
    })

    test("sendTestEvent sends one valueless ViewContent sample to the entered page-scoped user id and logs it", async () => {
      const send = vi.fn().mockResolvedValue(undefined)
      const { logger } = await import("../src/logger")
      const info = vi.spyOn(logger, "info").mockImplementation(() => undefined)
      onTestFinished(() => info.mockRestore())

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        messagingId: " 1001 ",
        provisionDataset: vi.fn(),
        send,
      })

      expect(send).toHaveBeenCalledTimes(1)
      const [input] = send.mock.calls[0]
      expect(input).toEqual({
        datasetId: "ds-1",
        accessToken: "messenger-token",
        testEventCode: "TEST1",
        event: {
          eventName: "ViewContent",
          occurredAt: expect.any(Date),
          eventId: expect.stringMatching(TEST_EVENT_ID_PATTERN),
          messagingChannel: "messenger",
          pageId: "page-1",
          pageScopedUserId: "1001",
        },
      })
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          datasetId: "ds-1",
          eventId: input.event.eventId,
          eventName: "ViewContent",
        }),
        "Meta CAPI test event sent",
      )
    })

    test("sendTestEvent never stores a row, queues a job, or attaches a contact", async () => {
      const send = vi.fn().mockResolvedValue(undefined)

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        messagingId: "1001",
        provisionDataset: vi.fn(),
        send,
      })

      expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
      expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
      expect(send.mock.calls[0][0].event).not.toHaveProperty("userData")
    })

    test("sendTestEvent provisions a dataset first when none is stored yet", async () => {
      mocks.messengerUpdateDatasetIdIfNull.mockResolvedValueOnce({
        ...testableMessengerIntegration,
        datasetId: "fresh",
      })
      const provisionDataset = vi.fn().mockResolvedValue("fresh")
      const send = vi.fn().mockResolvedValue(undefined)

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: { ...testableMessengerIntegration, datasetId: null },
        messagingId: "1001",
        provisionDataset,
        send,
      })

      expect(provisionDataset).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ datasetId: "fresh" }),
      )
    })
  })

  describe("test events with a per-request code", () => {
    const sendOk = () => vi.fn().mockResolvedValue(undefined)

    beforeEach(() => {
      mocks.updateSetupAudit.mockResolvedValue(true)
    })

    test("posts with the request's code, never stores it, and leaves the stored code alone", async () => {
      const send = sendOk()

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: {
          ...testableMessengerIntegration,
          capiTestEventCode: "STORED",
        },
        testEventCode: "REQUEST1",
        messagingId: "1001",
        provisionDataset: vi.fn(),
        send,
      })

      expect(send.mock.calls[0][0].testEventCode).toBe("REQUEST1")
      expect(mocks.messengerUpdateCapiTestEventCode).not.toHaveBeenCalled()
      expect(JSON.stringify(mocks.updateSetupAudit.mock.calls)).not.toContain(
        "REQUEST1",
      )
    })

    test("works for an integration with no stored code at all", async () => {
      const send = sendOk()

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: {
          ...testableMessengerIntegration,
          capiTestEventCode: null,
        },
        testEventCode: "REQUEST1",
        messagingId: "1001",
        provisionDataset: vi.fn(),
        send,
      })

      expect(send).toHaveBeenCalledTimes(1)
    })

    test("a malformed code never sends", async () => {
      const send = sendOk()

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "bad code;",
          messagingId: "1001",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "testEventCodeInvalid" })
      expect(send).not.toHaveBeenCalled()
    })

    test("a legacy caller without a code falls back to the stored one (deprecated, pinned)", async () => {
      const send = sendOk()

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        messagingId: "1001",
        provisionDataset: vi.fn(),
        send,
      })

      expect(send.mock.calls[0][0].testEventCode).toBe("TEST1")
    })

    test("without a request code and without a stored code nothing is sent, so a test can never be live", async () => {
      const send = sendOk()

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: {
            ...testableMessengerIntegration,
            capiTestEventCode: null,
          },
          messagingId: "1001",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "testEventCodeRequired" })
      expect(send).not.toHaveBeenCalled()
    })

    test("an explicit messagingId wins over a contact, and no contact is returned for it", async () => {
      const send = sendOk()

      const result = await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        testEventCode: "R1",
        messagingId: "1002",
        contact: "id:c-1",
        provisionDataset: vi.fn(),
        send,
      })

      expect(result).toEqual({ contactId: null })
      expect(mocks.resolveIdByIdentifier).not.toHaveBeenCalled()
      expect(send.mock.calls[0][0].event.pageScopedUserId).toBe("1002")
    })

    test("a contact picks that contact's conversation on this destination; the contact id comes back, the PSID never", async () => {
      const send = sendOk()
      mocks.resolveIdByIdentifier.mockResolvedValue("c-1")
      mocks.findNewestForDestination.mockResolvedValue({
        id: "ci-1",
        contactId: "c-1",
        sourceId: "1003",
        referral: null,
      })

      const result = await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        testEventCode: "R1",
        contact: "phone:+84912345678",
        provisionDataset: vi.fn(),
        send,
      })

      expect(result).toEqual({ contactId: "c-1" })
      expect(JSON.stringify(result)).not.toContain("1003")
      expect(mocks.findNewestForDestination).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        contactId: "c-1",
        requireCtwaClid: false,
      })
      expect(send.mock.calls[0][0].event.pageScopedUserId).toBe("1003")
    })

    test("with neither messagingId nor contact nothing is looked up or sent: the seller must choose the customer", async () => {
      const send = sendOk()
      mocks.findNewestForDestination.mockResolvedValue({
        id: "ci-2",
        contactId: "c-2",
        sourceId: "1004",
        referral: null,
      })

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "sampleCustomerRequired" })

      expect(mocks.findNewestForDestination).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })

    test("a caller that sent messagingId (every legacy caller) is unchanged: no contact lookup", async () => {
      const send = sendOk()

      const result = await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        testEventCode: "R1",
        messagingId: "1005",
        provisionDataset: vi.fn(),
        send,
      })

      expect(result).toEqual({ contactId: null })
      expect(mocks.findNewestForDestination).not.toHaveBeenCalled()
      expect(send.mock.calls[0][0].event.pageScopedUserId).toBe("1005")
    })

    test("a member-scoped caller can still name a contact it may see", async () => {
      const send = sendOk()
      mocks.resolveIdByIdentifier.mockResolvedValue("c-1")
      mocks.findNewestForDestination.mockResolvedValue({
        id: "ci-1",
        contactId: "c-1",
        sourceId: "1003",
        referral: null,
      })

      const result = await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        testEventCode: "R1",
        contact: "id:c-1",
        assertContactAccess: () => Promise.resolve(),
        provisionDataset: vi.fn(),
        send,
      })

      expect(result).toEqual({ contactId: "c-1" })
    })

    test("WhatsApp asks for the named contact's conversation with an ad click and addresses the test to that click", async () => {
      const send = sendOk()
      mocks.resolveIdByIdentifier.mockResolvedValue("c-3")
      mocks.findNewestForDestination.mockResolvedValue({
        id: "ci-3",
        contactId: "c-3",
        sourceId: "8491234",
        referral: { ctwaClid: "CLICK-1" },
      })

      await metaConversionsService.sendTestEvent({
        channel: "whatsapp",
        integration: {
          ...whatsappIntegration,
          datasetId: "ds-wa",
          capiTestEventCode: null,
        },
        testEventCode: "R1",
        contact: "id:c-3",
        provisionDataset: vi.fn(),
        send,
      })

      expect(mocks.findNewestForDestination).toHaveBeenCalledWith(
        expect.objectContaining({ contactId: "c-3", requireCtwaClid: true }),
      )
      expect(send.mock.calls[0][0].event.ctwaClid).toBe("CLICK-1")
    })

    test("no customer chosen is sampleCustomerRequired, an unknown contact contactNotFound, a contact without a usable conversation contactNoConversation; nothing is sent", async () => {
      const send = sendOk()
      mocks.findNewestForDestination.mockResolvedValue(null)

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "sampleCustomerRequired" })

      mocks.resolveIdByIdentifier.mockResolvedValue("c-5")
      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          contact: "id:c-5",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "contactNoConversation" })

      const { ChatbotXException } = await import("../src/errors")
      mocks.resolveIdByIdentifier.mockRejectedValue(
        new ChatbotXException("Contact not found", "notFound", 404),
      )
      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          contact: "id:nope",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "contactNotFound" })
      expect(send).not.toHaveBeenCalled()
    })

    test("a caller that may not match by email or phone gets contactNotFound for phone:/email: before any lookup, and id: still resolves", async () => {
      const send = sendOk()
      mocks.findNewestForDestination.mockResolvedValue(null)
      mocks.resolveIdByIdentifier.mockResolvedValue("c-5")
      const sendTest = (contact: string) =>
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          contact,
          canMatchByEmailOrPhone: false,
          provisionDataset: vi.fn(),
          send,
        })

      for (const contact of ["phone:+84901234567", "email:a@b.co"]) {
        await expect(sendTest(contact)).rejects.toMatchObject({
          reason: "contactNotFound",
        })
      }
      expect(mocks.resolveIdByIdentifier).not.toHaveBeenCalled()

      await expect(sendTest("id:5")).rejects.toMatchObject({
        reason: "contactNoConversation",
      })
      expect(mocks.resolveIdByIdentifier).toHaveBeenCalledTimes(1)
    })

    test("a member-scoped caller's access guard hides a contact it may not see", async () => {
      const send = sendOk()
      mocks.resolveIdByIdentifier.mockResolvedValue("c-9")
      const { ChatbotXException } = await import("../src/errors")

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          contact: "id:c-9",
          assertContactAccess: () =>
            Promise.reject(
              new ChatbotXException("Contact not found", "notFound", 404),
            ),
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "contactNotFound" })
      expect(send).not.toHaveBeenCalled()
    })

    test("a posted test is recorded on the integration: success clears the failure code", async () => {
      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        testEventCode: "R1",
        messagingId: "1001",
        provisionDataset: vi.fn(),
        send: sendOk(),
      })

      expect(mocks.updateSetupAudit).toHaveBeenCalledWith({
        channel: "messenger",
        workspaceId: "ws-1",
        integrationId: "im-1",
        values: {
          capiLastTestedAt: expect.any(Date),
          capiLastTestSucceededAt: expect.any(Date),
          capiLastTestFailureCode: null,
        },
      })
    })

    test("Meta rejecting the test records testFailed (no success time) and still surfaces Meta's error", async () => {
      const failure = new Error("Meta said no")

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          messagingId: "1001",
          provisionDataset: vi.fn(),
          send: vi.fn().mockRejectedValue(failure),
        }),
      ).rejects.toBe(failure)

      const [{ values }] = mocks.updateSetupAudit.mock.calls[0]
      expect(values).toEqual({
        capiLastTestedAt: expect.any(Date),
        capiLastTestFailureCode: "testFailed",
      })
    })

    test("a contact whose chat id is not a page-scoped id (an Inbound Webhook contact) is refused and Meta is never called", async () => {
      const send = sendOk()
      mocks.resolveIdByIdentifier.mockResolvedValue("c-9")
      mocks.findNewestForDestination.mockResolvedValue({
        id: "ci-9",
        contactId: "c-9",
        sourceId: "wh-live-ui-holiday-001",
        referral: null,
      })

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          contact: "id:c-9",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "contactNoConversation" })
      expect(send).not.toHaveBeenCalled()
    })

    test("an explicit non-numeric messaging id is refused on Messenger and nothing is sent", async () => {
      const send = sendOk()

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          messagingId: "wh-live-ui-holiday-001",
          provisionDataset: vi.fn(),
          send,
        }),
      ).rejects.toMatchObject({ reason: "invalidMessagingId" })
      expect(send).not.toHaveBeenCalled()
    })

    test("Meta refusing the customer's id (2804019) is a customer refusal, never the raw Meta error; other rejections stay as they are", async () => {
      const { MetaConversionsException } = await import(
        "@chatbotx.io/integration-meta-conversions"
      )
      const identity = new MetaConversionsException({
        httpStatusCode: 400,
        code: 100,
        subCode: 2_804_019,
        message:
          "(#100 - 2804019) Invalid parameter. Param $['data'][0]['user_data']['page_scoped_user_id'][0] must be a number",
      })
      const other = new MetaConversionsException({
        httpStatusCode: 400,
        code: 100,
        subCode: 33,
      })
      const run = (failure: Error) =>
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          messagingId: "1001",
          provisionDataset: vi.fn(),
          send: vi.fn().mockRejectedValue(failure),
        })

      await expect(run(identity)).rejects.toMatchObject({
        name: "CapiTestEventError",
        reason: "contactNoConversation",
      })
      // The customer is at fault, not the destination: nothing is recorded on it.
      expect(mocks.updateSetupAudit).not.toHaveBeenCalled()
      await expect(run(other)).rejects.toBe(other)
      expect(mocks.updateSetupAudit).toHaveBeenCalledTimes(1)
    })

    test("a precondition failure (disconnected, bad id) records nothing: no test was attempted", async () => {
      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: {
            ...testableMessengerIntegration,
            capiDisconnectedAt: new Date(),
          },
          testEventCode: "R1",
          messagingId: "1001",
          provisionDataset: vi.fn(),
          send: sendOk(),
        }),
      ).rejects.toMatchObject({ reason: "capiDisconnected" })
      expect(mocks.updateSetupAudit).not.toHaveBeenCalled()
    })

    test("a failing audit write never fails the test that already went out", async () => {
      mocks.updateSetupAudit.mockRejectedValue(new Error("db down"))

      await expect(
        metaConversionsService.sendTestEvent({
          channel: "messenger",
          integration: testableMessengerIntegration,
          testEventCode: "R1",
          messagingId: "1001",
          provisionDataset: vi.fn(),
          send: sendOk(),
        }),
      ).resolves.toEqual({ contactId: null })
    })

    test("a sample (an Auto send rule test) replaces the default Purchase", async () => {
      const send = sendOk()

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        testEventCode: "R1",
        messagingId: "1001",
        sample: { eventName: "LeadSubmitted" },
        provisionDataset: vi.fn(),
        send,
      })

      const { event } = send.mock.calls[0][0]
      expect(event.eventName).toBe("LeadSubmitted")
      expect(event).not.toHaveProperty("value")
    })
  })

  describe("setup audit: connect failures", () => {
    beforeEach(() => {
      mocks.updateSetupAudit.mockResolvedValue(true)
    })

    test("records a stable connect code on the validated workspace, channel and integration only", async () => {
      const written = await metaConversionsService.recordConnectFailure({
        channel: "messenger",
        workspaceId: "ws-1",
        integrationId: "im-1",
        code: "datasetFailed",
      })

      expect(written).toBe(true)
      expect(mocks.updateSetupAudit).toHaveBeenCalledWith({
        channel: "messenger",
        workspaceId: "ws-1",
        integrationId: "im-1",
        values: {
          capiLastConnectFailedAt: expect.any(Date),
          capiLastConnectFailureCode: "datasetFailed",
        },
      })
    })

    test("a test code, an unknown code or attacker-controlled text is refused before the write", () => {
      for (const code of ["testFailed", "boom", "<script>", "", "TOKEN=abc"]) {
        expect(() =>
          metaConversionsService.recordConnectFailure({
            channel: "messenger",
            workspaceId: "ws-1",
            integrationId: "im-1",
            code: code as never,
          }),
        ).toThrow()
      }
      expect(mocks.updateSetupAudit).not.toHaveBeenCalled()
    })

    test("nothing is written for an integration that is not in the workspace", async () => {
      mocks.updateSetupAudit.mockResolvedValue(false)

      expect(
        await metaConversionsService.recordConnectFailure({
          channel: "messenger",
          workspaceId: "other-ws",
          integrationId: "im-1",
          code: "failed",
        }),
      ).toBe(false)
    })
  })

  describe("test events on WhatsApp", () => {
    test("sendTestEvent identifies the person by the entered ctwa_clid and the WABA", async () => {
      const send = vi.fn().mockResolvedValue(undefined)

      await metaConversionsService.sendTestEvent({
        channel: "whatsapp",
        integration: {
          ...whatsappIntegration,
          capiTestEventCode: "TEST1",
          datasetId: "ds-wa",
        },
        messagingId: "ARAkLkA8rmlFeiCktEJQ-QTw",
        provisionDataset: vi.fn(),
        send,
      })

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          datasetId: "ds-wa",
          accessToken: "whatsapp-token",
          testEventCode: "TEST1",
          event: expect.objectContaining({
            messagingChannel: "whatsapp",
            wabaId: "waba-1",
            ctwaClid: "ARAkLkA8rmlFeiCktEJQ-QTw",
          }),
        }),
      )
    })
  })

  describe("buildSourceKey", () => {
    test("whatsapp dedups per contact per UTC day (identical key within a day)", () => {
      const first = metaConversionsService.buildSourceKey({
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
        channel: "whatsapp",
      })
      const second = metaConversionsService.buildSourceKey({
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
        channel: "whatsapp",
      })

      expect(first).toBe(second)
      expect(first).toMatch(WHATSAPP_FLOW_SOURCE_KEY_PATTERN)
    })

    test("whatsapp under a non-messaging action source never dedups (hashed identity, no CTWA cap)", () => {
      const first = metaConversionsService.buildSourceKey({
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
        channel: "whatsapp",
        actionSource: "email",
      })
      const second = metaConversionsService.buildSourceKey({
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
        channel: "whatsapp",
        actionSource: "email",
      })

      expect(first).not.toBe(second)
    })

    test("whatsapp with an explicit business_messaging action source dedups like the default", () => {
      const explicit = metaConversionsService.buildSourceKey({
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
        channel: "whatsapp",
        actionSource: "business_messaging",
      })
      const implicit = metaConversionsService.buildSourceKey({
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
        channel: "whatsapp",
      })

      expect(explicit).toBe(implicit)
    })

    test("messenger and instagram never dedup (a unique key per fire)", () => {
      const messengerFirst = metaConversionsService.buildSourceKey({
        scope: "trigger",
        scopeId: "t1",
        contactInboxId: "c1",
        channel: "messenger",
      })
      const messengerSecond = metaConversionsService.buildSourceKey({
        scope: "trigger",
        scopeId: "t1",
        contactInboxId: "c1",
        channel: "messenger",
      })
      const instagram = metaConversionsService.buildSourceKey({
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
        channel: "instagram",
      })

      expect(messengerFirst).not.toBe(messengerSecond)
      expect(instagram).not.toBe(messengerFirst)
      expect(messengerFirst).toMatch(MESSENGER_TRIGGER_SOURCE_KEY_PATTERN)
    })

    describe("frequency and occurrence key", () => {
      const base = {
        scope: "flow",
        scopeId: "s1",
        contactInboxId: "c1",
      } as const

      beforeEach(() => {
        vi.useFakeTimers({ now: new Date("2026-11-20T10:00:00.000Z") })
      })
      afterEach(() => {
        vi.useRealTimers()
      })

      test("whatsapp without a frequency keeps the day key of main, byte for byte", () => {
        expect(
          metaConversionsService.buildSourceKey({
            ...base,
            channel: "whatsapp",
          }),
        ).toBe("flow:s1:c1:20261120")
      })

      test("an occurrence key does not change a oncePerDay key", () => {
        expect(
          metaConversionsService.buildSourceKey({
            ...base,
            channel: "whatsapp",
            occurrenceKey: "job-1:1",
          }),
        ).toBe("flow:s1:c1:20261120")
      })

      test("explicit oncePerDay dedups per day on a channel that sends every run by default", () => {
        const first = metaConversionsService.buildSourceKey({
          ...base,
          channel: "messenger",
          frequency: "oncePerDay",
          occurrenceKey: "job-1:1",
        })
        const secondRun = metaConversionsService.buildSourceKey({
          ...base,
          channel: "messenger",
          frequency: "oncePerDay",
          occurrenceKey: "job-2:2",
        })

        expect(first).toBe("flow:s1:c1:20261120")
        expect(secondRun).toBe(first)
      })

      test("the day is the job's scheduled day: a retry across midnight keeps its key", () => {
        const scheduledAt = new Date("2026-11-20T23:59:59.000Z")
        vi.setSystemTime(new Date("2026-11-21T00:00:30.000Z"))

        expect(
          metaConversionsService.buildSourceKey({
            ...base,
            channel: "whatsapp",
            scheduledAt,
          }),
        ).toBe("flow:s1:c1:20261120")
      })

      test("a job delayed past midnight keys the day it was scheduled for", () => {
        expect(
          metaConversionsService.buildSourceKey({
            ...base,
            channel: "whatsapp",
            scheduledAt: new Date("2026-11-22T08:00:00.000Z"),
          }),
        ).toBe("flow:s1:c1:20261122")
      })

      test("everyRun keys the occurrence: a replay is the same key, another run is another", () => {
        const input = {
          ...base,
          channel: "messenger",
          frequency: "everyRun",
        } as const
        const run = metaConversionsService.buildSourceKey({
          ...input,
          occurrenceKey: "job-1:1",
        })

        expect(run).toBe("flow:s1:c1:run-job-1:1")
        expect(
          metaConversionsService.buildSourceKey({
            ...input,
            occurrenceKey: "job-1:1",
          }),
        ).toBe(run)
        expect(
          metaConversionsService.buildSourceKey({
            ...input,
            occurrenceKey: "job-2:2",
          }),
        ).not.toBe(run)
      })

      test("everyRun on whatsapp overrides the day default", () => {
        expect(
          metaConversionsService.buildSourceKey({
            ...base,
            channel: "whatsapp",
            frequency: "everyRun",
            occurrenceKey: "job-1:1",
          }),
        ).toBe("flow:s1:c1:run-job-1:1")
      })

      test("without frequency, a channel that sends every run now keys the occurrence so a replay is safe", () => {
        const key = metaConversionsService.buildSourceKey({
          scope: "trigger",
          scopeId: "t1",
          contactInboxId: "c1",
          channel: "instagram",
          occurrenceKey: "trigger:job-3:t1:0",
        })

        expect(key).toBe("trigger:t1:c1:run-trigger:job-3:t1:0")
      })

      test("two send actions of one trigger run differ by their action index", () => {
        const at = (index: number) =>
          metaConversionsService.buildSourceKey({
            scope: "trigger",
            scopeId: "t1",
            contactInboxId: "c1",
            channel: "messenger",
            occurrenceKey: `trigger:job-3:t1:${index}`,
          })

        expect(at(0)).not.toBe(at(1))
      })

      test("everyRun without an occurrence falls back to a unique key", () => {
        const input = {
          ...base,
          channel: "messenger",
          frequency: "everyRun",
        } as const

        expect(metaConversionsService.buildSourceKey(input)).not.toBe(
          metaConversionsService.buildSourceKey(input),
        )
      })
    })
  })
})
