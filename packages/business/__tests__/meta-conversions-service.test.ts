import { beforeEach, describe, expect, test, vi } from "vitest"

const WHATSAPP_FLOW_SOURCE_KEY_PATTERN = /^flow:s1:c1:\d{8}$/
const MESSENGER_TRIGGER_SOURCE_KEY_PATTERN = /^trigger:t1:c1:.+$/

const mocks = vi.hoisted(() => ({
  enqueueIntegrationJob: vi.fn(),
  findBySourceKey: vi.fn(),
  metaCapiFinishSending: vi.fn(),
  findWorkspaceEvent: vi.fn(),
  insertIgnoreDuplicate: vi.fn(),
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
  messengerUpdateCapiAccessToken: vi.fn(),
  messengerClearCapiAccessToken: vi.fn(),
  messengerConnectCustomCapi: vi.fn(),
  instagramFindWorkspaceIntegration: vi.fn(),
  instagramClaimCapiScopeCacheRefresh: vi.fn(),
  instagramUpdateCapiScopeCache: vi.fn(),
  instagramUpdateDatasetIdIfNull: vi.fn(),
  instagramUpdateDatasetId: vi.fn(),
  instagramUpdateCapiAccessToken: vi.fn(),
  instagramClearCapiAccessToken: vi.fn(),
  instagramConnectCustomCapi: vi.fn(),
  whatsappFindByInboxIdForWorkspace: vi.fn(),
  whatsappFindByIdForWorkspace: vi.fn(),
  whatsappClaimCapiScopeCacheRefresh: vi.fn(),
  whatsappUpdateCapiScopeCache: vi.fn(),
  whatsappUpdateDatasetIdIfNull: vi.fn(),
  whatsappUpdateDatasetId: vi.fn(),
  whatsappUpdateCapiAccessToken: vi.fn(),
  whatsappClearCapiAccessToken: vi.fn(),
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
}))

vi.mock("../src/meta-conversions/delivery", () => ({
  deliverClaimedMetaCapiEvent: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: {
    findBySourceKey: mocks.findBySourceKey,
    finishSending: mocks.metaCapiFinishSending,
    findWorkspaceEvent: mocks.findWorkspaceEvent,
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
  },
  integrationMessengerRepository: {
    updateCapiTestEventCode: mocks.messengerUpdateCapiTestEventCode,
    findWorkspaceIntegration: mocks.messengerFindWorkspaceIntegration,
    claimCapiScopeCacheRefresh: mocks.messengerClaimCapiScopeCacheRefresh,
    updateCapiScopeCache: mocks.messengerUpdateCapiScopeCache,
    updateDatasetIdIfNull: mocks.messengerUpdateDatasetIdIfNull,
    updateDatasetId: mocks.messengerUpdateDatasetId,
    updateCapiAccessToken: mocks.messengerUpdateCapiAccessToken,
    clearCapiAccessToken: mocks.messengerClearCapiAccessToken,
    connectCustomCapi: mocks.messengerConnectCustomCapi,
  },
  integrationInstagramRepository: {
    findWorkspaceIntegration: mocks.instagramFindWorkspaceIntegration,
    claimCapiScopeCacheRefresh: mocks.instagramClaimCapiScopeCacheRefresh,
    updateCapiScopeCache: mocks.instagramUpdateCapiScopeCache,
    updateDatasetIdIfNull: mocks.instagramUpdateDatasetIdIfNull,
    updateDatasetId: mocks.instagramUpdateDatasetId,
    updateCapiAccessToken: mocks.instagramUpdateCapiAccessToken,
    clearCapiAccessToken: mocks.instagramClearCapiAccessToken,
    connectCustomCapi: mocks.instagramConnectCustomCapi,
  },
  integrationWhatsappRepository: {
    findByIdForWorkspace: mocks.whatsappFindByIdForWorkspace,
    claimCapiScopeCacheRefresh: mocks.whatsappClaimCapiScopeCacheRefresh,
    updateCapiScopeCache: mocks.whatsappUpdateCapiScopeCache,
    updateDatasetIdIfNull: mocks.whatsappUpdateDatasetIdIfNull,
    updateDatasetId: mocks.whatsappUpdateDatasetId,
    updateCapiAccessToken: mocks.whatsappUpdateCapiAccessToken,
    clearCapiAccessToken: mocks.whatsappClearCapiAccessToken,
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
vi.mock("../src/contact/service", () => ({ contactService: {} }))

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
    mocks.messengerUpdateCapiAccessToken.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...messengerIntegration,
        capiAccessToken: input.capiAccessToken,
      }),
    )
    mocks.messengerClearCapiAccessToken.mockResolvedValue({
      ...messengerIntegration,
      capiAccessToken: null,
    })
    mocks.instagramUpdateDatasetId.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...instagramFacebookIntegration,
        datasetId: input.datasetId,
      }),
    )
    mocks.instagramUpdateCapiAccessToken.mockImplementation(
      async (input: Record<string, unknown>) => ({
        ...instagramFacebookIntegration,
        capiAccessToken: input.capiAccessToken,
      }),
    )
    mocks.instagramClearCapiAccessToken.mockResolvedValue({
      ...instagramFacebookIntegration,
      capiAccessToken: null,
    })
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
    )
    expect(mocks.insertIgnoreDuplicate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ orderId: null }),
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
    )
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

  test("does not encrypt or write manual CAPI token when dataset validation fails", async () => {
    const validate = vi.fn().mockRejectedValue(new Error("invalid dataset"))

    await expect(
      metaConversionsService.saveCapiAccessToken({
        channel: "messenger",
        integration: messengerIntegration,
        accessToken: "manual-token",
        datasetId: "123456789",
        validate,
      }),
    ).rejects.toThrow("invalid dataset")

    expect(validate).toHaveBeenCalledWith({
      datasetId: "123456789",
      accessToken: "manual-token",
    })
    expect(mocks.encryptObject).not.toHaveBeenCalled()
    expect(mocks.messengerUpdateCapiAccessToken).not.toHaveBeenCalled()
  })

  test("encrypts and saves manual CAPI token after dataset validation succeeds", async () => {
    const validate = vi.fn().mockResolvedValue("123456789")

    await expect(
      metaConversionsService.saveCapiAccessToken({
        channel: "messenger",
        integration: messengerIntegration,
        accessToken: " manual-token ",
        datasetId: "123456789",
        validate,
      }),
    ).resolves.toEqual(
      expect.objectContaining({ capiAccessToken: { encrypted: true } }),
    )

    expect(mocks.encryptObject).toHaveBeenCalledWith({
      accessToken: "manual-token",
    })
    expect(mocks.messengerUpdateCapiAccessToken).toHaveBeenCalledWith(
      {
        id: "im-1",
        workspaceId: "ws-1",
        capiAccessToken: { encrypted: true },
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
  test("encrypts and saves manual CAPI token for whatsapp after dataset validation succeeds", async () => {
    const validate = vi.fn().mockResolvedValue("123456789")
    mocks.whatsappUpdateCapiAccessToken.mockResolvedValueOnce({
      ...whatsappIntegration,
      capiAccessToken: { encrypted: true },
    })

    await expect(
      metaConversionsService.saveCapiAccessToken({
        channel: "whatsapp",
        integration: whatsappIntegration,
        accessToken: " manual-token ",
        datasetId: "123456789",
        validate,
      }),
    ).resolves.toEqual(
      expect.objectContaining({ capiAccessToken: { encrypted: true } }),
    )

    expect(validate).toHaveBeenCalledWith({
      datasetId: "123456789",
      accessToken: "manual-token",
    })
    expect(mocks.encryptObject).toHaveBeenCalledWith({
      accessToken: "manual-token",
    })
    expect(mocks.whatsappUpdateCapiAccessToken).toHaveBeenCalledWith(
      {
        id: "wa-1",
        workspaceId: "ws-1",
        capiAccessToken: { encrypted: true },
      },
      undefined,
    )
  })

  test("connects whatsapp custom CAPI: writes dataset id + encrypted token + clears disconnect atomically", async () => {
    const validate = vi.fn().mockResolvedValue("123456789")
    mocks.whatsappConnectCustomCapi.mockResolvedValueOnce({
      ...whatsappIntegration,
      datasetId: "123456789",
      capiAccessToken: { encrypted: true },
      capiDisconnectedAt: null,
    })

    await expect(
      metaConversionsService.connectCustomCapi({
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
      expect(mocks.messengerUpdateCapiAccessToken).not.toHaveBeenCalled()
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
          messagingId: "psid-1",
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
          messagingId: "psid-1",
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

    test("sendTestEvent sends one sample Purchase to the entered page-scoped user id", async () => {
      const send = vi.fn().mockResolvedValue(undefined)

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        messagingId: " psid-1 ",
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
          eventName: "Purchase",
          occurredAt: expect.any(Date),
          eventId: expect.stringMatching(TEST_EVENT_ID_PATTERN),
          messagingChannel: "messenger",
          pageId: "page-1",
          pageScopedUserId: "psid-1",
          value: "100",
          currency: "USD",
        },
      })
    })

    test("sendTestEvent never stores a row, queues a job, or attaches a contact", async () => {
      const send = vi.fn().mockResolvedValue(undefined)

      await metaConversionsService.sendTestEvent({
        channel: "messenger",
        integration: testableMessengerIntegration,
        messagingId: "psid-1",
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
        messagingId: "psid-1",
        provisionDataset,
        send,
      })

      expect(provisionDataset).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ datasetId: "fresh" }),
      )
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
  })
})

describe("MetaConversionsService send lease", () => {
  beforeEach(() => vi.clearAllMocks())

  const lease = { id: "evt-1", workspaceId: "ws-1", claimToken: "tok-1" }

  test("finishSending accepts a terminal status", async () => {
    await metaConversionsService.finishSending({ ...lease, to: "sent" })

    expect(mocks.metaCapiFinishSending).toHaveBeenCalledWith({
      ...lease,
      to: "sent",
    })
  })

  test.each([
    "pending",
    "sending",
  ] as const)("finishSending rejects %s as a target", (to) => {
    expect(() =>
      metaConversionsService.finishSending({ ...lease, to }),
    ).toThrow()
    expect(mocks.metaCapiFinishSending).not.toHaveBeenCalled()
  })
})
