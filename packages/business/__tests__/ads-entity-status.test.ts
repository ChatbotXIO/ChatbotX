import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  adsSyncRequest,
  changeFake,
  recordInInventory,
  resetAdsChangeFake,
} from "./helpers/ads-change-fake"
import {
  account,
  adRow,
  mocks,
  outcome,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.updateEntityStatus / ads.getEntityRecommendations (stage 1 PR 7) for
// Meta, through the shared report fakes (helpers/ads-report-harness.ts): every
// id resolved through the workspace's own inventory first, one write per
// object per 30 s, read-back, caches keyed by the account's generation.
// ---------------------------------------------------------------------------

const meta = vi.hoisted(() => ({
  updateCampaign: vi.fn(),
  updateAdSet: vi.fn(),
  updateAd: vi.fn(),
  recommendations: vi.fn(),
  audit: vi.fn(),
  logError: vi.fn(),
}))

// Turning on is judged by the activation guard (tested on a real database in integration/ads-activation-guard-db.test.ts); these tests are about the status handlers.
// The approval policy is read by every turn-on: none is set here.
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: { findSettings: vi.fn(() => Promise.resolve(null)) },
}))
vi.mock("../src/ads-entity-management/activation", () => ({
  guardActivation: async () => ({ kind: "proceed", counted: [] }),
  settleActivation: async () => undefined,
  releaseActivation: async () => undefined,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: meta.logError, info: vi.fn() },
}))
// TikTok's adapter is stubbed without a handler here; its handlers are tested in ads-tiktok-entity-status.test.ts.
vi.mock("../src/ads-analytics/tiktok-network-adapter", () => ({
  tiktokReportingAdapter: {
    network: "tiktok",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
// Google's adapter has no status handler; its reads are not part of these tests.
vi.mock("../src/ads-analytics/google-network-adapter", () => ({
  googleReportingAdapter: {
    network: "google",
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
  auditService: { record: meta.audit },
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
  updateCampaignStatus: meta.updateCampaign,
  updateAdSetStatus: meta.updateAdSet,
  updateAdStatus: meta.updateAd,
  getAccountRecommendations: meta.recommendations,
}))

import { FacebookAdsException } from "@chatbotx.io/integration-facebook-ads"
import { readMetaNetworkLevel } from "../src/ads-analytics/meta-network-adapter"
import {
  getAdsEntityRecommendations,
  recoverAdsChangeRequests,
  updateAdsEntityStatus,
} from "../src/ads-entity-management"
import { safeNetworkUrl } from "../src/ads-entity-management/meta-recommendations"
import { WRITE_CALLS_PER_MINUTE } from "../src/ads-entity-management/write-admission"

const WORKSPACE = "1"

const campaign = (id: string, status: string, effective = status) => ({
  id,
  name: `Campaign ${id}`,
  configuredStatus: status,
  effectiveStatus: effective,
  issues: [],
  budget: null,
})

/** Meta's ad list as it stands: what both the inventory and the read-back return. */
const metaAds = new Map<string, { status: string; effective: string }>()
const campaignStatus = new Map<string, string>()

const adsList = () => ({
  data: [...metaAds].map(([id, ad]) =>
    adRow(id, {
      status: ad.status,
      effective_status: ad.effective,
      campaign: { id: "100", name: "Campaign 100" },
      adset: { id: "200", name: "Set 200" },
      issues_info: [],
      ad_review_feedback: [],
    }),
  ),
  truncated: false,
})

const updateStatus = (
  input: Omit<Parameters<typeof updateAdsEntityStatus>[0], "workspaceId">,
  actor: Parameters<typeof updateAdsEntityStatus>[1] = {
    via: "token",
    credentialId: "api-token:1",
  },
) => updateAdsEntityStatus({ ...input, workspaceId: WORKSPACE }, actor)

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  meta.audit.mockReset().mockResolvedValue(true)
  meta.logError.mockReset()
  mocks.sources.current = sourcesOf({ accounts: [account("act_1")] })
  metaAds.clear()
  metaAds.set("11", { status: "ACTIVE", effective: "ACTIVE" })
  metaAds.set("12", { status: "ACTIVE", effective: "ACTIVE" })
  campaignStatus.clear()
  campaignStatus.set("100", "ACTIVE")
  mocks.inventory.mockImplementation(() => Promise.resolve(adsList()))
  mocks.lookup.mockImplementation((input: { adIds: string[] }) =>
    Promise.resolve(
      input.adIds.flatMap((id) => {
        const ad = metaAds.get(id)
        return ad
          ? [{ id, status: ad.status, effective_status: ad.effective }]
          : []
      }),
    ),
  )
  mocks.campaigns.mockImplementation(() =>
    Promise.resolve({
      data: [...campaignStatus].map(([id, status]) => campaign(id, status)),
      truncated: false,
    }),
  )
  const apply = (id: string, status: string) => {
    const ad = metaAds.get(id)
    if (ad) {
      metaAds.set(id, { status, effective: status })
    }
    return Promise.resolve()
  }
  meta.updateAd
    .mockReset()
    .mockImplementation((input: { adId: string; status: string }) =>
      apply(input.adId, input.status),
    )
  meta.updateAdSet.mockReset().mockResolvedValue(undefined)
  meta.updateCampaign
    .mockReset()
    .mockImplementation((input: { campaignId: string; status: string }) => {
      campaignStatus.set(input.campaignId, input.status)
      // Meta keeps the ads' own switch; only their delivery changes.
      for (const [id, ad] of metaAds) {
        metaAds.set(id, {
          status: ad.status,
          effective: input.status === "PAUSED" ? "CAMPAIGN_PAUSED" : ad.status,
        })
      }
      return Promise.resolve()
    })
  meta.recommendations.mockReset().mockResolvedValue({
    data: [],
    truncated: false,
  })
})

describe("ownership before any write", () => {
  test("a foreign, a wrong-level and a malformed id are refused and nothing is sent or read back", async () => {
    const { results } = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["999", "100", "act_1"],
      status: "paused",
    })

    expect(results).toEqual([
      expect.objectContaining({
        id: "999",
        outcome: "rejected",
        code: "notFound",
      }),
      // A campaign id asked as an ad: not in the account's ads.
      expect.objectContaining({
        id: "100",
        outcome: "rejected",
        code: "notFound",
      }),
      expect.objectContaining({
        id: "act_1",
        outcome: "rejected",
        code: "invalidId",
      }),
    ])
    expect(meta.updateAd).not.toHaveBeenCalled()
    expect(meta.updateCampaign).not.toHaveBeenCalled()
    expect(mocks.lookup).not.toHaveBeenCalled()
  })

  test("fails closed when an account's inventory cannot be read", async () => {
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1"), account("act_2")],
    })
    mocks.inventory.mockImplementation((input: { adAccountId: string }) =>
      input.adAccountId === "act_2"
        ? Promise.reject(
            outcome({ status: "stopped", category: "providerUnavailable" }),
          )
        : Promise.resolve(adsList()),
    )

    const { results } = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["999"],
      status: "paused",
    })

    expect(results[0]).toMatchObject({ code: "inventoryUnavailable" })
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("no connection: every id refused with notConnected", async () => {
    mocks.sources.current = sourcesOf({ accounts: [], sources: [] })

    const { results } = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })

    expect(results[0]).toMatchObject({ code: "notConnected" })
  })

  test("a network without a handler (Google is mocked without one here): notSupported, nothing read", async () => {
    for (const network of ["google", "tiktok"] as const) {
      const { results } = await updateStatus({
        network,
        level: "campaign",
        ids: ["1"],
        status: "active",
      })
      expect(results[0]).toMatchObject({
        outcome: "rejected",
        code: "notSupported",
      })
    }
    expect(mocks.resolveSources).not.toHaveBeenCalled()
  })
})

describe("writes", () => {
  test("a partial batch: ours are changed and read back, the foreign one says why, in the request's order", async () => {
    metaAds.set("12", { status: "PAUSED", effective: "PAUSED" })

    const { results } = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11", "999", "12"],
      status: "paused",
    })

    expect(results).toEqual([
      {
        id: "11",
        outcome: "updated",
        adAccountId: "act_1",
        configuredStatus: "PAUSED",
        effectiveStatus: "PAUSED",
        retryAfterSeconds: 30,
      },
      expect.objectContaining({ id: "999", code: "notFound" }),
      expect.objectContaining({
        id: "12",
        outcome: "unchanged",
        configuredStatus: "PAUSED",
      }),
    ])
    expect(meta.updateAd).toHaveBeenCalledTimes(1)
    // The read-back keeps its minimal fields: only the reports ask for the Page identity.
    expect(mocks.lookup).toHaveBeenCalled()
    for (const [lookup] of mocks.lookup.mock.calls) {
      expect(lookup).not.toHaveProperty("withPageIdentity")
      expect(lookup).not.toHaveProperty("withParents")
    }
    expect(meta.audit).toHaveBeenCalledTimes(3)
    const details = meta.audit.mock.calls.map(
      ([entry]) => (entry as { detail: string }).detail,
    )
    expect(details.join("\n")).not.toContain("token")
  })

  test("turning a campaign off sends only the campaign's switch: its ads keep theirs", async () => {
    const { results } = await updateStatus({
      network: "meta",
      level: "campaign",
      ids: ["100"],
      status: "paused",
    })

    expect(results[0]).toMatchObject({
      outcome: "updated",
      configuredStatus: "PAUSED",
    })
    expect(meta.updateAd).not.toHaveBeenCalled()
    expect(meta.updateAdSet).not.toHaveBeenCalled()

    const read = await readMetaNetworkLevel({
      workspaceId: WORKSPACE,
      from: "2026-12-01",
      to: "2026-12-10",
      level: "ad",
      withLevelInsights: true,
    })
    if ("failure" in read) {
      throw new Error("unexpected failure")
    }
    const rows = (read.groups[0]?.rows ?? []).filter((row) =>
      metaAds.has(row.id),
    )
    expect(
      rows.map((row) => [row.id, row.configuredStatus, row.effectiveStatus]),
    ).toEqual([
      ["11", "ACTIVE", "CAMPAIGN_PAUSED"],
      ["12", "ACTIVE", "CAMPAIGN_PAUSED"],
    ])
  })

  test("one write per object per 30 s across concurrent callers; the other waits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      // The first send takes a moment, so the other caller reads the object before it changes.
      const send = meta.updateAd.getMockImplementation()
      meta.updateAd.mockImplementation(async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, 25))
        return send?.(...args)
      })
      const [first, second] = await Promise.all([
        updateStatus({
          network: "meta",
          level: "ad",
          ids: ["11"],
          status: "paused",
        }),
        updateStatus({
          network: "meta",
          level: "ad",
          ids: ["11"],
          status: "paused",
        }),
      ])
      const outcomes = [first.results[0], second.results[0]]
      expect(meta.updateAd).toHaveBeenCalledTimes(1)
      expect(outcomes).toContainEqual(
        expect.objectContaining({ outcome: "updated" }),
      )
      expect(outcomes).toContainEqual(
        expect.objectContaining({
          outcome: "rejected",
          code: "tooSoon",
          retryAfterSeconds: 30,
        }),
      )

      const again = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11"],
        status: "active",
      })
      expect(again.results[0]).toMatchObject({ code: "tooSoon" })

      vi.setSystemTime(Date.now() + 30_000)
      const later = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11"],
        status: "active",
      })
      expect(later.results[0]).toMatchObject({
        outcome: "updated",
        configuredStatus: "ACTIVE",
      })
      expect(meta.updateAd).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test("each object's 30 s count from its own write, however long the batch takes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const ids = Array.from({ length: 12 }, (_, i) => String(300 + i))
      for (const id of ids) {
        metaAds.set(id, { status: "ACTIVE", effective: "ACTIVE" })
      }
      meta.updateAd.mockImplementation(
        (input: { adId: string; status: string }) => {
          // A slow write: the batch takes far longer than 30 s.
          vi.setSystemTime(Date.now() + 20_000)
          metaAds.set(input.adId, { status: input.status, effective: "x" })
          return Promise.resolve()
        },
      )

      const { results } = await updateStatus({
        network: "meta",
        level: "ad",
        ids,
        status: "paused",
      })
      expect(results.every((row) => row.outcome === "updated")).toBe(true)

      // The last write has just finished: another caller must still wait.
      const again = await updateStatus({
        network: "meta",
        level: "ad",
        ids: [ids.at(-1) ?? ""],
        status: "active",
      })
      expect(again.results[0]).toMatchObject({
        outcome: "rejected",
        code: "tooSoon",
        retryAfterSeconds: 30,
      })
      expect(meta.updateAd).toHaveBeenCalledTimes(ids.length)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a write slower than 30 s keeps its slot until it ends; the 30 s count from the end", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
    try {
      let duringWrite: Awaited<ReturnType<typeof updateStatus>> | undefined
      meta.updateAd.mockImplementationOnce(
        async (input: { adId: string; status: string }) => {
          await vi.advanceTimersByTimeAsync(45_000)
          duringWrite = await updateStatus({
            network: "meta",
            level: "ad",
            ids: [input.adId],
            status: "paused",
          })
          metaAds.set(input.adId, { status: input.status, effective: "x" })
        },
      )
      const first = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11"],
        status: "paused",
      })
      expect(first.results[0]).toMatchObject({ outcome: "updated" })
      expect(duringWrite?.results[0]).toMatchObject({
        outcome: "rejected",
        code: "tooSoon",
      })

      vi.setSystemTime(Date.now() + 29_000)
      const beforeCooldown = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11"],
        status: "active",
      })
      expect(beforeCooldown.results[0]).toMatchObject({ code: "tooSoon" })
      expect(meta.updateAd).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  test("after Meta's too-soon answer the slot still ends 30 s later", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
    try {
      meta.updateAd.mockRejectedValueOnce(
        new FacebookAdsException("too soon", 400, 613, 4_841_018),
      )
      const tooSoon = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11"],
        status: "paused",
      })
      expect(tooSoon.results[0]).toMatchObject({ code: "tooSoon" })

      await vi.advanceTimersByTimeAsync(31_000)
      const later = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11"],
        status: "paused",
      })
      expect(later.results[0]).toMatchObject({ outcome: "updated" })
      expect(meta.updateAd).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test("Meta's too-soon answer refuses the row without closing the account; another throttle opens its gate", async () => {
    meta.updateAd.mockRejectedValueOnce(
      new FacebookAdsException("too soon", 400, 613, 4_841_018),
    )
    const tooSoon = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })
    expect(tooSoon.results[0]).toMatchObject({
      outcome: "rejected",
      code: "tooSoon",
      retryAfterSeconds: 30,
    })
    expect(
      [...mocks.kv.keys()].some((key) => key.startsWith("ads:throttle:")),
    ).toBe(false)

    meta.updateAd.mockRejectedValueOnce(
      new FacebookAdsException("limit", 400, 17),
    )
    const throttled = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["12"],
      status: "paused",
    })
    expect(throttled.results[0]).toMatchObject({
      outcome: "rejected",
      code: "throttled",
    })
    expect(
      [...mocks.kv.keys()].some((key) => key.startsWith("ads:throttle:")),
    ).toBe(true)
    expect(meta.updateAd).toHaveBeenCalledTimes(2)
  })

  test("a send that may have gone through is unverified with what Meta shows, never retried", async () => {
    meta.updateAd.mockImplementationOnce((input: { adId: string }) => {
      metaAds.set(input.adId, { status: "PAUSED", effective: "PAUSED" })
      return Promise.reject(
        new FacebookAdsException(
          "socket hang up",
          500,
          "network",
          null,
          "network",
        ),
      )
    })

    const { results } = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })

    expect(results[0]).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
      configuredStatus: "PAUSED",
    })
    expect(meta.updateAd).toHaveBeenCalledTimes(1)
  })

  test("a failed read-back is unverified with no status, never a guess", async () => {
    let reads = 0
    mocks.lookup.mockImplementation(() => {
      reads += 1
      return reads === 1
        ? Promise.resolve([
            { id: "11", status: "ACTIVE", effective_status: "ACTIVE" },
          ])
        : Promise.reject(
            outcome({ status: "stopped", category: "providerUnavailable" }),
          )
    })

    const { results } = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })

    expect(results[0]).toEqual({
      id: "11",
      outcome: "unverified",
      adAccountId: "act_1",
      configuredStatus: null,
      effectiveStatus: null,
      code: "readBackFailed",
      retryAfterSeconds: 30,
    })
  })
})

describe("audit and limits", () => {
  test("a throw after the account's writes reached Meta still audits them and answers per id", async () => {
    let reads = 0
    mocks.lookup.mockImplementation(() => {
      reads += 1
      return reads === 1
        ? Promise.resolve([
            { id: "11", status: "ACTIVE", effective_status: "ACTIVE" },
          ])
        : Promise.reject(new Error("read-back blew up"))
    })

    const { results } = await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11", "999"],
      status: "paused",
    })

    expect(meta.updateAd).toHaveBeenCalledTimes(1)
    expect(results).toEqual([
      expect.objectContaining({
        id: "11",
        outcome: "unverified",
        code: "writeUnconfirmed",
      }),
      expect.objectContaining({ id: "999", code: "notFound" }),
    ])
    const details = meta.audit.mock.calls.map(
      ([entry]) => (entry as { detail: string }).detail,
    )
    expect(details).toHaveLength(2)
    expect(details.some((detail) => detail.includes('"id":"11"'))).toBe(true)
  })

  test("an audit entry that cannot be queued is logged at error", async () => {
    meta.audit.mockResolvedValue(false)

    await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })

    expect(meta.logError).toHaveBeenCalledWith(
      expect.objectContaining({ id: "11", outcome: "updated" }),
      "Ads status write: audit entry not queued",
    )
  })

  test("the audit says whether the builder or a token made the change", async () => {
    await updateStatus(
      { network: "meta", level: "ad", ids: ["11"], status: "paused" },
      { via: "builder", userId: "u1" },
    )
    expect(meta.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: "u1", source: "builder" }),
    )

    await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["12"],
      status: "paused",
    })
    // The token middleware's audit context names the token.
    const [tokenEntry] = meta.audit.mock.lastCall ?? []
    expect(tokenEntry).not.toHaveProperty("source")
    expect(tokenEntry).not.toHaveProperty("userId")
  })

  test(`a workspace past ${WRITE_CALLS_PER_MINUTE} calls a minute is refused per id with the seconds left, nothing sent`, async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-12-24T10:00:15.000Z"))
      for (let call = 0; call < WRITE_CALLS_PER_MINUTE; call += 1) {
        await updateStatus({
          network: "google",
          level: "campaign",
          ids: ["1"],
          status: "paused",
        })
      }
      meta.audit.mockClear()

      const { results } = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11", "12"],
        status: "paused",
      })

      expect(results).toEqual(
        ["11", "12"].map((id) => ({
          id,
          outcome: "rejected",
          adAccountId: null,
          configuredStatus: null,
          effectiveStatus: null,
          code: "throttled",
          retryAfterSeconds: 45,
        })),
      )
      expect(meta.updateAd).not.toHaveBeenCalled()
      expect(meta.audit).not.toHaveBeenCalled()

      vi.setSystemTime(new Date("2026-12-24T10:01:00.000Z"))
      const nextMinute = await updateStatus({
        network: "meta",
        level: "ad",
        ids: ["11"],
        status: "paused",
      })
      expect(nextMinute.results[0]).toMatchObject({ outcome: "updated" })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("caches after a write", () => {
  const readAds = async () => {
    const read = await readMetaNetworkLevel({
      workspaceId: WORKSPACE,
      from: "2026-12-01",
      to: "2026-12-10",
      level: "ad",
      withLevelInsights: true,
    })
    if ("failure" in read) {
      throw new Error("unexpected failure")
    }
    return read.groups[0]?.rows ?? []
  }

  test("a refresh never serves the status from before, though the old snapshot is still stored", async () => {
    expect(
      (await readAds()).find((row) => row.id === "11")?.configuredStatus,
    ).toBe("ACTIVE")
    const storedBefore = [...mocks.kv.keys()].filter((key) =>
      key.startsWith("ads:report:snap:"),
    )

    await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })

    expect(
      (await readAds()).find((row) => row.id === "11")?.configuredStatus,
    ).toBe("PAUSED")
    // The old body is still in Redis: it is its key that no request reaches.
    for (const key of storedBefore) {
      expect(mocks.kv.has(key)).toBe(true)
    }
  })

  test("a build that read Meta before the write finished cannot bring the old status back", async () => {
    let releaseOldRead: (() => void) | null = null
    const oldList = adsList()
    mocks.inventory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseOldRead = () => resolve(oldList)
        }),
    )
    const racing = readAds()
    await vi.waitFor(() => expect(releaseOldRead).not.toBeNull())

    await updateStatus({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })
    releaseOldRead?.()
    // The racing build answers its own caller with what it read...
    expect(
      (await racing).find((row) => row.id === "11")?.configuredStatus,
    ).toBe("ACTIVE")
    // ...but it was stored under the old generation: the next read is fresh.
    expect(
      (await readAds()).find((row) => row.id === "11")?.configuredStatus,
    ).toBe("PAUSED")
  })
})

describe("advice", () => {
  test("only the items naming our object, with links checked; a foreign id reads nothing", async () => {
    meta.recommendations.mockResolvedValue({
      data: [
        {
          type: "FRAGMENTATION",
          objectIds: ["11", "77"],
          url: "https://adsmanager.facebook.com/adsmanager/manage?act=1",
          body: "Merge similar ad sets",
          liftEstimate: "Up to 3% more Traffic",
        },
        {
          type: "OTHER",
          objectIds: ["12"],
          url: "javascript:alert(1)",
          body: "x",
          liftEstimate: null,
        },
      ],
      truncated: false,
    })

    const { results } = await getAdsEntityRecommendations({
      workspaceId: WORKSPACE,
      network: "meta",
      level: "ad",
      ids: ["11", "12", "999"],
    })

    expect(results[0]).toEqual({
      id: "11",
      adAccountId: "act_1",
      state: "ready",
      recommendations: [
        {
          type: "FRAGMENTATION",
          body: "Merge similar ad sets",
          liftEstimate: "Up to 3% more Traffic",
          url: "https://adsmanager.facebook.com/adsmanager/manage?act=1",
          objectIds: ["11", "77"],
        },
      ],
    })
    expect(results[1]?.recommendations[0]?.url).toBeNull()
    expect(results[2]).toMatchObject({ state: "rejected", code: "notFound" })
    expect(meta.recommendations).toHaveBeenCalledTimes(1)
  })

  test("a link is kept only when it is https on an Ads Manager host", () => {
    expect(safeNetworkUrl("https://adsmanager.facebook.com/x")).toBe(
      "https://adsmanager.facebook.com/x",
    )
    expect(safeNetworkUrl("https://facebook.com.evil.example/x")).toBeNull()
    expect(safeNetworkUrl("http://adsmanager.facebook.com/x")).toBeNull()
    expect(safeNetworkUrl("https://user:pw@www.facebook.com/x")).toBeNull()
    expect(safeNetworkUrl("not a url")).toBeNull()
    for (const host of ["www", "business"]) {
      expect(safeNetworkUrl(`https://${host}.facebook.com/x`)).not.toBeNull()
    }
    // Facebook's redirect hosts forward anywhere.
    expect(safeNetworkUrl("https://l.facebook.com/l.php?u=x")).toBeNull()
    expect(safeNetworkUrl("https://lm.facebook.com/l.php?u=x")).toBeNull()
    expect(safeNetworkUrl("https://facebook.com/x")).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// The write foundation (Stage 3 PR 6/7): the durable claim before any send,
// the intent and outcome rows, replay of a key, the admission class, and the
// recovery job that reads back and never sends.
// ---------------------------------------------------------------------------

const pauseAd = (idempotencyKey?: string) =>
  updateAdsEntityStatus(
    {
      workspaceId: WORKSPACE,
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    },
    { via: "token", credentialId: "api-token:1" },
    idempotencyKey === undefined ? {} : { idempotencyKey },
  )

const onlyRequest = () => {
  const [request] = changeFake.requests
  if (!request) {
    throw new Error("no request was claimed")
  }
  return request
}

describe("write foundation", () => {
  beforeEach(() => {
    adsSyncRequest.mockClear()
    recordInInventory.mockClear()
    delete process.env.ADS_WRITES_DISABLED
  })

  test("the request and the intent row are stored before the send, the outcome after, and the request is closed with the answer", async () => {
    let seenAtSend: { state: string; code: unknown } | null = null
    const apply = meta.updateAd.getMockImplementation()
    meta.updateAd.mockImplementation((...args: unknown[]) => {
      const request = onlyRequest()
      seenAtSend = {
        state: request.state,
        code: request.rows.get(0)?.code,
      }
      return apply?.(...args)
    })

    const { results } = await pauseAd()

    expect(seenAtSend).toEqual({ state: "sending", code: "sendAttempted" })
    const request = onlyRequest()
    expect(request.state).toBe("done")
    expect(request.payload).toEqual({
      network: "meta",
      level: "ad",
      ids: ["11"],
      status: "paused",
    })
    expect(request.rows.get(0)).toMatchObject({
      network: "meta",
      adAccountKey: "act_1",
      objectKey: "11",
      field: "status",
      expected: "ACTIVE",
      target: "paused",
      observed: "PAUSED",
      state: "applied",
    })
    expect(results[0]).toMatchObject({ outcome: "updated" })
    expect(request.result).toMatchObject({
      results: [{ id: "11", outcome: "updated", configuredStatus: "PAUSED" }],
    })
  })

  test("the read-back is stored in the inventory with the time the read began, and the account is refreshed once however many writes", async () => {
    const before = Date.now()
    await pauseAd()
    expect(recordInInventory).toHaveBeenCalledTimes(1)
    const [stored] = recordInInventory.mock.calls[0] as unknown as [
      {
        network: string
        level: string
        objects: { objectKey: string; observedAt: Date }[]
      },
    ]
    expect(stored).toMatchObject({ network: "meta", level: "ad" })
    expect(stored.objects[0]?.objectKey).toBe("11")
    expect(stored.objects[0]?.observedAt.getTime()).toBeGreaterThanOrEqual(
      before,
    )
    expect(stored.objects[0]?.observedAt.getTime()).toBeLessThanOrEqual(
      Date.now(),
    )
    expect(adsSyncRequest).toHaveBeenCalledTimes(1)
    expect(adsSyncRequest).toHaveBeenCalledWith(
      expect.objectContaining({ network: "meta", adAccountId: "act_1" }),
    )

    metaAds.set("12", { status: "ACTIVE", effective: "ACTIVE" })
    await updateAdsEntityStatus(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        level: "ad",
        ids: ["12"],
        status: "paused",
      },
      { via: "token", credentialId: "api-token:1" },
    )
    expect(adsSyncRequest).toHaveBeenCalledTimes(1)
  })

  test("the same key and input answers with the stored result and sends nothing; another input is refused; one still running conflicts", async () => {
    const first = await pauseAd("key-1")
    meta.updateAd.mockClear()
    const replay = await pauseAd("key-1")
    expect(replay).toMatchObject({
      results: [{ id: "11", outcome: "updated", configuredStatus: "PAUSED" }],
    })
    expect(first.results[0]?.outcome).toBe("updated")
    expect(meta.updateAd).not.toHaveBeenCalled()
    expect(changeFake.requests).toHaveLength(1)

    await expect(
      updateAdsEntityStatus(
        {
          workspaceId: WORKSPACE,
          network: "meta",
          level: "ad",
          ids: ["11"],
          status: "active",
        },
        { via: "token", credentialId: "api-token:1" },
        { idempotencyKey: "key-1" },
      ),
    ).rejects.toMatchObject({
      code: "idempotencyKeyReused",
      httpStatusCode: 422,
    })

    onlyRequest().state = "sending"
    await expect(pauseAd("key-1")).rejects.toMatchObject({
      code: "idempotencyKeyConflict",
      httpStatusCode: 409,
    })
  })

  test("a retry of an applied key is answered while writes are switched off, a new write is refused with nothing claimed or sent", async () => {
    await pauseAd("key-1")
    meta.updateAd.mockClear()
    process.env.ADS_WRITES_DISABLED = "true"

    const replay = await pauseAd("key-1")
    expect(replay.results[0]).toMatchObject({ outcome: "updated" })

    const fresh = await pauseAd("key-2")
    expect(fresh.results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(changeFake.requests).toHaveLength(1)
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("Redis down fails closed: nothing is claimed or sent", async () => {
    mocks.failing.add("incrWithWindow")
    const { results } = await pauseAd()
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(changeFake.requests).toHaveLength(0)
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("a request that cannot be claimed sends nothing", async () => {
    changeFake.failing.add("claimRequest")
    const { results } = await pauseAd()
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("an intent that cannot be stored sends nothing for that object", async () => {
    changeFake.failing.add("settleChanges")
    const { results } = await pauseAd()
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("a send whose read-back still shows the old value is unknown in the history, never rejected", async () => {
    meta.updateAd.mockImplementation(() => Promise.resolve())
    const { results } = await pauseAd()
    expect(results[0]).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
    })
    expect(onlyRequest().rows.get(0)).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
      observed: "ACTIVE",
    })
  })

  test("a crash after the send: the recovery job reads the object back, never sends again, and a retry of the key sees it unverified at the target", async () => {
    const apply = meta.updateAd.getMockImplementation()
    meta.updateAd.mockImplementation((...args: unknown[]) => {
      // The change reaches Meta, then the database goes away before the answer is stored.
      const sent = apply?.(...args)
      changeFake.failing.add("settleChanges")
      changeFake.failing.add("finishRequestFromRows")
      return sent
    })
    await pauseAd("key-1")
    changeFake.failing.clear()
    const request = onlyRequest()
    expect(request.state).toBe("sending")
    expect(request.rows.get(0)).toMatchObject({ code: "sendAttempted" })
    meta.updateAd.mockClear()

    const run = await recoverAdsChangeRequests()

    expect(run).toEqual({ taken: 1, closed: 1 })
    expect(meta.updateAd).not.toHaveBeenCalled()
    expect(request.state).toBe("done")
    expect(request.rows.get(0)).toMatchObject({
      state: "applied",
      code: "recovered",
      observed: "PAUSED",
    })
    const replay = await pauseAd("key-1")
    expect(replay.results[0]).toMatchObject({
      outcome: "unverified",
      configuredStatus: "PAUSED",
    })
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("recovery that reads the old value leaves the change unknown (it may land later), not failed, and still sends nothing", async () => {
    meta.updateAd.mockImplementation(() => {
      changeFake.failing.add("settleChanges")
      changeFake.failing.add("finishRequestFromRows")
      return Promise.resolve()
    })
    await pauseAd()
    changeFake.failing.clear()
    meta.updateAd.mockClear()

    await recoverAdsChangeRequests()

    const request = onlyRequest()
    expect(request.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
    })
    expect(request.state).toBe("done")
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("recovery that cannot read tries again on a later run, and gives up as unknown after the attempt limit", async () => {
    meta.updateAd.mockImplementation(() => {
      changeFake.failing.add("settleChanges")
      changeFake.failing.add("finishRequestFromRows")
      return Promise.resolve()
    })
    await pauseAd()
    changeFake.failing.clear()
    mocks.sources.current = sourcesOf({ accounts: [] })

    const first = await recoverAdsChangeRequests()
    expect(first).toEqual({ taken: 1, closed: 0 })
    expect(onlyRequest().state).toBe("sending")

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await recoverAdsChangeRequests()
    }
    const request = onlyRequest()
    expect(request.state).toBe("done")
    expect(request.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "readBackFailed",
    })
  })

  test("an id with no row was never sent: the recovered answer refuses it as unavailable", async () => {
    changeFake.failing.add("settleChanges")
    meta.updateAd.mockClear()
    await pauseAd("key-1")
    changeFake.failing.clear()
    const request = onlyRequest()
    expect(request.state).toBe("done")
    await recoverAdsChangeRequests()
    expect(meta.updateAd).not.toHaveBeenCalled()
    const replay = await pauseAd("key-1")
    expect(replay.results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
  })
})

describe("write foundation: review findings", () => {
  beforeEach(() => {
    adsSyncRequest.mockClear()
    recordInInventory.mockClear()
    delete process.env.ADS_WRITES_DISABLED
  })

  test("a call the recovery job already took over stores no intent and sends nothing", async () => {
    changeFake.afterClaim = (request) => {
      request.state = "recovering"
    }
    const { results } = await pauseAd()
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerUnavailable",
    })
    expect(meta.updateAd).not.toHaveBeenCalled()
    // Only the refusal is on record, never an intent.
    expect(onlyRequest().rows.get(0)).toMatchObject({
      state: "rejected",
      code: "providerUnavailable",
    })
  })

  test("a send whose outcome rows could not be stored leaves the request open; recovery closes it from a read, without sending", async () => {
    const apply = meta.updateAd.getMockImplementation()
    meta.updateAd.mockImplementation((...args: unknown[]) => {
      const sent = apply?.(...args)
      // Only the outcome write fails; closing the request would still work.
      changeFake.failing.add("settleChanges")
      return sent
    })
    await pauseAd("key-1")
    changeFake.failing.clear()
    const request = onlyRequest()
    expect(request.state).toBe("sending")
    expect(request.rows.get(0)).toMatchObject({ code: "sendAttempted" })
    await expect(pauseAd("key-1")).rejects.toMatchObject({
      code: "idempotencyKeyConflict",
    })
    meta.updateAd.mockClear()

    expect(await recoverAdsChangeRequests()).toEqual({ taken: 1, closed: 1 })

    expect(request.state).toBe("done")
    expect(request.rows.get(0)).toMatchObject({
      state: "applied",
      code: "recovered",
    })
    expect(meta.updateAd).not.toHaveBeenCalled()
  })

  test("a send whose answer was lost but whose read-back shows the target is stored applied (unattributed) and answered unverified", async () => {
    meta.updateAd.mockImplementationOnce((input: { adId: string }) => {
      metaAds.set(input.adId, { status: "PAUSED", effective: "PAUSED" })
      return Promise.reject(
        new FacebookAdsException(
          "socket hang up",
          500,
          "network",
          null,
          "network",
        ),
      )
    })
    const { results } = await pauseAd("key-1")
    expect(results[0]).toMatchObject({
      outcome: "unverified",
      configuredStatus: "PAUSED",
      code: "writeUnconfirmed",
    })
    expect(onlyRequest().rows.get(0)).toMatchObject({
      state: "applied",
      code: "unattributed",
      observed: "PAUSED",
    })
    const replay = await pauseAd("key-1")
    expect(replay.results[0]).toMatchObject({
      outcome: "unverified",
      configuredStatus: "PAUSED",
    })
  })

  test("the replay of a key equals the first answer, retry guidance included, for every kind of row", async () => {
    metaAds.set("12", { status: "PAUSED", effective: "PAUSED" })
    const input = {
      network: "meta",
      level: "ad",
      ids: ["11", "12", "999"],
      status: "paused",
    } as const
    const actor = { via: "token", credentialId: "api-token:1" } as const
    const first = await updateAdsEntityStatus(
      { ...input, workspaceId: WORKSPACE },
      actor,
      { idempotencyKey: "same" },
    )
    expect(first.results.map((row) => row.outcome)).toEqual([
      "updated",
      "unchanged",
      "rejected",
    ])
    expect(first.results[0]?.retryAfterSeconds).toBe(30)
    const replay = await updateAdsEntityStatus(
      { ...input, workspaceId: WORKSPACE },
      actor,
      { idempotencyKey: "same" },
    )
    expect(replay).toEqual(first)
  })

  test("a vendor refusal keeps the before-value and the account the intent recorded", async () => {
    meta.updateAd.mockRejectedValueOnce(
      new FacebookAdsException("bad request", 400, 100),
    )
    const { results } = await pauseAd()
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })
    expect(onlyRequest().rows.get(0)).toMatchObject({
      state: "rejected",
      expected: "ACTIVE",
      adAccountKey: "act_1",
    })
  })

  test("a recovered Meta read stores only the own switch in the inventory, never an invented delivery status", async () => {
    const apply = meta.updateAd.getMockImplementation()
    meta.updateAd.mockImplementation((...args: unknown[]) => {
      const sent = apply?.(...args)
      changeFake.failing.add("settleChanges")
      changeFake.failing.add("finishRequestFromRows")
      return sent
    })
    await pauseAd()
    changeFake.failing.clear()
    recordInInventory.mockClear()
    await recoverAdsChangeRequests()
    const [stored] = recordInInventory.mock.calls[0] as unknown as [
      { objects: { effectiveStatus: string | null }[] },
    ]
    expect(stored.objects[0]?.effectiveStatus).toBeNull()
  })
})
