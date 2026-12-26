import type {
  GoogleAdsChangeStatusRow,
  GoogleAdsInventoryEntity,
  GoogleAdsInventoryFilter,
} from "@chatbotx.io/integration-google-ads"
import { beforeEach, describe, expect, test, vi } from "vitest"

type FakeEntity = GoogleAdsInventoryEntity & { budgetName?: string }

const state = vi.hoisted(() => ({
  admit: (() => ({ admitted: true })) as () =>
    | { admitted: true }
    | { admitted: false; reason: string; retryAfterSeconds: number },
  customerId: "1234567890",
  /** What the account holds now (the fake network). */
  campaigns: [] as unknown[],
  adGroups: [] as unknown[],
  ads: [] as unknown[],
  /** `change_status` answers per call, in order; a function answers by window. */
  changeRows: null as
    | null
    | ((window: { from: string; to: string }) => unknown[]),
  /** Every request the poll sent: name, rows it streamed. */
  requests: [] as { name: string; rows: number; filter?: unknown }[],
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/admission", () => ({
  admitBulkRead: () => Promise.resolve(state.admit()),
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

const RESOURCE_COLLECTION_BY_LEVEL: Record<string, string> = {
  ad: "adGroupAds",
  adGroup: "adGroups",
  campaign: "campaigns",
}

const FILTERS: Record<
  GoogleAdsInventoryFilter["by"],
  (entity: FakeEntity, values: string[], level: string) => boolean
> = {
  campaignId: (entity, values) => values.includes(entity.campaignId),
  adGroupId: (entity, values) => values.includes(entity.adGroupId ?? "-"),
  resourceName: (entity, values, level) =>
    values.includes(
      `customers/1234567890/${RESOURCE_COLLECTION_BY_LEVEL[level]}/${entity.id}`,
    ),
  campaignBudget: (entity, values) => values.includes(entity.budgetName ?? "-"),
}

const levelEntities = (level: string) =>
  ({
    campaign: state.campaigns,
    adGroup: state.adGroups,
    ad: state.ads,
  })[level] as FakeEntity[]

vi.mock("@chatbotx.io/integration-google-ads", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  integration: {
    runAction: (
      name: string,
      call: {
        props: {
          level: string
          filter?: GoogleAdsInventoryFilter
          from: string
          to: string
        }
      },
    ) => {
      if (name === "getChangeStatus") {
        const rows = state.changeRows?.(call.props) ?? []
        state.requests.push({ name, rows: rows.length })
        return Promise.resolve(rows)
      }
      const { level, filter } = call.props
      const rows = filter
        ? levelEntities(level).filter((entity) =>
            FILTERS[filter.by](entity, filter.values, level),
          )
        : levelEntities(level)
      state.requests.push({ name, rows: rows.length, filter })
      return Promise.resolve(rows)
    },
  },
}))

const { readChangedInventory } = await import(
  "../src/ads-sync/adapters/google-changes"
)
const { googleInventoryAdapter } = await import(
  "../src/ads-sync/adapters/google"
)

const C = "customers/1234567890"
const entity = (over: Partial<FakeEntity>): FakeEntity => ({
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
  approvalStatus: null,
  reviewStatus: null,
  ...over,
})
const change = (
  over: Partial<GoogleAdsChangeStatusRow>,
): GoogleAdsChangeStatusRow => ({
  resourceType: "CAMPAIGN",
  resourceStatus: "CHANGED",
  campaign: null,
  adGroup: null,
  adGroupAd: null,
  campaignBudget: null,
  ...over,
})

/** The measured account: `campaigns` campaigns, each with `adGroupsPerCampaign` ad groups and `adsPerAdGroup` ads. */
function seedAccount(shape: {
  campaigns: number
  adGroupsPerCampaign: number
  adsPerAdGroup: number
  sharedBudgetOf?: number
}) {
  state.campaigns = []
  state.adGroups = []
  state.ads = []
  for (let c = 1; c <= shape.campaigns; c += 1) {
    state.campaigns.push(
      entity({
        id: `${c}`,
        campaignId: `${c}`,
        budgetName:
          c <= (shape.sharedBudgetOf ?? 0)
            ? `${C}/campaignBudgets/900`
            : `${C}/campaignBudgets/${1000 + c}`,
      }),
    )
    for (let g = 1; g <= shape.adGroupsPerCampaign; g += 1) {
      const adGroupId = `${c}${String(g).padStart(3, "0")}`
      state.adGroups.push(
        entity({
          level: "adGroup",
          id: adGroupId,
          campaignId: `${c}`,
          adGroupId,
        }),
      )
      for (let a = 1; a <= shape.adsPerAdGroup; a += 1) {
        state.ads.push(
          entity({
            level: "ad",
            id: `${adGroupId}~${a}`,
            adId: `${a}`,
            campaignId: `${c}`,
            adGroupId,
          }),
        )
      }
    }
  }
}

const poll = (overrides: { timeZone?: string } = {}) =>
  readChangedInventory({
    workspaceId: "w1",
    credentialId: "cred-own",
    accountKey: "1234567890",
    currency: "USD",
    timeZone: overrides.timeZone ?? "Asia/Ho_Chi_Minh",
    window: {
      from: new Date("2026-12-01T10:00:00Z"),
      to: new Date("2026-12-01T10:30:00Z"),
    },
    heartbeat: () => Promise.resolve(),
  })

const names = () => state.requests.map((request) => request.name)
const streamedRows = () =>
  state.requests.reduce((sum, request) => sum + request.rows, 0)

beforeEach(() => {
  state.admit = () => ({ admitted: true })
  state.customerId = "1234567890"
  state.changeRows = null
  state.requests = []
  seedAccount({ campaigns: 20, adGroupsPerCampaign: 5, adsPerAdGroup: 4 })
})

describe("the Google change poll", () => {
  test("nothing changed: one request, no targeted read", async () => {
    const read = await poll()
    expect(read).toMatchObject({
      outcome: "read",
      changedCount: 0,
      needsReconcile: false,
      requestCount: 1,
    })
    expect(names()).toEqual(["getChangeStatus"])
  })

  test("a changed ad: that ad, its ad group and its campaign are read again, by name", async () => {
    state.changeRows = () => [
      change({
        resourceType: "AD_GROUP_AD",
        adGroupAd: `${C}/adGroupAds/1001~1`,
        adGroup: `${C}/adGroups/1001`,
        campaign: `${C}/campaigns/1`,
      }),
    ]
    const read = await poll()
    if (read.outcome !== "read") {
      throw new Error("expected a read")
    }
    expect(read.ads.map((ad) => ad.key)).toEqual(["1001~1"])
    expect(read.adSets.map((adSet) => adSet.key)).toEqual(["1001"])
    expect(read.campaigns.map((campaign) => campaign.key)).toEqual(["1"])
    expect(read.requestCount).toBe(4)
  })

  test("a changed campaign: it and all its ad groups and ads (their serving status folds in the campaign)", async () => {
    state.changeRows = () => [change({ campaign: `${C}/campaigns/2` })]
    const read = await poll()
    if (read.outcome !== "read") {
      throw new Error("expected a read")
    }
    expect(read.campaigns.map((campaign) => campaign.key)).toEqual(["2"])
    expect(read.adSets).toHaveLength(5)
    expect(read.ads).toHaveLength(20)
  })

  test("a changed ad group: it and its ads, and the campaign above it", async () => {
    state.changeRows = () => [
      change({
        resourceType: "AD_GROUP",
        adGroup: `${C}/adGroups/3002`,
        campaign: `${C}/campaigns/3`,
      }),
    ]
    const read = await poll()
    if (read.outcome !== "read") {
      throw new Error("expected a read")
    }
    expect(read.adSets.map((adSet) => adSet.key)).toEqual(["3002"])
    expect(read.ads).toHaveLength(4)
    expect(read.campaigns.map((campaign) => campaign.key)).toEqual(["3"])
  })

  test("a changed shared budget: every campaign that uses it, not only the one that was edited", async () => {
    seedAccount({
      campaigns: 20,
      adGroupsPerCampaign: 1,
      adsPerAdGroup: 1,
      sharedBudgetOf: 7,
    })
    state.changeRows = () => [
      change({
        resourceType: "CAMPAIGN_BUDGET",
        campaignBudget: `${C}/campaignBudgets/900`,
      }),
    ]
    const read = await poll()
    if (read.outcome !== "read") {
      throw new Error("expected a read")
    }
    expect(read.campaigns.map((campaign) => campaign.key).sort()).toEqual(
      ["1", "2", "3", "4", "5", "6", "7"].sort(),
    )
  })

  test("a removed ad is reported removed and not read; its ad group is read for its new state", async () => {
    state.changeRows = () => [
      change({
        resourceType: "AD_GROUP_AD",
        resourceStatus: "REMOVED",
        adGroupAd: `${C}/adGroupAds/1001~1`,
        campaign: `${C}/campaigns/1`,
      }),
    ]
    const read = await poll()
    if (read.outcome !== "read") {
      throw new Error("expected a read")
    }
    expect(read.removed.adKeys).toEqual(["1001~1"])
    expect(read.ads).toEqual([])
    expect(read.adSets.map((adSet) => adSet.key)).toEqual(["1001"])
  })

  test("a list that comes back full is halved, each half read, and the window is not reconciled when the halves fit", async () => {
    const full = Array.from({ length: 10_000 }, (_, index) =>
      change({ campaign: `${C}/campaigns/${(index % 20) + 1}` }),
    )
    state.changeRows = (window) =>
      window.to === "2026-12-01 17:30:00" &&
      window.from === "2026-12-01 17:00:00"
        ? full
        : [change({ campaign: `${C}/campaigns/1` })]
    const read = await poll()
    expect(read).toMatchObject({ outcome: "read", needsReconcile: false })
    expect(names().filter((name) => name === "getChangeStatus")).toHaveLength(3)
  })

  test("a list that stays full at the finest cut asks for a reconcile instead of calling the window done", async () => {
    state.changeRows = () =>
      Array.from({ length: 10_000 }, () =>
        change({ campaign: `${C}/campaigns/1` }),
      )
    const read = await poll()
    expect(read).toMatchObject({ outcome: "read", needsReconcile: true })
    // 1 + 2 + 4 + 8 lists: the split stops at depth 3.
    expect(names().filter((name) => name === "getChangeStatus")).toHaveLength(
      15,
    )
  })

  test("a resource the window named that its targeted read did not return is a reconcile, never silently covered", async () => {
    state.changeRows = () => [
      change({
        resourceType: "AD_GROUP_AD",
        adGroupAd: `${C}/adGroupAds/1001~99`,
        adGroup: `${C}/adGroups/1001`,
        campaign: `${C}/campaigns/1`,
      }),
    ]
    const read = await poll()
    expect(read).toMatchObject({ outcome: "read", needsReconcile: true })
  })

  test("a campaign whose subtree is larger than one read can hold asks for a reconcile", async () => {
    seedAccount({ campaigns: 30, adGroupsPerCampaign: 1, adsPerAdGroup: 450 })
    state.changeRows = () =>
      Array.from({ length: 30 }, (_, index) =>
        change({ campaign: `${C}/campaigns/${index + 1}` }),
      )
    const read = await poll()
    expect(read).toMatchObject({ outcome: "read", needsReconcile: true })
  })

  test("a closed gate postpones the poll as 'throttled', never a failure", async () => {
    state.admit = () => ({
      admitted: false,
      reason: "budget",
      retryAfterSeconds: 120,
    })
    expect(await poll()).toEqual({
      outcome: "failed",
      failure: {
        category: "throttled",
        retryAfterSeconds: 120,
        waitReason: "budget",
      },
    })
    expect(names()).toEqual([])
  })

  test("the connection reads one customer: another account's poll writes nothing", async () => {
    state.customerId = "999"
    expect(await poll()).toEqual({
      outcome: "failed",
      failure: { category: "permission" },
    })
  })
})

describe("measured: a poll against a full inventory pass (SearchStream operations and rows)", () => {
  /** The real inventory adapter's full pass against the same fake network. */
  const measureFullPass = async () => {
    state.requests = []
    await googleInventoryAdapter.readInventory({
      workspaceId: "w1",
      credentialId: "cred-own",
      accountKey: "1234567890",
      currency: "USD",
      jobClass: "inventory",
      access: [],
      heartbeat: () => Promise.resolve(),
    })
    const cost = { operations: state.requests.length, rows: streamedRows() }
    state.requests = []
    return cost
  }

  test("average account (561 entities): an idle poll is 1 operation and 0 entity rows; a changed ad costs 4 operations and 3 rows; a full pass is 3 operations and 561 rows", async () => {
    seedAccount({ campaigns: 11, adGroupsPerCampaign: 5, adsPerAdGroup: 9 })
    expect(await measureFullPass()).toEqual({
      operations: 3,
      rows: 11 + 55 + 495,
    })
    await poll()
    expect({ operations: state.requests.length, rows: streamedRows() }).toEqual(
      {
        operations: 1,
        rows: 0,
      },
    )
    state.requests = []
    state.changeRows = () => [
      change({
        resourceType: "AD_GROUP_AD",
        adGroupAd: `${C}/adGroupAds/1001~1`,
        adGroup: `${C}/adGroups/1001`,
        campaign: `${C}/campaigns/1`,
      }),
    ]
    await poll()
    // 1 change list (1 row) + ad + ad group + campaign (1 row each).
    expect({ operations: state.requests.length, rows: streamedRows() }).toEqual(
      {
        operations: 4,
        rows: 4,
      },
    )
  })

  test("large account (2,000 campaigns, 10,000 ad groups, 10,000 ads): a changed ad still costs 4 operations and a few rows; a full pass streams every row", async () => {
    seedAccount({ campaigns: 2000, adGroupsPerCampaign: 5, adsPerAdGroup: 1 })
    expect(await measureFullPass()).toEqual({ operations: 3, rows: 22_000 })
    state.changeRows = () => [
      change({
        resourceType: "AD_GROUP_AD",
        adGroupAd: `${C}/adGroupAds/1001~1`,
        adGroup: `${C}/adGroups/1001`,
        campaign: `${C}/campaigns/1`,
      }),
    ]
    await poll()
    expect({ operations: state.requests.length, rows: streamedRows() }).toEqual(
      {
        operations: 4,
        rows: 4,
      },
    )
  })

  test("a changed campaign of a large account is bounded by its own subtree, not the account", async () => {
    seedAccount({ campaigns: 2000, adGroupsPerCampaign: 5, adsPerAdGroup: 1 })
    state.changeRows = () => [change({ campaign: `${C}/campaigns/5` })]
    await poll()
    // list + ads + ad groups + campaign; rows: 1 change + 5 ads + 5 ad groups + 1 campaign.
    expect({ operations: state.requests.length, rows: streamedRows() }).toEqual(
      {
        operations: 4,
        rows: 12,
      },
    )
  })
})
