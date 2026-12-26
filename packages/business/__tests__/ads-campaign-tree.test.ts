import type { TreeEntityRow } from "@chatbotx.io/database/repositories"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listLevel: vi.fn(),
  countChildren: vi.fn(),
  listTreeAccounts: vi.fn(),
  selection: vi.fn(),
  hiddenFeatures: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingTreeRepository: {
    listLevel: mocks.listLevel,
    countChildren: mocks.countChildren,
    listTreeAccounts: mocks.listTreeAccounts,
  },
}))
vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: { getAdAccountSelection: mocks.selection },
}))
vi.mock("../src/ads-analytics/network-visibility", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/ads-analytics/network-visibility")
  >()),
  resolveWorkspaceHiddenFeatures: mocks.hiddenFeatures,
}))

const { adsCampaignTreeService } = await import(
  "../src/ads-campaign-tree/service"
)
const { listCampaignTreeInputSchema } = await import(
  "../src/ads-campaign-tree/schema"
)

const input = (over: Record<string, unknown> = {}) => ({
  ...listCampaignTreeInputSchema.parse(over),
  workspaceId: "w1",
})

const row = (over: Partial<TreeEntityRow> = {}): TreeEntityRow => ({
  id: "10",
  key: "c1",
  level: "campaign",
  network: "meta",
  name: "Summer",
  status: "active",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  providerStatus: null,
  statusReasons: [],
  reviewStatus: null,
  tombstonedAt: null,
  lastSeenAt: new Date("2026-12-20T10:00:00Z"),
  providerCreatedAt: null,
  providerUpdatedAt: null,
  account: {
    id: "1",
    accountKey: "act_1",
    name: "Shop",
    currency: "USD",
    timezone: "UTC",
    lifecycle: "active",
    status: "active",
  },
  campaignKey: null,
  adSetKey: null,
  campaignId: null,
  adSetId: null,
  settings: {
    dailyBudget: "25.000000000",
    lifetimeBudget: null,
    spendCap: null,
    budgetCurrency: "USD",
    startAt: null,
    endAt: null,
    bidStrategy: null,
    bidAmount: null,
    budgetKey: null,
    isBudgetShared: null,
    budgetReferenceCount: null,
  },
  ...over,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.hiddenFeatures.mockResolvedValue(new Set())
  mocks.selection.mockResolvedValue({ meta: null, tiktok: null })
  mocks.listLevel.mockResolvedValue({ rows: [], total: 0 })
  mocks.countChildren.mockResolvedValue(new Map())
  mocks.listTreeAccounts.mockResolvedValue([])
})

describe("adsCampaignTreeService.list", () => {
  test("never reads a network the tenant hides, and reads nothing when all are hidden", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.google"]))

    await adsCampaignTreeService.list(input())

    expect(mocks.listLevel.mock.calls[0]?.[0].networks).toEqual([
      "meta",
      "tiktok",
    ])

    mocks.listLevel.mockClear()
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads"]))
    const hidden = await adsCampaignTreeService.list(input())

    expect(mocks.listLevel).not.toHaveBeenCalled()
    expect(hidden).toMatchObject({ rows: [], total: 0, accounts: [] })
  })

  test("a network filter on a hidden network lists nothing", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.tiktok"]))

    const result = await adsCampaignTreeService.list(
      input({ network: "tiktok" }),
    )

    expect(mocks.listLevel).not.toHaveBeenCalled()
    expect(result.total).toBe(0)
  })

  test("the workspace's account choice narrows Meta and TikTok only", async () => {
    mocks.selection.mockResolvedValue({ meta: ["act_1"], tiktok: null })

    await adsCampaignTreeService.list(input())

    expect(mocks.listLevel.mock.calls[0]?.[0].accountScope).toEqual({
      meta: ["act_1"],
    })
  })

  test("asking for deleted by status is not emptied by the default presence", async () => {
    await adsCampaignTreeService.list(input({ status: "deleted" }))
    await adsCampaignTreeService.list(input({ status: "paused" }))

    expect(mocks.listLevel.mock.calls[0]?.[0]).toMatchObject({
      status: "deleted",
      presence: "all",
    })
    expect(mocks.listLevel.mock.calls[1]?.[0]).toMatchObject({
      status: "paused",
      presence: "notDeleted",
    })
  })

  test("pages by perPage and passes the parent and search through", async () => {
    await adsCampaignTreeService.list(
      input({
        level: "adSet",
        parentId: "10",
        q: "sale",
        page: 3,
        perPage: 50,
      }),
    )

    expect(mocks.listLevel.mock.calls[0]?.[0]).toMatchObject({
      level: "adSet",
      parentId: "10",
      search: "sale",
      limit: 50,
      offset: 100,
    })
  })

  test("an object we no longer find is unlisted, only the network's own word is deleted", async () => {
    mocks.listLevel.mockResolvedValue({
      rows: [
        row({ id: "1", status: "unlisted", tombstonedAt: new Date() }),
        row({ id: "2", status: "deleted", tombstonedAt: new Date() }),
        row({ id: "3" }),
      ],
      total: 3,
    })

    const { rows } = await adsCampaignTreeService.list(input())

    expect(rows.map((entry) => entry.presence)).toEqual([
      "unlisted",
      "deleted",
      "listed",
    ])
  })

  test("a campaign says whether its budget is daily, total or shared; an ad has no settings or counts", async () => {
    const settings = row().settings as NonNullable<TreeEntityRow["settings"]>
    mocks.listLevel.mockResolvedValue({
      rows: [
        row({ id: "1" }),
        row({
          id: "2",
          settings: {
            ...settings,
            dailyBudget: null,
            lifetimeBudget: "900.000000000",
          },
        }),
        row({
          id: "3",
          settings: {
            ...settings,
            isBudgetShared: true,
            budgetReferenceCount: 3,
          },
        }),
        row({
          id: "4",
          settings: { ...settings, dailyBudget: null },
        }),
        row({ id: "5", level: "ad", settings: null }),
      ],
      total: 5,
    })
    mocks.countChildren.mockResolvedValue(
      new Map([["1", { adSets: 2, ads: 7 }]]),
    )

    const { rows } = await adsCampaignTreeService.list(input())

    expect(rows.map((entry) => entry.settings?.budgetKind ?? null)).toEqual([
      "daily",
      "lifetime",
      "shared",
      "none",
      null,
    ])
    expect(rows[2]?.settings?.sharedByCount).toBe(3)
    expect(rows[0]?.childCounts).toEqual({ adSets: 2, ads: 7 })
    expect(rows[1]?.childCounts).toEqual({ adSets: 0, ads: 0 })
    expect(rows[4]?.childCounts).toBeNull()
  })

  test("the ad account list comes with a top-level read, not with a child read", async () => {
    mocks.listTreeAccounts.mockResolvedValue([
      {
        id: "1",
        network: "meta",
        accountKey: "act_1",
        name: "Shop",
        currency: "USD",
        timezone: "UTC",
        lifecycle: "active",
        status: "active",
      },
    ])

    const top = await adsCampaignTreeService.list(input())
    const child = await adsCampaignTreeService.list(
      input({ level: "ad", parentId: "5" }),
    )

    expect(top.accounts).toEqual([
      expect.objectContaining({ adAccountId: "act_1", network: "meta" }),
    ])
    expect(child.accounts).toBeNull()
  })
})
