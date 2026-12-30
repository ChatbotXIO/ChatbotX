// @vitest-environment node

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, describe, expect, test, vi } from "vitest"

// Mirrors `analytics-public-api.test.ts`: several ads business services are
// imported transitively by modules that open a real `pg.Pool` via
// `@chatbotx.io/database/client` at module load. Never reached by these
// handler-only tests, but the import chain must not try to open a
// connection.
vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy }
})

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
}

type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const assertSendNotRateLimited = vi.fn()
vi.mock("@/features/conversions/lib/rate-limit", () => ({
  assertConversionEventsSendNotRateLimited: assertSendNotRateLimited,
}))

const getCtwaFunnel = vi.fn()
const getCtwaFunnelTimeseries = vi.fn()
const getCapiDeliverySummary = vi.fn()
const listExportRows = vi.fn()
const listAllChannelExportRows = vi.fn()
const suggestRulesForDestination = vi.fn()
const batchCreate = vi.fn()

const adsConversionService = {
  list: vi.fn(),
  findOrFail: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  toggleEnabled: vi.fn(),
  remove: vi.fn(),
  withDuplicateWarnings: vi.fn(async (rule: object) => ({
    ...rule,
    duplicateWarnings: [],
  })),
  createFromRequest: vi.fn(),
  updateFromRequest: vi.fn(),
  findWorkspaceEventForPublic: vi.fn(),
}

const testAdsConversionRule = vi.fn()
const resolveRuleColumns = vi.fn(
  async (input: { channel?: string }): Promise<Record<string, unknown>> => ({
    channel: input.channel,
  }),
)

class CapiTestEventError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(reason)
    this.reason = reason
  }
}

const messagingAdCampaignService = {
  createDraft: vi.fn(),
  retryDraft: vi.fn(),
  publish: vi.fn(),
  pause: vi.fn(),
  deleteOperation: vi.fn(),
  list: vi.fn(),
  listInsights: vi.fn(),
  listMessengerPages: vi.fn(),
}

const messagingAdsConnectionService = {
  findForIntegration: vi.fn(),
  listForChannel: vi.fn(),
  revokeAndDisconnect: vi.fn(),
}

const contactReferralEventService = {
  listRecentAds: vi.fn(),
  getAdStats: vi.fn(),
}

const listCachedMessagingAdAccounts = vi.fn()
const getCachedMessagingAdAccountDetails = vi.fn()
const buildMessagingAdsContext = vi.fn()
const getCachedCustomAudiences = vi.fn()

const resolveChannelAdAccountSources = vi.fn()

const adsAnalyticsService = {
  getOverview: vi.fn(),
  getTimeseries: vi.fn(),
  getCapiDelivery: vi.fn(),
}

const adsRetargetService = {
  startAudienceSync: vi.fn(),
}

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => {
  const { z } = await import("zod")
  const { MetaConversionsRequestError } = await import(
    "../../../packages/business/src/meta-conversions/errors"
  )
  const startRetargetAudienceSyncShape = z.object({
    workspaceId: z.string(),
    segment: z.enum(["conversations", "leads", "purchases"]),
    adId: z.string().trim().min(1).nullable().optional(),
    channel: z
      .enum(["whatsapp", "facebook", "messenger", "instagram"])
      .optional(),
    integrationWhatsappId: z.string().optional(),
    integrationMessengerId: z.string().optional(),
    integrationInstagramId: z.string().optional(),
    since: z.coerce.date(),
    until: z.coerce.date(),
    adAccountId: z.string().trim().min(1),
    audienceName: z.string().trim().min(1).optional(),
    customAudienceId: z.string().trim().min(1).optional(),
  })

  return {
    adsConversionService,
    batchCreate,
    getCapiDeliverySummary,
    getCtwaFunnel,
    getCtwaFunnelTimeseries,
    listAllChannelExportRows,
    listExportRows,
    suggestRulesForDestination,
    testAdsConversionRule,
    resolveRuleColumns,
    conversionRuleStatSchema: z.object({}).passthrough(),
    listRuleStats: vi.fn(),
    withRuleDestinations: vi.fn(async (_workspaceId: string, rules: object[]) =>
      rules.map((rule) => ({ ...rule, destination: null })),
    ),
    MetaConversionsRequestError,
    CapiTestEventError,
    contactReferralEventService,
    adsAnalyticsService,
    adsRetargetService,
    startRetargetAudienceSyncShape,
    messagingAdCampaignService,
    messagingAdsConnectionService,
    listCachedMessagingAdAccounts,
    getCachedMessagingAdAccountDetails,
    getCachedCustomAudiences,
    buildMessagingAdsContext,
    resolveChannelAdAccountSources,
  }
})

vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@chatbotx.io/integration-facebook-ads")
    >()
  return {
    ...actual,
    integration: {
      runAction: vi.fn(),
    },
  }
})

await import("@/features/ads/api/public")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]

beforeEach(() => {
  vi.clearAllMocks()
})

test("registers the ads public router under the ads scope", () => {
  expect(scopeArgAtImport).toBe("ads")
})

describe("GET /v1/ads/referral-ads", () => {
  const procedure = findProcedure("GET", "/v1/ads/referral-ads")

  test("lists the workspace's recent ads from context, exposing `adId` as `id` with its ad platform", async () => {
    contactReferralEventService.listRecentAds.mockResolvedValueOnce([
      { adId: "120", title: "Summer sale", provider: "meta" },
      { adId: "121", title: null, provider: null },
    ])

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { search: "summer", limit: 20 },
    })

    expect(contactReferralEventService.listRecentAds).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      search: "summer",
      provider: undefined,
      limit: 20,
    })
    expect(result).toEqual({
      data: [
        { id: "120", title: "Summer sale", provider: "meta" },
        { id: "121", title: null, provider: null },
      ],
    })
  })

  test("narrows to one ad platform", async () => {
    contactReferralEventService.listRecentAds.mockResolvedValueOnce([])

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { provider: "google", limit: 50 },
    })

    expect(contactReferralEventService.listRecentAds).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        provider: "google",
      }),
    )
  })

  test("treats an empty search as no search", async () => {
    contactReferralEventService.listRecentAds.mockResolvedValueOnce([])

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { search: "", limit: 50 },
    })

    expect(contactReferralEventService.listRecentAds).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      search: undefined,
      provider: undefined,
      limit: 50,
    })
  })
})

describe("GET /v1/ads/referral-stats", () => {
  const procedure = findProcedure("GET", "/v1/ads/referral-stats")

  test("reports the context workspace's ads for the requested range and channel", async () => {
    contactReferralEventService.getAdStats.mockResolvedValueOnce([
      { adId: "120", anyTouchContacts: 5 },
    ])

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        from: "2026-10-01",
        to: "2026-10-30",
        tz: "Asia/Ho_Chi_Minh",
        channel: "messenger",
        limit: 20,
      },
    })

    expect(contactReferralEventService.getAdStats).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      from: "2026-10-01",
      to: "2026-10-30",
      tz: "Asia/Ho_Chi_Minh",
      channel: "messenger",
      limit: 20,
    })
    expect(result).toEqual({ data: [{ adId: "120", anyTouchContacts: 5 }] })
  })

  test("leaves the default range to the service when none is given", async () => {
    contactReferralEventService.getAdStats.mockResolvedValueOnce([])

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { limit: 50 },
    })

    const call = contactReferralEventService.getAdStats.mock.calls[0]?.[0]
    expect(call).toMatchObject({ workspaceId: "workspace-1", limit: 50 })
    expect(call.from).toBeUndefined()
    expect(call.to).toBeUndefined()
  })
})

describe("GET /v1/ads/conversion-rules", () => {
  const procedure = findProcedure("GET", "/v1/ads/conversion-rules")

  test("sources workspaceId from context, not input, and paginates in memory", async () => {
    adsConversionService.list.mockResolvedValueOnce([{ id: "r1" }])

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { page: 1, perPage: 50 },
    })

    expect(adsConversionService.list).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-1" }),
    )
    expect(result).toEqual({
      data: [{ id: "r1", destination: null }],
      pageCount: 1,
    })
  })
})

describe("GET /v1/ads/conversion-rules/{id}", () => {
  const procedure = findProcedure("GET", "/v1/ads/conversion-rules/{id}")

  test("sources workspaceId from context, not input", async () => {
    adsConversionService.findOrFail.mockResolvedValueOnce({ id: "r1" })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { id: "r1" },
    })

    expect(adsConversionService.findOrFail).toHaveBeenCalledWith({
      id: "r1",
      workspaceId: "workspace-1",
    })
  })
})

describe("PATCH /v1/ads/conversion-rules/{id}", () => {
  const procedure = findProcedure("PATCH", "/v1/ads/conversion-rules/{id}")

  test("a lone `enabled` field is saved through the shared update, scoped to the context's workspace", async () => {
    adsConversionService.updateFromRequest.mockResolvedValueOnce({
      id: "r1",
      enabled: false,
      duplicateWarnings: [],
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { id: "r1", enabled: false },
    })

    expect(adsConversionService.updateFromRequest).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      editor: { kind: "api" },
      request: { id: "r1", enabled: false },
    })
    expect(result).toEqual({ id: "r1", enabled: false, duplicateWarnings: [] })
  })
})

// Deprecated back-compat alias for the pre-consolidation `/status` path —
// calls the same `toggleEnabled` service method the old dedicated route
// did, kept distinct from `update` above (folding a toggle into `update`'s
// merge semantics is the canonical route's job, not this alias's).
describe("PATCH /v1/ads/conversion-rules/{id}/status (deprecated alias)", () => {
  const procedure = findProcedure(
    "PATCH",
    "/v1/ads/conversion-rules/{id}/status",
  )

  test("delegates to toggleEnabled, scoped to context's workspace", async () => {
    adsConversionService.toggleEnabled.mockResolvedValueOnce({
      id: "r1",
      enabled: true,
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { id: "r1", enabled: true },
    })

    expect(adsConversionService.toggleEnabled).toHaveBeenCalledWith(
      { id: "r1", enabled: true, workspaceId: "workspace-1" },
      undefined,
      { kind: "api" },
    )
    expect(result).toEqual({ id: "r1", enabled: true, duplicateWarnings: [] })
  })
})

describe("POST /v1/ads/conversion-rules", () => {
  const procedure = findProcedure("POST", "/v1/ads/conversion-rules")

  test("sources workspaceId from context, not input", async () => {
    adsConversionService.createFromRequest.mockResolvedValueOnce({ id: "r1" })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { channel: "whatsapp", eventType: "lead", trigger: {} },
    })

    expect(adsConversionService.createFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        editor: { kind: "api" },
      }),
    )
  })
})

describe("GET /v1/ads/funnel", () => {
  const procedure = findProcedure("GET", "/v1/ads/funnel")

  test("sources workspaceId from context, not input", async () => {
    getCtwaFunnel.mockResolvedValueOnce({
      totals: { conversations: 0, leads: 0, purchases: 0, revenue: 0 },
      perAd: [],
    })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { since: new Date("2026-01-01"), until: new Date("2026-01-31") },
    })

    expect(getCtwaFunnel).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-1" }),
    )
  })
})

describe("GET /v1/ads/conversions/export", () => {
  const procedure = findProcedure("GET", "/v1/ads/conversions/export")

  test("uses listExportRows when allChannels is not set, and sets nextAfterId only on a full page", async () => {
    listExportRows.mockResolvedValueOnce([
      { id: "row-1", occurredAt: new Date() },
    ])

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        since: new Date("2026-01-01"),
        until: new Date("2026-01-31"),
        segment: "leads",
        limit: 500,
      },
    })

    expect(listExportRows).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-1" }),
    )
    expect(listAllChannelExportRows).not.toHaveBeenCalled()
    // Short page (1 row < limit 500) -> no more pages.
    expect(result?.nextAfterId).toBeNull()
  })

  test("uses listAllChannelExportRows when allChannels is set", async () => {
    listAllChannelExportRows.mockResolvedValueOnce([])

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        since: new Date("2026-01-01"),
        until: new Date("2026-01-31"),
        segment: "leads",
        allChannels: true,
        limit: 500,
      },
    })

    expect(listAllChannelExportRows).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-1" }),
    )
    expect(listExportRows).not.toHaveBeenCalled()
  })
})

describe("GET /v1/ads/{channel}/ad-accounts", () => {
  const procedure = findProcedure("GET", "/v1/ads/{channel}/ad-accounts")

  test("sources workspaceId from context and strips internal `sources` provenance", async () => {
    resolveChannelAdAccountSources.mockResolvedValueOnce([
      { id: "act_1", sources: [{ kind: "workspace" }] },
    ])

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { channel: "whatsapp" },
    })

    expect(resolveChannelAdAccountSources).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-1" }),
    )
    expect(result).toEqual({ data: [{ id: "act_1" }] })
  })
})

describe("integrationIds on the public handlers", () => {
  test("ad-accounts forwards the list alongside the single id, workspace from context", async () => {
    resolveChannelAdAccountSources.mockResolvedValueOnce([])
    const procedure = findProcedure("GET", "/v1/ads/{channel}/ad-accounts")

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { channel: "messenger", integrationIds: ["10", "11"] },
    })

    expect(resolveChannelAdAccountSources).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        channel: "messenger",
        integrationIds: ["10", "11"],
      }),
    )
  })

  test.each([
    ["GET", "/v1/ads/funnel", "getCtwaFunnel", getCtwaFunnel],
    [
      "GET",
      "/v1/ads/funnel/timeseries",
      "getCtwaFunnelTimeseries",
      getCtwaFunnelTimeseries,
    ],
    [
      "GET",
      "/v1/ads/analytics/overview",
      "getOverview",
      adsAnalyticsService.getOverview,
    ],
    [
      "GET",
      "/v1/ads/analytics/timeseries",
      "getTimeseries",
      adsAnalyticsService.getTimeseries,
    ],
  ] as const)("%s %s forwards the list to %s with the context workspace", async (method, path, _serviceMethod, service) => {
    const procedure = findProcedure(method, path)
    service.mockResolvedValueOnce({ totals: {}, perAd: [] })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        from: "2026-08-01",
        to: "2026-08-02",
        since: new Date("2026-08-01"),
        until: new Date("2026-08-02"),
        channel: "messenger",
        integrationIds: ["10", "11"],
      },
    })

    expect(service).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        channel: "messenger",
        integrationIds: ["10", "11"],
      }),
    )
  })
})

describe("POST /v1/ads/retarget-audiences", () => {
  const procedure = findProcedure("POST", "/v1/ads/retarget-audiences")

  test("sources workspaceId from context, not input, and passes a supplied customAudienceId through unchanged", async () => {
    adsRetargetService.startAudienceSync.mockResolvedValueOnce({
      customAudienceId: "aud-existing",
      enqueued: true,
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        workspaceId: "attacker-workspace",
        segment: "leads",
        since: new Date("2026-01-01"),
        until: new Date("2026-01-31"),
        adAccountId: "act_1",
        customAudienceId: "aud-existing",
      },
    })

    expect(adsRetargetService.startAudienceSync).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        customAudienceId: "aud-existing",
      }),
    )
    expect(result).toEqual({
      customAudienceId: "aud-existing",
      enqueued: true,
    })
  })
})

describe("GET /v1/ads/conversions/{id}", () => {
  const procedure = findProcedure("GET", "/v1/ads/conversions/{id}")

  test("sources workspaceId from context, not input", async () => {
    adsConversionService.findWorkspaceEventForPublic.mockResolvedValueOnce({
      id: "evt-1",
    })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { id: "evt-1" },
    })

    expect(
      adsConversionService.findWorkspaceEventForPublic,
    ).toHaveBeenCalledWith({
      id: "evt-1",
      workspaceId: "workspace-1",
    })
  })

  test("a foreign-workspace id yields the service's not-found rejection, not the row", async () => {
    adsConversionService.findWorkspaceEventForPublic.mockRejectedValueOnce(
      new Error("Ads conversion event not found"),
    )

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: { id: "evt-owned-by-another-workspace" },
      }),
    ).rejects.toThrow("Ads conversion event not found")
  })
})

describe("conversion rules: Conversions additions", () => {
  const ctx = { workspace: { id: "workspace-1" } }
  const warning = { kind: "sameRule", ruleId: "r2" }

  test("create hands the request, with its destinationKey, to the shared service", async () => {
    const procedure = findProcedure("POST", "/v1/ads/conversion-rules")
    adsConversionService.createFromRequest.mockResolvedValueOnce({
      id: "r1",
      duplicateWarnings: [warning],
    })
    const input = {
      destinationKey: "meta:messenger:9",
      eventType: "lead",
      trigger: { type: "contactReplied", firstReplyOnly: true },
    }

    const result = await procedure.handler?.({ context: ctx, input })

    expect(adsConversionService.createFromRequest).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      editor: { kind: "api" },
      request: input,
    })
    expect(result).toEqual({ id: "r1", duplicateWarnings: [warning] })
  })

  test("update passes the version it was read at through to the shared service", async () => {
    const procedure = findProcedure("PATCH", "/v1/ads/conversion-rules/{id}")
    const expectedUpdatedAt = new Date("2026-12-01T00:00:00.000Z")
    adsConversionService.updateFromRequest.mockResolvedValueOnce({ id: "r1" })

    await procedure.handler?.({
      context: ctx,
      input: { id: "r1", destinationKey: "k", expectedUpdatedAt },
    })

    expect(adsConversionService.updateFromRequest).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      editor: { kind: "api" },
      request: { id: "r1", destinationKey: "k", expectedUpdatedAt },
    })
  })

  test("the deprecated PUT behaves exactly like PATCH", async () => {
    const put = findProcedure("PUT", "/v1/ads/conversion-rules/{id}")
    adsConversionService.updateFromRequest.mockResolvedValueOnce({ id: "r1" })

    const result = await put.handler?.({
      context: ctx,
      input: { id: "r1", enabled: true },
    })

    expect(adsConversionService.updateFromRequest).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      editor: { kind: "api" },
      request: { id: "r1", enabled: true },
    })
    expect(result).toEqual({ id: "r1" })
  })

  test("suggestions are read for the destination of the token's workspace", async () => {
    const procedure = findProcedure(
      "GET",
      "/v1/ads/conversion-rules/suggestions",
    )
    suggestRulesForDestination.mockResolvedValueOnce([])

    const result = await procedure.handler?.({
      context: ctx,
      input: { destinationKey: "meta:messenger:9" },
    })

    expect(suggestRulesForDestination).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      destinationKey: "meta:messenger:9",
    })
    expect(result).toEqual({ data: [] })
  })

  test("batch create answers one result per destination, stamped as an API caller", async () => {
    const procedure = findProcedure("POST", "/v1/ads/conversion-rules/batch")
    const results = [
      { destinationKey: "a", status: "created", ruleId: "1" },
      {
        destinationKey: "b",
        status: "rejected",
        error: { code: "destinationNotFound", message: "x" },
      },
    ]
    batchCreate.mockResolvedValueOnce(results)
    const rule = {
      eventType: "lead",
      trigger: { type: "contactReplied", firstReplyOnly: true },
    }

    const result = await procedure.handler?.({
      context: ctx,
      input: { rule, destinationKeys: ["a", "b"] },
    })

    expect(batchCreate).toHaveBeenCalledWith(
      { rule, destinationKeys: ["a", "b"], workspaceId: "workspace-1" },
      { kind: "api" },
    )
    expect(result).toEqual({ results })
  })

  test("a rule test sends with this request's code and contact; the contact id comes back", async () => {
    const procedure = findProcedure(
      "POST",
      "/v1/ads/conversion-rules/{id}/test",
    )
    testAdsConversionRule.mockResolvedValueOnce({ contactId: "55" })

    const result = await procedure.handler?.({
      context: ctx,
      input: { id: "r1", testEventCode: "TEST1", contact: "email:a@b.co" },
    })

    expect(testAdsConversionRule).toHaveBeenCalledWith({
      id: "r1",
      testEventCode: "TEST1",
      contact: "email:a@b.co",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual({ success: true, contactId: "55" })
  })

  test("a rule test past the send bucket is refused before it reaches Meta", async () => {
    const procedure = findProcedure(
      "POST",
      "/v1/ads/conversion-rules/{id}/test",
    )
    const resHeaders = new Headers()
    testAdsConversionRule.mockResolvedValueOnce({ contactId: "55" })
    await procedure.handler?.({
      context: { ...ctx, resHeaders },
      input: { id: "r1", testEventCode: "T", contact: "id:1" },
    })
    expect(assertSendNotRateLimited).toHaveBeenCalledWith(
      "workspace-1",
      resHeaders,
    )
    testAdsConversionRule.mockClear()

    assertSendNotRateLimited.mockRejectedValueOnce(
      new ChatbotXException("Too many requests", "tooManyRequests", 429),
    )
    await expect(
      procedure.handler?.({
        context: ctx,
        input: { id: "r1", testEventCode: "T", contact: "id:1" },
      }),
    ).rejects.toMatchObject({
      code: "tooManyRequests",
      httpStatusCode: 429,
    })
    expect(testAdsConversionRule).not.toHaveBeenCalled()
  })

  test("a rule test with no usable customer is sampleCustomerRequired", async () => {
    const procedure = findProcedure(
      "POST",
      "/v1/ads/conversion-rules/{id}/test",
    )
    testAdsConversionRule.mockRejectedValueOnce(
      new CapiTestEventError("sampleCustomerRequired"),
    )

    await expect(
      procedure.handler?.({
        context: ctx,
        input: { id: "r1", testEventCode: "T", contact: "id:1" },
      }),
    ).rejects.toMatchObject({ code: "sampleCustomerRequired" })
  })
})

describe("conversion rules: request schemas", () => {
  test("destinationKey cannot be combined with a channel or an integration id", async () => {
    const { createAdsConversionRulePublicRequest: schema } = await import(
      "@/features/ads/schema/public"
    )
    const base = {
      eventType: "lead",
      trigger: { type: "contactReplied", firstReplyOnly: true },
    }
    expect(schema.safeParse({ ...base, destinationKey: "k" }).success).toBe(
      true,
    )
    expect(
      schema.safeParse({
        ...base,
        channel: "whatsapp",
        integrationWhatsappId: "1",
      }).success,
    ).toBe(true)
    expect(
      schema.safeParse({ ...base, destinationKey: "k", channel: "whatsapp" })
        .success,
    ).toBe(false)
    expect(
      schema.safeParse({
        ...base,
        destinationKey: "k",
        integrationMessengerId: "1",
      }).success,
    ).toBe(false)
  })

  test("the new triggers, the order-status events and the value fields are accepted", async () => {
    const { createAdsConversionRulePublicRequest: schema } = await import(
      "@/features/ads/schema/public"
    )
    expect(
      schema.safeParse({
        destinationKey: "k",
        eventType: "purchase",
        trigger: { type: "orderStatus", statuses: ["orderPaid"] },
        valueSource: "orderTotal",
      }).success,
    ).toBe(true)
    expect(
      schema.safeParse({
        destinationKey: "k",
        eventType: "lead",
        trigger: { type: "contactInfoProvided", fields: ["phone"] },
      }).success,
    ).toBe(true)
  })

  test("an order trigger takes and returns order sources", async () => {
    const {
      adsConversionRuleWithWarningsResource,
      createAdsConversionRulePublicRequest,
      updateAdsConversionRulePublicRequest,
    } = await import("@/features/ads/schema/public")
    const trigger = {
      type: "orderStatus" as const,
      statuses: ["orderPaid" as const],
      sources: ["manual" as const, "webshop" as const],
    }
    const create = { destinationKey: "k", eventType: "purchase", trigger }

    expect(createAdsConversionRulePublicRequest.parse(create).trigger).toEqual(
      trigger,
    )
    expect(
      updateAdsConversionRulePublicRequest.parse({ trigger }).trigger,
    ).toEqual(trigger)
    expect(
      adsConversionRuleWithWarningsResource.shape.trigger.parse(trigger),
    ).toEqual(trigger)
    expect(
      createAdsConversionRulePublicRequest.safeParse({
        ...create,
        trigger: { ...trigger, sources: ["pos"] },
      }).success,
    ).toBe(false)
  })

  test("a batch takes at most 50 destinations", async () => {
    const { batchCreateAdsConversionRulesPublicRequest: schema } = await import(
      "@/features/ads/schema/public"
    )
    const rule = {
      eventType: "lead",
      trigger: { type: "contactReplied", firstReplyOnly: true },
    }
    const keys = (n: number) => Array.from({ length: n }, (_, i) => `k${i}`)
    expect(schema.safeParse({ rule, destinationKeys: keys(50) }).success).toBe(
      true,
    )
    expect(schema.safeParse({ rule, destinationKeys: keys(51) }).success).toBe(
      false,
    )
    expect(schema.safeParse({ rule, destinationKeys: [] }).success).toBe(false)
  })
})
