import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  changeFake,
  recordFieldsInInventory,
  resetAdsChangeFake,
} from "./helpers/ads-change-fake"
import { resetAdsReportMocks } from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.updateEntity (budget) and ads.duplicateEntity for TikTok (Stage 3 PR 12
// and 17) through the whole write pipeline: claim, intent row, one send under
// the object's slot, history, the reconciliation of `accepted` changes and the
// recovery job. TikTok's answers (the integration's functions) and the
// connection are faked, shaped from the v1.3 docs (docs only, not checked on
// a real account); Redis runs on the shared in-memory fake. The exact requests
// are tested in integrations/tiktok-ads/__tests__/entity-write.test.ts.
// ---------------------------------------------------------------------------

const tiktok = vi.hoisted(() => ({
  readReportingAccess: vi.fn(),
  listCampaignsPage: vi.fn(),
  listAdGroupsPage: vi.fn(),
  readBudgetObject: vi.fn(),
  advertiserInfo: vi.fn(),
  updateCampaignBudget: vi.fn(),
  updateAdGroupBudget: vi.fn(),
  createCopyTask: vi.fn(),
  checkCopyTask: vi.fn(),
  guardBudgets: [] as unknown[],
  guardWatched: [] as string[],
  readStatuses: vi.fn(),
  updateStatus: vi.fn(),
  audit: vi.fn(),
}))

vi.mock("../src/ads-entity-management/activation", () => ({
  checkRaise: async () => null,
  countRaise: async () => ({
    kind: "counted",
    guard: { kind: "proceed", counted: [] },
  }),
  settleActivation: async () => undefined,
  releaseActivation: async () => undefined,
  guardActivation: async () => ({
    kind: "proceed",
    counted: [],
    budgets: tiktok.guardBudgets,
    watched: tiktok.guardWatched,
  }),
}))
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: { findSettings: vi.fn(() => Promise.resolve(null)) },
}))
vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: {
    getAdAccountSelection: async () => ({ meta: null, tiktok: null }),
  },
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-analytics/google-network-adapter", () => ({
  googleReportingAdapter: {
    network: "google",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
vi.mock("../src/ads-analytics/meta-network-adapter", () => ({
  metaReportingAdapter: {
    network: "meta",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
vi.mock(
  "@chatbotx.io/database/repositories/ads-change",
  async () => (await import("./helpers/ads-change-fake")).adsChangeModule,
)
vi.mock("../src/ads-entity-management/inventory-record", async () => {
  const fake = await import("./helpers/ads-change-fake")
  return {
    recordStatusInInventory: fake.recordInInventory,
    recordFieldsInInventory: fake.recordFieldsInInventory,
  }
})
vi.mock(
  "../src/ads-sync/service",
  async () => (await import("./helpers/ads-change-fake")).adsSyncServiceModule,
)
vi.mock("../src/audit/service", () => ({
  auditService: { record: tiktok.audit },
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
vi.mock("@chatbotx.io/integration-tiktok-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-tiktok-ads")
  >()),
  listCampaignsPage: tiktok.listCampaignsPage,
  listAdGroupsPage: tiktok.listAdGroupsPage,
  readTiktokBudgetObject: tiktok.readBudgetObject,
  getAdvertiserInfo: tiktok.advertiserInfo,
  updateTiktokCampaignBudget: tiktok.updateCampaignBudget,
  updateTiktokAdGroupBudget: tiktok.updateAdGroupBudget,
  createTiktokCampaignCopyTask: tiktok.createCopyTask,
  checkTiktokCampaignCopyTask: tiktok.checkCopyTask,
  readTiktokOperationStatuses: tiktok.readStatuses,
  updateTiktokEntityStatus: tiktok.updateStatus,
}))
vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: {
    readReportingAccess: tiktok.readReportingAccess,
  },
}))

import { TiktokAdsException } from "@chatbotx.io/integration-tiktok-ads"
import { distributedStore } from "@chatbotx.io/redis"
import { ADS_REPORTING_ADAPTERS } from "../src/ads-analytics/network-adapter"
import {
  duplicateAdsEntity,
  previewAdsEntityChange,
  reconcileAcceptedChanges,
  recoverAdsChangeRequests,
  updateAdsEntity,
  updateAdsEntityStatus,
} from "../src/ads-entity-management"

const POSITIVE_INTEGER = /^[1-9][0-9]{0,18}$/
const WORKSPACE = "1"
const ADVERTISER = "700"
const TOKEN = "secret-token"
const ACTOR = { via: "token", credentialId: "api-token:1" } as const
/** Ho Chi Minh is UTC+7 all year: 12:00 UTC is 19:00 there. */
const NOON_UTC = new Date("2026-12-28T12:00:00Z")

type World = {
  type: string
  mode: string
  budget: number | null
  status: string
  objective: string | null
}
const campaigns = new Map<string, World>()
/** The ids TikTok's status endpoint switched on. */
const switched = new Set<string>()
const adGroups = new Map<string, World>()

const readObject = (
  _token: string,
  input: { level: "campaign" | "adGroup"; id: string },
) => {
  const world = (input.level === "campaign" ? campaigns : adGroups).get(
    input.id,
  )
  return Promise.resolve(
    world
      ? {
          id: input.id,
          name: `object ${input.id}`,
          operationStatus: world.status,
          budgetMode: world.mode,
          budget: world.budget,
          automationType: world.type,
          objectiveType: world.objective,
        }
      : null,
  )
}

const ids = <T>(map: Map<string, World>, build: (id: string, w: World) => T) =>
  [...map].map(([id, world]) => build(id, world))

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOON_UTC)
  tiktok.audit.mockReset().mockResolvedValue(true)
  campaigns.clear()
  tiktok.guardBudgets = []
  tiktok.guardWatched = []
  switched.clear()
  adGroups.clear()
  campaigns.set("11", {
    type: "MANUAL",
    mode: "BUDGET_MODE_DAY",
    budget: 100,
    status: "ENABLE",
    objective: "TRAFFIC",
  })
  campaigns.set("12", {
    type: "UPGRADED_SMART_PLUS",
    mode: "BUDGET_MODE_DAY",
    budget: 100,
    status: "ENABLE",
    objective: "TRAFFIC",
  })
  adGroups.set("21", {
    type: "MANUAL",
    mode: "BUDGET_MODE_DAY",
    budget: 100,
    status: "ENABLE",
    objective: null,
  })
  adGroups.set("22", {
    type: "MANUAL",
    mode: "BUDGET_MODE_TOTAL",
    budget: 1000,
    status: "ENABLE",
    objective: null,
  })
  adGroups.set("23", {
    type: "MANUAL",
    mode: "BUDGET_MODE_INFINITE",
    budget: null,
    status: "ENABLE",
    objective: null,
  })
  tiktok.readReportingAccess.mockReset().mockResolvedValue({
    kind: "connected",
    row: {
      id: "it-1",
      updatedAt: new Date("2026-12-20T00:00:00Z"),
      advertisers: [{ advertiserId: ADVERTISER, name: "Shop" }],
    },
    accessToken: TOKEN,
    appId: "app-1",
  })
  tiktok.listCampaignsPage.mockReset().mockImplementation(() =>
    Promise.resolve({
      items: ids(campaigns, (id, world) => ({
        id,
        name: id,
        operationStatus: world.status,
        automationType: world.type,
        budget: null,
      })),
      totalPage: 1,
    }),
  )
  tiktok.listAdGroupsPage.mockReset().mockImplementation(() =>
    Promise.resolve({
      items: ids(adGroups, (id, world) => ({
        id,
        name: id,
        campaignId: "11",
        operationStatus: world.status,
        automationType: world.type,
        budget: null,
      })),
      totalPage: 1,
    }),
  )
  tiktok.readBudgetObject.mockReset().mockImplementation(readObject)
  tiktok.advertiserInfo.mockReset().mockResolvedValue([
    {
      advertiserId: ADVERTISER,
      name: "Shop",
      currency: "USD",
      timezone: "Asia/Ho_Chi_Minh",
      status: "STATUS_ENABLE",
    },
  ])
  // TikTok applies a campaign budget and a lifetime ad group budget at once.
  tiktok.updateCampaignBudget
    .mockReset()
    .mockImplementation(
      (_token: string, input: { campaignId: string; budget: number }) => {
        const world = campaigns.get(input.campaignId)
        if (world) {
          world.budget = input.budget
        }
        return Promise.resolve()
      },
    )
  tiktok.updateAdGroupBudget
    .mockReset()
    .mockImplementation(
      (
        _token: string,
        input: { adGroupId: string; period: string; budget: number },
      ) => {
        const world = adGroups.get(input.adGroupId)
        // A daily budget is only scheduled: the read still shows the old one.
        if (world && input.period === "lifetime") {
          world.budget = input.budget
        }
        return Promise.resolve()
      },
    )
  tiktok.createCopyTask
    .mockReset()
    .mockResolvedValue({ state: "task", taskId: "task-9" })
  tiktok.checkCopyTask.mockReset().mockResolvedValue({ state: "running" })
  tiktok.readStatuses
    .mockReset()
    .mockImplementation((_token: string, input: { ids: string[] }) =>
      Promise.resolve(
        new Map(
          input.ids.map((id) => [
            id,
            {
              operationStatus: switched.has(id) ? "ENABLE" : "DISABLE",
              secondaryStatus: null,
            },
          ]),
        ),
      ),
    )
  tiktok.updateStatus
    .mockReset()
    .mockImplementation((_token: string, input: { ids: string[] }) => {
      for (const id of input.ids) {
        switched.add(id)
      }
      return Promise.resolve({ updated: input.ids, failed: [] })
    })
  recordFieldsInInventory.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

const change = async (
  level: "campaign" | "adSet",
  id: string,
  amount: string,
  expected: string,
) => {
  const target = {
    network: "tiktok",
    level,
    id,
    change: { kind: "budget", amount },
  } as const
  const preview = await previewAdsEntityChange(
    { ...target, workspaceId: WORKSPACE },
    ACTOR,
  )
  const { result } = await updateAdsEntity(
    {
      ...target,
      workspaceId: WORKSPACE,
      expected,
      previewToken: preview.previewToken ?? undefined,
    },
    ACTOR,
  )
  return { preview, result }
}

const historyOf = () =>
  changeFake.requests.flatMap((request) =>
    [...request.rows.values()].map((row) => ({
      ...row,
      procedure: request.procedure,
    })),
  )

describe("TikTok budget", () => {
  test("a campaign budget applies now and is read back", async () => {
    const { result } = await change("campaign", "11", "150", "100.00")

    expect(result).toMatchObject({
      outcome: "updated",
      field: "budget",
      period: "daily",
      adAccountId: ADVERTISER,
      before: "100.00",
      after: "150.00",
    })
    expect(tiktok.updateCampaignBudget).toHaveBeenCalledTimes(1)
    expect(tiktok.updateCampaignBudget).toHaveBeenCalledWith(TOKEN, {
      advertiserId: ADVERTISER,
      campaignId: "11",
      budget: 150,
    })
    expect(historyOf()).toMatchObject([
      { field: "dailyBudget", state: "applied", target: "150.00" },
    ])
  })

  test("a lifetime ad group budget applies now through the budget endpoint", async () => {
    const { result } = await change("adSet", "22", "1200", "1000.00")

    expect(result).toMatchObject({
      outcome: "updated",
      period: "lifetime",
      after: "1200.00",
    })
    expect(tiktok.updateAdGroupBudget).toHaveBeenCalledWith(TOKEN, {
      advertiserId: ADVERTISER,
      adGroupId: "22",
      period: "lifetime",
      budget: 1200,
    })
  })

  test("a daily ad group budget is accepted for 00:00 the next day in the advertiser's time zone and reconciled then", async () => {
    const { result } = await change("adSet", "21", "150", "100.00")

    // 19:00 on 2026-12-28 in Ho Chi Minh: the next midnight is 2026-12-29T00:00+07:00.
    expect(result).toMatchObject({
      outcome: "accepted",
      period: "daily",
      before: "100.00",
      after: null,
      effectiveAt: "2026-12-28T17:00:00.000Z",
    })
    expect(historyOf()).toMatchObject([
      {
        field: "dailyBudget",
        state: "accepted",
        target: "150.00",
        effectiveAt: new Date("2026-12-28T17:00:00.000Z"),
      },
    ])

    // Before its time nothing is looked at; the old value is never a failure.
    expect((await reconcileAcceptedChanges(new Date())).taken).toBe(0)
    expect(historyOf()[0]?.state).toBe("accepted")

    // TikTok applies it at midnight; the next run reads the target.
    vi.setSystemTime(new Date("2026-12-28T17:05:00Z"))
    const world = adGroups.get("21")
    if (world) {
      world.budget = 150
    }
    expect(await reconcileAcceptedChanges(new Date())).toEqual({
      taken: 1,
      settled: 1,
    })
    expect(historyOf()[0]).toMatchObject({
      state: "applied",
      observed: "150.00",
      code: "reconciled",
    })
    expect(tiktok.updateAdGroupBudget).toHaveBeenCalledTimes(1)
  })

  test("a scheduled budget that still reads the old value stays accepted, then unknown, and is never sent again", async () => {
    await change("adSet", "21", "150", "100.00")

    vi.setSystemTime(new Date("2026-12-28T18:00:00Z"))
    await reconcileAcceptedChanges(new Date())
    expect(historyOf()[0]?.state).toBe("accepted")

    // Six hours past its time and still the old value.
    vi.setSystemTime(new Date("2026-12-29T00:00:00Z"))
    await reconcileAcceptedChanges(new Date())
    expect(historyOf()[0]).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
      observed: "100.00",
    })
    expect(tiktok.updateAdGroupBudget).toHaveBeenCalledTimes(1)
  })

  test("nothing is sent from 23:55 to 00:00 of the advertiser's day", async () => {
    // 16:56 UTC is 23:56 in Ho Chi Minh.
    vi.setSystemTime(new Date("2026-12-28T16:56:00Z"))
    const { result } = await change("adSet", "21", "150", "100.00")

    expect(result).toMatchObject({ outcome: "rejected", code: "tooSoon" })
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(60)
    expect(tiktok.updateAdGroupBudget).not.toHaveBeenCalled()
  })

  test("a second daily change waits while the first one is scheduled", async () => {
    await change("adSet", "21", "150", "100.00")
    const { result } = await change("adSet", "21", "100", "100.00")

    expect(result).toMatchObject({ outcome: "rejected", code: "tooSoon" })
    expect(tiktok.updateAdGroupBudget).toHaveBeenCalledTimes(1)
  })

  test("the scheduled budget is remembered across workspaces and history: another caller cannot overwrite it", async () => {
    await change("adSet", "21", "150", "100.00")
    // Another workspace reaching the same advertiser has none of our history rows.
    resetAdsChangeFake()
    const { result } = await change("adSet", "21", "90", "100.00")

    expect(result).toMatchObject({ outcome: "rejected", code: "tooSoon" })
    expect(tiktok.updateAdGroupBudget).toHaveBeenCalledTimes(1)
  })

  test("the adapter reports an ad group with a scheduled budget as pending, others as none", async () => {
    await change("adSet", "21", "150", "100.00")
    const adapter = ADS_REPORTING_ADAPTERS.tiktok
    expect(
      await adapter.pendingBudgetOf({ workspaceId: WORKSPACE, ids: ["21"] }),
    ).toBe("pending")
    expect(
      await adapter.pendingBudgetOf({ workspaceId: WORKSPACE, ids: ["22"] }),
    ).toBe("none")
  })

  test("switching the ad group on while its scheduled budget is pending is refused under the slot, and passes once it is settled", async () => {
    await change("adSet", "21", "150", "100.00")
    const turnOn = () =>
      updateAdsEntityStatus(
        {
          workspaceId: WORKSPACE,
          network: "tiktok",
          level: "adSet",
          ids: ["21"],
          status: "active",
        },
        ACTOR,
      )
    const refused = await turnOn()
    expect(refused.results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()

    // TikTok applied it, the reconciliation stored it, the marker is gone.
    vi.setSystemTime(new Date("2026-12-28T17:05:00Z"))
    const world = adGroups.get("21")
    if (world) {
      world.budget = 150
    }
    await reconcileAcceptedChanges(new Date())
    expect(recordFieldsInInventory).toHaveBeenCalledWith(
      expect.objectContaining({
        network: "tiktok",
        objects: [
          expect.objectContaining({
            objectKey: "21",
            fields: expect.objectContaining({ dailyBudget: "150.00" }),
          }),
        ],
      }),
    )
    await distributedStore.delete("ads:tiktok:scheduled-budget:21")
    expect((await turnOn()).results[0]?.outcome).toBe("updated")
  })

  test("an unknown time zone refuses a daily ad group budget before sending", async () => {
    tiktok.advertiserInfo.mockResolvedValue([
      {
        advertiserId: ADVERTISER,
        name: "Shop",
        currency: "USD",
        timezone: "Nowhere/Land",
        status: "STATUS_ENABLE",
      },
    ])
    const { result } = await change("adSet", "21", "150", "100.00")

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(tiktok.updateAdGroupBudget).not.toHaveBeenCalled()
  })

  test("a refused daily budget leaves no fence: the next change is not held back", async () => {
    tiktok.updateAdGroupBudget.mockRejectedValueOnce(
      new TiktokAdsException("bad value", 40_002, "req-1"),
    )
    const first = await change("adSet", "21", "150", "100.00")
    expect(first.result).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })

    const second = await change("adSet", "21", "150", "100.00")
    expect(second.result).toMatchObject({ outcome: "accepted" })
  })

  test("a change that stopped before the send (the object moved) leaves no fence either", async () => {
    // The preview read 100; under the slot the object holds another value.
    let reads = 0
    tiktok.readBudgetObject.mockImplementation(
      (
        _token: string,
        input: { level: "campaign" | "adGroup"; id: string },
      ) => {
        reads += 1
        const world = adGroups.get(input.id)
        if (world && reads > 2) {
          world.budget = 130
        }
        return readObject(_token, input)
      },
    )
    const stopped = await change("adSet", "21", "150", "100.00")
    expect(stopped.result).toMatchObject({ outcome: "rejected", code: "stale" })
    expect(tiktok.updateAdGroupBudget).not.toHaveBeenCalled()

    tiktok.readBudgetObject.mockImplementation(readObject)
    const next = await change("adSet", "21", "150", "130.00")
    expect(next.result).toMatchObject({ outcome: "accepted" })
  })

  test("a throttle answer is a refusal and nothing was changed", async () => {
    tiktok.updateCampaignBudget.mockRejectedValue(
      new TiktokAdsException("too many", 40_100, "req-1"),
    )
    const { result } = await change("campaign", "11", "150", "100.00")

    expect(result).toMatchObject({ outcome: "rejected", code: "throttled" })
    expect(historyOf()[0]).toMatchObject({ state: "rejected" })
  })

  test("an answer that never came is unverified and the send is not repeated", async () => {
    tiktok.updateCampaignBudget.mockRejectedValue(new Error("socket hang up"))
    const { result } = await change("campaign", "11", "150", "100.00")

    expect(result).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
    })
    await recoverAdsChangeRequests(new Date(Date.now() + 3_600_000))
    expect(tiktok.updateCampaignBudget).toHaveBeenCalledTimes(1)
  })

  test("an Upgraded Smart+ campaign is not supported", async () => {
    const { preview, result } = await change("campaign", "12", "150", "100.00")
    // Refused at the preview, so no token was issued and nothing is applied.
    expect(preview.refused).toBe("notSupported")
    expect(result).toMatchObject({ outcome: "rejected" })
    expect(tiktok.updateCampaignBudget).not.toHaveBeenCalled()
  })

  test("an ad group with no budget of its own says where the budget is", async () => {
    const { preview } = await change("adSet", "23", "150", "none")
    expect(preview.refused).toBe("budgetOnCampaign")
    expect(tiktok.updateAdGroupBudget).not.toHaveBeenCalled()
  })

  test("another change than the budget is not supported", async () => {
    const { result } = await updateAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "tiktok",
        level: "campaign",
        id: "11",
        change: { kind: "rename", name: "New name" },
      },
      ACTOR,
    )
    expect(result).toMatchObject({ outcome: "rejected", code: "notSupported" })
  })
})

const switchOn = (level: "campaign" | "adSet", id: string) =>
  updateAdsEntityStatus(
    {
      workspaceId: WORKSPACE,
      network: "tiktok",
      level,
      ids: [id],
      status: "active",
    },
    ACTOR,
  )

describe("TikTok budget fences", () => {
  test("a daily budget send whose answer never came stays pending: unverified with its time, the fence holds, the reconciliation reads it back", async () => {
    tiktok.updateAdGroupBudget.mockRejectedValueOnce(
      new Error("socket hang up"),
    )
    const { result } = await change("adSet", "21", "150", "100.00")

    expect(result).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
      effectiveAt: "2026-12-28T17:00:00.000Z",
    })
    expect(historyOf()[0]).toMatchObject({
      field: "dailyBudget",
      state: "accepted",
      code: "writeUnconfirmed",
    })
    // The fence holds: no second change, no switch-on.
    expect((await change("adSet", "21", "90", "100.00")).result).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    expect((await switchOn("adSet", "21")).results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()

    // After its time the live read shows the target: stored in the inventory, then the fence lifts.
    vi.setSystemTime(new Date("2026-12-28T17:05:00Z"))
    const world = adGroups.get("21")
    if (world) {
      world.budget = 150
    }
    await reconcileAcceptedChanges(new Date())
    expect(historyOf()[0]).toMatchObject({
      state: "applied",
      observed: "150.00",
    })
    expect((await switchOn("adSet", "21")).results[0]?.outcome).toBe("updated")
  })

  test("the fence is lifted only after the live read is stored in the inventory: a failed write keeps it", async () => {
    await change("adSet", "21", "150", "100.00")
    vi.setSystemTime(new Date("2026-12-28T17:05:00Z"))
    const world = adGroups.get("21")
    if (world) {
      world.budget = 150
    }
    recordFieldsInInventory.mockResolvedValueOnce(false)
    await reconcileAcceptedChanges(new Date())
    expect(historyOf()[0]?.state).toBe("accepted")
    expect((await switchOn("adSet", "21")).results[0]).toMatchObject({
      code: "tooSoon",
    })

    vi.setSystemTime(new Date("2026-12-28T17:07:00Z"))
    await reconcileAcceptedChanges(new Date())
    expect(historyOf()[0]?.state).toBe("applied")
  })

  test("the marker outlives midnight by the evidence window", async () => {
    const put = vi.spyOn(distributedStore, "put")
    await change("adSet", "21", "150", "100.00")
    const call = put.mock.calls.find(([key]) =>
      String(key).startsWith("ads:tiktok:scheduled-budget:"),
    )
    // 5 hours to midnight plus at least the 6 hour grace of the reconciliation.
    expect(call?.[2]).toBeGreaterThan((5 + 6) * 3600)
    put.mockRestore()
  })

  test("a marker that cannot be written stops the change before it is sent", async () => {
    const original = distributedStore.put.bind(distributedStore)
    const put = vi
      .spyOn(distributedStore, "put")
      .mockImplementation((key, value, ttl) =>
        String(key).startsWith("ads:tiktok:scheduled-budget:")
          ? Promise.reject(new Error("redis down"))
          : original(key, value, ttl),
      )
    const { result } = await change("adSet", "21", "150", "100.00")
    put.mockRestore()

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(tiktok.updateAdGroupBudget).not.toHaveBeenCalled()
  })

  test("a marker that cannot be read refuses a change and a switch-on", async () => {
    const original = distributedStore.getAll.bind(distributedStore)
    const getAll = vi
      .spyOn(distributedStore, "getAll")
      .mockImplementation((keys: string[]) =>
        keys.some((key) => key.startsWith("ads:tiktok:"))
          ? Promise.reject(new Error("redis down"))
          : original(keys),
      )
    const changed = await change("adSet", "21", "150", "100.00")
    const switched = await switchOn("adSet", "21")
    getAll.mockRestore()

    expect(changed.result).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(switched.results[0]).toMatchObject({
      code: "providerUnavailable",
    })
    expect(tiktok.updateAdGroupBudget).not.toHaveBeenCalled()
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("switching on with the slot held: a counted budget that moved is refused, one that cannot be read is refused, an unchanged one goes through", async () => {
    tiktok.guardBudgets = [
      {
        adAccountKey: ADVERTISER,
        level: "adSet",
        key: "21",
        period: "daily",
        amount: "100.00",
      },
    ]
    const world = adGroups.get("21")
    if (world) {
      world.budget = 130
    }
    expect((await switchOn("adSet", "21")).results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })

    tiktok.readBudgetObject.mockRejectedValueOnce(new Error("timeout"))
    expect((await switchOn("adSet", "21")).results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()

    if (world) {
      world.budget = 100
    }
    expect((await switchOn("adSet", "21")).results[0]?.outcome).toBe("updated")
  })

  test("a campaign switch-on is refused when a child ad group got a scheduled budget after the guard looked", async () => {
    // The guard watched the campaign and the ad group that turns on with it.
    tiktok.guardWatched = ["11", "21"]
    await change("adSet", "21", "150", "100.00")
    expect((await switchOn("campaign", "11")).results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("an ad group switch-on is refused when its campaign's budget was just written", async () => {
    // The ad group holds none of its own: the campaign holds the budget, and the guard watched it.
    tiktok.guardWatched = ["21", "11"]
    await change("campaign", "11", "150", "100.00")
    expect((await switchOn("adSet", "21")).results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("an immediate budget write leaves a short-lived marker: the campaign and the ad group cannot be switched on right after, and can once it is gone", async () => {
    await change("campaign", "11", "150", "100.00")
    expect((await switchOn("campaign", "11")).results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    await change("adSet", "22", "1200", "1000.00")
    expect((await switchOn("adSet", "22")).results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()

    await distributedStore.delete([
      "ads:tiktok:budget-changed:11",
      "ads:tiktok:budget-changed:22",
    ])
    expect((await switchOn("campaign", "11")).results[0]?.outcome).toBe(
      "updated",
    )
  })
})

const duplicate = (
  input: { level?: "campaign" | "adSet"; id?: string; deepCopy?: boolean } = {},
) =>
  duplicateAdsEntity(
    {
      workspaceId: WORKSPACE,
      network: "tiktok",
      level: input.level ?? "campaign",
      id: input.id ?? "11",
      deepCopy: input.deepCopy ?? true,
    },
    ACTOR,
    {},
  )

describe("TikTok duplicate", () => {
  test("sends one copy task with our own request id and keeps the task id", async () => {
    const { result } = await duplicate()

    expect(result).toMatchObject({
      outcome: "accepted",
      taskId: "task-9",
      copyId: null,
      adAccountId: ADVERTISER,
    })
    expect(result).not.toHaveProperty("vendorRequestId")
    expect(tiktok.createCopyTask).toHaveBeenCalledTimes(1)
    const [, sent] = tiktok.createCopyTask.mock.calls[0] ?? []
    expect(sent).toMatchObject({ advertiserId: ADVERTISER, campaignId: "11" })
    expect(historyOf()[0]).toMatchObject({
      field: "duplicate",
      state: "accepted",
      vendorTaskId: "task-9",
      vendorRequestId: sent.requestId,
    })
  })

  test("a copy task is polled until it is done, then the new campaign is stored", async () => {
    await duplicate()
    vi.setSystemTime(new Date(Date.now() + 120_000))
    await reconcileAcceptedChanges(new Date())
    expect(historyOf()[0]?.state).toBe("accepted")

    tiktok.checkCopyTask.mockResolvedValue({
      state: "succeeded",
      campaignId: "5551",
    })
    vi.setSystemTime(new Date(Date.now() + 120_000))
    await reconcileAcceptedChanges(new Date())

    expect(historyOf()[0]).toMatchObject({
      state: "applied",
      observed: "5551",
      code: "reconciled",
    })
    expect(tiktok.createCopyTask).toHaveBeenCalledTimes(1)
  })

  test("a failed task is never called 'nothing was made' and is not sent again", async () => {
    await duplicate()
    tiktok.checkCopyTask.mockResolvedValue({ state: "failed" })
    vi.setSystemTime(new Date(Date.now() + 120_000))
    await reconcileAcceptedChanges(new Date())

    expect(historyOf()[0]).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
    })
    expect(tiktok.createCopyTask).toHaveBeenCalledTimes(1)
  })

  test("a task still running after a day stays unknown", async () => {
    await duplicate()
    vi.setSystemTime(new Date(Date.now() + 25 * 3_600_000))
    await reconcileAcceptedChanges(new Date())
    expect(historyOf()[0]).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
    })
  })

  test("from 2027-01-01 a Sales, App Promotion or Lead Generation campaign is not copyable and nothing is sent", async () => {
    vi.setSystemTime(new Date("2027-01-02T00:00:00Z"))
    const sales = campaigns.get("11")
    if (sales) {
      sales.objective = "WEB_CONVERSIONS"
    }
    const { result } = await duplicate()

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "copyNotAvailable",
    })
    expect(tiktok.createCopyTask).not.toHaveBeenCalled()
  })

  test("before 2027-01-01 a Sales (web conversions) campaign is copied, a product sales one never", async () => {
    const sales = campaigns.get("11")
    if (sales) {
      sales.objective = "WEB_CONVERSIONS"
    }
    expect((await duplicate()).result.outcome).toBe("accepted")
    if (sales) {
      sales.objective = "PRODUCT_SALES"
    }
    vi.setSystemTime(new Date(Date.now() + 60_000))
    expect((await duplicate()).result).toMatchObject({
      outcome: "rejected",
      code: "copyNotAvailable",
    })
  })

  test("an objective TikTok did not tell is never assumed copyable", async () => {
    const unknown = campaigns.get("11")
    if (unknown) {
      unknown.objective = null
    }
    expect((await duplicate()).result).toMatchObject({
      outcome: "rejected",
      code: "copyNotAvailable",
    })
  })

  test("the copy always carries what is inside: without deepCopy it is refused", async () => {
    expect((await duplicate({ deepCopy: false })).result).toMatchObject({
      outcome: "rejected",
      code: "deepCopyRequired",
    })
    expect(tiktok.createCopyTask).not.toHaveBeenCalled()
  })

  test("only a campaign is copied", async () => {
    expect(
      (await duplicate({ level: "adSet", id: "21" })).result,
    ).toMatchObject({ outcome: "rejected", code: "notSupported" })
  })

  test("code 0 with an ad group error list created nothing: a definite refusal, the request id kept, the slot free", async () => {
    tiktok.createCopyTask.mockResolvedValueOnce({ state: "refused" })
    const { result } = await duplicate()

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })
    expect(historyOf()[0]).toMatchObject({ state: "rejected" })
    // Nothing is held: a second try (a second later, the app's copy limit is 1 a second) goes through.
    vi.setSystemTime(new Date(Date.now() + 2000))
    expect((await duplicate()).result.outcome).toBe("accepted")
  })

  test("TikTok's request id is a positive 64-bit integer as decimal text, a new one per copy", async () => {
    await duplicate()
    vi.setSystemTime(new Date(Date.now() + 60_000))
    resetAdsChangeFake()
    await duplicate()
    const ids = tiktok.createCopyTask.mock.calls.map(
      ([, sent]) => sent.requestId as string,
    )
    for (const requestId of ids) {
      expect(requestId).toMatch(POSITIVE_INTEGER)
      expect(BigInt(requestId)).toBeLessThan(2n ** 63n)
    }
    expect(new Set(ids).size).toBe(2)
  })

  test("a refusal by TikTok is not a copy and its request id is kept in the history", async () => {
    tiktok.createCopyTask.mockRejectedValue(
      new TiktokAdsException("no permission", 40_002, "req-2"),
    )
    const { result } = await duplicate()

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })
    expect(historyOf()[0]).toMatchObject({ state: "rejected" })
    expect(historyOf()[0]?.vendorRequestId).toEqual(expect.any(String))
  })

  test("an answer that never came is unverified, keeps our request id and is never sent again", async () => {
    tiktok.createCopyTask.mockRejectedValue(new Error("socket hang up"))
    const { result } = await duplicate()

    expect(result).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
    })
    const stored = historyOf()[0]?.vendorRequestId
    await recoverAdsChangeRequests(new Date(Date.now() + 3_600_000))
    expect(tiktok.createCopyTask).toHaveBeenCalledTimes(1)
    expect(historyOf()[0]?.vendorRequestId).toBe(stored)
  })

  test("two copies of one campaign at once: the second waits for the object's slot", async () => {
    let release: (value: { state: "task"; taskId: string }) => void = () =>
      undefined
    tiktok.createCopyTask.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    const first = duplicate()
    await vi.waitFor(() => expect(tiktok.createCopyTask).toHaveBeenCalled())
    const second = await duplicate()
    release({ state: "task", taskId: "t" })
    await first

    expect(second.result).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
    })
    expect(tiktok.createCopyTask).toHaveBeenCalledTimes(1)
  })
})
