import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  delete: vi.fn(),
  adsConversionQueueAdd: vi.fn(),
  findAttributionsByContactInboxes: vi.fn(),
  findAttributionByCtwaClid: vi.fn(),
  findAttributionsByAdReferral: vi.fn(),
  findLatestAdTouchId: vi.fn().mockResolvedValue(null),
  findBySourceEventId: vi.fn(),
  lockForCreate: vi.fn(),
  findWorkspaceRule: vi.fn(),
  findWorkspaceFacebookAdsIntegration: vi.fn(),
  findWorkspaceWhatsappIntegration: vi.fn(),
  findWorkspaceMessengerIntegration: vi.fn(),
  findWorkspaceInstagramIntegration: vi.fn(),
  findWorkspaceIntegrationByInboxId: vi.fn(),
  findMessengerIntegrationByInboxId: vi.fn(),
  findInstagramIntegrationByInboxId: vi.fn(),
  listWhatsappCtwaInboxesByContact: vi.fn(),
  listWhatsappCtwaInboxesByContacts: vi.fn(),
  listAdEligibleInboxesByContacts: vi.fn(),
  insertIgnoreDuplicate: vi.fn(),
  listByWorkspace: vi.fn(),
  listEnabledByTriggerType: vi.fn(),
  findFullByIdForWorkspace: vi.fn(),
  recordRuleOccurrences: vi.fn(),
  transaction: vi.fn(),
  update: vi.fn(),
  invalidateCacheByTags: vi.fn(),
  withCache: vi.fn(),
}))

// The insert runs in a transaction that locks the integration row first.
vi.mock("@chatbotx.io/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/database/client")>()),
  db: {
    transaction: (run: (tx: undefined) => unknown) => {
      mocks.transaction()
      return run(undefined)
    },
  },
}))

vi.mock("../src/ads-conversion/rule-occurrences", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/ads-conversion/rule-occurrences")
  >()),
  recordRuleOccurrences: mocks.recordRuleOccurrences,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiDestinationRepository: { lockForCreate: mocks.lockForCreate },
  adsConversionEventRepository: {
    findAttributionsByContactInboxes: mocks.findAttributionsByContactInboxes,
    findAttributionByCtwaClid: mocks.findAttributionByCtwaClid,
    findAttributionsByAdReferral: mocks.findAttributionsByAdReferral,
    findBySourceEventId: mocks.findBySourceEventId,
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
  },
  contactReferralEventRepository: {
    findLatestAdTouchId: mocks.findLatestAdTouchId,
  },
  adsConversionRuleRepository: {
    create: mocks.create,
    delete: mocks.delete,
    findWorkspaceRule: mocks.findWorkspaceRule,
    listByWorkspace: mocks.listByWorkspace,
    listEnabledByTriggerType: mocks.listEnabledByTriggerType,
    // Every template a rule names belongs to its destination, unless a test says otherwise.
    listOwnedTemplateIds: (input: { templateIds: string[] }) =>
      Promise.resolve(input.templateIds),
    update: mocks.update,
  },
  contactInboxRepository: {
    findFullByIdForWorkspace: mocks.findFullByIdForWorkspace,
    listWhatsappCtwaInboxesByContact: mocks.listWhatsappCtwaInboxesByContact,
    listWhatsappCtwaInboxesByContacts: mocks.listWhatsappCtwaInboxesByContacts,
    listAdEligibleInboxesByContacts: mocks.listAdEligibleInboxesByContacts,
  },
  integrationFacebookAdsRepository: {
    findWorkspaceIntegration: mocks.findWorkspaceFacebookAdsIntegration,
  },
  integrationWhatsappRepository: {
    findByIdForWorkspace: mocks.findWorkspaceWhatsappIntegration,
    findWorkspaceIntegrationByInboxId: mocks.findWorkspaceIntegrationByInboxId,
  },
  integrationMessengerRepository: {
    findWorkspaceIntegration: mocks.findWorkspaceMessengerIntegration,
    findWorkspaceIntegrationByInboxId: mocks.findMessengerIntegrationByInboxId,
  },
  integrationInstagramRepository: {
    findWorkspaceIntegration: mocks.findWorkspaceInstagramIntegration,
    findWorkspaceIntegrationByInboxId: mocks.findInstagramIntegrationByInboxId,
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: mocks.invalidateCacheByTags,
  withCache: (_key: string, fn: () => Promise<unknown>, _options?: unknown) => {
    const cached = mocks.withCache(_key, _options)
    return cached === undefined ? fn() : Promise.resolve(cached)
  },
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))

vi.mock("@chatbotx.io/worker-config", async () => {
  const actual = await vi.importActual<
    typeof import("@chatbotx.io/worker-config")
  >("@chatbotx.io/worker-config")
  return {
    ...actual,
    enqueueIntegrationJob: mocks.adsConversionQueueAdd,
  }
})

const { audienceFor } = await import("../src/ads-conversion/rule-validation")
const { supportedAudiencesByChannel } = await import(
  "../src/ads-conversion/rule-audience"
)
const { adsConversionService } = await import("../src/ads-conversion/service")

const QUEUED_OCCURRENCE_ID = /^queued-\d{8}$/
const NOT_SUPPORTED_FOR_INSTAGRAM = /not supported for channel "instagram"/
const _NOT_SUPPORTED_FOR_FACEBOOK = /not supported for channel "facebook"/

const validWhatsappInput = {
  workspaceId: "1",
  channel: "whatsapp" as const,
  integrationWhatsappId: "201",
  integrationFacebookAdsId: null,
  adAccountId: null,
  eventType: "lead" as const,
  trigger: { type: "templateSent" as const, templateIds: ["template-1"] },
  markAs: "deal_won",
  enabled: true,
}

describe("AdsConversionService", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: false,
      datasetId: null,
    })
    mocks.create.mockImplementation(async (values: unknown) => ({
      id: "301",
      createdAt: new Date("2026-08-10T00:00:00.000Z"),
      updatedAt: new Date("2026-08-10T00:00:00.000Z"),
      ...values,
    }))
    mocks.update.mockImplementation(async (input: { values: unknown }) => ({
      id: "301",
      workspaceId: "1",
      channel: "whatsapp",
      integrationWhatsappId: "201",
      integrationFacebookAdsId: null,
      adAccountId: null,
      eventType: "lead",
      trigger: { type: "templateSent", templateIds: ["template-1"] },
      markAs: "deal_won",
      enabled: true,
      createdAt: new Date("2026-08-10T00:00:00.000Z"),
      updatedAt: new Date("2026-08-10T00:00:00.000Z"),
      ...(input.values as Record<string, unknown>),
    }))
    mocks.delete.mockResolvedValue({ id: "301" })
    mocks.findWorkspaceRule.mockResolvedValue({
      id: "301",
      workspaceId: "1",
      channel: "whatsapp",
      integrationWhatsappId: "201",
      integrationFacebookAdsId: null,
      adAccountId: null,
      eventType: "lead",
      trigger: { type: "templateSent", templateIds: ["template-1"] },
      markAs: "deal_won",
      enabled: true,
      createdAt: new Date("2026-08-10T00:00:00.000Z"),
      updatedAt: new Date("2026-08-10T00:00:00.000Z"),
    })
    mocks.findWorkspaceWhatsappIntegration.mockResolvedValue({
      id: "201",
      workspaceId: "1",
    })
    mocks.findWorkspaceFacebookAdsIntegration.mockResolvedValue({
      id: "241",
      workspaceId: "1",
    })
    mocks.findAttributionByCtwaClid.mockResolvedValue({
      id: "101",
      referral: { adId: "ad-1", ctwaClid: "clid-1" },
      wabaId: "waba-1",
    })
    mocks.listByWorkspace.mockResolvedValue([
      {
        id: "301",
        workspaceId: "1",
        channel: "whatsapp",
        integrationWhatsappId: "201",
        integrationFacebookAdsId: null,
        adAccountId: null,
        eventType: "lead",
        trigger: { type: "templateSent", templateIds: ["template-1"] },
        markAs: null,
        enabled: true,
        createdAt: new Date("2026-08-10T00:00:00.000Z"),
        updatedAt: new Date("2026-08-10T00:00:00.000Z"),
      },
    ])
    mocks.adsConversionQueueAdd.mockResolvedValue(undefined)
    vi.useFakeTimers({
      now: new Date("2026-08-10T12:34:56.000Z"),
    })
    mocks.insertIgnoreDuplicate.mockImplementation(async (values: unknown) => ({
      id: "event-1",
      createdAt: new Date("2026-08-10T00:00:00.000Z"),
      updatedAt: new Date("2026-08-10T00:00:00.000Z"),
      ...values,
    }))
    mocks.findBySourceEventId.mockResolvedValue(null)
    mocks.findWorkspaceIntegrationByInboxId.mockResolvedValue({
      id: "201",
      wabaId: "waba-1",
    })
    mocks.listWhatsappCtwaInboxesByContact.mockResolvedValue([
      { contactInboxId: "101", integrationWhatsappId: "201" },
    ])
  })

  test("rejects channel and integration FK mismatches", async () => {
    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        integrationWhatsappId: null,
        integrationFacebookAdsId: "241",
      }),
    ).rejects.toThrow("integration must match")

    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        integrationFacebookAdsId: "241",
      }),
    ).rejects.toThrow("integration must match")

    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        integrationWhatsappId: null,
      }),
    ).rejects.toThrow("integration must match")

    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("rejects invalid trigger payloads", async () => {
    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        trigger: { type: "templateSent", templateIds: [] },
      }),
    ).rejects.toThrow()

    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        trigger: { type: "unknown", templateIds: ["template-1"] },
      }),
    ).rejects.toThrow()

    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("accepts tagApplied, keywordMatched, and contactReplied rules at the create and update boundary", async () => {
    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).resolves.toMatchObject({
      trigger: { type: "tagApplied", tagIds: ["tag-1"] },
    })

    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        trigger: {
          type: "keywordMatched",
          automatedResponseIds: ["ar-1"],
        },
      }),
    ).resolves.toMatchObject({
      trigger: { type: "keywordMatched", automatedResponseIds: ["ar-1"] },
    })

    await expect(
      adsConversionService.create({
        ...validWhatsappInput,
        trigger: { type: "contactReplied", firstReplyOnly: true },
      }),
    ).resolves.toMatchObject({
      trigger: { type: "contactReplied", firstReplyOnly: true },
    })

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).resolves.toMatchObject({
      trigger: { type: "tagApplied", tagIds: ["tag-1"] },
    })

    expect(mocks.create).toHaveBeenCalledTimes(3)
    expect(mocks.update).toHaveBeenCalledTimes(1)
  })

  test("rejects create when WhatsApp integration is not in the workspace", async () => {
    mocks.findWorkspaceWhatsappIntegration.mockResolvedValue(null)

    await expect(
      adsConversionService.create(validWhatsappInput),
    ).rejects.toThrow("integration was not found in this workspace")

    expect(mocks.findWorkspaceWhatsappIntegration).toHaveBeenCalledWith(
      { id: "201", workspaceId: "1" },
      undefined,
    )
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("rejects update when swapping to a WhatsApp integration outside the workspace", async () => {
    mocks.findWorkspaceWhatsappIntegration.mockResolvedValue(null)

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        integrationWhatsappId: "202",
      }),
    ).rejects.toThrow("integration was not found in this workspace")

    expect(mocks.findWorkspaceWhatsappIntegration).toHaveBeenCalledWith(
      { id: "202", workspaceId: "1" },
      undefined,
    )
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("toggles a workspace-scoped rule", async () => {
    await expect(
      adsConversionService.toggleEnabled({
        id: "301",
        workspaceId: "1",
        enabled: false,
      }),
    ).resolves.toMatchObject({ enabled: false })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "301",
        workspaceId: "1",
        values: { enabled: false },
      },
      undefined,
    )
  })

  test("every rule mutation drops the workspace's has-rule gate so a new rule is seen at once", async () => {
    mocks.invalidateCacheByTags.mockResolvedValue(undefined)

    await adsConversionService.create(validWhatsappInput)
    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      trigger: { type: "templateSent", templateIds: ["template-2"] },
    })
    await adsConversionService.toggleEnabled({
      id: "301",
      workspaceId: "1",
      enabled: false,
    })
    await adsConversionService.remove({ id: "301", workspaceId: "1" })

    expect(mocks.invalidateCacheByTags).toHaveBeenCalledTimes(4)
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      "ads-conversion:has-trigger-rule:1",
    ])
  })

  test("passes workspace scoping through repository calls", async () => {
    await adsConversionService.list({
      workspaceId: "1",
      channel: "whatsapp",
    })
    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      trigger: { type: "templateSent", templateIds: ["template-2"] },
    })
    await adsConversionService.remove({ id: "301", workspaceId: "1" })

    expect(mocks.listByWorkspace).toHaveBeenCalledWith(
      "1",
      { channel: "whatsapp" },
      undefined,
    )
    expect(mocks.findWorkspaceRule).toHaveBeenCalledWith(
      { id: "301", workspaceId: "1" },
      undefined,
    )
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "301",
        workspaceId: "1",
      }),
      undefined,
    )
    expect(mocks.delete).toHaveBeenCalledWith(
      { id: "301", workspaceId: "1" },
      undefined,
    )
  })

  describe("findOrFail", () => {
    test("returns the rule when it exists in the caller's workspace", async () => {
      const rule = await adsConversionService.findOrFail({
        id: "301",
        workspaceId: "1",
      })

      expect(mocks.findWorkspaceRule).toHaveBeenCalledWith(
        { id: "301", workspaceId: "1" },
        undefined,
      )
      expect(rule).toMatchObject({ id: "301", workspaceId: "1" })
    })

    test("throws when the rule does not exist in the caller's workspace", async () => {
      mocks.findWorkspaceRule.mockResolvedValueOnce(null)

      await expect(
        adsConversionService.findOrFail({ id: "999", workspaceId: "1" }),
      ).rejects.toThrow("Ads conversion rule not found")
    })
  })

  test("maps automatic LeadSubmitted events to lead rows with attribution", async () => {
    await expect(
      adsConversionService.ingestAutomaticEvent({
        workspaceId: "1",
        integrationWhatsappId: "201",
        wabaId: "waba-1",
        payload: {
          event_name: "LeadSubmitted",
          id: "wamid.lead-1",
          timestamp: "1800000000",
          ctwa_clid: "clid-1",
          custom_data: { currency: "USD", value: "19.99" },
        },
      }),
    ).resolves.toMatchObject({
      eventType: "lead",
      contactInboxId: "101",
      adId: "ad-1",
      capiStatus: "pending",
    })

    expect(mocks.findAttributionByCtwaClid).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        integrationWhatsappId: "201",
        ctwaClid: "clid-1",
      },
      undefined,
    )
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "automatic",
        eventType: "lead",
        sourceEventId: "wamid.lead-1",
        contactInboxId: "101",
        adId: "ad-1",
        currency: "USD",
        value: "19.99",
      }),
      undefined,
    )
  })

  test("passes duplicate automatic event null result through", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)

    await expect(
      adsConversionService.ingestAutomaticEvent({
        workspaceId: "1",
        integrationWhatsappId: "201",
        wabaId: "waba-1",
        payload: {
          event_name: "Purchase",
          id: "wamid.purchase-1",
          timestamp: 1_800_000_001,
          ctwa_clid: "clid-1",
        },
      }),
    ).resolves.toBeNull()

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "purchase" }),
      undefined,
    )
  })

  test("inserts automatic events with null attribution when no contact matches", async () => {
    mocks.findAttributionByCtwaClid.mockResolvedValue(null)

    await adsConversionService.ingestAutomaticEvent({
      workspaceId: "1",
      integrationWhatsappId: "201",
      wabaId: "waba-1",
      payload: {
        event_name: "LeadSubmitted",
        id: "wamid.lead-2",
        timestamp: "1800000002",
        ctwa_clid: "clid-missing",
      },
    })

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInboxId: null,
        adId: null,
      }),
      undefined,
    )
  })
})

describe("channel validators (channelConsistencyValidators / channelOwnershipValidators) × 4 channels", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.create.mockImplementation(async (values: unknown) => ({
      id: "301",
      createdAt: new Date("2026-08-10T00:00:00.000Z"),
      updatedAt: new Date("2026-08-10T00:00:00.000Z"),
      ...values,
    }))
    mocks.invalidateCacheByTags.mockResolvedValue(undefined)
    mocks.findWorkspaceWhatsappIntegration.mockResolvedValue({
      id: "201",
      workspaceId: "1",
    })
    mocks.findWorkspaceFacebookAdsIntegration.mockResolvedValue({
      id: "241",
      workspaceId: "1",
    })
    mocks.findWorkspaceMessengerIntegration.mockResolvedValue({
      id: "211",
      workspaceId: "1",
    })
    mocks.findWorkspaceInstagramIntegration.mockResolvedValue({
      id: "221",
      workspaceId: "1",
    })
  })

  test("whatsapp: accepts integrationWhatsappId-only", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "whatsapp",
        integrationWhatsappId: "201",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).resolves.toMatchObject({ channel: "whatsapp" })
  })

  test("facebook: accepts integrationFacebookAdsId-only", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "facebook",
        integrationFacebookAdsId: "241",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).resolves.toMatchObject({ channel: "facebook" })
  })

  test("messenger: accepts integrationMessengerId-only and checks workspace ownership", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "messenger",
        integrationMessengerId: "211",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).resolves.toMatchObject({ channel: "messenger" })

    expect(mocks.findWorkspaceMessengerIntegration).toHaveBeenCalledWith(
      { id: "211", workspaceId: "1" },
      undefined,
    )
  })

  test("messenger: rejects when integrationMessengerId is missing", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "messenger",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).rejects.toThrow("integration must match")

    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("messenger: rejects when integrationMessengerId isn't found in the workspace", async () => {
    mocks.findWorkspaceMessengerIntegration.mockResolvedValue(null)

    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "messenger",
        integrationMessengerId: "999",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).rejects.toThrow("integration was not found in this workspace")
  })

  test("instagram: accepts integrationInstagramId-only and checks workspace ownership", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "instagram",
        integrationInstagramId: "221",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).resolves.toMatchObject({ channel: "instagram" })

    expect(mocks.findWorkspaceInstagramIntegration).toHaveBeenCalledWith(
      { id: "221", workspaceId: "1" },
      undefined,
    )
  })

  test("instagram: rejects when integrationInstagramId isn't found in the workspace", async () => {
    mocks.findWorkspaceInstagramIntegration.mockResolvedValue(null)

    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "instagram",
        integrationInstagramId: "999",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).rejects.toThrow("integration was not found in this workspace")
  })

  test("cross-channel FK leakage is rejected (messenger channel with a whatsapp FK also set)", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "messenger",
        integrationMessengerId: "211",
        integrationWhatsappId: "201",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).rejects.toThrow("integration must match")

    expect(mocks.create).not.toHaveBeenCalled()
  })
})

describe("assertSupportedTrigger channel × trigger-type allowlist", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.create.mockImplementation(async (values: unknown) => ({
      id: "301",
      createdAt: new Date("2026-08-10T00:00:00.000Z"),
      updatedAt: new Date("2026-08-10T00:00:00.000Z"),
      ...values,
    }))
    mocks.invalidateCacheByTags.mockResolvedValue(undefined)
    mocks.findWorkspaceWhatsappIntegration.mockResolvedValue({
      id: "201",
      workspaceId: "1",
    })
    mocks.findWorkspaceMessengerIntegration.mockResolvedValue({
      id: "211",
      workspaceId: "1",
    })
    mocks.findWorkspaceInstagramIntegration.mockResolvedValue({
      id: "221",
      workspaceId: "1",
    })
  })

  test("whatsapp accepts templateSent", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "whatsapp",
        integrationWhatsappId: "201",
        eventType: "lead",
        trigger: { type: "templateSent", templateIds: ["t-1"] },
      }),
    ).resolves.toMatchObject({ channel: "whatsapp" })
  })

  test("messenger accepts templateSent (Amendment A1)", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "messenger",
        integrationMessengerId: "211",
        eventType: "lead",
        trigger: { type: "templateSent", templateIds: ["mt-1"] },
      }),
    ).resolves.toMatchObject({ channel: "messenger" })
  })

  test("instagram rejects templateSent — no template entity exists for IG", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "instagram",
        integrationInstagramId: "221",
        eventType: "lead",
        trigger: { type: "templateSent", templateIds: ["t-1"] },
      }),
    ).rejects.toThrow(NOT_SUPPORTED_FOR_INSTAGRAM)

    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("instagram accepts tagApplied/keywordMatched/contactReplied", async () => {
    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "instagram",
        integrationInstagramId: "221",
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: ["tag-1"] },
      }),
    ).resolves.toMatchObject({ channel: "instagram" })

    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "instagram",
        integrationInstagramId: "221",
        eventType: "lead",
        trigger: {
          type: "keywordMatched",
          automatedResponseIds: ["ar-1"],
        },
      }),
    ).resolves.toMatchObject({ channel: "instagram" })

    await expect(
      adsConversionService.create({
        workspaceId: "1",
        channel: "instagram",
        integrationInstagramId: "221",
        eventType: "lead",
        trigger: { type: "contactReplied", firstReplyOnly: true },
      }),
    ).resolves.toMatchObject({ channel: "instagram" })
  })

  test("update: instagram rejects switching a rule's trigger to templateSent", async () => {
    mocks.findWorkspaceRule.mockResolvedValue({
      id: "301",
      workspaceId: "1",
      channel: "instagram",
      integrationInstagramId: "221",
      trigger: { type: "tagApplied", tagIds: ["tag-1"] },
    })

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        trigger: { type: "templateSent", templateIds: ["t-1"] },
      }),
    ).rejects.toThrow(NOT_SUPPORTED_FOR_INSTAGRAM)
  })
})

describe("conversion rule values and the order status / contact info triggers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.create.mockImplementation(async (values: unknown) => ({
      id: "301",
      ...(values as Record<string, unknown>),
    }))
    mocks.update.mockImplementation(async (input: { values: unknown }) => ({
      id: "301",
      ...(input.values as Record<string, unknown>),
    }))
    mocks.findWorkspaceWhatsappIntegration.mockResolvedValue({ id: "201" })
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceEventId.mockResolvedValue(null)
  })

  // The exact payload the legacy rule editor sent (still accepted from API clients).
  const uiPayload = {
    workspaceId: "1",
    channel: "whatsapp" as const,
    integrationWhatsappId: "201",
    integrationFacebookAdsId: null,
    adAccountId: null,
    eventType: "purchase" as const,
    trigger: { type: "tagApplied" as const, tagIds: ["tag-1"] },
    markAs: null,
    enabled: true,
  }

  test("a legacy-trigger Purchase rule without a value source still creates, as none", async () => {
    await adsConversionService.create(uiPayload)

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "purchase",
        valueSource: "none",
        value: null,
        currency: null,
      }),
      undefined,
    )
  })

  test("a supplied value source is checked against the event", async () => {
    await expect(
      adsConversionService.create({ ...uiPayload, valueSource: "none" }),
    ).rejects.toMatchObject({ code: "valueRequired" })
    expect(mocks.create).not.toHaveBeenCalled()

    await adsConversionService.create({
      ...uiPayload,
      valueSource: "fixed",
      value: "19.99",
      currency: "USD",
    })
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        valueSource: "fixed",
        value: "19.99",
        currency: "USD",
      }),
      undefined,
    )
  })

  test("the order status and contact info triggers are creatable", async () => {
    await adsConversionService.create({
      ...uiPayload,
      eventType: "orderShipped",
      trigger: { type: "orderStatus", statuses: ["orderShipped"] },
    })
    await adsConversionService.create({
      ...uiPayload,
      eventType: "lead",
      trigger: { type: "contactInfoProvided", fields: ["email"] },
    })

    expect(mocks.create).toHaveBeenCalledTimes(2)
  })

  test("an order status rule cannot carry a fixed value", async () => {
    await expect(
      adsConversionService.create({
        ...uiPayload,
        eventType: "purchase",
        trigger: { type: "orderStatus", statuses: ["orderPaid"] },
        valueSource: "fixed",
        value: "10",
        currency: "USD",
      }),
    ).rejects.toMatchObject({ code: "fixedNotAllowedOnOrderTrigger" })
  })

  describe("frequency", () => {
    const storedRule = (overrides: Record<string, unknown> = {}) => ({
      ...validWhatsappInput,
      id: "301",
      eventType: "lead",
      valueSource: "none",
      value: null,
      currency: null,
      frequency: "oncePerDay",
      ...overrides,
    })

    test("a rule created without a frequency is oncePerDay: today's behavior", async () => {
      await adsConversionService.create(validWhatsappInput)

      expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
        frequency: "oncePerDay",
      })
    })

    test.each([
      { type: "tagApplied", tagIds: ["t1"] },
      { type: "keywordMatched", automatedResponseIds: ["a1"] },
      { type: "contactReplied", firstReplyOnly: false },
      { type: "templateSent", templateIds: ["template-1"] },
    ] as const)("a $type rule keeps the frequency it was created with", async (trigger) => {
      await adsConversionService.create({
        ...validWhatsappInput,
        trigger,
        frequency: "everyOccurrence",
      })

      expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
        frequency: "everyOccurrence",
      })
    })

    test.each([
      { type: "orderStatus", statuses: ["orderPaid"] },
      { type: "contactInfoProvided", fields: ["email"] },
    ] as const)("a $type rule rejects a frequency, even the default one", async (trigger) => {
      for (const frequency of ["oncePerDay", "everyOccurrence"] as const) {
        await expect(
          adsConversionService.create({
            ...validWhatsappInput,
            eventType: "lead",
            trigger,
            frequency,
          }),
        ).rejects.toMatchObject({ code: "frequencyNotSupported" })
      }
      expect(mocks.create).not.toHaveBeenCalled()
    })

    test("an order rule created without a frequency is oncePerDay", async () => {
      await adsConversionService.create({
        ...validWhatsappInput,
        eventType: "lead",
        trigger: { type: "orderStatus", statuses: ["orderPaid"] },
      })

      expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
        frequency: "oncePerDay",
      })
    })

    test("an update that names no frequency leaves a stored one alone", async () => {
      mocks.findWorkspaceRule.mockResolvedValue(
        storedRule({
          trigger: { type: "tagApplied", tagIds: ["t1"] },
          frequency: "everyOccurrence",
        }),
      )

      await adsConversionService.update({
        id: "301",
        workspaceId: "1",
        markAs: "renamed",
      })

      expect(mocks.update.mock.calls[0]?.[0].values.frequency).toBeUndefined()
    })

    test("an update can change the frequency of an occurrence rule", async () => {
      mocks.findWorkspaceRule.mockResolvedValue(
        storedRule({ trigger: { type: "tagApplied", tagIds: ["t1"] } }),
      )

      await adsConversionService.update({
        id: "301",
        workspaceId: "1",
        frequency: "everyOccurrence",
      })

      expect(mocks.update.mock.calls[0]?.[0].values.frequency).toBe(
        "everyOccurrence",
      )
    })

    test("moving a rule to an order trigger resets its frequency instead of keeping one that no longer applies", async () => {
      mocks.findWorkspaceRule.mockResolvedValue(
        storedRule({
          trigger: { type: "tagApplied", tagIds: ["t1"] },
          frequency: "everyOccurrence",
        }),
      )

      await adsConversionService.update({
        id: "301",
        workspaceId: "1",
        trigger: { type: "orderStatus", statuses: ["orderShipped"] },
        eventType: "orderShipped",
      })

      expect(mocks.update.mock.calls[0]?.[0].values.frequency).toBe(
        "oncePerDay",
      )
    })

    test("naming a frequency while moving a rule to an order trigger is rejected", async () => {
      mocks.findWorkspaceRule.mockResolvedValue(
        storedRule({ trigger: { type: "tagApplied", tagIds: ["t1"] } }),
      )

      await expect(
        adsConversionService.update({
          id: "301",
          workspaceId: "1",
          trigger: { type: "orderStatus", statuses: ["orderShipped"] },
          eventType: "orderShipped",
          frequency: "everyOccurrence",
        }),
      ).rejects.toMatchObject({ code: "frequencyNotSupported" })
      expect(mocks.update).not.toHaveBeenCalled()
    })
  })

  test("update of a legacy rule without a value input does not re-judge its value", async () => {
    mocks.findWorkspaceRule.mockResolvedValue({
      ...validWhatsappInput,
      id: "301",
      eventType: "lead",
      valueSource: "none",
      value: null,
      currency: null,
    })

    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      eventType: "purchase",
    })

    expect(mocks.update).toHaveBeenCalledTimes(1)
  })

  test("update re-checks a stored fixed value when the event changes", async () => {
    mocks.findWorkspaceRule.mockResolvedValue({
      ...validWhatsappInput,
      id: "301",
      eventType: "purchase",
      valueSource: "fixed",
      value: "10",
      currency: "USD",
    })

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        eventType: "lead",
      }),
    ).rejects.toMatchObject({ code: "valueSourceNotAllowed" })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("update re-checks a stored order-total rule when its trigger changes", async () => {
    mocks.findWorkspaceRule.mockResolvedValue({
      ...validWhatsappInput,
      id: "301",
      eventType: "orderShipped",
      trigger: { type: "orderStatus", statuses: ["orderShipped"] },
      valueSource: "orderTotal",
      value: null,
      currency: "USD",
    })

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        trigger: { type: "templateSent", templateIds: ["template-1"] },
      }),
    ).rejects.toMatchObject({ code: "orderTotalNeedsOrderTrigger" })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

describe("conversion rule audience", () => {
  const storedRule = (overrides: Record<string, unknown> = {}) => ({
    ...validWhatsappInput,
    channel: "messenger",
    integrationWhatsappId: null,
    integrationMessengerId: "211",
    id: "301",
    eventType: "lead",
    trigger: { type: "tagApplied", tagIds: ["t1"] },
    valueSource: "none",
    value: null,
    currency: null,
    frequency: "oncePerDay",
    audience: "adAttributed",
    ...overrides,
  })
  const messengerInput = {
    workspaceId: "1",
    channel: "messenger" as const,
    integrationMessengerId: "211",
    eventType: "lead" as const,
    trigger: { type: "tagApplied" as const, tagIds: ["t1"] },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.create.mockImplementation(async (values: unknown) => ({
      id: "301",
      ...(values as Record<string, unknown>),
    }))
    mocks.update.mockImplementation(async (input: { values: unknown }) => ({
      id: "301",
      ...(input.values as Record<string, unknown>),
    }))
    mocks.findWorkspaceWhatsappIntegration.mockResolvedValue({ id: "201" })
    mocks.findWorkspaceMessengerIntegration.mockResolvedValue({ id: "211" })
  })

  test.each([
    ["whatsapp", ["adAttributed"]],
    ["facebook", ["adAttributed"]],
    ["messenger", ["adAttributed", "everyone"]],
    ["instagram", ["adAttributed", "everyone"]],
  ] as const)("%s can serve %j", (channel, audiences) => {
    expect([...supportedAudiencesByChannel[channel]]).toEqual(audiences)
    expect(audienceFor(channel, undefined)).toBe("adAttributed")
  })

  test.each([
    "whatsapp",
    "facebook",
  ] as const)("%s refuses an every-customer rule", (channel) => {
    expect(() => audienceFor(channel, "everyone")).toThrow(
      expect.objectContaining({ code: "audienceNotSupported" }),
    )
  })

  test("a rule created without an audience is for ad customers", async () => {
    await adsConversionService.create(messengerInput)

    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      audience: "adAttributed",
    })
  })

  test("a rule for every customer is a plain save, on create or update", async () => {
    mocks.findWorkspaceRule.mockResolvedValue(storedRule())

    await adsConversionService.create({
      ...messengerInput,
      audience: "everyone",
    })
    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      audience: "everyone",
    })

    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      audience: "everyone",
    })
    expect(mocks.update.mock.calls[0]?.[0].values).toMatchObject({
      audience: "everyone",
    })
  })

  test("an update that sends an every-customer rule's own audience back saves the other fields", async () => {
    mocks.findWorkspaceRule.mockResolvedValue(
      storedRule({ audience: "everyone" }),
    )

    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      audience: "everyone",
      markAs: "renamed",
    })

    const { values } = mocks.update.mock.calls[0]?.[0] ?? {}
    expect(values).toMatchObject({ markAs: "renamed" })
    expect(values.audience).toBeUndefined()
  })

  test("an update that names no audience keeps an every-customer rule as it is", async () => {
    mocks.findWorkspaceRule.mockResolvedValue(
      storedRule({ audience: "everyone" }),
    )

    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      markAs: "renamed",
    })

    expect(mocks.update.mock.calls[0]?.[0].values.audience).toBeUndefined()
  })

  test("an every-customer rule cannot move to a channel that only serves ad customers", async () => {
    mocks.findWorkspaceRule.mockResolvedValue(
      storedRule({ audience: "everyone" }),
    )

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        channel: "whatsapp",
        integrationWhatsappId: "201",
        integrationMessengerId: null,
      }),
    ).rejects.toMatchObject({ code: "audienceNotSupported" })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

describe("AdsConversionService.recordRuleOccurrencesNow", () => {
  const subject = {
    contactId: "9",
    contactInboxId: "ci-1",
    occurredAt: new Date("2026-12-04T10:00:00.000Z"),
    occurrenceId: "msg-1",
    occurrence: { type: "contactReplied" as const, isFirstReply: true },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listEnabledByTriggerType.mockResolvedValue([])
    mocks.recordRuleOccurrences.mockResolvedValue([])
    mocks.adsConversionQueueAdd.mockResolvedValue(undefined)
  })

  test("no rule listening: one rule query, no transaction, no job", async () => {
    await adsConversionService.recordRuleOccurrencesNow({
      workspaceId: "1",
      subjects: [subject],
    })

    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledTimes(1)
    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledWith({
      workspaceId: "1",
      triggerType: "contactReplied",
    })
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.recordRuleOccurrences).not.toHaveBeenCalled()
    expect(mocks.adsConversionQueueAdd).not.toHaveBeenCalled()
  })

  test("a cached negative skips the rule read, the transaction and the job", async () => {
    mocks.withCache.mockReturnValueOnce(false)

    await adsConversionService.recordRuleOccurrencesNow({
      workspaceId: "1",
      subjects: [subject],
    })

    expect(mocks.listEnabledByTriggerType).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  test("a rule listening: stores in one transaction, then queues the send of each stored row", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([{ id: "r1" }])
    mocks.recordRuleOccurrences.mockResolvedValue([
      { id: "e1", workspaceId: "1" },
    ])

    await adsConversionService.recordRuleOccurrencesNow({
      workspaceId: "1",
      subjects: [subject],
    })

    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.recordRuleOccurrences).toHaveBeenCalledWith(undefined, {
      workspaceId: "1",
      subjects: [subject],
    })
    expect(mocks.adsConversionQueueAdd).toHaveBeenCalledTimes(1)
    expect(mocks.adsConversionQueueAdd.mock.calls[0]?.[1]).toEqual({
      jobId: "ads-conversion-send-e1",
    })
    // The job is queued only once the transaction that stored the row ended.
    expect(
      mocks.transaction.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    ).toBeLessThan(mocks.adsConversionQueueAdd.mock.invocationCallOrder[0] ?? 0)
  })

  test("a failed enqueue after the commit loses nothing: the call resolves and the pending redrive delivers the row", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([{ id: "r1" }])
    mocks.recordRuleOccurrences.mockResolvedValue([
      { id: "e1", workspaceId: "1" },
    ])
    mocks.adsConversionQueueAdd.mockRejectedValue(new Error("redis down"))

    await expect(
      adsConversionService.recordRuleOccurrencesNow({
        workspaceId: "1",
        subjects: [subject],
      }),
    ).resolves.toBeUndefined()
  })

  test("a failed store rejects and queues nothing: the source retries instead of losing the occurrence", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([{ id: "r1" }])
    mocks.recordRuleOccurrences.mockRejectedValue(new Error("db down"))

    await expect(
      adsConversionService.recordRuleOccurrencesNow({
        workspaceId: "1",
        subjects: [subject],
      }),
    ).rejects.toThrow("db down")
    expect(mocks.adsConversionQueueAdd).not.toHaveBeenCalled()
  })
})

describe("AdsConversionService.recordReplyOccurrence", () => {
  const message = {
    id: "msg-1",
    createdAt: new Date("2026-12-04T10:00:00.000Z"),
  }
  const reply = (hasEarlierReply: () => Promise<boolean>, isComment = false) =>
    adsConversionService.recordReplyOccurrence({
      workspaceId: "1",
      contactId: "9",
      contactInboxId: "ci-1",
      message,
      isComment,
      hasEarlierReply,
    })
  const firstReplyOnly = {
    id: "r1",
    trigger: { type: "contactReplied", firstReplyOnly: true },
  }
  const everyReply = {
    id: "r2",
    trigger: { type: "contactReplied", firstReplyOnly: false },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listEnabledByTriggerType.mockResolvedValue([])
    mocks.recordRuleOccurrences.mockResolvedValue([])
  })

  test("no reply rule: one rule query and the stored messages are never read", async () => {
    const hasEarlierReply = vi.fn()

    await reply(hasEarlierReply)

    expect(hasEarlierReply).not.toHaveBeenCalled()
    expect(mocks.recordRuleOccurrences).not.toHaveBeenCalled()
  })

  test("a cached negative skips every rule read for the message", async () => {
    mocks.withCache.mockReturnValueOnce(false)

    await reply(vi.fn())

    expect(mocks.listEnabledByTriggerType).not.toHaveBeenCalled()
    expect(mocks.recordRuleOccurrences).not.toHaveBeenCalled()
  })

  test("a listening rule costs the gate read plus one rule read, handed on to the store instead of read again", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([everyReply])

    await reply(vi.fn())

    expect(mocks.withCache).toHaveBeenCalledTimes(1)
    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledTimes(2)
    expect(mocks.recordRuleOccurrences).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        knownRulesByType: new Map([["contactReplied", [everyReply]]]),
      }),
    )
  })

  test("a rule on every reply never asks whether it is the first", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([everyReply])
    const hasEarlierReply = vi.fn()

    await reply(hasEarlierReply)

    expect(hasEarlierReply).not.toHaveBeenCalled()
  })

  test("a first-reply rule with an earlier message in the chat opens no transaction and stores nothing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([firstReplyOnly])

    await reply(() => Promise.resolve(true))

    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.recordRuleOccurrences).not.toHaveBeenCalled()
  })

  test("a first-reply rule with no earlier message stores the first reply", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([firstReplyOnly])

    await reply(() => Promise.resolve(false))

    expect(mocks.recordRuleOccurrences).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        subjects: [
          expect.objectContaining({
            occurrence: { type: "contactReplied", isFirstReply: true },
          }),
        ],
      }),
    )
  })

  test("a comment is never a first reply for a first-reply-only rule, whatever the stored messages say: nothing is stored", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([firstReplyOnly])
    const hasEarlierReply = vi.fn().mockResolvedValue(false)

    await reply(hasEarlierReply, true)

    expect(hasEarlierReply).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.recordRuleOccurrences).not.toHaveBeenCalled()
  })

  test("a rule on every reply still records a comment", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([everyReply])

    await reply(() => Promise.resolve(false), true)

    expect(mocks.recordRuleOccurrences).toHaveBeenCalledTimes(1)
  })

  test("the first direct message after comments is a first reply: comments are not earlier direct messages", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([firstReplyOnly])

    await reply(() => Promise.resolve(false), false)

    expect(mocks.recordRuleOccurrences).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        subjects: [
          expect.objectContaining({
            occurrence: { type: "contactReplied", isFirstReply: true },
          }),
        ],
      }),
    )
  })

  test("a failed read of the stored messages fails the call instead of guessing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([firstReplyOnly])

    await expect(
      reply(() => Promise.reject(new Error("shard down"))),
    ).rejects.toThrow("shard down")
    expect(mocks.recordRuleOccurrences).not.toHaveBeenCalled()
  })
})

describe("AdsConversionService.evaluateConversionTrigger (jobs queued before the occurrences were stored with their source)", () => {
  const job = {
    workspaceId: "1",
    channel: "whatsapp" as const,
    integrationId: "201",
    contactInboxId: "101",
    occurrence: { type: "tagApplied" as const, tagId: "t1" },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findFullByIdForWorkspace.mockResolvedValue({
      id: "101",
      contactId: "9",
    })
    mocks.recordRuleOccurrences.mockResolvedValue([])
  })

  test("is recorded through the same engine, for that chat, with a day-scoped identity", async () => {
    await adsConversionService.evaluateConversionTrigger(job)

    expect(mocks.recordRuleOccurrences).toHaveBeenCalledWith(undefined, {
      workspaceId: "1",
      subjects: [
        expect.objectContaining({
          contactId: "9",
          contactInboxId: "101",
          occurrence: job.occurrence,
          occurrenceId: expect.stringMatching(QUEUED_OCCURRENCE_ID),
        }),
      ],
    })
  })

  test("a chat that no longer exists stores nothing", async () => {
    mocks.findFullByIdForWorkspace.mockResolvedValue(undefined)

    await expect(
      adsConversionService.evaluateConversionTrigger(job),
    ).resolves.toEqual([])
    expect(mocks.recordRuleOccurrences).not.toHaveBeenCalled()
  })
})
