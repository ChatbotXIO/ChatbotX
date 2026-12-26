import { FacebookAdsException } from "@chatbotx.io/integration-facebook-ads"
import { beforeEach, describe, expect, test, vi } from "vitest"

// The operation repository, the Graph dispatcher and the channel-asset
// resolver are mocked at the module boundary; the create chain, the capability
// answer and `withTokenInvalidation` run for real.
const mocks = vi.hoisted(() => ({
  createPartnership: vi.fn(),
  findByIdempotencyKey: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  claimForRetry: vi.fn(),
  releaseDeletedIdempotencyKey: vi.fn(() => Promise.resolve()),
  updateCreateProgress: vi.fn(),
  runAction: vi.fn(),
  buildMessagingAdsContext: vi.fn(),
  invalidateMessagingAdsCache: vi.fn(() => Promise.resolve()),
  getAdAccountDetails: vi.fn(),
  markInvalid: vi.fn(() => Promise.resolve(true)),
  resolveInstagramAdAssets: vi.fn(),
  createId: vi.fn(() => "op_1"),
  withCache: vi.fn((_key: string, load: () => unknown) => load()),
  warn: vi.fn(),
}))
vi.mock("../../logger", () => ({ logger: { warn: mocks.warn } }))

vi.mock("@chatbotx.io/database/repositories", () => ({
  messagingAdOperationRepository: {
    createPartnership: mocks.createPartnership,
    findByIdempotencyKey: mocks.findByIdempotencyKey,
    findByIdForWorkspace: mocks.findByIdForWorkspace,
    claimForRetry: mocks.claimForRetry,
    releaseDeletedIdempotencyKey: mocks.releaseDeletedIdempotencyKey,
    updateCreateProgress: mocks.updateCreateProgress,
  },
}))
vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils")>()),
  createId: mocks.createId,
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  integration: { runAction: mocks.runAction },
}))
vi.mock("../../messaging-ads-connection", () => ({
  buildMessagingAdsContext: mocks.buildMessagingAdsContext,
  getCachedMessagingAdAccountDetails: mocks.getAdAccountDetails,
  invalidateMessagingAdsCache: mocks.invalidateMessagingAdsCache,
}))
vi.mock("../../integration-facebook-ads/service", () => ({
  integrationFacebookAdsService: {},
}))
vi.mock("../../integration-context", () => ({ buildContext: vi.fn() }))
vi.mock("@chatbotx.io/encryption", () => ({}))
// The business-id cache runs its loader every time here; its key and TTL are asserted below.
vi.mock("@chatbotx.io/redis", () => ({
  withCache: mocks.withCache,
}))
vi.mock("../resolve-channel-assets", () => ({
  resolveInstagramAdAssets: mocks.resolveInstagramAdAssets,
}))

const { partnershipAdService } = await import("../partnership-ads")

const ctx = {
  ctx: true,
  connection: { markInvalidIfUnchanged: mocks.markInvalid },
}

const input = {
  workspaceId: "ws_1",
  integrationId: "ig_row_1",
  adAccountId: "act_9",
  name: "Creator ad",
  contentId: "m_1",
  campaign: { specialAdCategories: ["NONE"] },
  adSet: {
    dailyBudgetMinorUnits: 2000,
    targeting: { countries: ["US"] },
  },
}

const readyPost = {
  items: [{ contentId: "m_1", isAdReady: true, eligibilityErrors: [] }],
  nextCursor: null,
}

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "op_1",
    workspaceId: "ws_1",
    kind: "partnership",
    integrationInstagramId: "ig_row_1",
    createState: "pending",
    adAccountId: "act_9",
    name: "Creator ad",
    metaCampaignId: null,
    metaAdSetId: null,
    metaAdCreativeId: null,
    metaAdId: null,
    partnershipInput: {
      adAccountId: "act_9",
      contentId: "m_1",
      campaign: input.campaign,
      adSet: input.adSet,
    },
    ...overrides,
  }
}

/** Answers each Graph action by name; `overrides` replace one answer with a value or an error to throw. */
function answerGraph(overrides: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    listGrantedPermissions: [
      "instagram_branded_content_ads_brand",
      "business_management",
    ],
    getAdAccountBusinessId: "b_1",
    listPartnershipContent: readyPost,
    createMessagingCampaign: { id: "camp_1" },
    createPartnershipAdSet: { id: "adset_1" },
    createPartnershipAdCreative: { id: "cr_1" },
    createMessagingAd: { id: "ad_1" },
    ...overrides,
  }
  mocks.runAction.mockImplementation((action: string) => {
    const answer = answers[action]
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer)
  })
}

/** An ad account Meta lets run ads (status 1, a payment method, the user may advertise). */
const readyAccount = {
  currency: "USD",
  accountStatus: 1,
  hasPaymentMethod: true,
  userTasks: ["ADVERTISE", "ANALYZE"],
}

const calledActions = () => mocks.runAction.mock.calls.map(([action]) => action)

const missingPermission = () =>
  new FacebookAdsException("(#200) permission", 403, 200)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.buildMessagingAdsContext.mockResolvedValue(ctx)
  mocks.getAdAccountDetails.mockResolvedValue(readyAccount)
  mocks.resolveInstagramAdAssets.mockResolvedValue({
    pageId: "pg_1",
    instagramActorId: "ig_1",
  })
  // The repository keeps the row: each progress patch lands on the same record.
  let stored = record()
  mocks.findByIdempotencyKey.mockResolvedValue(null)
  // Like the repository, the row stores the request it was given.
  mocks.createPartnership.mockImplementation(
    (row: Pick<ReturnType<typeof record>, "partnershipInput">) => {
      stored = { ...stored, partnershipInput: row.partnershipInput }
      return Promise.resolve({ operation: stored, isNew: true })
    },
  )
  mocks.updateCreateProgress.mockImplementation(
    (patch: Record<string, unknown>) => {
      stored = { ...stored, ...patch }
      return Promise.resolve(stored)
    },
  )
})

describe("partnershipAdService.createDraft", () => {
  test("verifies the post, persists the operation, then creates campaign, ad set, creative and ad", async () => {
    answerGraph()

    const result = await partnershipAdService.createDraft(input)

    expect(calledActions()).toEqual([
      "listGrantedPermissions",
      "getAdAccountBusinessId",
      "listPartnershipContent",
      "createMessagingCampaign",
      "createPartnershipAdSet",
      "createPartnershipAdCreative",
      "createMessagingAd",
    ])
    expect(mocks.runAction).toHaveBeenNthCalledWith(
      3,
      "listPartnershipContent",
      {
        ctx,
        props: expect.objectContaining({
          businessId: "b_1",
          igUserId: "ig_1",
          pageId: "pg_1",
          contentIds: ["m_1"],
        }),
      },
    )
    expect(mocks.createPartnership).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "op_1",
        integrationInstagramId: "ig_row_1",
        partnershipInput: expect.objectContaining({ contentId: "m_1" }),
      }),
    )
    expect(mocks.createPartnership.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.runAction.mock.invocationCallOrder[3] ?? 0,
    )
    expect(result.metaAdId).toBe("ad_1")
    expect(mocks.invalidateMessagingAdsCache).toHaveBeenCalled()
  })

  test("refuses a post Meta does not accept in an ad, before anything is stored or created", async () => {
    answerGraph({
      listPartnershipContent: {
        items: [
          {
            contentId: "m_1",
            isAdReady: false,
            eligibilityErrors: [{ message: "Copyrighted music" }],
          },
        ],
        nextCursor: null,
      },
    })

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      {
        code: "partnershipContentNotAdvertisable",
        message: "Copyrighted music",
      },
    )
    expect(mocks.createPartnership).not.toHaveBeenCalled()
  })

  test("refuses a post Meta does not list for the brand", async () => {
    answerGraph({ listPartnershipContent: { items: [], nextCursor: null } })

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      { code: "partnershipContentNotAdvertisable" },
    )
  })

  test("asks for a reconnect on Meta's missing-permission answer to the post lookup", async () => {
    answerGraph({ listPartnershipContent: missingPermission() })

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      {
        code: "adsReconnectRequired",
        httpStatusCode: 409,
        data: { network: "meta" },
      },
    )
    expect(mocks.createPartnership).not.toHaveBeenCalled()
  })

  test("keeps a draft that Meta refused mid-way as failed and asks for a reconnect", async () => {
    answerGraph({ createPartnershipAdCreative: missingPermission() })

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      { code: "adsReconnectRequired" },
    )
    expect(mocks.updateCreateProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({ createState: "failed" }),
    )
  })

  test("an invalid token (190) still marks the connection invalid and asks for a reconnect", async () => {
    answerGraph({
      createPartnershipAdSet: new FacebookAdsException("expired", 401, 190),
    })

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      { code: "adsReconnectRequired", data: { network: "meta" } },
    )
    expect(mocks.markInvalid).toHaveBeenCalledTimes(1)
  })

  test("a missing permission (200) asks for a reconnect without invalidating the connection", async () => {
    answerGraph({ createPartnershipAdCreative: missingPermission() })

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      { code: "adsReconnectRequired" },
    )
    expect(mocks.markInvalid).not.toHaveBeenCalled()
  })

  test("returns the ad a repeated create with the same key and request already made", async () => {
    answerGraph()
    const done = record({ createState: "adCreated", metaAdId: "ad_1" })
    mocks.findByIdempotencyKey.mockResolvedValue(done)

    const result = await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(result).toBe(done)
    expect(mocks.findByIdempotencyKey).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      idempotencyKey: "key-1",
    })
    expect(mocks.runAction).not.toHaveBeenCalled()
    expect(mocks.createPartnership).not.toHaveBeenCalled()
  })

  test("resumes the failed ad of the same key and request, with the ids already created", async () => {
    answerGraph()
    const failed = record({ createState: "failed", metaCampaignId: "camp_1" })
    mocks.findByIdempotencyKey.mockResolvedValue(failed)
    mocks.claimForRetry.mockResolvedValue(failed)

    await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(calledActions()).toEqual([
      "listGrantedPermissions",
      "createPartnershipAdSet",
      "createPartnershipAdCreative",
      "createMessagingAd",
    ])
  })

  test("a key whose ad was deleted creates a new ad, never one inside the deleted ad set", async () => {
    answerGraph()
    const deleted = record({
      createState: "failed",
      publishState: "deleted",
      metaCampaignId: "camp_old",
      metaAdSetId: "adset_old",
    })
    mocks.findByIdempotencyKey.mockResolvedValue(deleted)

    await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(mocks.releaseDeletedIdempotencyKey).toHaveBeenCalledWith(deleted)
    expect(mocks.claimForRetry).not.toHaveBeenCalled()
    expect(mocks.createPartnership).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "key-1" }),
    )
    expect(calledActions()).toContain("createMessagingCampaign")
  })

  test("when another call wins the retry, the row as it is now is returned, not the stale failed one", async () => {
    answerGraph()
    const stale = record({ createState: "failed" })
    const current = record({ createState: "adCreated", metaAdId: "ad_1" })
    mocks.findByIdempotencyKey.mockResolvedValue(stale)
    mocks.claimForRetry.mockResolvedValue(null)
    mocks.findByIdForWorkspace.mockResolvedValue(current)

    const result = await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(result).toBe(current)
    expect(calledActions()).toEqual(["listGrantedPermissions"])
  })

  test("a create of the same key still progressing is returned as it is", async () => {
    answerGraph()
    const running = record({ createState: "campaignCreated" })
    mocks.findByIdempotencyKey.mockResolvedValue(running)
    mocks.claimForRetry.mockResolvedValue(null)
    mocks.findByIdForWorkspace.mockResolvedValue(running)

    expect(
      await partnershipAdService.createDraft({
        ...input,
        idempotencyKey: "key-1",
      }),
    ).toBe(running)
    expect(calledActions()).toEqual(["listGrantedPermissions"])
  })

  test("resumes an unfinished create whose process died, with the ids already created", async () => {
    answerGraph()
    const abandoned = record({
      createState: "campaignCreated",
      metaCampaignId: "camp_1",
    })
    mocks.findByIdempotencyKey.mockResolvedValue(abandoned)
    mocks.claimForRetry.mockResolvedValue(abandoned)

    await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(mocks.claimForRetry).toHaveBeenCalledWith({
      id: "op_1",
      workspaceId: "ws_1",
    })
    expect(calledActions()).toEqual([
      "listGrantedPermissions",
      "createPartnershipAdSet",
      "createPartnershipAdCreative",
      "createMessagingAd",
    ])
  })

  test("a finished ad of the same key is returned without claiming it", async () => {
    answerGraph()
    mocks.findByIdempotencyKey.mockResolvedValue(
      record({ createState: "adCreated", metaAdId: "ad_1" }),
    )

    await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(mocks.claimForRetry).not.toHaveBeenCalled()
  })

  test.each([
    ["post", { contentId: "m_2" }],
    ["budget", { adSet: { ...input.adSet, dailyBudgetMinorUnits: 3000 } }],
    ["ad account", { adAccountId: "act_10" }],
    ["name", { name: "Other" }],
    ["channel", { integrationId: "ig_row_2" }],
  ])("refuses the same key with another %s", async (_what, change) => {
    answerGraph()
    mocks.findByIdempotencyKey.mockResolvedValue(
      record({ createState: "failed" }),
    )

    await expect(
      partnershipAdService.createDraft({
        ...input,
        ...change,
        idempotencyKey: "key-1",
      }),
    ).rejects.toMatchObject({
      code: "partnershipIdempotencyKeyReused",
      httpStatusCode: 409,
    })
    expect(mocks.claimForRetry).not.toHaveBeenCalled()
    expect(mocks.runAction).not.toHaveBeenCalled()
  })

  test("a request that only leaves optional fields out still matches the stored one", async () => {
    answerGraph()
    const done = record({ createState: "adCreated" })
    mocks.findByIdempotencyKey.mockResolvedValue(done)

    await expect(
      partnershipAdService.createDraft({
        ...input,
        campaign: { ...input.campaign, specialAdCategoryCountry: undefined },
        idempotencyKey: "key-1",
      }),
    ).resolves.toBe(done)
  })

  test("a key used by another workspace never matches: the lookup and the insert are per workspace", async () => {
    answerGraph()

    await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(mocks.findByIdempotencyKey).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws_1" }),
    )
    expect(mocks.createPartnership).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws_1", idempotencyKey: "key-1" }),
    )
  })

  test("losing a race on the key resumes the row the other call made", async () => {
    answerGraph()
    const other = record({ createState: "campaignCreated" })
    mocks.createPartnership.mockResolvedValue({
      operation: other,
      isNew: false,
    })
    mocks.claimForRetry.mockResolvedValue(null)
    mocks.findByIdForWorkspace.mockResolvedValue(other)

    expect(
      await partnershipAdService.createDraft({
        ...input,
        idempotencyKey: "key-1",
      }),
    ).toBe(other)
    expect(calledActions()).toEqual([
      "listGrantedPermissions",
      "getAdAccountBusinessId",
      "listPartnershipContent",
      "listGrantedPermissions",
    ])
  })

  test("rethrows any other Meta failure unchanged", async () => {
    const failure = new FacebookAdsException("rate limited", 429, 17)
    answerGraph({ createPartnershipAdSet: failure })

    await expect(partnershipAdService.createDraft(input)).rejects.toBe(failure)
  })
})

describe("partnershipAdService.createDraft — budget in the account currency", () => {
  const withAmount = (dailyBudgetAmount: string) => ({
    ...input,
    adSet: { targeting: input.adSet.targeting, dailyBudgetAmount },
  })
  const budgetSentToMeta = () =>
    mocks.runAction.mock.calls.find(
      ([action]) => action === "createPartnershipAdSet",
    )?.[1].props.dailyBudgetMinorUnits

  test.each([
    ["VND", "50000", 50_000],
    ["USD", "10", 1000],
    ["USD", "10.5", 1050],
    ["JPY", "500", 500],
  ])("%s %s is %i minor units, stored and sent to Meta", async (currency, amount, minor) => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue({ ...readyAccount, currency })

    await partnershipAdService.createDraft(withAmount(amount))

    expect(budgetSentToMeta()).toBe(minor)
    expect(mocks.createPartnership).toHaveBeenCalledWith(
      expect.objectContaining({
        partnershipInput: expect.objectContaining({
          adSet: expect.objectContaining({ dailyBudgetMinorUnits: minor }),
        }),
      }),
    )
    // The currency comes from the cached details; readiness reads fresh.
    const account = {
      workspaceId: "ws_1",
      channel: "instagram",
      integrationId: "ig_row_1",
      adAccountId: "act_9",
    }
    expect(mocks.getAdAccountDetails.mock.calls).toEqual([
      [account],
      [{ ...account, forceRefresh: true }],
    ])
  })

  test("a repeat of an ad already made needs no fresh Meta read, even when Meta is down", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockImplementation(
      (read: { forceRefresh?: boolean }) =>
        read.forceRefresh
          ? Promise.reject(new FacebookAdsException("unavailable", 503, 2))
          : Promise.resolve({ ...readyAccount, currency: "USD" }),
    )
    const done = record({
      createState: "adCreated",
      metaAdId: "ad_1",
      partnershipInput: {
        adAccountId: "act_9",
        contentId: input.contentId,
        campaign: input.campaign,
        adSet: {
          targeting: input.adSet.targeting,
          dailyBudgetMinorUnits: 1000,
        },
      },
    })
    mocks.findByIdempotencyKey.mockResolvedValue(done)

    const result = await partnershipAdService.createDraft({
      ...withAmount("10"),
      idempotencyKey: "key-1",
    })

    expect(result).toBe(done)
    expect(mocks.getAdAccountDetails).not.toHaveBeenCalledWith(
      expect.objectContaining({ forceRefresh: true }),
    )
  })

  test("resuming a failed ad reads the account fresh once", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue({
      ...readyAccount,
      currency: "USD",
    })
    const failed = record({
      createState: "failed",
      metaCampaignId: "camp_1",
      partnershipInput: {
        adAccountId: "act_9",
        contentId: input.contentId,
        campaign: input.campaign,
        adSet: {
          targeting: input.adSet.targeting,
          dailyBudgetMinorUnits: 1000,
        },
      },
    })
    mocks.findByIdempotencyKey.mockResolvedValue(failed)
    mocks.claimForRetry.mockResolvedValue(failed)

    await partnershipAdService.createDraft({
      ...withAmount("10"),
      idempotencyKey: "key-1",
    })

    const freshReads = mocks.getAdAccountDetails.mock.calls.filter(
      ([read]) => read.forceRefresh,
    )
    expect(freshReads).toHaveLength(1)
  })

  test("the amount wins over the minor units when both are sent", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue({
      ...readyAccount,
      currency: "USD",
    })

    await partnershipAdService.createDraft({
      ...input,
      adSet: { ...input.adSet, dailyBudgetAmount: "5" },
    })

    expect(budgetSentToMeta()).toBe(500)
  })

  test("minor units alone are used as sent, without reading the currency", async () => {
    answerGraph()

    await partnershipAdService.createDraft(input)

    expect(budgetSentToMeta()).toBe(2000)
    // Only the readiness check reads the account (fresh); the currency read of `resolveBudget` is skipped.
    expect(mocks.getAdAccountDetails).toHaveBeenCalledTimes(1)
    expect(mocks.getAdAccountDetails).toHaveBeenCalledWith(
      expect.objectContaining({ forceRefresh: true }),
    )
  })

  test("refuses decimals the currency does not have, before anything is created", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue({
      ...readyAccount,
      currency: "VND",
    })

    await expect(
      partnershipAdService.createDraft(withAmount("50000.5")),
    ).rejects.toMatchObject({ code: "partnershipBudgetInvalid" })
    expect(mocks.createPartnership).not.toHaveBeenCalled()
  })

  test("a repeat of the same amount matches the stored request", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue({
      ...readyAccount,
      currency: "USD",
    })
    mocks.findByIdempotencyKey.mockResolvedValue(
      record({
        createState: "adCreated",
        partnershipInput: {
          adAccountId: "act_9",
          contentId: "m_1",
          campaign: input.campaign,
          adSet: { ...input.adSet, dailyBudgetMinorUnits: 1050 },
        },
      }),
    )

    const result = await partnershipAdService.createDraft({
      ...withAmount("10.5"),
      idempotencyKey: "key_1",
    })

    expect(result.createState).toBe("adCreated")
    expect(mocks.createPartnership).not.toHaveBeenCalled()
  })
})

describe("partnershipAdService.listContent", () => {
  test("looks posts up by link or ad code without paging", async () => {
    answerGraph()

    await partnershipAdService.listContent({
      workspaceId: "ws_1",
      integrationId: "ig_row_1",
      adAccountId: "act_9",
      limit: 25,
      permalinks: ["https://www.instagram.com/p/a/"],
    })

    expect(mocks.runAction).toHaveBeenLastCalledWith("listPartnershipContent", {
      ctx,
      props: expect.objectContaining({
        permalinks: ["https://www.instagram.com/p/a/"],
        adCodes: undefined,
      }),
    })
  })

  test("needs the Business Manager that owns the ad account", async () => {
    answerGraph({ getAdAccountBusinessId: null })

    await expect(
      partnershipAdService.listContent({
        workspaceId: "ws_1",
        integrationId: "ig_row_1",
        adAccountId: "act_9",
        limit: 25,
      }),
    ).rejects.toMatchObject({ code: "partnershipBusinessMissing" })
  })

  test("caches the business id of an ad account per connection for a short while", async () => {
    answerGraph()

    await partnershipAdService.listContent({
      workspaceId: "ws_1",
      integrationId: "ig_row_1",
      adAccountId: "act_9",
      limit: 25,
    })

    expect(mocks.withCache).toHaveBeenCalledWith(
      "fb-ads:partnership-business:ws_1:ig_row_1:act_9",
      expect.any(Function),
      { ttl: 300 },
    )
  })

  test("returns Meta's page and asks for a reconnect on a missing permission", async () => {
    answerGraph()
    const request = {
      workspaceId: "ws_1",
      integrationId: "ig_row_1",
      adAccountId: "act_9",
      limit: 25,
    }

    expect(await partnershipAdService.listContent(request)).toEqual(readyPost)

    answerGraph({ listPartnershipContent: missingPermission() })
    await expect(
      partnershipAdService.listContent(request),
    ).rejects.toMatchObject({
      code: "adsReconnectRequired",
      data: { network: "meta" },
    })
  })
})

describe("partnership permission pre-check", () => {
  const listRequest = {
    workspaceId: "ws_1",
    integrationId: "ig_row_1",
    adAccountId: "act_9",
    limit: 25,
  }
  const reconnect = { code: "adsReconnectRequired", data: { network: "meta" } }

  test("listContent asks for a reconnect before any content call when a permission is missing", async () => {
    answerGraph({ listGrantedPermissions: ["business_management"] })

    await expect(
      partnershipAdService.listContent(listRequest),
    ).rejects.toMatchObject(reconnect)
    expect(calledActions()).toEqual(["listGrantedPermissions"])
  })

  test("createDraft asks for a reconnect before any lookup or write when a permission is missing", async () => {
    answerGraph({ listGrantedPermissions: [] })

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      reconnect,
    )
    expect(calledActions()).toEqual(["listGrantedPermissions"])
    expect(mocks.createPartnership).not.toHaveBeenCalled()
  })

  test("goes on to the content call, and warns, when the permissions read fails", async () => {
    answerGraph({
      listGrantedPermissions: new FacebookAdsException("down", 500, 2),
    })

    expect(await partnershipAdService.listContent(listRequest)).toEqual(
      readyPost,
    )
    expect(mocks.warn).toHaveBeenCalledOnce()
  })

  test("a resumed create asks for a reconnect without claiming or writing when a permission is missing", async () => {
    answerGraph({ listGrantedPermissions: [] })
    mocks.findByIdempotencyKey.mockResolvedValue(
      record({ createState: "failed" }),
    )

    await expect(
      partnershipAdService.createDraft({ ...input, idempotencyKey: "key-1" }),
    ).rejects.toMatchObject(reconnect)
    expect(mocks.claimForRetry).not.toHaveBeenCalled()
    expect(calledActions()).toEqual(["listGrantedPermissions"])
  })

  test("retry asks for a reconnect without claiming or writing when a permission is missing", async () => {
    answerGraph({ listGrantedPermissions: [] })

    await expect(
      partnershipAdService.retry(record({ createState: "failed" }) as never),
    ).rejects.toMatchObject(reconnect)
    expect(mocks.claimForRetry).not.toHaveBeenCalled()
    expect(calledActions()).toEqual(["listGrantedPermissions"])
  })
})

describe("partnership ad account readiness", () => {
  const notReady = { code: "adAccountNotReady", httpStatusCode: 422 }
  const noPayment = { ...readyAccount, hasPaymentMethod: false }

  test("createDraft refuses an account without a payment method before storing or creating anything on Meta", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue(noPayment)

    await expect(partnershipAdService.createDraft(input)).rejects.toMatchObject(
      { ...notReady, data: { reason: "noPaymentMethod" } },
    )
    expect(mocks.createPartnership).not.toHaveBeenCalled()
    expect(mocks.updateCreateProgress).not.toHaveBeenCalled()
    expect(calledActions()).not.toContain("createMessagingCampaign")
  })

  test("a resumed create is refused before it claims the failed row", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue(noPayment)
    mocks.findByIdempotencyKey.mockResolvedValue(
      record({ createState: "failed" }),
    )

    await expect(
      partnershipAdService.createDraft({ ...input, idempotencyKey: "key-1" }),
    ).rejects.toMatchObject(notReady)
    expect(mocks.claimForRetry).not.toHaveBeenCalled()
    expect(calledActions()).toEqual(["listGrantedPermissions"])
  })

  test("retry is refused before it claims the failed row", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue({
      ...readyAccount,
      accountStatus: 3,
    })

    await expect(
      partnershipAdService.retry(record({ createState: "failed" }) as never),
    ).rejects.toMatchObject({ ...notReady, data: { reason: "unsettled" } })
    expect(mocks.claimForRetry).not.toHaveBeenCalled()
    expect(calledActions()).toEqual(["listGrantedPermissions"])
  })

  test("an idempotent replay of an ad that already exists does not read the account", async () => {
    answerGraph()
    mocks.getAdAccountDetails.mockResolvedValue(noPayment)
    mocks.findByIdempotencyKey.mockResolvedValue(
      record({ createState: "adCreated" }),
    )

    await partnershipAdService.createDraft({
      ...input,
      idempotencyKey: "key-1",
    })

    expect(mocks.getAdAccountDetails).not.toHaveBeenCalled()
  })
})
