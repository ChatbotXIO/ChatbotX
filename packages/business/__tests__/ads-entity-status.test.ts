import { beforeEach, describe, expect, test, vi } from "vitest"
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
  updateAdsEntityStatus,
} from "../src/ads-entity-management"
import { safeNetworkUrl } from "../src/ads-entity-management/meta-recommendations"
import { ENTITY_STATUS_CALLS_PER_MINUTE } from "../src/ads-entity-management/service"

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
  actor: Parameters<typeof updateAdsEntityStatus>[1] = { via: "token" },
) => updateAdsEntityStatus({ ...input, workspaceId: WORKSPACE }, actor)

beforeEach(() => {
  resetAdsReportMocks()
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

  test(`a workspace past ${ENTITY_STATUS_CALLS_PER_MINUTE} calls a minute is refused per id with the seconds left, nothing sent`, async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-12-24T10:00:15.000Z"))
      for (let call = 0; call < ENTITY_STATUS_CALLS_PER_MINUTE; call += 1) {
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
