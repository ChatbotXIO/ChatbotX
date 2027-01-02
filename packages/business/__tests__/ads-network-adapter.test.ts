import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  account,
  adRow,
  insightRow,
  mocks,
  outcome,
  resetAdsReportMocks,
  snapshotKeys,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// readMetaNetworkLevel: Meta's rows of one level for the attribution report,
// through the shared snapshots, gates and build budget (fakes shared with the
// other report tests: helpers/ads-report-harness.ts).
// ---------------------------------------------------------------------------

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("@chatbotx.io/utils/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils/crypto")>()),
  ...(await import("./helpers/ads-report-harness")).sha256Module,
}))
vi.mock("../src/ads-conversion", async () => ({
  ...(await import("./helpers/ads-report-harness")).conversationCountsModule,
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const { mocks: fakes } = await import("./helpers/ads-report-harness")
  return {
    ...(await importOriginal<
      typeof import("@chatbotx.io/database/repositories")
    >()),
    conversionEventRepository: { findIntegrationsByInboxIds: fakes.inboxes },
    ...(await import("./helpers/ads-report-harness")).insightReadsModule,
    workspaceRepository: { listTimezones: fakes.workspaceTimezones },
  }
})
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  ...(await import("./helpers/ads-report-harness")).reportingSourcesModule,
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  ...(await import("./helpers/ads-report-harness")).metaReaders,
}))

import { getAdPerformanceReport } from "../src/ads-analytics/ad-performance-report"
import { readMetaNetworkLevel } from "../src/ads-analytics/meta-network-adapter"

const range = { workspaceId: "1", from: "2026-12-01", to: "2026-12-10" }

const entity = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `Name ${id}`,
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  issues: [],
  budget: null,
  ...overrides,
})

const daily = (amountMinor: number) => ({
  period: "daily",
  amountMinor,
  remainingMinor: null,
})

async function readGroups(
  level: "campaign" | "adSet" | "ad",
  withLevelInsights = true,
  adAccountId?: string,
) {
  const read = await readMetaNetworkLevel({
    ...range,
    level,
    withLevelInsights,
    ...(adAccountId === undefined ? {} : { adAccountId }),
  })
  if ("failure" in read) {
    throw new Error(`unexpected failure ${read.failure.state}`)
  }
  return read.groups
}

beforeEach(() => {
  resetAdsReportMocks()
  mocks.sources.current = sourcesOf({ accounts: [account("act_1")] })
  mocks.inventory.mockResolvedValue({
    data: [
      adRow("1", {
        status: "PAUSED",
        campaign: { id: "c1", name: "Campaign 1" },
        adset: { id: "s1", name: "Set 1" },
        issues_info: [],
        ad_review_feedback: [{ policy: "Policy", message: "Why" }],
      }),
      adRow("2", {
        campaign: { id: "c1", name: "Campaign 1" },
        adset: { id: "s1", name: "Set 1" },
        issues_info: [],
        ad_review_feedback: [],
      }),
    ],
    truncated: false,
  })
  mocks.adInsights.mockResolvedValue({
    data: [
      insightRow("1", { reach: 80, campaign_id: "c1" }),
      insightRow("2", { reach: 70, campaign_id: "c1" }),
    ],
    truncated: false,
  })
})

describe("campaign level", () => {
  test("uses Meta's own campaign numbers, not the sum of its ads, with the campaign budget", async () => {
    mocks.campaigns.mockResolvedValue({
      data: [entity("c1", { budget: daily(5000) })],
      truncated: false,
    })
    mocks.campaignInsights.mockResolvedValue({
      data: [
        insightRow("unused", {
          campaign_id: "c1",
          spend: 20,
          reach: 120,
          frequency: 1.5,
          linkClicks: 4,
        }),
      ],
      truncated: false,
    })

    const [group] = await readGroups("campaign")

    expect(mocks.campaignInsights).toHaveBeenCalledWith(
      expect.objectContaining({
        adAccountId: "act_1",
        since: range.from,
        until: range.to,
      }),
    )
    expect(mocks.adSets).not.toHaveBeenCalled()
    expect(group?.rows).toEqual([
      expect.objectContaining({
        level: "campaign",
        id: "c1",
        name: "Name c1",
        adAccountId: "act_1",
        currency: "USD",
        status: "active",
        hadDelivery: true,
        budget: {
          ownerLevel: "campaign",
          ownerId: "c1",
          period: "daily",
          amount: 50,
          remaining: null,
          currency: "USD",
        },
        metrics: expect.objectContaining({
          spend: 20,
          reach: 120,
          frequency: 1.5,
          linkClicks: 4,
          leads: null,
        }),
      }),
    ])
    // The ad snapshot stays the ads' own rows (reach 80 and 70, summed nowhere).
    expect(
      "snapshot" in (group?.ads ?? {}) &&
        group?.ads.snapshot.rows.map((row) => row.reach),
    ).toEqual([80, 70])
  })

  test("an archived campaign with delivery is a row from its insights alone", async () => {
    mocks.campaignInsights.mockResolvedValue({
      data: [insightRow("unused", { campaign_id: "c9", campaign_name: "Old" })],
      truncated: false,
    })

    const [group] = await readGroups("campaign")

    expect(group?.rows).toEqual([
      expect.objectContaining({
        id: "c9",
        name: "Old",
        status: "unknown",
        configuredStatus: null,
        budget: null,
        hadDelivery: true,
      }),
    ])
  })
})

describe("without level insights", () => {
  test("reads the level's entities only: no insights call, rows without level delivery", async () => {
    mocks.campaigns.mockResolvedValue({
      data: [entity("c1", { budget: daily(5000) })],
      truncated: false,
    })

    const [group] = await readGroups("campaign", false)

    expect(mocks.campaignInsights).not.toHaveBeenCalled()
    expect(group?.rows).toEqual([
      expect.objectContaining({
        id: "c1",
        budget: expect.objectContaining({ amount: 50 }),
        hadDelivery: false,
      }),
    ])
  })
})

describe("budget inheritance", () => {
  test("an ad set shows its campaign's budget when set there, else its own; never a sum", async () => {
    mocks.campaigns.mockResolvedValue({
      data: [entity("c1", { budget: daily(9000) }), entity("c2")],
      truncated: false,
    })
    mocks.adSets.mockResolvedValue({
      data: [
        entity("s1", { campaignId: "c1", budget: null }),
        entity("s2", { campaignId: "c2", budget: daily(300) }),
        entity("s3", { campaignId: "c2", budget: daily(400) }),
      ],
      truncated: false,
    })

    const [group] = await readGroups("adSet")

    const budgets = new Map(
      group?.rows?.map((row) => [row.id, row.budget?.ownerId ?? null]),
    )
    expect(budgets).toEqual(
      new Map([
        ["s1", "c1"],
        ["s2", "s2"],
        ["s3", "s3"],
      ]),
    )
    expect(group?.rows?.find((row) => row.id === "s1")?.budget?.amount).toBe(90)
    expect(mocks.campaignInsights).not.toHaveBeenCalled()
  })

  test("ad rows take the budget of their campaign or ad set and keep status and review", async () => {
    mocks.campaigns.mockResolvedValue({
      data: [entity("c1")],
      truncated: false,
    })
    mocks.adSets.mockResolvedValue({
      data: [entity("s1", { campaignId: "c1", budget: daily(700) })],
      truncated: false,
    })

    const [group] = await readGroups("ad")

    expect(mocks.campaignInsights).not.toHaveBeenCalled()
    expect(mocks.adSetInsights).not.toHaveBeenCalled()
    expect(group?.rows).toEqual([
      expect.objectContaining({
        level: "ad",
        id: "1",
        configuredStatus: "PAUSED",
        effectiveStatus: "ACTIVE",
        reviewFeedback: [{ policy: "Policy", message: "Why" }],
        budget: expect.objectContaining({ ownerLevel: "adSet", amount: 7 }),
        metrics: expect.objectContaining({ reach: 80 }),
      }),
      expect.objectContaining({ id: "2", budget: expect.anything() }),
    ])
  })
})

describe("snapshots", () => {
  test("each level has its own snapshot; a second read of a level is served from it", async () => {
    await readGroups("campaign")
    const afterCampaign = snapshotKeys().length
    await readGroups("adSet")
    await readGroups("campaign")

    // ad snapshot + campaign snapshot, then one more for the ad set level.
    expect(afterCampaign).toBe(2)
    expect(snapshotKeys()).toHaveLength(3)
    expect(mocks.campaignInsights).toHaveBeenCalledTimes(1)
    expect(mocks.adSetInsights).toHaveBeenCalledTimes(1)
    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
  })

  test("concurrent reads of one level build it once", async () => {
    await Promise.all([readGroups("campaign"), readGroups("campaign")])

    expect(mocks.campaignInsights).toHaveBeenCalledTimes(1)
    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
  })

  test("a throttled level read leaves only the level out: the ads are still served", async () => {
    mocks.campaignInsights.mockRejectedValue(
      outcome({ status: "blocked", gate: "account" }),
    )

    const [group] = await readGroups("campaign")

    expect(group?.rows).toBeNull()
    expect(group?.level).toEqual({
      failure: { state: "unavailable", reason: "accountThrottled" },
    })
    expect(group?.ads).toHaveProperty("snapshot")
  })
})

describe("one ad account", () => {
  const readAccounts = () => {
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1"), account("act_2"), account("act_3", "VND")],
    })
  }
  const accountsRead = () =>
    [
      ...new Set(
        mocks.inventory.mock.calls.map(
          (call) => (call[0] as { adAccountId: string }).adAccountId,
        ),
      ),
    ].sort()

  test("reads only that account: one group of one, and no other account's inventory or insights", async () => {
    readAccounts()

    const groups = await readGroups("ad", false, "act_2")

    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ currency: "USD", accountCount: 1 })
    expect(accountsRead()).toEqual(["act_2"])
    const insightAccounts = mocks.adInsights.mock.calls.map(
      (call) => (call[0] as { adAccountId: string }).adAccountId,
    )
    expect(new Set(insightAccounts)).toEqual(new Set(["act_2"]))
  })

  test("without an account every account is read, per currency (unchanged)", async () => {
    readAccounts()

    const groups = await readGroups("ad", false)

    expect(groups.map((group) => group.currency).sort()).toEqual(["USD", "VND"])
    expect(accountsRead()).toEqual(["act_1", "act_2", "act_3"])
  })

  test("an account outside the workspace's accounts or selection is not found, and nothing is read", async () => {
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1")],
      selectedAccountIds: new Set(["act_1"]),
    })

    const read = await readMetaNetworkLevel({
      ...range,
      level: "ad",
      withLevelInsights: false,
      adAccountId: "act_9",
    })

    expect(read).toEqual({ failure: { state: "adAccountNotFound" } })
    expect(mocks.inventory).not.toHaveBeenCalled()
  })

  test("an account missing while the account list is incomplete is temporarily unavailable, not not found, and nothing is read", async () => {
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1")],
      accountsComplete: false,
    })

    const read = await readMetaNetworkLevel({
      ...range,
      level: "ad",
      withLevelInsights: false,
      adAccountId: "act_9",
    })

    expect(read).toEqual({
      failure: { state: "unavailable", reason: "providerUnavailable" },
    })
    expect(mocks.inventory).not.toHaveBeenCalled()
  })

  test("an account of the workspace that the selection leaves out is not found", async () => {
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1"), account("act_2")],
      selectedAccountIds: new Set(["act_1"]),
    })

    const [group] = await readGroups("ad", false, "act_2")

    expect(group?.ads).toEqual({ failure: { state: "adAccountNotFound" } })
    expect(group?.rows).toBeNull()
    expect(mocks.inventory).not.toHaveBeenCalled()
  })
})

describe("the old ad report", () => {
  test("keeps all clicks and adds the new numbers, status and review to each row", async () => {
    mocks.adInsights.mockResolvedValue({
      data: [
        insightRow("1", { clicks: 9, linkClicks: 4, purchases: 0 }),
        insightRow("2"),
      ],
      truncated: false,
    })

    const report = await getAdPerformanceReport({
      ...range,
      adAccountId: "act_1",
    })

    expect(report.state).toBe("ready")
    const rows = report.state === "ready" ? report.rows : []
    expect(rows.find((row) => row.adId === "1")).toMatchObject({
      clicks: 9,
      linkClicks: 4,
      purchases: 0,
      leads: null,
      configuredStatus: "PAUSED",
      reviewFeedback: [{ policy: "Policy", message: "Why" }],
    })
    expect(mocks.campaigns).not.toHaveBeenCalled()
  })
})

describe("level snapshot keys", () => {
  const levelSnapshotId = async (
    level: "campaign" | "ad",
    withLevelInsights: boolean,
  ) => {
    const [group] = await readGroups(level, withLevelInsights)
    return group && "snapshot" in group.level ? group.level.snapshot.id : null
  }

  beforeEach(() => {
    mocks.campaigns.mockResolvedValue({ data: [], truncated: false })
    mocks.adSets.mockResolvedValue({ data: [], truncated: false })
    mocks.campaignInsights.mockResolvedValue({ data: [], truncated: false })
  })

  test("the ad level has one level snapshot whatever withLevelInsights says: it never reads level insights", async () => {
    const first = await levelSnapshotId("ad", true)

    expect(first).not.toBeNull()
    expect(await levelSnapshotId("ad", false)).toBe(first)
    expect(mocks.campaignInsights).not.toHaveBeenCalled()
    expect(mocks.adSetInsights).not.toHaveBeenCalled()
  })

  test("a parent level with and without its insights is two snapshots", async () => {
    const withInsights = await levelSnapshotId("campaign", true)

    expect(await levelSnapshotId("campaign", false)).not.toBe(withInsights)
    expect(mocks.campaignInsights).toHaveBeenCalledTimes(1)
  })
})
