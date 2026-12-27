import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  admitted: true,
  /** When set, the admission decision (a windowed budget) instead of `admitted`. */
  admit: null as
    | null
    | (() =>
        | { admitted: true }
        | { admitted: false; reason: string; retryAfterSeconds: number }),
  smartPlusCalls: 0,
  customerId: "123",
  runAction: vi.fn(),
  advertisers: [{ advertiserId: "adv-1" }] as { advertiserId: string }[],
  /** What a fresh `oauth2/advertiser/get` answers; null = the stored advertisers. */
  listed: null as { advertiserId: string; name: string }[] | null,
  replaceAdvertisers: vi.fn(),
  infoCalls: [] as string[][],
  infoError: null as unknown,
  tiktok: {
    campaigns: [] as unknown[],
    adGroups: [] as unknown[],
    ads: [] as unknown[],
    smartPlusAdById: [] as unknown[],
  },
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/admission", () => ({
  admitBulkRead: () =>
    Promise.resolve(
      state.admit?.() ??
        (state.admitted
          ? { admitted: true }
          : { admitted: false, reason: "budget", retryAfterSeconds: 90 }),
    ),
}))
vi.mock("../src/ads-analytics/google-reporting-access", () => ({
  googleReportingIntegrationOf: () =>
    Promise.resolve({
      integration: {
        id: "int-1",
        customerId: state.customerId,
        loginCustomerId: null,
      },
    }),
  googleReadTokenOf: () =>
    Promise.resolve({
      token: {
        credentialId: "cred",
        accessLevel: "basic",
        developerToken: "dev",
      },
    }),
  googleActionContextOf: () => Promise.resolve({}),
}))
vi.mock("../src/ads-analytics/google-read-failure", () => ({
  failureOfGoogleRead: () => undefined,
}))
vi.mock("@chatbotx.io/integration-google-ads", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  integration: { runAction: state.runAction },
}))
vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: {
    readReportingAccess: () =>
      Promise.resolve({
        kind: "connected",
        row: {
          id: "conn-1",
          auth: { ciphertext: "grant-1" },
          advertisers: state.advertisers,
        },
        accessToken: "token",
        appId: "app",
        secret: "secret",
      }),
    replaceAdvertisersOfGrant: state.replaceAdvertisers,
  },
}))
vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: {
    getAdAccountSelection: () => Promise.resolve({ meta: null, tiktok: null }),
  },
}))
vi.mock("../src/ads-analytics/tiktok-reporting-access", () => ({
  MAX_PAGES: 50,
  failureOfTiktokRead: () =>
    Promise.resolve({ state: "unavailable", reason: "providerUnavailable" }),
}))
vi.mock("@chatbotx.io/integration-tiktok-ads", async (importOriginal) => {
  const page = (items: unknown[]) => Promise.resolve({ items, totalPage: 1 })
  return {
    ...(await importOriginal<object>()),
    listAdvertisers: () =>
      Promise.resolve(
        state.listed ??
          state.advertisers.map((entry) => ({
            advertiserId: entry.advertiserId,
            name: entry.advertiserId,
          })),
      ),
    getAdvertiserInfo: (_token: string, ids: string[]) => {
      state.infoCalls.push(ids)
      if (state.infoError) {
        return Promise.reject(state.infoError)
      }
      return Promise.resolve(
        ids.map((id) => ({
          advertiserId: id,
          name: id,
          currency: "USD",
          timezone: "UTC",
          status: id === "adv-0" ? "STATUS_LIMIT" : "STATUS_ENABLE",
        })),
      )
    },
    listCampaignsPage: () => page(state.tiktok.campaigns),
    listAdGroupsPage: () => page(state.tiktok.adGroups),
    listAdsPage: () => page(state.tiktok.ads),
    listSmartPlusAdsByIds: () => {
      state.smartPlusCalls += 1
      return Promise.resolve(state.tiktok.smartPlusAdById)
    },
  }
})

const { googleInventoryAdapter } = await import(
  "../src/ads-sync/adapters/google"
)
const { tiktokInventoryAdapter } = await import(
  "../src/ads-sync/adapters/tiktok"
)
const { TiktokAdsException } = await import(
  "@chatbotx.io/integration-tiktok-ads"
)

const inventoryReadInput = {
  workspaceId: "w1",
  credentialId: "cred-own",
  accountKey: "123",
  currency: "USD",
  timezone: "America/New_York",
  jobClass: "inventory",
  access: [],
  heartbeat: () => Promise.resolve(),
} as const

const googleEntity = (over: Record<string, unknown>) => ({
  level: "campaign",
  id: "1",
  name: "n",
  adId: null,
  adType: null,
  campaignId: "1",
  campaignName: "c",
  channelType: "SEARCH",
  adGroupId: null,
  adGroupName: null,
  status: "ENABLED",
  budget: null,
  primaryStatus: "ELIGIBLE",
  primaryStatusReasons: [],
  startDateTime: null,
  endDateTime: null,
  approvalStatus: null,
  reviewStatus: null,
  ...over,
})

beforeEach(() => {
  vi.useRealTimers()
  state.listed = null
  state.replaceAdvertisers.mockReset()
  state.admitted = true
  state.admit = null
  state.smartPlusCalls = 0
  state.customerId = "123"
  state.advertisers = [{ advertiserId: "adv-1" }]
  state.infoCalls = []
  state.infoError = null
  state.runAction.mockReset()
  state.tiktok = { campaigns: [], adGroups: [], ads: [], smartPlusAdById: [] }
})

describe("Google inventory adapter", () => {
  test("scheduled inventory is planned against the cap minus the accelerator's slice, and gets the slice back while the accelerator is off", async () => {
    vi.stubEnv("ADS_CHANGE_FEED_ENABLED", "true")
    expect(await googleInventoryAdapter.inventoryDailyBudget("w1", 1)).toBe(480)
    vi.stubEnv("ADS_CHANGE_FEED_ENABLED", "false")
    expect(await googleInventoryAdapter.inventoryDailyBudget("w1", 1)).toBe(600)
    vi.unstubAllEnvs()
  })

  test("keeps the serving status, its reasons and the ad's policy and review status", async () => {
    state.runAction.mockImplementation(
      (_name: string, call: { props: { level: string } }) =>
        Promise.resolve(
          {
            campaign: [
              googleEntity({
                primaryStatus: "NOT_ELIGIBLE",
                primaryStatusReasons: ["HAS_ADS_DISAPPROVED"],
                budget: {
                  period: "DAILY",
                  amountMicros: 12_500_000,
                  totalAmountMicros: null,
                },
              }),
            ],
            adGroup: [
              googleEntity({ level: "adGroup", id: "g1", adGroupId: "g1" }),
            ],
            ad: [
              googleEntity({
                level: "ad",
                id: "g1~a1",
                adId: "a1",
                adGroupId: "g1",
                primaryStatus: "PAUSED",
                primaryStatusReasons: ["AD_GROUP_PAUSED"],
                approvalStatus: "DISAPPROVED",
              }),
              googleEntity({
                level: "ad",
                id: "g1~a2",
                adId: "a2",
                adGroupId: "g1",
                primaryStatus: "PAUSED",
                primaryStatusReasons: ["AD_GROUP_PAUSED"],
                approvalStatus: "APPROVED",
              }),
            ],
          }[call.props.level],
        ),
    )
    const read = await googleInventoryAdapter.readInventory(inventoryReadInput)
    if (read.outcome === "failed") {
      throw new Error("expected a read")
    }
    expect(read.outcome).toBe("complete")
    expect(read.campaigns[0]).toMatchObject({
      status: "withIssues",
      statusReasons: ["HAS_ADS_DISAPPROVED"],
      dailyBudget: "12.500000",
    })
    expect(read.ads[0]).toMatchObject({
      key: "g1~a1",
      status: "rejected",
      reviewStatus: "DISAPPROVED",
      adSetKey: "g1",
    })
    // An approved ad in a paused ad group is paused, not active.
    expect(read.ads[1]).toMatchObject({
      key: "g1~a2",
      status: "paused",
      statusReasons: ["AD_GROUP_PAUSED"],
    })
  })

  test("keeps the campaign's dates in the account's time zone and the budget's identity; no dates stays unknown", async () => {
    state.runAction.mockImplementation(
      (_name: string, call: { props: { level: string } }) =>
        Promise.resolve(
          {
            campaign: [
              googleEntity({
                id: "1",
                startDateTime: "2026-12-01 00:00:00",
                endDateTime: "2026-12-31 23:59:59",
                budget: {
                  id: "555",
                  period: "DAILY",
                  amountMicros: 12_500_000,
                  totalAmountMicros: null,
                  explicitlyShared: true,
                  referenceCount: 3,
                },
              }),
              googleEntity({
                id: "2",
                startDateTime: "not a date",
                budget: {
                  id: "556",
                  period: "DAILY",
                  amountMicros: 1_000_000,
                  totalAmountMicros: null,
                  explicitlyShared: false,
                  referenceCount: 1,
                },
              }),
              googleEntity({ id: "3" }),
            ],
            adGroup: [],
            ad: [],
          }[call.props.level],
        ),
    )
    const read = await googleInventoryAdapter.readInventory(inventoryReadInput)
    if (read.outcome === "failed") {
      throw new Error("expected a read")
    }
    // New York is UTC-5 in December.
    expect(read.campaigns[0]).toMatchObject({
      startAt: new Date("2026-12-01T05:00:00Z"),
      endAt: new Date("2027-01-01T04:59:59Z"),
      budgetKey: "555",
      isBudgetShared: true,
      budgetReferenceCount: 3,
    })
    expect(read.campaigns[1]).toMatchObject({
      startAt: null,
      endAt: null,
      isBudgetShared: false,
    })
    expect(read.campaigns[2]).toMatchObject({
      startAt: null,
      endAt: null,
      budgetKey: null,
      isBudgetShared: null,
      budgetReferenceCount: null,
    })
    expect(read.unreadFields.campaign).toEqual(["spendCap", "bidStrategy"])
  })

  test("without a known time zone the dates are unknown, not guessed in UTC", async () => {
    state.runAction.mockImplementation(
      (_name: string, call: { props: { level: string } }) =>
        Promise.resolve(
          {
            campaign: [googleEntity({ startDateTime: "2026-12-01 00:00:00" })],
            adGroup: [],
            ad: [],
          }[call.props.level],
        ),
    )
    const read = await googleInventoryAdapter.readInventory({
      ...inventoryReadInput,
      timezone: null,
    })
    if (read.outcome === "failed") {
      throw new Error("expected a read")
    }
    expect(read.campaigns[0]?.startAt).toBeNull()
    const invalid = await googleInventoryAdapter.readInventory({
      ...inventoryReadInput,
      timezone: "Not/AZone",
    })
    if (invalid.outcome === "failed") {
      throw new Error("expected a read")
    }
    expect(invalid.campaigns[0]?.startAt).toBeNull()
  })

  test("a job for another customer than the connection's fails and reads nothing (stale job)", async () => {
    state.customerId = "999"
    const read = await googleInventoryAdapter.readInventory(inventoryReadInput)
    expect(read).toEqual({
      outcome: "failed",
      failure: { category: "permission" },
    })
    expect(state.runAction).not.toHaveBeenCalled()
  })

  test("a customer id written with dashes is the same customer", async () => {
    state.customerId = "123-456-7890"
    state.runAction.mockResolvedValue([])
    const read = await googleInventoryAdapter.readInventory({
      ...inventoryReadInput,
      accountKey: "1234567890",
    })
    expect(read.outcome).toBe("complete")
  })

  test("a level over the row bound is a cut read, never a complete one", async () => {
    state.runAction.mockImplementation(() =>
      Promise.resolve(
        Array.from({ length: 10_001 }, (_, i) =>
          googleEntity({ id: String(i), campaignId: String(i) }),
        ),
      ),
    )
    const read = await googleInventoryAdapter.readInventory(inventoryReadInput)
    expect(read).toMatchObject({ outcome: "partial" })
  })

  test("a closed budget gate is later, with nothing read", async () => {
    state.admitted = false
    const read = await googleInventoryAdapter.readInventory(inventoryReadInput)
    expect(read).toEqual({
      outcome: "failed",
      failure: {
        category: "throttled",
        retryAfterSeconds: 90,
        waitReason: "budget",
      },
    })
    expect(state.runAction).not.toHaveBeenCalled()
  })

  test("the customer's SUSPENDED status is an account that cannot serve", async () => {
    state.runAction.mockResolvedValue({
      id: "123",
      name: "Shop",
      currencyCode: "USD",
      timeZone: "UTC",
      status: "SUSPENDED",
    })
    const accounts = await googleInventoryAdapter.readAccounts({
      workspaceId: "w1",
      credentialId: "cred-own",
      jobClass: "inventory",
      heartbeat: () => Promise.resolve(),
    })
    expect(accounts.accounts[0]).toMatchObject({
      status: "disabled",
      providerStatus: "SUSPENDED",
    })
  })
})

describe("TikTok inventory adapter", () => {
  test("an Upgraded Smart+ ad is one row keyed by its ad, creative ids kept as aliases", async () => {
    state.tiktok.ads = [
      {
        adId: "creative-1",
        adIdV2: null,
        smartPlusAdId: "sp-1",
        name: "creative name",
        campaignId: "c1",
        adGroupId: "g1",
        automationType: "UPGRADED_SMART_PLUS_CREATIVE",
        operationStatus: "ENABLE",
        secondaryStatus: "AD_STATUS_DELIVERY_OK",
      },
      {
        adId: "creative-2",
        adIdV2: null,
        smartPlusAdId: "sp-1",
        name: "creative two",
        campaignId: "c1",
        adGroupId: "g1",
        automationType: "UPGRADED_SMART_PLUS_CREATIVE",
        operationStatus: "ENABLE",
        secondaryStatus: "AD_STATUS_DELIVERY_OK",
      },
      {
        adId: "plain-1",
        adIdV2: "v2-1",
        smartPlusAdId: null,
        name: "plain",
        campaignId: "c1",
        adGroupId: "g1",
        automationType: "MANUAL",
        operationStatus: "DISABLE",
        secondaryStatus: "AD_STATUS_DISABLE",
      },
      {
        adId: "blocked-1",
        adIdV2: "v2-2",
        smartPlusAdId: null,
        name: "no balance",
        campaignId: "c1",
        adGroupId: "g1",
        automationType: "MANUAL",
        operationStatus: "ENABLE",
        secondaryStatus: "AD_STATUS_BALANCE_EXCEED",
      },
    ]
    state.tiktok.smartPlusAdById = [
      {
        smartPlusAdId: "sp-1",
        name: "the ad's own name",
        operationStatus: "ENABLE",
        secondaryStatus: "AD_STATUS_DELIVERY_OK",
      },
    ]
    const read = await tiktokInventoryAdapter.readInventory(inventoryReadInput)
    if (read.outcome === "failed") {
      throw new Error("expected a read")
    }
    const adRowByKey = new Map(read.ads.map((entry) => [entry.key, entry]))
    expect([...adRowByKey.keys()].sort()).toEqual(["sp-1", "v2-1", "v2-2"])
    expect(adRowByKey.get("sp-1")).toMatchObject({
      name: "the ad's own name",
      status: "active",
    })
    expect([...(adRowByKey.get("sp-1")?.aliasKeys ?? [])].sort()).toEqual([
      "creative-1",
      "creative-2",
    ])
    expect(adRowByKey.get("v2-1")).toMatchObject({
      status: "paused",
      aliasKeys: ["plain-1"],
    })
    // The switch is ON but the account has no balance: not active.
    expect(adRowByKey.get("v2-2")).toMatchObject({ status: "withIssues" })
  })

  test("the objective is the campaign's objective_type, never its automation type", async () => {
    state.tiktok.campaigns = [
      {
        id: "c1",
        name: "c",
        operationStatus: "ENABLE",
        secondaryStatus: "CAMPAIGN_STATUS_ENABLE",
        automationType: "UPGRADED_SMART_PLUS",
        objectiveType: "WEB_CONVERSIONS",
        budget: null,
      },
      {
        id: "c2",
        name: "c",
        operationStatus: "ENABLE",
        secondaryStatus: "CAMPAIGN_STATUS_ENABLE",
        automationType: "MANUAL",
        objectiveType: null,
        budget: null,
      },
    ]
    const read = await tiktokInventoryAdapter.readInventory(inventoryReadInput)
    expect(read).toMatchObject({
      campaigns: [
        { key: "c1", objective: "WEB_CONVERSIONS", status: "active" },
        { key: "c2", objective: null },
      ],
    })
  })

  test("a deleted object (STATUS_ALL lists it) reads as deleted", async () => {
    state.tiktok.campaigns = [
      {
        id: "c1",
        name: "gone",
        operationStatus: "DISABLE",
        secondaryStatus: "CAMPAIGN_STATUS_DELETE",
        automationType: null,
        budget: null,
      },
    ]
    const read = await tiktokInventoryAdapter.readInventory(inventoryReadInput)
    expect(read).toMatchObject({
      campaigns: [{ key: "c1", status: "deleted" }],
    })
  })

  test("a closed budget gate fails the read as throttled and returns no partial data", async () => {
    state.admitted = false
    const read = await tiktokInventoryAdapter.readInventory(inventoryReadInput)
    expect(read).toEqual({
      outcome: "failed",
      failure: {
        category: "throttled",
        retryAfterSeconds: 90,
        waitReason: "budget",
      },
    })
  })

  test("an account needing more requests than one minute's workspace allowance waits for the next window and completes (no endless postponed retry)", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-25T10:00:30Z") })
    // 8,000 Upgraded Smart+ ads: 3 list pages + 80 enrichment calls of 100 ids, over the 75 a minute one workspace may send.
    state.tiktok.ads = Array.from({ length: 8000 }, (_, index) => ({
      adId: `creative-${index}`,
      adIdV2: null,
      smartPlusAdId: `sp-${index}`,
      name: "creative",
      campaignId: "c1",
      adGroupId: "g1",
      automationType: "UPGRADED_SMART_PLUS_CREATIVE",
      operationStatus: "ENABLE",
      secondaryStatus: "AD_STATUS_DELIVERY_OK",
    }))
    const operationsByMinute = new Map<number, number>()
    let refusals = 0
    state.admit = () => {
      const minuteIndex = Math.floor(Date.now() / 60_000)
      const operationsInMinute = (operationsByMinute.get(minuteIndex) ?? 0) + 1
      if (operationsInMinute > 75) {
        refusals += 1
        return {
          admitted: false,
          reason: "budget",
          retryAfterSeconds: Math.ceil(
            ((minuteIndex + 1) * 60_000 - Date.now()) / 1000,
          ),
        }
      }
      operationsByMinute.set(minuteIndex, operationsInMinute)
      return { admitted: true }
    }
    const heartbeat = vi.fn(() => Promise.resolve())
    const inventoryReadPromise = tiktokInventoryAdapter.readInventory({
      ...inventoryReadInput,
      heartbeat,
    })
    await vi.runAllTimersAsync()
    const read = await inventoryReadPromise
    expect(read.outcome).toBe("complete")
    expect(read.outcome === "complete" && read.ads).toHaveLength(8000)
    expect(state.smartPlusCalls).toBe(80)
    expect(refusals).toBe(1)
    // The claim is renewed after the wait, not only before each request.
    expect(heartbeat.mock.calls.length).toBeGreaterThan(83)
  })

  test("a refusal longer than a window is not waited out: the pass is postponed at once", async () => {
    state.admit = () => ({
      admitted: false,
      reason: "providerThrottled",
      retryAfterSeconds: 300,
    })
    const read = await tiktokInventoryAdapter.readInventory(inventoryReadInput)
    expect(read).toEqual({
      outcome: "failed",
      failure: {
        category: "throttled",
        retryAfterSeconds: 300,
        waitReason: "providerThrottled",
      },
    })
  })

  test("advertiser/info goes in batches of 20 and the advertiser's own status is read", async () => {
    state.advertisers = Array.from({ length: 45 }, (_, i) => ({
      advertiserId: `adv-${i}`,
    }))
    const accounts = await tiktokInventoryAdapter.readAccounts({
      workspaceId: "w1",
      credentialId: "cred-own",
      jobClass: "inventory",
      heartbeat: () => Promise.resolve(),
    })
    expect(state.infoCalls.map((ids) => ids.length)).toEqual([20, 20, 5])
    expect(accounts.accounts).toHaveLength(45)
    expect(accounts.accounts[0]).toMatchObject({
      status: "disabled",
      providerStatus: "STATUS_LIMIT",
    })
    expect(accounts.accounts[1]).toMatchObject({ status: "active" })
    expect(accounts.isComplete).toBe(true)
  })

  test("a parameter error (40002) is permanent, not a temporary outage", async () => {
    state.infoError = new TiktokAdsException("Parameter error", 40_002, "req")
    const accounts = await tiktokInventoryAdapter.readAccounts({
      workspaceId: "w1",
      credentialId: "cred-own",
      jobClass: "inventory",
      heartbeat: () => Promise.resolve(),
    })
    expect(accounts.failure).toEqual({ category: "invalidRequest" })
    expect(accounts.isComplete).toBe(false)
  })

  test("a rediscovery lists the token's advertisers afresh: one shared since the connect appears and is stored, bound to the grant it was read with", async () => {
    state.advertisers = [{ advertiserId: "adv-1" }]
    state.listed = [
      { advertiserId: "adv-1", name: "Shop A" },
      { advertiserId: "adv-new", name: "Shop New" },
    ]
    const accounts = await tiktokInventoryAdapter.readAccounts({
      workspaceId: "w1",
      credentialId: "cred-own",
      jobClass: "inventory",
      heartbeat: () => Promise.resolve(),
    })
    expect(accounts.accounts.map((account) => account.accountKey)).toEqual([
      "adv-1",
      "adv-new",
    ])
    // Nothing is stored while reading: discovery writes it under its claim.
    expect(state.replaceAdvertisers).not.toHaveBeenCalled()
    const tx = {} as Parameters<NonNullable<typeof accounts.writeConnection>>[0]
    state.replaceAdvertisers.mockResolvedValueOnce(false)
    expect(await accounts.writeConnection?.(tx)).toBe(false)
    expect(state.replaceAdvertisers).toHaveBeenCalledWith(
      {
        workspaceId: "w1",
        connectionId: "conn-1",
        expectedAuth: { ciphertext: "grant-1" },
        advertisers: state.listed,
      },
      tx,
    )
    state.listed = null
  })
})
