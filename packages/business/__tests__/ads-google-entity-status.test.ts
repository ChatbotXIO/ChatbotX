import { beforeEach, describe, expect, test, vi } from "vitest"
import { changeFake, resetAdsChangeFake } from "./helpers/ads-change-fake"
import { resetAdsReportMocks } from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.updateEntityStatus / ads.getEntityRecommendations for Google (stage 1
// PR 7). Google's answers (the integration's actions), the connection and the
// daily operation quota are faked, shaped from the v25 docs (docs only, not
// checked on a real account); Redis (slots, generations, caches) runs on the
// shared in-memory fake (helpers/ads-report-harness.ts). The exact requests
// are tested in integrations/google-ads/__tests__/entity-management.test.ts.
// ---------------------------------------------------------------------------

const google = vi.hoisted(() => ({
  getSetup: vi.fn(),
  resolveDeveloperToken: vi.fn(),
  buildActionContext: vi.fn(),
  runAction: vi.fn(),
  charge: vi.fn(),
  audit: vi.fn(),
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
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
// TikTok's reads are not part of these tests.
vi.mock("../src/ads-analytics/tiktok-network-adapter", () => ({
  tiktokReportingAdapter: {
    network: "tiktok",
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
  auditService: { record: google.audit },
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
vi.mock("@chatbotx.io/integration-google-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-google-ads")
  >()),
  integration: { runAction: google.runAction },
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {
    getSetup: google.getSetup,
    resolveDeveloperToken: google.resolveDeveloperToken,
    buildActionContext: google.buildActionContext,
  },
}))
vi.mock("../src/ads-analytics/google-read-quota", () => ({
  chargeGoogleReadQuota: google.charge,
}))

import { GoogleAdsException } from "@chatbotx.io/integration-google-ads"
import { AuthException } from "@chatbotx.io/sdk"
import { mutationGenerationOf } from "../src/ads-analytics/mutation-generation"
import {
  getAdsEntityRecommendations,
  recoverAdsChangeRequests,
  updateAdsEntityStatus,
} from "../src/ads-entity-management"
import { reserveObjectChange } from "../src/ads-entity-management/reservation"

const WORKSPACE = "1"
const CUSTOMER = "1234567890"

type GoogleLevel = "campaign" | "adGroup" | "ad"

/** Google's account as it stands: the inventory and every status read come from here. */
const account = vi.hoisted(() => ({
  statuses: {
    campaign: new Map<string, string>(),
    adGroup: new Map<string, string>(),
    ad: new Map<string, string>(),
  } as Record<"campaign" | "adGroup" | "ad", Map<string, string>>,
  recommendations: [] as unknown[],
  complete: true,
  urls: {} as Record<string, string>,
}))

/** What the mutate answers; default: every operation done and applied. */
const mutate = vi.hoisted(() => ({
  answer: null as
    | null
    | ((props: { level: string; ids: string[]; status: string }) => unknown),
}))

const actionCalls = (name?: string) =>
  google.runAction.mock.calls
    .filter(([action]) => name === undefined || action === name)
    .map(([action, input]) => ({ action, props: input.props }))

const entityOf = (level: GoogleLevel, id: string) => ({
  level,
  id,
  name: id,
  adId: null,
  adType: null,
  campaignId: "11",
  campaignName: "Brand",
  channelType: null,
  adGroupId: null,
  adGroupName: null,
  status: account.statuses[level].get(id),
  budget: null,
})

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

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  google.audit.mockReset().mockResolvedValue(true)
  account.statuses.campaign = new Map([
    ["11", "ENABLED"],
    ["12", "PAUSED"],
  ])
  account.statuses.adGroup = new Map([["21", "ENABLED"]])
  account.statuses.ad = new Map([["21~31", "ENABLED"]])
  account.recommendations = []
  account.complete = true
  account.urls = {}
  mutate.answer = null
  google.getSetup.mockReset().mockResolvedValue({
    readiness: "ready",
    integration: {
      customerId: CUSTOMER,
      descriptiveName: "Acme",
      currencyCode: "USD",
      auth: { metadata: {} },
    },
  })
  google.resolveDeveloperToken.mockReset().mockResolvedValue({
    kind: "available",
    developerToken: "dev",
    credentialId: "cred-1",
    accessLevel: "explorer",
  })
  google.buildActionContext.mockReset().mockResolvedValue({ ctx: true })
  google.charge.mockReset().mockResolvedValue({ allowed: true })
  google.runAction.mockReset().mockImplementation((name: string, input) => {
    const props = input.props
    switch (name) {
      case "getLevelEntities":
        return Promise.resolve(
          [...account.statuses[props.level as GoogleLevel].keys()].map((id) =>
            entityOf(props.level, id),
          ),
        )
      case "getEntityStatuses":
        return Promise.resolve(
          Object.fromEntries(
            (props.ids as string[]).flatMap((id) => {
              const status =
                account.statuses[props.level as GoogleLevel].get(id)
              return status ? [[id, status]] : []
            }),
          ),
        )
      case "updateEntityStatus": {
        if (mutate.answer) {
          return Promise.resolve(mutate.answer(props))
        }
        for (const id of props.ids as string[]) {
          account.statuses[props.level as GoogleLevel].set(id, props.status)
        }
        return Promise.resolve(
          (props.ids as string[]).map((id) => ({ id, kind: "done" })),
        )
      }
      case "getRecommendations":
        return Promise.resolve({
          items: account.recommendations,
          complete: account.complete,
        })
      case "getOptimizationScoreUrls":
        return Promise.resolve({ urls: account.urls, complete: true })
      default:
        throw new Error(`unexpected action ${name}`)
    }
  })
})

describe("ownership before any write", () => {
  test("a malformed and a foreign id are refused; nothing is sent or read for them", async () => {
    const { results } = await updateStatus({
      network: "google",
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
    // Only the account's own inventory was read; no status read, no write.
    expect(actionCalls().map((call) => call.action)).toEqual([
      "getLevelEntities",
    ])

    // With the inventory cached, a foreign id costs no Google call at all.
    google.runAction.mockClear()
    await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["99"],
      status: "active",
    })
    expect(google.runAction).not.toHaveBeenCalled()
  })

  test("an id of another level is not found at this level", async () => {
    const { results } = await updateStatus({
      network: "google",
      level: "adSet",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ outcome: "rejected", code: "notFound" })
    expect(actionCalls("updateEntityStatus")).toEqual([])
  })

  test("no Google connection: every id refused, Google never called", async () => {
    google.getSetup.mockResolvedValue(null)
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ code: "notConnected" })
    expect(google.runAction).not.toHaveBeenCalled()
  })
})

describe("writes", () => {
  test.each([
    ["campaign", "campaign", "11"],
    ["adSet", "adGroup", "21"],
    ["ad", "ad", "21~31"],
  ] as const)("%s: one mutate at Google's level, read back", async (level, googleLevel, id) => {
    const { results } = await updateStatus({
      network: "google",
      level,
      ids: [id],
      status: "paused",
    })

    expect(actionCalls("updateEntityStatus")).toEqual([
      {
        action: "updateEntityStatus",
        props: {
          developerToken: "dev",
          customerId: CUSTOMER,
          level: googleLevel,
          ids: [id],
          status: "PAUSED",
        },
      },
    ])
    expect(results).toEqual([
      {
        id,
        outcome: "updated",
        adAccountId: CUSTOMER,
        configuredStatus: "PAUSED",
        effectiveStatus: null,
      },
    ])
    // Before (one read), after (one read): both on the workspace's own customer.
    expect(actionCalls("getEntityStatuses")).toHaveLength(2)
  })

  test("already at the target: unchanged, nothing sent", async () => {
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["12"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "unchanged",
      configuredStatus: "PAUSED",
    })
    expect(actionCalls("updateEntityStatus")).toEqual([])
  })

  test("a partial failure: the failed operation is refused with why, the others updated", async () => {
    account.statuses.campaign.set("13", "PAUSED")
    mutate.answer = (props) => {
      account.statuses.campaign.set("12", "ENABLED")
      return [
        { id: "12", kind: "done" },
        {
          id: "13",
          kind: "failed",
          error: {
            category: "quotaError",
            reason: "RESOURCE_TEMPORARILY_EXHAUSTED",
            message: null,
          },
        },
      ].filter((result) => props.ids.includes(result.id))
    }

    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["12", "13"],
      status: "active",
    })

    expect(results[0]).toMatchObject({ id: "12", outcome: "updated" })
    expect(results[1]).toMatchObject({
      id: "13",
      outcome: "rejected",
      code: "throttled",
    })
    // The refused operation is not read back: Google said nothing changed.
    expect(actionCalls("getEntityStatuses")[1]?.props.ids).toEqual(["12"])
  })

  test("an unknown result is read back: what Google shows, never a guess", async () => {
    mutate.answer = (props) => props.ids.map((id) => ({ id, kind: "unknown" }))

    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
      configuredStatus: "ENABLED",
    })
  })

  test("a dropped connection is unknown: read back, never retried", async () => {
    mutate.answer = () => {
      throw new Error("socket hang up")
    }
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ outcome: "unverified" })
    expect(actionCalls("updateEntityStatus")).toHaveLength(1)
  })

  test("a rejected token on the write is a reconnect, never replayed and never sent twice", async () => {
    mutate.answer = () => {
      throw new AuthException("Google Ads credentials were rejected")
    }
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "reconnectRequired",
    })
    expect(actionCalls("updateEntityStatus")).toHaveLength(1)
    const write = google.runAction.mock.calls.find(
      ([action]) => action === "updateEntityStatus",
    )
    expect(write?.[2]).toEqual({ replayOnAuthFailure: false })
  })

  test("Google refusing the whole request (4xx) changes nothing: rejected, no read-back", async () => {
    mutate.answer = () => {
      throw new GoogleAdsException({ httpStatusCode: 400, details: [] })
    }
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })
    expect(actionCalls("getEntityStatuses")).toHaveLength(1)
  })

  test("a failed read-back after a done write is unverified with no status", async () => {
    let reads = 0
    const base = google.runAction.getMockImplementation()
    google.runAction.mockImplementation((name: string, input) => {
      if (name === "getEntityStatuses" && ++reads === 2) {
        return Promise.reject(
          new GoogleAdsException({ httpStatusCode: 503, details: [] }),
        )
      }
      return base?.(name, input)
    })
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({
      outcome: "unverified",
      code: "readBackFailed",
      configuredStatus: null,
    })
  })

  test("an object another write holds is refused with the wait; the rest go", async () => {
    const held = await reserveObjectChange("google", "11")
    account.statuses.campaign.set("12", "ENABLED")
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11", "12"],
      status: "paused",
    })
    expect(results[0]).toMatchObject({ outcome: "rejected", code: "tooSoon" })
    expect(results[1]).toMatchObject({ outcome: "updated" })
    expect(actionCalls("updateEntityStatus")[0]?.props.ids).toEqual(["12"])
    if (held.kind === "held") {
      await held.release()
    }
  })

  test("Google documents no per-object wait: the same object can change again at once", async () => {
    await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "active",
    })
    expect(results[0]).toMatchObject({
      outcome: "updated",
      configuredStatus: "ENABLED",
    })
    expect(results[0]?.retryAfterSeconds).toBeUndefined()
  })
})

describe("daily operations", () => {
  test("the mutate counts one operation per object sent", async () => {
    account.statuses.campaign.set("12", "ENABLED")
    await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11", "12"],
      status: "paused",
    })
    const counted = google.charge.mock.calls.map(
      ([input]) => input.operations ?? 1,
    )
    // Inventory 1, status read 1, mutate 2, read-back 1.
    expect(counted).toEqual([1, 1, 2, 1])
    expect(google.charge.mock.calls[2]?.[0]).toMatchObject({
      credentialId: "cred-1",
      accessLevel: "explorer",
      workspaceId: WORKSPACE,
      operations: 2,
    })
  })

  test("over the daily cap nothing is sent: throttled with the wait", async () => {
    google.charge.mockImplementation((input: { operations?: number }) =>
      Promise.resolve(
        (input.operations ?? 1) > 1
          ? { allowed: false, retryAfterSeconds: 600 }
          : { allowed: true },
      ),
    )
    account.statuses.campaign.set("12", "ENABLED")
    const { results } = await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11", "12"],
      status: "paused",
    })
    expect(results.map((row) => [row.code, row.retryAfterSeconds])).toEqual([
      ["throttled", 600],
      ["throttled", 600],
    ])
    expect(actionCalls("updateEntityStatus")).toEqual([])
  })
})

describe("caches and audit", () => {
  test("the account's generation moves, so no report keeps the status from before", async () => {
    const before = await mutationGenerationOf("google", CUSTOMER)
    await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    expect(await mutationGenerationOf("google", CUSTOMER)).not.toBe(before)
  })

  test("one audit entry per id, with what was read before and after", async () => {
    await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11", "99"],
      status: "paused",
    })
    const details = google.audit.mock.calls.map(([entry]) => entry.detail)
    expect(details).toHaveLength(2)
    expect(details.join("\n")).toContain(
      '"before":{"configuredStatus":"ENABLED"',
    )
    expect(details.join("\n")).toContain('"code":"notFound"')
  })
})

describe("advice", () => {
  beforeEach(() => {
    account.recommendations = [
      {
        resourceName: "customers/1234567890/recommendations/a",
        type: "CAMPAIGN_BUDGET",
        campaignIds: ["11", "12"],
        adGroupId: null,
      },
      {
        resourceName: "customers/1234567890/recommendations/b",
        type: "KEYWORD",
        campaignIds: ["11"],
        adGroupId: "21",
      },
    ]
    account.urls = {
      "11:CAMPAIGN_BUDGET": "https://ads.google.com/aw/recommendations?x=1",
      "11:KEYWORD": "https://evil.example/aw",
    }
  })

  test("a campaign: the items naming it, links only on the Google Ads host", async () => {
    const { results } = await recommendations({
      network: "google",
      level: "campaign",
      ids: ["11", "99"],
    })
    expect(results[0]).toEqual({
      id: "11",
      adAccountId: CUSTOMER,
      state: "ready",
      recommendations: [
        {
          type: "CAMPAIGN_BUDGET",
          body: null,
          liftEstimate: null,
          url: "https://ads.google.com/aw/recommendations?x=1",
          objectIds: ["11", "12"],
        },
        {
          type: "KEYWORD",
          body: null,
          liftEstimate: null,
          url: null,
          objectIds: ["11"],
        },
      ],
    })
    expect(results[1]).toMatchObject({ state: "rejected", code: "notFound" })
  })

  test("an ad group: only the items naming it; read once per 10 minutes", async () => {
    const first = await recommendations({
      network: "google",
      level: "adSet",
      ids: ["21"],
    })
    expect(first.results[0]?.recommendations).toEqual([
      expect.objectContaining({ type: "KEYWORD", objectIds: ["21"] }),
    ])
    google.runAction.mockClear()
    await recommendations({ network: "google", level: "adSet", ids: ["21"] })
    expect(google.runAction).not.toHaveBeenCalled()
  })

  test("an ad group read is narrowed to the requested ad groups; the URL read to the recommendations' campaigns", async () => {
    await recommendations({ network: "google", level: "adSet", ids: ["21"] })
    expect(actionCalls("getRecommendations")[0]?.props).toMatchObject({
      scope: { level: "adGroup", ids: ["21"] },
    })
    expect(actionCalls("getOptimizationScoreUrls")[0]?.props).toMatchObject({
      campaignIds: ["11", "12"],
    })
  })

  test("a read that hit Google's row bound is unavailable, never a cached empty ready answer", async () => {
    account.complete = false
    const first = await recommendations({
      network: "google",
      level: "campaign",
      ids: ["11"],
    })
    expect(first.results[0]).toMatchObject({
      state: "unavailable",
      code: "inventoryUnavailable",
      recommendations: [],
    })

    // Not cached: the next ask reads again and, complete now, answers.
    account.complete = true
    const second = await recommendations({
      network: "google",
      level: "campaign",
      ids: ["11"],
    })
    expect(second.results[0]).toMatchObject({ state: "ready" })
  })

  test("Google's advice never names an ad: notSupported with no call", async () => {
    const { results } = await recommendations({
      network: "google",
      level: "ad",
      ids: ["21~31"],
    })
    expect(results[0]).toMatchObject({
      state: "rejected",
      code: "notSupported",
    })
    expect(google.runAction).not.toHaveBeenCalled()
  })
})

describe("write foundation (Google)", () => {
  test("two campaigns under one key are one request with a history row each, and the key replays", async () => {
    const input = {
      network: "google",
      level: "campaign",
      ids: ["11", "12"],
      status: "paused",
    } as const
    const answer = await updateAdsEntityStatus(
      { ...input, workspaceId: WORKSPACE },
      { via: "token", credentialId: "api-token:1" },
      { idempotencyKey: "bulk-1" },
    )

    expect(answer.results.map((row) => row.outcome)).toEqual([
      "updated",
      "unchanged",
    ])
    expect(changeFake.requests).toHaveLength(1)
    const [request] = changeFake.requests
    expect([...(request?.rows.values() ?? [])].map((row) => row.state)).toEqual(
      ["applied", "applied"],
    )
    expect(request?.rows.get(1)).toMatchObject({ code: "alreadyAtTarget" })
    google.runAction.mockClear()
    const replay = await updateAdsEntityStatus(
      { ...input, workspaceId: WORKSPACE },
      { via: "token", credentialId: "api-token:1" },
      { idempotencyKey: "bulk-1" },
    )
    expect(replay.results.map((row) => row.outcome)).toEqual([
      "updated",
      "unchanged",
    ])
    expect(actionCalls("updateEntityStatus")).toEqual([])
  })

  test("a crash after the mutate: recovery reads the campaign back through Google and never mutates again", async () => {
    google.runAction.mockImplementation((name: string, input) => {
      const props = input.props
      if (name === "getLevelEntities") {
        return Promise.resolve(
          [...account.statuses.campaign.keys()].map((id) =>
            entityOf("campaign", id),
          ),
        )
      }
      if (name === "getEntityStatuses") {
        return Promise.resolve(
          Object.fromEntries(
            (props.ids as string[]).flatMap((id) => {
              const status = account.statuses.campaign.get(id)
              return status ? [[id, status]] : []
            }),
          ),
        )
      }
      for (const id of props.ids as string[]) {
        account.statuses.campaign.set(id, props.status)
      }
      changeFake.failing.add("settleChanges")
      changeFake.failing.add("finishRequestFromRows")
      return Promise.resolve(
        (props.ids as string[]).map((id) => ({ id, kind: "done" })),
      )
    })
    await updateStatus({
      network: "google",
      level: "campaign",
      ids: ["11"],
      status: "paused",
    })
    changeFake.failing.clear()
    expect(changeFake.requests[0]?.state).toBe("sending")
    google.runAction.mockClear()

    const run = await recoverAdsChangeRequests()

    expect(run).toEqual({ taken: 1, closed: 1 })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "applied",
      code: "recovered",
      observed: "PAUSED",
    })
    expect(actionCalls("updateEntityStatus")).toEqual([])
  })
})
