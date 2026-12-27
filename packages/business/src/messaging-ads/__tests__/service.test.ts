import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// messagingAdCampaignService — the operation-record orchestrator. Mocks the
// repository, the Facebook Ads context/dispatcher, and the channel-asset
// resolver at the module boundary so the create chain (each `ensureX` skips
// straight to CREATE unless its Meta id is already persisted) and the
// publish compensation logic are asserted without touching a real DB or
// Graph API.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  createOp: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  updateCreateProgress: vi.fn(),
  updatePublishState: vi.fn(),
  setCleanupError: vi.fn(),
  listByWorkspaceId: vi.fn(),
  claimForRetry: vi.fn(),
  runAction: vi.fn(),
  classifyAdsProviderError: vi.fn(() => ({ category: "invalidRequest" })),
  buildMessagingAdsContext: vi.fn(),
  invalidateMessagingAdsCache: vi.fn(() => Promise.resolve()),
  getAdAccountDetails: vi.fn(),
  listCachedMessagingAdsEffectiveStatus: vi.fn(
    () =>
      Promise.resolve([]) as Promise<
        { id: string; effective_status: string }[]
      >,
  ),
  listCachedMessagingAdsInsights: vi.fn(
    () => Promise.resolve([]) as Promise<{ adId: string; currency: string }[]>,
  ),
  markInvalid: vi.fn(() => Promise.resolve(true)),
  resolveMessagingAdChannelAssets: vi.fn(() =>
    Promise.resolve<{ pageId: string; instagramActorId?: string }>({
      pageId: "pg_1",
    }),
  ),
  resolveInstagramAdAssets: vi.fn(() =>
    Promise.resolve({ pageId: "pg_1", instagramActorId: "ig_1" }),
  ),
  createId: vi.fn(() => "op_generated"),
  resolveStoredImageBytes: vi.fn(),
  deleteObject: vi.fn(() => Promise.resolve()),
  guardPublish: vi.fn(),
  approvalGate: vi.fn(),
  releaseActivation: vi.fn(),
  recordStatusInInventory: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  messagingAdOperationRepository: {
    create: mocks.createOp,
    findByIdForWorkspace: mocks.findByIdForWorkspace,
    updateCreateProgress: mocks.updateCreateProgress,
    updatePublishState: mocks.updatePublishState,
    setCleanupError: mocks.setCleanupError,
    listByWorkspaceId: mocks.listByWorkspaceId,
    claimForRetry: mocks.claimForRetry,
  },
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: mocks.createId }
})

// Real `buildPromotedObject`/`META_STATUS`/`messagingAdConfigByChannel` are
// pure and exercised for real; only the Graph dispatcher (`integration`) and
// `classifyAdsProviderError` are mocked.
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@chatbotx.io/integration-facebook-ads")
    >()
  return {
    ...actual,
    integration: { runAction: mocks.runAction },
    classifyAdsProviderError: mocks.classifyAdsProviderError,
  }
})

vi.mock("../../messaging-ads-connection", () => ({
  buildMessagingAdsContext: mocks.buildMessagingAdsContext,
  invalidateMessagingAdsCache: mocks.invalidateMessagingAdsCache,
  getCachedMessagingAdAccountDetails: mocks.getAdAccountDetails,
  listCachedMessagingAdsEffectiveStatus:
    mocks.listCachedMessagingAdsEffectiveStatus,
  listCachedMessagingAdsInsights: mocks.listCachedMessagingAdsInsights,
}))

// The shared `withTokenInvalidation` (integration-facebook-ads/graph-reads) runs
// for real; only its heavy collaborators are stubbed.
vi.mock("../../integration-facebook-ads/service", () => ({
  integrationFacebookAdsService: {},
}))
vi.mock("../../integration-context", () => ({ buildContext: vi.fn() }))
vi.mock("@chatbotx.io/encryption", () => ({}))
vi.mock("@chatbotx.io/redis", () => ({ withCache: vi.fn() }))

// Publishing turns the ad on: judged by the activation guard (tested on a real database in integration/ads-activation-guard-db.test.ts).
vi.mock("../../ads-entity-management/activation", () => ({
  guardPublish: mocks.guardPublish,
  releaseActivation: mocks.releaseActivation,
}))

vi.mock("../../ads-entity-management/approval-gate", () => ({
  approvalGate: mocks.approvalGate,
}))

vi.mock("../../ads-entity-management/inventory-record", () => ({
  recordStatusInInventory: mocks.recordStatusInInventory,
}))

vi.mock("../resolve-channel-assets", () => ({
  resolveMessagingAdChannelAssets: mocks.resolveMessagingAdChannelAssets,
  resolveInstagramAdAssets: mocks.resolveInstagramAdAssets,
}))

vi.mock("../media-preflight", () => ({
  resolveStoredImageBytes: mocks.resolveStoredImageBytes,
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: { deleteObject: mocks.deleteObject },
}))

const { messagingAdCampaignService } = await import("../service")

function baseRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "op_generated",
    workspaceId: "ws_1",
    channel: "messenger",
    integrationMessengerId: "im_1",
    adAccountId: "act_9",
    name: "My ad",
    createState: "pending",
    publishState: "draft",
    metaCampaignId: null,
    metaAdSetId: null,
    metaAdCreativeId: null,
    metaAdId: null,
    input: {
      adAccountId: "act_9",
      campaign: { name: "My ad", specialAdCategories: ["NONE"] },
      adSet: {
        dailyBudgetMinorUnits: 2000,
        targeting: { countries: ["US"] },
      },
      creative: {
        media: { kind: "image", imageHash: "hash", link: "https://x.com" },
        welcomeMessage: { type: "default" },
      },
    },
    ...overrides,
  }
}

// What `buildMessagingAdsContext` hands back: the Graph ctx plus the handle
// bound to the auth snapshot read for it.
const ctxWithConnection = {
  ctx: true,
  connection: { markInvalidIfUnchanged: mocks.markInvalid },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.guardPublish.mockResolvedValue({ kind: "proceed", counted: [] })
  mocks.approvalGate.mockResolvedValue(null)
  mocks.createId.mockReturnValue("op_generated")
  mocks.classifyAdsProviderError.mockReturnValue({ category: "invalidRequest" })
  mocks.buildMessagingAdsContext.mockResolvedValue(ctxWithConnection)
  mocks.getAdAccountDetails.mockResolvedValue({
    accountStatus: 1,
    hasPaymentMethod: true,
  })
  mocks.invalidateMessagingAdsCache.mockResolvedValue(undefined)
  mocks.listCachedMessagingAdsEffectiveStatus.mockResolvedValue([])
  mocks.listCachedMessagingAdsInsights.mockResolvedValue([])
  mocks.markInvalid.mockResolvedValue(true)
  mocks.resolveMessagingAdChannelAssets.mockResolvedValue({ pageId: "pg_1" })
  mocks.resolveStoredImageBytes.mockReset()
  mocks.deleteObject.mockResolvedValue(undefined)
})

const STORED_IMAGE_KEY = "public/space/ws_1/ads-campaign/creatives/abc"
const MAXIMUM_SIZE_ERROR = /maximum allowed size/

function storedImageRecord(overrides: Record<string, unknown> = {}) {
  return baseRecord({
    input: {
      adAccountId: "act_9",
      campaign: { name: "My ad", specialAdCategories: ["NONE"] },
      adSet: { dailyBudgetMinorUnits: 2000, targeting: { countries: ["US"] } },
      creative: {
        media: {
          kind: "image",
          imageKey: STORED_IMAGE_KEY,
          fileId: "file_1",
          link: "https://x.com",
        },
        welcomeMessage: { type: "default" },
      },
    },
    ...overrides,
  })
}

function storedImageCreateInput() {
  return {
    workspaceId: "ws_1",
    channel: "messenger" as const,
    integrationId: "im_1",
    adAccountId: "act_9",
    name: "My ad",
    campaign: { specialAdCategories: ["NONE" as const] },
    adSet: { dailyBudgetMinorUnits: 2000, targeting: { countries: ["US"] } },
    creative: {
      media: {
        kind: "image" as const,
        imageKey: STORED_IMAGE_KEY,
        fileId: "file_1",
        link: "https://x.com",
      },
      welcomeMessage: { type: "default" as const },
    },
  }
}

/** Makes `updateCreateProgress` accumulate onto a running row, matching the real repository's UPDATE semantics (each call merges onto the CURRENT row, not the original). */
function accumulateCreateProgress(record: Record<string, unknown>) {
  let current = { ...record }
  mocks.updateCreateProgress.mockImplementation((input) => {
    current = { ...current, ...input }
    return Promise.resolve(current)
  })
}

describe("createDraft", () => {
  test("creates campaign -> adSet -> creative -> ad in order, persisting after each step", async () => {
    const record = baseRecord()
    mocks.createOp.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingCampaign") {
        return { id: "camp_1" }
      }
      if (action === "createMessagingAdSet") {
        return { id: "adset_1" }
      }
      if (action === "createMessagingAdCreative") {
        return { id: "creative_1" }
      }
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    const result = await messagingAdCampaignService.createDraft({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
      adAccountId: "act_9",
      name: "My ad",
      campaign: { specialAdCategories: ["NONE"] },
      adSet: { dailyBudgetMinorUnits: 2000, targeting: { countries: ["US"] } },
      creative: {
        media: { kind: "image", imageHash: "hash", link: "https://x.com" },
        welcomeMessage: { type: "default" },
      },
    })

    expect(result.metaAdId).toBe("ad_1")
    const calledActions = mocks.runAction.mock.calls.map((call) => call[0])
    // No reconcile-by-name lookup: each step goes straight to CREATE.
    expect(calledActions).toEqual([
      "createMessagingCampaign",
      "createMessagingAdSet",
      "createMessagingAdCreative",
      "createMessagingAd",
    ])
    // The object name passed to Meta is the plain record name — no
    // `[cbx:operationId]` correlation tag appended.
    const campaignProps = mocks.runAction.mock.calls[0]?.[1]?.props
    expect(campaignProps.name).toBe("My ad")
    // v3 correction #8: every mutation invalidates the Graph-read cache for
    // this integration's connection scope.
    expect(mocks.invalidateMessagingAdsCache).toHaveBeenCalledWith(
      "ws_1:messenger:im_1",
    )
  })

  test("marks the connection invalid on a Graph 190 (expired token) error", async () => {
    const record = baseRecord()
    mocks.createOp.mockResolvedValue(record)
    mocks.classifyAdsProviderError.mockReturnValue({ category: "tokenInvalid" })
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingCampaign") {
        throw new Error("token expired")
      }
      throw new Error(`unexpected action ${action}`)
    })
    mocks.updateCreateProgress.mockResolvedValue(record)

    await expect(
      messagingAdCampaignService.createDraft({
        workspaceId: "ws_1",
        channel: "messenger",
        integrationId: "im_1",
        adAccountId: "act_9",
        name: "My ad",
        campaign: { specialAdCategories: ["NONE"] },
        adSet: {
          dailyBudgetMinorUnits: 2000,
          targeting: { countries: ["US"] },
        },
        creative: {
          media: { kind: "image", imageHash: "hash", link: "https://x.com" },
          welcomeMessage: { type: "default" },
        },
      }),
    ).rejects.toThrow()

    expect(mocks.markInvalid).toHaveBeenCalledTimes(1)
    // A failed create must not be treated as a successful mutation.
    expect(mocks.invalidateMessagingAdsCache).not.toHaveBeenCalled()
  })

  test("resume: a persisted metaCampaignId is never re-created", async () => {
    const record = baseRecord({
      createState: "campaignCreated",
      metaCampaignId: "camp_existing",
    })
    mocks.createOp.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingCampaign") {
        throw new Error("should not create a duplicate campaign")
      }
      if (action === "createMessagingAdSet") {
        return { id: "adset_1" }
      }
      if (action === "createMessagingAdCreative") {
        return { id: "creative_1" }
      }
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    const result = await messagingAdCampaignService.createDraft({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
      adAccountId: "act_9",
      name: "My ad",
      campaign: { specialAdCategories: ["NONE"] },
      adSet: { dailyBudgetMinorUnits: 2000, targeting: { countries: ["US"] } },
      creative: {
        media: { kind: "image", imageHash: "hash", link: "https://x.com" },
        welcomeMessage: { type: "default" },
      },
    })

    // ensureCampaign returns early on the already-persisted id — it never
    // calls updateCreateProgress with a NEW metaCampaignId for the campaign
    // step, and `createMessagingCampaign` is never invoked (see the mock
    // implementation above, which throws if it is).
    expect(result.metaCampaignId).toBe("camp_existing")
    const calledActions = mocks.runAction.mock.calls.map((call) => call[0])
    expect(calledActions).toEqual([
      "createMessagingAdSet",
      "createMessagingAdCreative",
      "createMessagingAd",
    ])
  })

  test("on failure, persists lastError without losing already-made progress", async () => {
    const record = baseRecord({
      createState: "campaignCreated",
      metaCampaignId: "camp_1",
    })
    mocks.createOp.mockResolvedValue(record)
    mocks.updateCreateProgress.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingAdSet") {
        throw new Error("Graph API rejected the ad set")
      }
      throw new Error(`unexpected action ${action}`)
    })

    await expect(
      messagingAdCampaignService.createDraft({
        workspaceId: "ws_1",
        channel: "messenger",
        integrationId: "im_1",
        adAccountId: "act_9",
        name: "My ad",
        campaign: { specialAdCategories: ["NONE"] },
        adSet: {
          dailyBudgetMinorUnits: 2000,
          targeting: { countries: ["US"] },
        },
        creative: {
          media: { kind: "image", imageHash: "hash", link: "https://x.com" },
          welcomeMessage: { type: "default" },
        },
      }),
    ).rejects.toThrow()

    const failureCall = mocks.updateCreateProgress.mock.calls.at(-1)?.[0]
    // On failure the op is marked "failed" so the list view offers Retry; the
    // failure write does NOT clear metaCampaignId, so the already-made progress
    // (camp_1) survives on the record and retry resumes from it.
    expect(failureCall.createState).toBe("failed")
    expect(failureCall.lastError).toBeTruthy()
    expect(failureCall.metaCampaignId).toBeUndefined()
  })
})

describe("publish", () => {
  test("activates campaign -> adSet -> ad in order", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockResolvedValue(undefined)

    await messagingAdCampaignService.publish({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    const calls = mocks.runAction.mock.calls.map((call) => [
      call[0],
      call[1].props.status,
    ])
    expect(calls).toEqual([
      ["updateMessagingCampaignStatus", "ACTIVE"],
      ["updateMessagingAdSetStatus", "ACTIVE"],
      ["updateMessagingAdStatus", "ACTIVE"],
    ])
    expect(mocks.updatePublishState).toHaveBeenLastCalledWith(
      expect.objectContaining({ publishState: "published" }),
    )
    expect(mocks.invalidateMessagingAdsCache).toHaveBeenCalledWith(
      "ws_1:messenger:im_1",
    )
  })

  test("judges the ad set's daily budget before anything is activated", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockResolvedValue(undefined)

    await messagingAdCampaignService.publish({
      workspaceId: "ws_1",
      operationId: "op_1",
      confirmSpend: true,
    })

    expect(mocks.guardPublish).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      adAccountKey: "act_9",
      campaignId: "camp_1",
      adSetId: "adset_1",
      dailyMinor: 2000n,
      confirmSpend: true,
    })
  })

  test("a successful publish records the three levels as ACTIVE in the inventory", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockResolvedValue(undefined)

    await messagingAdCampaignService.publish({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(
      mocks.recordStatusInInventory.mock.calls.map(([call]) => [
        call.level,
        call.objects[0].objectKey,
        call.objects[0].configuredStatus,
        call.objects[0].adAccountKey,
      ]),
    ).toEqual([
      ["campaign", "camp_1", "ACTIVE", "act_9"],
      ["adSet", "adset_1", "ACTIVE", "act_9"],
      ["ad", "ad_1", "ACTIVE", "act_9"],
    ])
  })

  test("a failed publish records nothing", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockRejectedValue(new Error("rejected"))

    await messagingAdCampaignService.publish({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.recordStatusInInventory).not.toHaveBeenCalled()
  })

  test.each([
    "approvalRequired",
    "providerUnavailable",
  ])("a workspace whose approval policy covers money refuses the publish (%s) before the guard and activates nothing", async (code) => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.approvalGate.mockResolvedValue(code)

    await expect(
      messagingAdCampaignService.publish({
        workspaceId: "ws_1",
        operationId: "op_1",
        confirmSpend: true,
      }),
    ).rejects.toMatchObject({ code, httpStatusCode: 409 })

    expect(mocks.approvalGate).toHaveBeenCalledWith({
      workspaceId: record.workspaceId,
      category: "money",
    })
    expect(mocks.guardPublish).not.toHaveBeenCalled()
    expect(mocks.runAction).not.toHaveBeenCalled()
    expect(mocks.updatePublishState).not.toHaveBeenCalled()
  })

  test("a publish the spend guard refuses activates nothing and says why", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.guardPublish.mockResolvedValue({
      kind: "refused",
      code: "confirmSpendRequired",
    })

    await expect(
      messagingAdCampaignService.publish({
        workspaceId: "ws_1",
        operationId: "op_1",
      }),
    ).rejects.toMatchObject({
      code: "confirmSpendRequired",
      httpStatusCode: 409,
    })

    expect(mocks.guardPublish).toHaveBeenCalledWith(
      expect.objectContaining({ confirmSpend: false }),
    )
    expect(mocks.runAction).not.toHaveBeenCalled()
    expect(mocks.updatePublishState).not.toHaveBeenCalled()
  })

  test("a publish that fails before anything is sent gives the counted money back", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    const counted = {
      kind: "proceed",
      counted: [{ resourceKey: "adSet:adset_1" }],
    }
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.guardPublish.mockResolvedValue(counted)
    mocks.buildMessagingAdsContext.mockRejectedValue(
      new Error("reconnect needed"),
    )

    await expect(
      messagingAdCampaignService.publish({
        workspaceId: "ws_1",
        operationId: "op_1",
      }),
    ).rejects.toThrow("reconnect needed")

    expect(mocks.releaseActivation).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      guard: counted,
    })
    expect(mocks.runAction).not.toHaveBeenCalled()
  })

  test("a partnership ad is judged on its own budget", async () => {
    const { input, ...rest } = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    const record = {
      ...rest,
      input: null,
      partnershipInput: { ...input, contentId: "c1" },
    }
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((update) =>
      Promise.resolve({ ...record, ...update }),
    )
    mocks.runAction.mockResolvedValue(undefined)

    await messagingAdCampaignService.publish({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.guardPublish).toHaveBeenCalledWith(
      expect.objectContaining({ dailyMinor: 2000n }),
    )
  })

  test("marks the connection invalid on a Graph 190 error while activating", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.classifyAdsProviderError.mockReturnValue({ category: "tokenInvalid" })
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "updateMessagingCampaignStatus") {
        throw new Error("token expired")
      }
      return Promise.resolve(undefined)
    })

    await messagingAdCampaignService.publish({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.markInvalid).toHaveBeenCalledTimes(1)
    expect(mocks.updatePublishState).toHaveBeenLastCalledWith(
      expect.objectContaining({ publishState: "publishFailed" }),
    )
  })

  test("compensates by reverting already-activated levels when a later activation fails", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockImplementation((action: string, _args) => {
      if (action === "updateMessagingAdStatus") {
        throw new Error("ad activation rejected")
      }
      return Promise.resolve(undefined)
    })

    await messagingAdCampaignService.publish({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    const calls = mocks.runAction.mock.calls.map((call) => [
      call[0],
      call[1].props.status,
    ])
    // campaign ACTIVE, adSet ACTIVE, ad ACTIVE (fails), then compensation
    // reverts adSet and campaign back to PAUSED.
    expect(calls).toEqual([
      ["updateMessagingCampaignStatus", "ACTIVE"],
      ["updateMessagingAdSetStatus", "ACTIVE"],
      ["updateMessagingAdStatus", "ACTIVE"],
      ["updateMessagingAdSetStatus", "PAUSED"],
      ["updateMessagingCampaignStatus", "PAUSED"],
    ])
    expect(mocks.updatePublishState).toHaveBeenLastCalledWith(
      expect.objectContaining({ publishState: "publishFailed" }),
    )
  })
})

describe("pause", () => {
  test("best-effort pauses ad, adSet, and campaign even when one call fails", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "updateMessagingAdSetStatus") {
        throw new Error("rate limited")
      }
      return Promise.resolve(undefined)
    })

    await messagingAdCampaignService.pause({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    const calledActions = mocks.runAction.mock.calls.map((call) => call[0])
    // All three are attempted despite the ad set failing.
    expect(calledActions).toEqual([
      "updateMessagingAdStatus",
      "updateMessagingAdSetStatus",
      "updateMessagingCampaignStatus",
    ])
    // The thrown error text is sanitized (toPublicErrorMessage) before
    // persisting — only the failing level/id prefix is asserted here.
    expect(mocks.updatePublishState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        publishState: "paused",
        lastError: expect.stringContaining("adSet(adset_1):"),
      }),
    )
  })
})

describe("retryDraft", () => {
  test("throws (and never touches Graph) when the op cannot be claimed", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseRecord({ integrationMessengerId: "im_1", metaAdId: null }),
    )
    // A concurrent retry already claimed it (CAS returned null).
    mocks.claimForRetry.mockResolvedValue(null)

    await expect(
      messagingAdCampaignService.retryDraft({
        workspaceId: "ws_1",
        operationId: "op_1",
      }),
    ).rejects.toThrow("retryable")
    // Read-only resolution may run, but NO Graph reconcile/create is attempted —
    // the race is stopped before any Meta object is created.
    expect(mocks.runAction).not.toHaveBeenCalled()
  })

  test("invalidates the Graph-read cache on a successful resume (v3 correction #8)", async () => {
    const record = baseRecord({
      integrationMessengerId: "im_1",
      metaCampaignId: "camp_1",
      createState: "campaignCreated",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.claimForRetry.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingAdSet") {
        return { id: "adset_1" }
      }
      if (action === "createMessagingAdCreative") {
        return { id: "creative_1" }
      }
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    await messagingAdCampaignService.retryDraft({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    // The already-persisted campaign id is never re-created on resume.
    const calledActions = mocks.runAction.mock.calls.map((call) => call[0])
    expect(calledActions).not.toContain("createMessagingCampaign")
    // A resumed create re-runs mapTargeting from the persisted domain input —
    // the v23.0-required advantage_audience flag must be present on retry too.
    const adSetCall = mocks.runAction.mock.calls.find(
      (call) => call[0] === "createMessagingAdSet",
    )
    expect(adSetCall?.[1]?.props?.targeting).toMatchObject({
      geo_locations: { countries: ["US"] },
      targeting_automation: { advantage_audience: 1 },
    })
    expect(mocks.invalidateMessagingAdsCache).toHaveBeenCalledWith(
      "ws_1:messenger:im_1",
    )
  })
})

describe("retryDraft — runs on the claimed row, not the earlier read", () => {
  test("does not create a second campaign when the claimed row already has one", async () => {
    const initial = baseRecord({
      integrationMessengerId: "im_1",
      metaCampaignId: null,
      createState: "failed",
    })
    const claimed = {
      ...initial,
      metaCampaignId: "camp_1",
      createState: "campaignCreated",
    }
    mocks.findByIdForWorkspace.mockResolvedValue(initial)
    mocks.claimForRetry.mockResolvedValue(claimed)
    accumulateCreateProgress(claimed)
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingAdSet") {
        return { id: "adset_1" }
      }
      if (action === "createMessagingAdCreative") {
        return { id: "creative_1" }
      }
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    await messagingAdCampaignService.retryDraft({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.runAction.mock.calls.map((call) => call[0])).not.toContain(
      "createMessagingCampaign",
    )
  })
})

describe("retryDraft — a partnership ad resumes through the partnership steps", () => {
  test("creates the partnership ad set and creative, never the Click-to-Message ones", async () => {
    const record = baseRecord({
      kind: "partnership",
      channel: "instagram",
      integrationMessengerId: null,
      integrationInstagramId: "ii_1",
      input: null,
      partnershipInput: {
        adAccountId: "act_9",
        contentId: "m_1",
        campaign: { specialAdCategories: ["NONE"] },
        adSet: {
          dailyBudgetMinorUnits: 2000,
          targeting: { countries: ["US"] },
        },
      },
      metaCampaignId: "camp_1",
      createState: "failed",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.claimForRetry.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "listGrantedPermissions") {
        return ["instagram_branded_content_ads_brand", "business_management"]
      }
      if (action === "createPartnershipAdSet") {
        return { id: "adset_1" }
      }
      if (action === "createPartnershipAdCreative") {
        return { id: "creative_1" }
      }
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    await messagingAdCampaignService.retryDraft({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.runAction.mock.calls.map((call) => call[0])).toEqual([
      "listGrantedPermissions",
      "createPartnershipAdSet",
      "createPartnershipAdCreative",
      "createMessagingAd",
    ])
  })
})

describe("retryDraft — a partnership ad whose token Meta rejects", () => {
  test("marks the connection invalid and asks for a reconnect", async () => {
    const record = baseRecord({
      kind: "partnership",
      channel: "instagram",
      integrationMessengerId: null,
      integrationInstagramId: "ii_1",
      input: null,
      partnershipInput: {
        adAccountId: "act_9",
        contentId: "m_1",
        campaign: { specialAdCategories: ["NONE"] },
        adSet: {
          dailyBudgetMinorUnits: 2000,
          targeting: { countries: ["US"] },
        },
      },
      metaCampaignId: "camp_1",
      createState: "failed",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.claimForRetry.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.classifyAdsProviderError.mockReturnValue({ category: "tokenInvalid" })
    mocks.runAction.mockRejectedValue(new Error("token expired"))

    await expect(
      messagingAdCampaignService.retryDraft({
        workspaceId: "ws_1",
        operationId: "op_1",
      }),
    ).rejects.toMatchObject({ code: "adsReconnectRequired" })
    expect(mocks.markInvalid).toHaveBeenCalledTimes(1)
  })
})

describe("list", () => {
  test("reports the AD's effective_status and scopes the query to the tab's channel/integration", async () => {
    const row = baseRecord({
      channel: "messenger",
      integrationMessengerId: "im_1",
      metaAdId: "ad_1",
      createState: "adCreated",
    })
    mocks.listByWorkspaceId.mockResolvedValue([row])
    mocks.listCachedMessagingAdsEffectiveStatus.mockResolvedValue([
      { id: "ad_1", effective_status: "DISAPPROVED" },
    ])

    const result = await messagingAdCampaignService.list({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
    })

    // Ad-level status (rejection) surfaces — never the campaign's.
    expect(result[0]?.effectiveStatus).toBe("DISAPPROVED")
    // The repository query is scoped to this integration, not the whole workspace.
    expect(mocks.listByWorkspaceId).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_1",
        channel: "messenger",
        integrationMessengerId: "im_1",
      }),
    )
  })

  test("reads effective_status once per ad account, never one root multi-id read", async () => {
    const rows = [
      baseRecord({
        channel: "messenger",
        integrationMessengerId: "im_1",
        adAccountId: "act_1",
        metaAdId: "ad_1",
        createState: "adCreated",
      }),
      baseRecord({
        channel: "messenger",
        integrationMessengerId: "im_1",
        adAccountId: "act_1",
        metaAdId: "ad_2",
        createState: "adCreated",
      }),
      baseRecord({
        channel: "messenger",
        integrationMessengerId: "im_1",
        adAccountId: "act_2",
        metaAdId: "ad_3",
        createState: "adCreated",
      }),
    ]
    mocks.listByWorkspaceId.mockResolvedValue(rows)
    mocks.listCachedMessagingAdsEffectiveStatus
      .mockResolvedValueOnce([
        { id: "ad_1", effective_status: "ACTIVE" },
        { id: "ad_2", effective_status: "ACTIVE" },
      ])
      .mockResolvedValueOnce([{ id: "ad_3", effective_status: "ACTIVE" }])

    const result = await messagingAdCampaignService.list({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
    })

    expect(mocks.listCachedMessagingAdsEffectiveStatus).toHaveBeenCalledTimes(2)
    expect(mocks.listCachedMessagingAdsEffectiveStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        adAccountId: "act_1",
        adIds: ["ad_1", "ad_2"],
      }),
    )
    expect(mocks.listCachedMessagingAdsEffectiveStatus).toHaveBeenCalledWith(
      expect.objectContaining({ adAccountId: "act_2", adIds: ["ad_3"] }),
    )
    expect(result.map((row) => row.effectiveStatus)).toEqual([
      "ACTIVE",
      "ACTIVE",
      "ACTIVE",
    ])
  })

  test("degrades to a null effectiveStatus when the cached status read throws, WITHOUT re-marking invalid", async () => {
    const row = baseRecord({
      channel: "messenger",
      integrationMessengerId: "im_1",
      metaAdId: "ad_1",
      createState: "adCreated",
    })
    mocks.listByWorkspaceId.mockResolvedValue([row])
    mocks.classifyAdsProviderError.mockReturnValue({ category: "tokenInvalid" })
    mocks.listCachedMessagingAdsEffectiveStatus.mockRejectedValue(
      new Error("token expired"),
    )

    const result = await messagingAdCampaignService.list({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
    })

    // List degrades to "status unknown" on any Graph read failure.
    expect(result[0]?.effectiveStatus).toBeNull()
    // The cached read (`listCachedMessagingAdsEffectiveStatus`) owns 190 ->
    // markInvalid via its own `withTokenInvalidation` wrapper; `list()` must
    // NOT re-mark it (that produced a redundant double DB write).
    expect(mocks.markInvalid).not.toHaveBeenCalled()
  })
})

describe("listInsights (ownership scoping)", () => {
  test("only forwards ad ids that belong to THIS workspace's own operations for the requested ad account", async () => {
    // The workspace owns ad_1 and ad_2 in act_9; ad_2b is in a DIFFERENT ad
    // account, and ad_evil was never created here.
    mocks.listByWorkspaceId.mockResolvedValue([
      baseRecord({ metaAdId: "ad_1", adAccountId: "act_9" }),
      baseRecord({ metaAdId: "ad_2", adAccountId: "act_9" }),
      baseRecord({ metaAdId: "ad_2b", adAccountId: "act_other" }),
      baseRecord({ metaAdId: null, adAccountId: "act_9" }),
    ])
    mocks.listCachedMessagingAdsInsights.mockResolvedValue([
      { adId: "ad_1", currency: "USD" },
    ])

    await messagingAdCampaignService.listInsights({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
      adAccountId: "act_9",
      // A caller trying to read someone else's ad (ad_evil) and an ad from a
      // different account (ad_2b) — both must be filtered out.
      adIds: ["ad_1", "ad_evil", "ad_2b"],
    })

    expect(mocks.listCachedMessagingAdsInsights).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_1",
        channel: "messenger",
        integrationId: "im_1",
        adAccountId: "act_9",
        adIds: ["ad_1"],
      }),
    )
  })

  test("returns [] and never hits Graph when NONE of the requested ids belong to the workspace", async () => {
    mocks.listByWorkspaceId.mockResolvedValue([
      baseRecord({ metaAdId: "ad_1", adAccountId: "act_9" }),
    ])

    const result = await messagingAdCampaignService.listInsights({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
      adAccountId: "act_9",
      adIds: ["ad_evil"],
    })

    expect(result).toEqual([])
    expect(mocks.listCachedMessagingAdsInsights).not.toHaveBeenCalled()
  })
})

describe("createDraft — stored-image media", () => {
  test("preflights BEFORE any Graph call, uploads via runAction, and resolves the create-time hash without persisting it", async () => {
    const record = storedImageRecord()
    mocks.createOp.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.resolveStoredImageBytes.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
      fileName: "file_1.png",
    })
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingCampaign") {
        return { id: "camp_1" }
      }
      if (action === "createMessagingAdSet") {
        return { id: "adset_1" }
      }
      if (action === "uploadMessagingAdImage") {
        return { imageHash: "resolved_hash_1" }
      }
      if (action === "createMessagingAdCreative") {
        return { id: "creative_1" }
      }
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    const result = await messagingAdCampaignService.createDraft(
      storedImageCreateInput(),
    )

    expect(result.metaAdId).toBe("ad_1")
    expect(mocks.resolveStoredImageBytes).toHaveBeenCalledTimes(1)
    expect(mocks.resolveStoredImageBytes).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      media: expect.objectContaining({ imageKey: STORED_IMAGE_KEY }),
    })

    const uploadCall = mocks.runAction.mock.calls.find(
      (call) => call[0] === "uploadMessagingAdImage",
    )
    expect(uploadCall?.[1].props).toEqual({
      adAccountId: "act_9",
      fileName: "file_1.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    })

    const creativeCall = mocks.runAction.mock.calls.find(
      (call) => call[0] === "createMessagingAdCreative",
    )
    expect(creativeCall?.[1].props.media.linkData.image_hash).toBe(
      "resolved_hash_1",
    )

    // Preflight is called before the first Graph POST (createMessagingCampaign).
    const campaignCallOrder = mocks.runAction.mock.invocationCallOrder[
      mocks.runAction.mock.calls.findIndex(
        (call) => call[0] === "createMessagingCampaign",
      )
    ] as number
    expect(
      mocks.resolveStoredImageBytes.mock.invocationCallOrder[0],
    ).toBeLessThan(campaignCallOrder)
  })

  test("a preflight rejection fails the whole operation with ZERO Graph calls", async () => {
    const record = storedImageRecord()
    mocks.createOp.mockResolvedValue(record)
    mocks.updateCreateProgress.mockResolvedValue(record)
    mocks.resolveStoredImageBytes.mockRejectedValue(
      new Error("This image exceeds the maximum allowed size."),
    )

    await expect(
      messagingAdCampaignService.createDraft(storedImageCreateInput()),
    ).rejects.toThrow(MAXIMUM_SIZE_ERROR)

    expect(mocks.runAction).not.toHaveBeenCalled()
  })
})

describe("ensureAdCreative — legacy imageHash media", () => {
  test("never calls the preflight or uploadMessagingAdImage — uses the persisted hash directly", async () => {
    const record = baseRecord()
    mocks.createOp.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingCampaign") {
        return { id: "camp_1" }
      }
      if (action === "createMessagingAdSet") {
        return { id: "adset_1" }
      }
      if (action === "createMessagingAdCreative") {
        return { id: "creative_1" }
      }
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    await messagingAdCampaignService.createDraft({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
      adAccountId: "act_9",
      name: "My ad",
      campaign: { specialAdCategories: ["NONE"] },
      adSet: { dailyBudgetMinorUnits: 2000, targeting: { countries: ["US"] } },
      creative: {
        media: { kind: "image", imageHash: "hash", link: "https://x.com" },
        welcomeMessage: { type: "default" },
      },
    })

    expect(mocks.resolveStoredImageBytes).not.toHaveBeenCalled()
    const calledActions = mocks.runAction.mock.calls.map((call) => call[0])
    expect(calledActions).not.toContain("uploadMessagingAdImage")
    const creativeCall = mocks.runAction.mock.calls.find(
      (call) => call[0] === "createMessagingAdCreative",
    )
    expect(creativeCall?.[1].props.media.linkData.image_hash).toBe("hash")
  })
})

describe("retryDraft — stored-image media re-derives the hash without persisting it", () => {
  test("preflights again on retry even when the creative step itself is skipped (metaAdCreativeId already set)", async () => {
    const record = storedImageRecord({
      integrationMessengerId: "im_1",
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdCreativeId: "creative_1",
      createState: "creativeCreated",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.claimForRetry.mockResolvedValue(record)
    accumulateCreateProgress(record)
    mocks.resolveStoredImageBytes.mockResolvedValue({
      bytes: new Uint8Array([9]),
      mimeType: "image/png",
      fileName: "file_1.png",
    })
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "createMessagingAd") {
        return { id: "ad_1" }
      }
      throw new Error(`unexpected action ${action}`)
    })

    await messagingAdCampaignService.retryDraft({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    // Re-verified on every retry (defense-in-depth), even though the create
    // step itself is skipped — the resolved bytes are simply unused here.
    expect(mocks.resolveStoredImageBytes).toHaveBeenCalledTimes(1)
    const calledActions = mocks.runAction.mock.calls.map((call) => call[0])
    expect(calledActions).not.toContain("uploadMessagingAdImage")
    expect(calledActions).not.toContain("createMessagingAdCreative")
  })
})

describe("deleteOperation — stored-image cleanup", () => {
  test("best-effort deletes the stored creative image object", async () => {
    const record = storedImageRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockResolvedValue(undefined)

    await messagingAdCampaignService.deleteOperation({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.deleteObject).toHaveBeenCalledWith(STORED_IMAGE_KEY)
  })

  test("records a cleanupError (without failing the delete) when the object delete fails", async () => {
    const record = storedImageRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockResolvedValue(undefined)
    mocks.deleteObject.mockRejectedValue(new Error("S3 unavailable"))

    await messagingAdCampaignService.deleteOperation({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.setCleanupError).toHaveBeenCalledWith(
      expect.objectContaining({
        cleanupError: expect.stringContaining("image("),
      }),
    )
  })

  test("keeps why the create failed: the delete writes only the publish state", async () => {
    const record = storedImageRecord({
      metaCampaignId: "camp_1",
      lastError: "Meta: the ad account has no payment method.",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockResolvedValue(undefined)

    await messagingAdCampaignService.deleteOperation({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    for (const [input] of mocks.updatePublishState.mock.calls) {
      expect(input).toMatchObject({
        lastError: "Meta: the ad account has no payment method.",
      })
    }
  })

  test("never touches storage for a legacy imageHash record", async () => {
    const record = baseRecord({
      metaCampaignId: "camp_1",
      metaAdSetId: "adset_1",
      metaAdId: "ad_1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(record)
    mocks.updatePublishState.mockImplementation((input) =>
      Promise.resolve({ ...record, ...input }),
    )
    mocks.runAction.mockResolvedValue(undefined)

    await messagingAdCampaignService.deleteOperation({
      workspaceId: "ws_1",
      operationId: "op_1",
    })

    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })
})

describe("error contract", () => {
  test("an operation that is not in the workspace is a 404, not a plain error", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(undefined)

    await expect(
      messagingAdCampaignService.publish({
        workspaceId: "ws-1",
        operationId: "foreign",
      }),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
  })

  test("publishing before every Meta object exists is a 409 state error", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue({
      id: "op-1",
      workspaceId: "ws-1",
      metaCampaignId: "c1",
      metaAdSetId: null,
      metaAdId: null,
    })

    await expect(
      messagingAdCampaignService.publish({
        workspaceId: "ws-1",
        operationId: "op-1",
      }),
    ).rejects.toMatchObject({
      code: "messagingAdNotPublishable",
      httpStatusCode: 409,
    })
  })
})

describe("ad account readiness", () => {
  const notReady = { code: "adAccountNotReady", httpStatusCode: 422 }

  test("createDraft refuses an account without a payment method before storing or creating anything", async () => {
    mocks.getAdAccountDetails.mockResolvedValue({
      accountStatus: 1,
      hasPaymentMethod: false,
      userTasks: ["ADVERTISE", "ANALYZE"],
    })

    await expect(
      messagingAdCampaignService.createDraft(storedImageCreateInput()),
    ).rejects.toMatchObject({
      ...notReady,
      data: { reason: "noPaymentMethod" },
    })
    expect(mocks.getAdAccountDetails).toHaveBeenCalledWith(
      expect.objectContaining({ adAccountId: "act_9", forceRefresh: true }),
    )
    expect(mocks.createOp).not.toHaveBeenCalled()
    expect(mocks.runAction).not.toHaveBeenCalled()
  })

  test("retryDraft refuses a disabled account before claiming the operation", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseRecord({ integrationMessengerId: "im_1" }),
    )
    mocks.getAdAccountDetails.mockResolvedValue({
      accountStatus: 2,
      hasPaymentMethod: true,
    })

    await expect(
      messagingAdCampaignService.retryDraft({
        workspaceId: "ws_1",
        operationId: "op_1",
      }),
    ).rejects.toMatchObject({ ...notReady, data: { reason: "disabled" } })
    expect(mocks.claimForRetry).not.toHaveBeenCalled()
    expect(mocks.runAction).not.toHaveBeenCalled()
  })
})
