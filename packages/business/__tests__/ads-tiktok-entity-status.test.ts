import { beforeEach, describe, expect, test, vi } from "vitest"
import { changeFake, resetAdsChangeFake } from "./helpers/ads-change-fake"
import { resetAdsReportMocks } from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.updateEntityStatus / ads.getEntityRecommendations for TikTok (stage 1
// PR 7). TikTok's answers (the integration's functions) and the connection are
// faked, shaped from the v1.3 docs (docs only, not checked on a real
// account); Redis (slots, generations, request gate, caches) runs on the
// shared in-memory fake (helpers/ads-report-harness.ts). The exact requests
// are tested in integrations/tiktok-ads/__tests__/entity-management.test.ts.
// ---------------------------------------------------------------------------

const tiktok = vi.hoisted(() => ({
  readReportingAccess: vi.fn(),
  listCampaignsPage: vi.fn(),
  listAdGroupsPage: vi.fn(),
  listAdsPage: vi.fn(),
  updateStatus: vi.fn(),
  readStatuses: vi.fn(),
  diagnoses: vi.fn(),
  audit: vi.fn(),
}))

// The approval policy is read by every turn-on: none is set here.
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: { findSettings: vi.fn(() => Promise.resolve(null)) },
}))
vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: {
    getAdAccountSelection: async () => ({ meta: null, tiktok: null }),
  },
}))
// Turning on is judged by the activation guard (tested on a real database in integration/ads-activation-guard-db.test.ts); these tests are about the status handlers.
vi.mock("../src/ads-entity-management/activation", () => ({
  guardActivation: async () => ({ kind: "proceed", counted: [] }),
  settleActivation: async () => undefined,
  releaseActivation: async () => undefined,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
// Meta's and Google's adapters are not part of these tests.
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
vi.mock("../src/ads-entity-management/inventory-record", async () => ({
  recordStatusInInventory: (await import("./helpers/ads-change-fake"))
    .recordInInventory,
}))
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
  listAdsPage: tiktok.listAdsPage,
  updateTiktokEntityStatus: tiktok.updateStatus,
  readTiktokOperationStatuses: tiktok.readStatuses,
  getTiktokAdGroupDiagnoses: tiktok.diagnoses,
}))
vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: {
    readReportingAccess: tiktok.readReportingAccess,
  },
}))

import {
  TiktokAdsException,
  TiktokAdsTransportError,
} from "@chatbotx.io/integration-tiktok-ads"
import { mutationGenerationOf } from "../src/ads-analytics/mutation-generation"
import { ADS_REPORTING_ADAPTERS } from "../src/ads-analytics/network-adapter"
import {
  getAdsEntityRecommendations,
  recoverAdsChangeRequests,
  updateAdsEntityStatus,
} from "../src/ads-entity-management"
import { reserveObjectChange } from "../src/ads-entity-management/reservation"

const WORKSPACE = "1"
const ADVERTISER = "700"
const TOKEN = "secret-token"

type Level = "campaign" | "adGroup" | "ad"

/** The status read as TikTok answers it: the switch and the secondary status. */
type Listed = { status: string; secondary?: string }

/** TikTok's advertiser as it stands: the listings and every status read come from here. */
const account = vi.hoisted(() => ({
  campaigns: new Map<
    string,
    { status: string; secondary?: string; type: string }
  >(),
  adGroups: new Map<
    string,
    { status: string; secondary?: string; type: string }
  >(),
  ads: new Map<
    string,
    {
      status: string
      secondary?: string
      type: string
      adIdV2: string | null
      smartPlusAdId: string | null
    }
  >(),
}))

/** What the status endpoint answers; default: every id changed. */
const writeAnswer = vi.hoisted(() => ({
  answer: null as null | ((ids: string[]) => unknown),
}))

const statusOf = (
  target: { level: Level; smartPlus: boolean },
  id: string,
): Listed | undefined => {
  if (target.level === "campaign") {
    return account.campaigns.get(id)
  }
  if (target.level === "adGroup") {
    return account.adGroups.get(id)
  }
  return (
    account.ads.get(id) ??
    [...account.ads.values()].find((ad) => ad.smartPlusAdId === id)
  )
}

const setStatus = (
  target: { level: Level; smartPlus: boolean },
  id: string,
  status: string,
) => {
  if (target.level === "campaign") {
    account.campaigns.set(id, {
      ...(account.campaigns.get(id) ?? { type: "MANUAL" }),
      status,
    })
  } else if (target.level === "adGroup") {
    account.adGroups.set(id, {
      ...(account.adGroups.get(id) ?? { type: "MANUAL" }),
      status,
    })
  } else {
    for (const [key, ad] of account.ads) {
      if (key === id || ad.smartPlusAdId === id) {
        account.ads.set(key, { ...ad, status })
      }
    }
  }
}

const updateStatus = (
  input: Omit<Parameters<typeof updateAdsEntityStatus>[0], "workspaceId">,
) =>
  updateAdsEntityStatus(
    { ...input, workspaceId: WORKSPACE },
    { via: "token", credentialId: "api-token:1" },
  )

const recommendations = (
  input: Omit<Parameters<typeof getAdsEntityRecommendations>[0], "workspaceId">,
) => getAdsEntityRecommendations({ ...input, workspaceId: WORKSPACE })

const writeCalls = () =>
  tiktok.updateStatus.mock.calls.map(([token, input]) => ({ token, ...input }))

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  tiktok.audit.mockReset().mockResolvedValue(true)
  account.campaigns = new Map([
    ["11", { status: "ENABLE", type: "MANUAL" }],
    ["12", { status: "DISABLE", type: "MANUAL" }],
    ["13", { status: "ENABLE", type: "UPGRADED_SMART_PLUS" }],
    ["14", { status: "ENABLE", type: "SMART_PLUS" }],
  ])
  account.adGroups = new Map([
    ["21", { status: "ENABLE", type: "MANUAL" }],
    ["22", { status: "ENABLE", type: "UPGRADED_SMART_PLUS" }],
  ])
  account.ads = new Map([
    // A manual ad: `ad_id_v2` differs from the `ad_id` the status endpoint takes.
    [
      "301",
      {
        status: "ENABLE",
        type: "MANUAL",
        adIdV2: "901",
        smartPlusAdId: null,
      },
    ],
    // A creative of an Upgraded Smart+ ad: the ad is its `smart_plus_ad_id`.
    [
      "302",
      {
        status: "ENABLE",
        type: "UPGRADED_SMART_PLUS_CREATIVE",
        adIdV2: null,
        smartPlusAdId: "950",
      },
    ],
  ])
  writeAnswer.answer = null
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
      items: [...account.campaigns].map(([id, entry]) => ({
        id,
        name: id,
        operationStatus: entry.status,
        automationType: entry.type,
        budget: null,
      })),
      totalPage: 1,
    }),
  )
  tiktok.listAdGroupsPage.mockReset().mockImplementation(() =>
    Promise.resolve({
      items: [...account.adGroups].map(([id, entry]) => ({
        id,
        name: id,
        campaignId: "11",
        operationStatus: entry.status,
        automationType: entry.type,
        budget: null,
      })),
      totalPage: 1,
    }),
  )
  tiktok.listAdsPage.mockReset().mockImplementation(() =>
    Promise.resolve({
      items: [...account.ads].map(([adId, entry]) => ({
        adId,
        adIdV2: entry.adIdV2,
        smartPlusAdId: entry.smartPlusAdId,
        name: adId,
        campaignId: "11",
        adGroupId: "21",
        automationType: entry.type,
        operationStatus: entry.status,
      })),
      totalPage: 1,
    }),
  )
  tiktok.readStatuses.mockReset().mockImplementation(
    (
      _token: string,
      input: {
        target: { level: Level; smartPlus: boolean }
        ids: string[]
      },
    ) =>
      Promise.resolve(
        new Map(
          input.ids.flatMap((id) => {
            const listed = statusOf(input.target, id)
            return listed === undefined
              ? []
              : [
                  [
                    id,
                    {
                      operationStatus: listed.status,
                      secondaryStatus: listed.secondary ?? null,
                    },
                  ] as const,
                ]
          }),
        ),
      ),
  )
  tiktok.updateStatus.mockReset().mockImplementation(
    (
      _token: string,
      input: {
        target: { level: Level; smartPlus: boolean }
        ids: string[]
        status: string
      },
    ) => {
      if (writeAnswer.answer) {
        return Promise.resolve(writeAnswer.answer(input.ids))
      }
      for (const id of input.ids) {
        setStatus(input.target, id, input.status)
      }
      return Promise.resolve({ updated: input.ids, failed: [] })
    },
  )
  tiktok.diagnoses.mockReset().mockResolvedValue([])
})

describe("registry", () => {
  test("TikTok declares the switch at every level and both handlers", () => {
    const adapter = ADS_REPORTING_ADAPTERS.tiktok
    expect(adapter.capabilities.actions.status).toEqual([
      "campaign",
      "adSet",
      "ad",
    ])
    expect(adapter.updateEntityStatus).toBeTypeOf("function")
    expect(adapter.readRecommendations).toBeTypeOf("function")
  })
})

describe("ownership before any write", () => {
  test("a malformed and a foreign id are refused; nothing is written", async () => {
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["x;DROP", "99"],
      status: "paused",
    })
    expect(results).toEqual([
      expect.objectContaining({
        id: "x;DROP",
        outcome: "rejected",
        code: "invalidId",
      }),
      expect.objectContaining({
        id: "99",
        outcome: "rejected",
        code: "notFound",
      }),
    ])
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
    expect(tiktok.readStatuses).not.toHaveBeenCalled()

    // With the inventory cached, a foreign id costs no TikTok call at all.
    tiktok.listCampaignsPage.mockClear()
    await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["99"],
      status: "active",
    })
    expect(tiktok.listCampaignsPage).not.toHaveBeenCalled()
  })

  test("a malformed id alone reads nothing at all", async () => {
    await updateStatus({
      network: "tiktok",
      level: "ad",
      ids: ["1 OR 1=1"],
      status: "paused",
    })
    expect(tiktok.readReportingAccess).not.toHaveBeenCalled()
    expect(tiktok.listAdsPage).not.toHaveBeenCalled()
  })

  test("an id of another level is not found at this level", async () => {
    const { results } = await updateStatus({
      network: "tiktok",
      level: "adSet",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ outcome: "rejected", code: "notFound" })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("a legacy Smart+ campaign is notSupported, never sent", async () => {
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["14"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "notSupported",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("no TikTok connection: every id refused, TikTok never called", async () => {
    tiktok.readReportingAccess.mockResolvedValue({ kind: "notConnected" })
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ code: "notConnected" })
    expect(tiktok.listCampaignsPage).not.toHaveBeenCalled()
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })
})

describe("writes", () => {
  test.each([
    ["campaign", "campaign", "11", false],
    ["adSet", "adGroup", "21", false],
    ["ad", "ad", "901", false],
  ] as const)("%s: one request at TikTok's level, read back", async (level, tiktokLevel, id, smartPlus) => {
    const { results } = await updateStatus({
      network: "tiktok",
      level,
      ids: [id],
      status: "paused",
    })
    // An ordinary ad is switched by its `ad_id` (301), shown by its `ad_id_v2` (901).
    const sent = level === "ad" ? "301" : id
    expect(writeCalls()).toEqual([
      {
        token: TOKEN,
        advertiserId: ADVERTISER,
        target: { level: tiktokLevel, smartPlus },
        ids: [sent],
        status: "DISABLE",
      },
    ])
    expect(results).toEqual([
      {
        id,
        outcome: "updated",
        adAccountId: ADVERTISER,
        configuredStatus: "DISABLE",
        effectiveStatus: null,
      },
    ])
    // Before and after: two reads of the advertiser's own objects.
    expect(tiktok.readStatuses).toHaveBeenCalledTimes(2)
  })

  test("Upgraded Smart+ objects go to the Smart+ family, an ad by its smart_plus_ad_id", async () => {
    await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["13"],
      status: "paused",
    })
    await updateStatus({
      network: "tiktok",
      level: "ad",
      ids: ["950"],
      status: "paused",
    })
    expect(writeCalls().map((call) => [call.target, call.ids])).toEqual([
      [{ level: "campaign", smartPlus: true }, ["13"]],
      [{ level: "ad", smartPlus: true }, ["950"]],
    ])
  })

  test("ordinary and Smart+ objects of one call are sent in separate requests", async () => {
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11", "13"],
      status: "paused",
    })
    expect(writeCalls().map((call) => call.target.smartPlus)).toEqual([
      false,
      true,
    ])
    expect(results.map((row) => row.outcome)).toEqual(["updated", "updated"])
  })

  test("already at the target: unchanged, nothing sent", async () => {
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["12"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "unchanged",
      configuredStatus: "DISABLE",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("45 ids are sent 20 at a time", async () => {
    account.campaigns = new Map(
      Array.from({ length: 45 }, (_, index) => [
        String(1000 + index),
        { status: "ENABLE", type: "MANUAL" },
      ]),
    )
    const ids = [...account.campaigns.keys()]
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ids.slice(0, 45),
      status: "paused",
    })
    expect(writeCalls().map((call) => call.ids.length)).toEqual([20, 20, 5])
    expect(results.every((row) => row.outcome === "updated")).toBe(true)
  })

  test("a failed id in error_list is refused with a code, the others updated", async () => {
    writeAnswer.answer = (ids) => {
      setStatus({ level: "adGroup", smartPlus: false }, "21", "DISABLE")
      return { updated: ids.filter((id) => id === "21"), failed: ["23"] }
    }
    account.adGroups.set("23", { status: "ENABLE", type: "MANUAL" })
    const { results } = await updateStatus({
      network: "tiktok",
      level: "adSet",
      ids: ["21", "23"],
      status: "paused",
    })
    expect(results.map((row) => [row.id, row.outcome, row.code])).toEqual([
      ["21", "updated", undefined],
      ["23", "rejected", "providerRejected"],
    ])
  })

  test("a refused change is audited once per id, never with a token", async () => {
    await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11", "99"],
      status: "paused",
    })
    expect(tiktok.audit).toHaveBeenCalledTimes(2)
    for (const [entry] of tiktok.audit.mock.calls) {
      expect(JSON.stringify(entry)).not.toContain(TOKEN)
    }
  })

  test("the advertiser's generation moves, so a refresh reads the new status", async () => {
    const before = await mutationGenerationOf("tiktok", ADVERTISER)
    await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(await mutationGenerationOf("tiktok", ADVERTISER)).not.toBe(before)
  })

  test("a deleted or frozen object cannot be switched", async () => {
    account.campaigns.set("15", { status: "DELETE", type: "MANUAL" })
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["15"],
      status: "active",
    })
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })
})

describe("an object listed as deleted", () => {
  test.each([
    ["its own delete", "CAMPAIGN_STATUS_DELETE"],
    ["a deleted parent", "ADGROUP_STATUS_CAMPAIGN_DELETE"],
    ["the unprefixed delete", "STATUS_DELETE"],
  ])("ENABLE with %s is refused, nothing is sent", async (_label, secondary) => {
    account.campaigns.set("16", {
      status: "ENABLE",
      secondary,
      type: "MANUAL",
    })
    for (const status of ["active", "paused"] as const) {
      const { results } = await updateStatus({
        network: "tiktok",
        level: "campaign",
        ids: ["16"],
        status,
      })
      expect(results[0]).toMatchObject({
        outcome: "rejected",
        code: "providerRejected",
      })
    }
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("a Smart+ ad deleted while its creatives are ENABLE is refused, nothing is sent", async () => {
    account.ads.set("302", {
      status: "ENABLE",
      secondary: "AD_STATUS_DELETE",
      type: "UPGRADED_SMART_PLUS_CREATIVE",
      adIdV2: null,
      smartPlusAdId: "950",
    })
    const { results } = await updateStatus({
      network: "tiktok",
      level: "ad",
      ids: ["950"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("a live object with a non-delete secondary status still writes", async () => {
    account.campaigns.set("17", {
      status: "ENABLE",
      secondary: "CAMPAIGN_STATUS_NOT_DELETE",
      type: "MANUAL",
    })
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["17"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ outcome: "updated" })
    expect(tiktok.updateStatus).toHaveBeenCalledTimes(1)
  })
})

describe("failures", () => {
  test("TikTok's throttle answer is refused as throttled, opens the gate, is not retried", async () => {
    writeAnswer.answer = () => {
      throw new TiktokAdsException("too frequent", 40_100, "r1")
    }
    const first = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(first.results[0]).toMatchObject({
      outcome: "rejected",
      code: "throttled",
      retryAfterSeconds: 300,
    })
    expect(tiktok.updateStatus).toHaveBeenCalledTimes(1)

    // The gate of that endpoint is open: the next change is refused without calling TikTok.
    const second = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(second.results[0]).toMatchObject({ code: "throttled" })
    expect(tiktok.updateStatus).toHaveBeenCalledTimes(1)
  })

  test("a parameter error is a refusal; an invalid token asks to reconnect", async () => {
    writeAnswer.answer = () => {
      throw new TiktokAdsException("param", 40_002)
    }
    const rejected = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(rejected.results[0]).toMatchObject({ code: "providerRejected" })

    writeAnswer.answer = () => {
      throw new TiktokAdsException("token", 40_105)
    }
    const reconnect = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(reconnect.results[0]).toMatchObject({ code: "reconnectRequired" })
  })

  test("a TikTok system error may have changed it: read back, unverified, sent once", async () => {
    writeAnswer.answer = (ids) => {
      for (const id of ids) {
        setStatus({ level: "campaign", smartPlus: false }, id, "DISABLE")
      }
      throw new TiktokAdsException("system error", 51_065, "r2")
    }
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
      configuredStatus: "DISABLE",
    })
    expect(tiktok.updateStatus).toHaveBeenCalledTimes(1)
  })

  test("a dropped connection is unverified too, and the read-back that fails says so", async () => {
    writeAnswer.answer = () => {
      throw new TiktokAdsTransportError("campaign/status/update", "timeout")
    }
    tiktok.readStatuses
      .mockImplementationOnce(() =>
        Promise.resolve(
          new Map([
            ["11", { operationStatus: "ENABLE", secondaryStatus: null }],
          ]),
        ),
      )
      .mockImplementationOnce(() => Promise.reject(new Error("down")))
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
      configuredStatus: null,
    })
  })

  test("an object being changed right now is refused with tooSoon", async () => {
    const held = await reserveObjectChange("tiktok", "11")
    expect(held.kind).toBe("held")
    const { results } = await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ outcome: "rejected", code: "tooSoon" })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("the slot is freed once the write is done (no cooldown TikTok documents)", async () => {
    await updateStatus({
      network: "tiktok",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    const again = await reserveObjectChange("tiktok", "11")
    expect(again.kind).toBe("held")
  })
})

describe("advice", () => {
  test("a campaign and an ad are notSupported without any call", async () => {
    for (const level of ["campaign", "ad"] as const) {
      const { results } = await recommendations({
        network: "tiktok",
        level,
        ids: ["11"],
      })
      expect(results[0]).toMatchObject({
        state: "rejected",
        code: "notSupported",
      })
    }
    expect(tiktok.diagnoses).not.toHaveBeenCalled()
    expect(tiktok.listCampaignsPage).not.toHaveBeenCalled()
  })

  test("an ad group's diagnosis comes back as typed advice with no link", async () => {
    tiktok.diagnoses.mockResolvedValue([
      {
        adGroupId: "21",
        suggestions: [
          { category: "bid_and_budget", issue: "SUGGEST_BUDGET", adId: null },
          { category: "creative", issue: "NOBGM", adId: "301" },
        ],
      },
    ])
    const { results } = await recommendations({
      network: "tiktok",
      level: "adSet",
      ids: ["21", "99", "22"],
    })
    expect(results).toEqual([
      {
        id: "21",
        adAccountId: ADVERTISER,
        state: "ready",
        recommendations: [
          {
            type: "bid_and_budget:SUGGEST_BUDGET",
            body: null,
            liftEstimate: null,
            url: null,
            objectIds: ["21"],
          },
          {
            type: "creative:NOBGM",
            body: null,
            liftEstimate: null,
            url: null,
            objectIds: ["21", "301"],
          },
        ],
      },
      {
        id: "99",
        adAccountId: null,
        state: "rejected",
        code: "notFound",
        recommendations: [],
      },
      // An Upgraded Smart+ ad group: the docs do not say it is diagnosed.
      {
        id: "22",
        adAccountId: null,
        state: "rejected",
        code: "notSupported",
        recommendations: [],
      },
    ])
    expect(tiktok.diagnoses).toHaveBeenCalledTimes(1)
    expect(tiktok.diagnoses.mock.calls[0]?.[1]).toEqual({
      advertiserId: ADVERTISER,
      adGroupIds: ["21"],
    })
  })

  test("an ad group TikTok returns nothing for is ready with no advice, read once per 10 minutes", async () => {
    const input = {
      network: "tiktok",
      level: "adSet",
      ids: ["21"],
    } as const
    const first = await recommendations(input)
    expect(first.results[0]).toMatchObject({
      state: "ready",
      recommendations: [],
    })
    await recommendations(input)
    expect(tiktok.diagnoses).toHaveBeenCalledTimes(1)
  })

  test("a failed read is unavailable with why, and is not cached", async () => {
    tiktok.diagnoses.mockRejectedValueOnce(
      new TiktokAdsException("system", 51_065),
    )
    const { results } = await recommendations({
      network: "tiktok",
      level: "adSet",
      ids: ["21"],
    })
    expect(results[0]).toMatchObject({
      state: "unavailable",
      code: "providerUnavailable",
    })
    await recommendations({ network: "tiktok", level: "adSet", ids: ["21"] })
    expect(tiktok.diagnoses).toHaveBeenCalledTimes(2)
  })
})

describe("write foundation (TikTok)", () => {
  test("a crash after the send: recovery reads the ad group through its write id and never sends again", async () => {
    const apply = tiktok.updateStatus.getMockImplementation()
    tiktok.updateStatus.mockImplementation((...args: unknown[]) => {
      const sent = apply?.(...args)
      changeFake.failing.add("settleChanges")
      changeFake.failing.add("finishRequestFromRows")
      return sent
    })
    await updateStatus({
      network: "tiktok",
      level: "adSet",
      ids: ["21"],
      status: "paused",
    })
    changeFake.failing.clear()
    expect(changeFake.requests[0]?.state).toBe("sending")
    tiktok.updateStatus.mockClear()

    const run = await recoverAdsChangeRequests()

    expect(run).toEqual({ taken: 1, closed: 1 })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "applied",
      code: "recovered",
      observed: "DISABLE",
      adAccountKey: ADVERTISER,
    })
    expect(tiktok.updateStatus).not.toHaveBeenCalled()
  })

  test("recovery that finds the object under another account than the one pinned in the intent leaves it unknown", async () => {
    tiktok.updateStatus.mockImplementation(() => {
      changeFake.failing.add("settleChanges")
      changeFake.failing.add("finishRequestFromRows")
      return Promise.resolve({ updated: ["21"], failed: [] })
    })
    await updateStatus({
      network: "tiktok",
      level: "adSet",
      ids: ["21"],
      status: "paused",
    })
    changeFake.failing.clear()
    const row = changeFake.requests[0]?.rows.get(0)
    if (row) {
      row.adAccountKey = "another-advertiser"
    }

    await recoverAdsChangeRequests()

    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
    })
  })
})
