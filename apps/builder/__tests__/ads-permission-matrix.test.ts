// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// The server-side rows of the Ads permission matrix  for
// every private procedure that exists today: manage = `ads`, view = `ads` or
// `analytics`, Lead Ads and the flow editor's audience reads = membership only. The oRPC builder and the gates
// are faked so each procedure's middleware chain is read back: the gates'
// own behavior is covered by `workspace-permission-middleware.test.ts`, the
// predicates by `workspace-permission-routes.test.ts`.
type Gate =
  | { kind: "authorized" }
  | { kind: "permission"; key: string }
  | { kind: "adsRead" }
  | { kind: "conversionsRead" }

type Procedure = {
  method: string
  path: string
  gates: Gate[]
  handler?: (args: { input: Record<string, unknown> }) => Promise<unknown>
}

const { authorizedGate, procedures, mocks } = vi.hoisted(() => ({
  authorizedGate: { kind: "authorized" } as const,
  procedures: [] as Procedure[],
  mocks: {
    getAdPerformanceReport: vi.fn(),
    getDailyPerformanceReport: vi.fn(),
    getAdConversationsReport: vi.fn(),
    getAdsTimeReport: vi.fn(),
    getAdsAttributedAds: vi.fn(),
    listAdsCreatives: vi.fn(),
    listReportingAdAccounts: vi.fn(),
    listConnectionStatuses: vi.fn(),
    getCapiDeliverySummary: vi.fn(),
    getAdStats: vi.fn(),
    getViewPreferences: vi.fn(),
    updateViewPreferences: vi.fn(),
  },
}))

vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: authorizedGate,
  workspacePermissionMiddleware: (key: string) => ({
    kind: "permission",
    key,
  }),
  workspaceAdsReadMiddleware: { kind: "adsRead" },
  workspaceConversionsReadMiddleware: { kind: "conversionsRead" },
  workspaceAccessMiddleware: () => ({ kind: "leadData" }),
}))
vi.mock("@chatbotx.io/business/ads-lead/export", () => ({
  adsLeadExportService: {},
}))
vi.mock("@chatbotx.io/business/ads-lead/leads", () => ({ adsLeadService: {} }))
vi.mock("@/features/ads/lib/recover-leads", () => ({
  recoverLeadsOfWorkspace: vi.fn(),
}))
vi.mock("@/features/ads/schema/public", () => ({
  capiDeliverySummaryPublicResponse: {},
  getCtwaFunnelPublicRequest: { and: () => ({}) },
}))
// The public tracking-link router is built on import; only its private twins are checked here.
const noopChain: object = new Proxy(() => noopChain, {
  get: () => noopChain,
  apply: () => noopChain,
})
vi.mock("@/orpc", () => ({
  workspaceTokenAuthAPIForScope: () => noopChain,
  authorizedAPI: {
    route: (config: { method: string; path: string }) => {
      const procedure: Procedure = { ...config, gates: [] }
      procedures.push(procedure)
      const chain = {
        input: () => chain,
        output: () => chain,
        errors: () => chain,
        use: (gate: Gate) => {
          procedure.gates.push(gate)
          return chain
        },
        handler: (handler: Procedure["handler"]) => {
          procedure.handler = handler
          return chain
        },
      }
      return chain
    },
  },
}))
vi.mock("@chatbotx.io/business", () => ({
  adsAnalyticsService: {
    getAdPerformanceReport: mocks.getAdPerformanceReport,
    getDailyPerformanceReport: mocks.getDailyPerformanceReport,
    getAdConversationsReport: mocks.getAdConversationsReport,
    listReportingAdAccounts: mocks.listReportingAdAccounts,
    listConnectionStatuses: mocks.listConnectionStatuses,
  },
  getAdsTimeReport: mocks.getAdsTimeReport,
  getAdsAttributedAds: mocks.getAdsAttributedAds,
  listAdsCreatives: mocks.listAdsCreatives,
  adsConversionService: {},
  getCapiDeliverySummary: mocks.getCapiDeliverySummary,
  contactReferralEventService: { getAdStats: mocks.getAdStats },
  resolveChannelAdAccountSources: vi.fn(),
  integrationFacebookAdsService: {},
  adsViewPreferenceService: {
    get: mocks.getViewPreferences,
    update: mocks.updateViewPreferences,
  },
  adsTrackingLinkErrors: Object.fromEntries(
    [
      "inboxNotFound",
      "channelUnsupported",
      "nameTaken",
      "tooManyLinks",
      "trackingLinkNotFound",
      "invalidDates",
      "invalidAmount",
      "overlap",
      "currencyMismatch",
    ].map((key) => [key, { code: key, status: 409, message: key }]),
  ),
  adsViewPreferencesSchema: {},
  updateAdsViewPreferencesSchema: { and: () => ({}) },
}))

vi.mock("@chatbotx.io/business/ads-tracking-link", () => ({
  adsTrackingLinkService: {},
}))
vi.mock("@chatbotx.io/business/ads-entity-management", () => ({
  getAdsEntityRecommendations: vi.fn(),
  updateAdsEntityStatus: vi.fn(),
}))

await import("@/features/ads-campaign/api/private")
await import("@/features/facebook-lead-ad-automation/api/private")
await import("@/features/integration-facebook-ads/api")
await import("@/features/ads/api/reporting")
await import("@/features/ads/api")

const gatesAfterMembership = (suffix: string, method?: string) => {
  const procedure = procedures.find(
    (candidate) =>
      candidate.path.endsWith(suffix) &&
      (method === undefined || candidate.method === method),
  )
  expect(procedure, `${method ?? ""} ${suffix}`).toBeDefined()
  return procedure?.gates.filter((gate) => gate !== authorizedGate)
}

const ADS = [{ kind: "permission", key: "ads" }]
const ADS_READ = [{ kind: "adsRead" }]
const MEMBERSHIP_ONLY: Gate[] = []

describe("Click to Message Ads private procedures", () => {
  test.each([
    ["POST", "/ads-campaign/messaging-ads"],
    ["POST", "/messaging-ads/{operationId}/retry"],
    ["POST", "/messaging-ads/{operationId}/publish"],
    ["POST", "/messaging-ads/{operationId}/pause"],
    ["DELETE", "/messaging-ads/{operationId}"],
    ["POST", "/ads-campaign/upload-video"],
  ])("%s %s (create, retry, publish, pause, delete) needs ads", (method, suffix) => {
    expect(gatesAfterMembership(suffix, method)).toEqual(ADS)
  })

  test.each([
    ["GET", "/ads-campaign/messaging-ads"],
    ["POST", "/ads-campaign/messaging-ads/insights"],
    ["GET", "/ads-campaign/{channel}/{integrationId}/ad-accounts"],
    ["GET", "/ads-campaign/ad-accounts/{adAccountId}"],
    ["GET", "/ads-campaign/videos/{videoId}/status"],
    ["GET", "/ads-campaign/messenger-pages"],
    ["GET", "/ads-campaign/prerequisites"],
  ])("the read %s %s needs ads", (method, suffix) => {
    expect(gatesAfterMembership(suffix, method)).toEqual(ADS)
  })
})

describe("Lead Ads private procedures", () => {
  test.each([
    ["GET", "/fb-lead-ads/pages"],
    ["GET", "/fb-lead-ads/forms"],
  ])("%s %s needs membership only, as before the Ads section", (method, suffix) => {
    expect(gatesAfterMembership(suffix, method)).toEqual(MEMBERSHIP_ONLY)
  })
})

describe("Ads lead signal private twins", () => {
  test.each([
    ["GET", "/ads/lead-signals"],
    ["POST", "/ads/lead-signals/{signalId}/retry"],
  ])("%s %s needs lead data access, like the leads they name", (method, suffix) => {
    expect(gatesAfterMembership(suffix, method)).toEqual([{ kind: "leadData" }])
  })

  test("the destinations follow Conversions: read to list, the conversions permission to change or test", () => {
    expect(
      gatesAfterMembership("/ads/lead-signal-destinations", "GET"),
    ).toEqual([{ kind: "conversionsRead" }])
    expect(
      gatesAfterMembership("/ads/lead-signal-destinations", "PUT"),
    ).toEqual([{ kind: "permission", key: "conversions" }])
    expect(
      gatesAfterMembership("/ads/lead-signal-destinations/test", "POST"),
    ).toEqual([{ kind: "permission", key: "conversions" }])
  })
})

describe("Ads lead private twins", () => {
  test.each([
    ["GET", "/ads/leads"],
    ["GET", "/ads/leads/{leadId}"],
    ["POST", "/ads/leads/{leadId}/status"],
    ["POST", "/ads/leads/{leadId}/value"],
    ["POST", "/ads/leads/exports"],
    ["GET", "/ads/leads/exports/{exportId}"],
    ["GET", "/ads/leads/exports/{exportId}/download"],
    ["POST", "/ads/leads/recover"],
  ])("%s %s needs lead data access (ads, email and phone, not assigned-only)", (method, suffix) => {
    expect(gatesAfterMembership(suffix, method)).toEqual([{ kind: "leadData" }])
  })

  test("erasing a lead needs a super admin and is a DELETE, open on a trial-expired workspace", () => {
    expect(gatesAfterMembership("/ads/leads/{leadId}", "DELETE")).toEqual([
      { kind: "permission", key: "superAdmin" },
    ])
  })
})

describe("Facebook Ads private reads", () => {
  test.each([
    ["/facebook-ads/ad-accounts", MEMBERSHIP_ONLY],
    ["/facebook-ads/custom-audiences", MEMBERSHIP_ONLY],
    ["/facebook-ads/ad-insights", MEMBERSHIP_ONLY],
  ])("%s", (suffix, expected) => {
    expect(gatesAfterMembership(suffix)).toEqual(expected)
  })
})

describe("Ads reporting private twins", () => {
  test.each([
    "/ads/reports/ad-performance",
    "/ads/reports/daily-performance",
    "/ads/reports/conversations",
    "/ads/reports/time",
    "/ads/reports/attributed-ads",
    "/ads/creatives",
    "/ads/ad-accounts",
    "/ads/connection-statuses",
    "/ads/referral-stats",
    "/ads/capi-delivery",
  ])("%s needs ads or analytics", (suffix) => {
    expect(gatesAfterMembership(suffix, "GET")).toEqual(ADS_READ)
  })
})

describe("Tracking link private procedures", () => {
  test.each([
    ["POST", "/ads/tracking-links"],
    ["PATCH", "/ads/tracking-links/{id}"],
    ["DELETE", "/ads/tracking-links/{id}"],
    ["POST", "/ads/tracking-links/{trackingLinkId}/cost-entries"],
    ["DELETE", "/ads/cost-entries/{id}"],
  ])("%s %s (a write) needs ads", (method, suffix) => {
    expect(gatesAfterMembership(suffix, method)).toEqual(ADS)
  })

  test.each([
    ["GET", "/ads/tracking-links"],
    ["GET", "/ads/tracking-links/{trackingLinkId}/cost-entries"],
  ])("%s %s (a read) needs ads or analytics", (method, suffix) => {
    expect(gatesAfterMembership(suffix, method)).toEqual(ADS_READ)
  })
})

describe("twins call the same business functions as the public procedures", () => {
  const handlerOf = (suffix: string, method: string) =>
    procedures.find(
      (procedure) =>
        procedure.path.endsWith(suffix) && procedure.method === method,
    )?.handler

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test.each([
    ["/ads/reports/ad-performance", mocks.getAdPerformanceReport],
    ["/ads/reports/daily-performance", mocks.getDailyPerformanceReport],
    ["/ads/reports/conversations", mocks.getAdConversationsReport],
    ["/ads/ad-accounts", mocks.listReportingAdAccounts],
    ["/ads/connection-statuses", mocks.listConnectionStatuses],
  ])("%s passes the workspace as plain data", async (suffix, service) => {
    const input = { workspaceId: "ws-1", adAccountId: "act_1" }
    service.mockResolvedValue({ state: "ready" })

    await expect(handlerOf(suffix, "GET")?.({ input })).resolves.toEqual({
      state: "ready",
    })
    expect(service).toHaveBeenCalledWith(input)
  })

  test("the time report twin calls the public function with the whole input, orders included", async () => {
    const input = {
      workspaceId: "ws-1",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      bucket: "day",
    }
    mocks.getAdsTimeReport.mockResolvedValue({ buckets: [], totals: {} })

    await handlerOf("/ads/reports/time", "GET")?.({ input })

    expect(mocks.getAdsTimeReport).toHaveBeenCalledWith(input)
  })

  test("the creatives twin calls the public function with the whole input, the member's workspace as plain data", async () => {
    const input = {
      workspaceId: "ws-1",
      adAccountId: "act_1",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      status: "on",
    }
    mocks.listAdsCreatives.mockResolvedValue({ state: "notConnected" })

    await handlerOf("/ads/creatives", "GET")?.({ input })

    expect(mocks.listAdsCreatives).toHaveBeenCalledWith(input)
  })

  test("the attributed ads twin calls the public function with the whole input", async () => {
    const input = {
      workspaceId: "ws-1",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      level: "adSet",
      campaignId: "c1",
    }
    mocks.getAdsAttributedAds.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyRows",
    })

    await handlerOf("/ads/reports/attributed-ads", "GET")?.({ input })

    expect(mocks.getAdsAttributedAds).toHaveBeenCalledWith(input)
  })

  test("the delivery read calls the public service function with the whole input", async () => {
    const input = {
      workspaceId: "ws-1",
      since: new Date("2026-12-01T00:00:00Z"),
      until: new Date("2026-12-07T23:59:59Z"),
      allChannels: true,
    }
    mocks.getCapiDeliverySummary.mockResolvedValue({ sent: 1 })

    await handlerOf("/ads/capi-delivery", "GET")?.({ input })

    expect(mocks.getCapiDeliverySummary).toHaveBeenCalledWith(input)
  })
})

describe("Ads view preferences (personal, session-only)", () => {
  const procedureOf = (method: string) =>
    procedures.find(
      (procedure) =>
        procedure.path.endsWith("/ads/view-preferences") &&
        procedure.method === method,
    )
  // A caller who smuggles another user's id into the input.
  const call = (method: string, input: Record<string, unknown>) =>
    (
      procedureOf(method)?.handler as unknown as (args: {
        input: Record<string, unknown>
        context: unknown
      }) => Promise<unknown>
    )({
      input: { workspaceId: "ws-1", userId: "someone-else", ...input },
      context: { workspace: { id: "ws-1" }, user: { id: "me" } },
    })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test.each([
    "GET",
    "PATCH",
  ])("%s checks membership first, then ads or analytics", (method) => {
    expect(procedureOf(method)?.gates).toEqual([authorizedGate, ...ADS_READ])
  })

  test("the read is keyed by the session user, never by input", async () => {
    await call("GET", {})

    expect(mocks.getViewPreferences).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "me",
    })
  })

  test("the save is keyed by the session user and passes only the view parts", async () => {
    const columns = { version: 1, visible: ["spend"] }

    await call("PATCH", { columns })

    expect(mocks.updateViewPreferences).toHaveBeenCalledWith(
      { workspaceId: "ws-1", userId: "me" },
      { columns, overviewCards: undefined },
    )
  })
})
