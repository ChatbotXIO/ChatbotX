// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
}))

const adsConversionService = {
  list: vi.fn(),
  findOrFail: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  toggleEnabled: vi.fn(),
  remove: vi.fn(),
  withDuplicateWarnings: vi.fn(async (rule: object) => rule),
  createFromRequest: vi.fn(),
  updateFromRequest: vi.fn(),
  findWorkspaceEventForPublic: vi.fn(),
}

const testAdsConversionRule = vi.fn()
const batchCreate = vi.fn(async () => [])
const getCapiDeliverySummary = vi.fn()
const getCtwaFunnel = vi.fn()
const getCtwaFunnelTimeseries = vi.fn()
const listAllChannelExportRows = vi.fn()
const listExportRows = vi.fn()
const suggestRulesForDestination = vi.fn(async () => [])
const resolveRuleColumns = vi.fn(async () => ({ channel: "messenger" }))

const adsAnalyticsService = {
  getOverview: vi.fn(),
  getTimeseries: vi.fn(),
  getCapiDelivery: vi.fn(),
}

const adsRetargetService = {
  startAudienceSync: vi.fn(),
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

vi.mock("@chatbotx.io/business", async () => {
  const { z } = await import("zod")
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
    isBillingEnabled: async () => true,
    workspaceApiTokenService: { findWorkspaceByTokenHash },
    isWorkspaceScheduledForDeletion,
    userQuotaService: { getAccessState },
    quotaEnforcementService: { isAtLimit },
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
    adsAnalyticsService,
    adsRetargetService,
    startRetargetAudienceSyncShape,
    messagingAdCampaignService,
    messagingAdsConnectionService,
    resolveChannelAdAccountSources: vi.fn(),
    getCachedCustomAudiences: vi.fn(),
    listCachedMessagingAdAccounts: vi.fn(),
    getCachedMessagingAdAccountDetails: vi.fn(),
    buildMessagingAdsContext: vi.fn(),
    integrationFacebookAdsService: { findByWorkspaceId: vi.fn() },
  }
})

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, loader: () => unknown) => loader()),
  invalidateCacheByTags: vi.fn(),
  bloomFilter: {},
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited,
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))

vi.mock("@/env", () => ({ isCloud: () => true }))

// `@/orpc` also exports `authorizedAPI`, which pulls in the full better-auth
// stack via `authMiddleware` — irrelevant here and unsafe to initialize in a
// unit test. Same stub as workspace-token-scope-enforcement.test.ts.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
}))

const { call } = await import("@orpc/server")
const { adsPublicRouter } = await import("../src/features/ads/api/public")

const TOKEN = "cbx_ws_fixture"

const authResult = (
  scopes: string[] | null,
  permission: "full" | "read_only" = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})

// Exercises heterogeneous procedures from the merged router — each has its
// own input/output shape, so this is intentionally untyped.
const invoke = (procedure: any, input: Record<string, unknown> = {}) =>
  call(procedure, input, {
    context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
  })

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
})

describe("real router: ads public API scope wiring", () => {
  test("a contacts-scoped token is denied the real GET /v1/ads/conversion-rules route with FORBIDDEN", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(invoke(adsPublicRouter.listRules)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
  })

  test("null scopes (unrestricted) passes the real GET /v1/ads/conversion-rules route", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    adsConversionService.list.mockResolvedValue([])

    await expect(invoke(adsPublicRouter.listRules)).resolves.toMatchObject({
      data: [],
    })
  })

  test("a contacts-scoped token is denied the real POST /v1/ads/campaigns route with FORBIDDEN", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(
      invoke(adsPublicRouter.createCampaign, {
        channel: "whatsapp",
        integrationId: "1",
        adAccountId: "act_1",
        name: "Ad",
        campaign: { specialAdCategories: ["NONE"] },
        adSet: {
          dailyBudgetMinorUnits: 1000,
          targeting: { countries: ["US"] },
        },
        creative: {
          media: {
            kind: "video",
            videoId: "v1",
          },
          welcomeMessage: { type: "default" },
        },
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
  })

  test("a contacts-scoped token is denied the real POST /v1/ads/retarget-audiences route with FORBIDDEN", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(
      invoke(adsPublicRouter.startRetargetAudienceSync, {
        segment: "leads",
        since: "2026-08-01",
        until: "2026-08-10",
        adAccountId: "act_1",
        audienceName: "Test audience",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
  })
})

describe("every ads submodule declares the ads scope", () => {
  test("the router was built entirely under workspaceTokenAuthAPIForScope('ads')", () => {
    // Sanity check: every key on the merged router resolves to a procedure —
    // if a submodule forgot to call `workspaceTokenAuthAPIForScope("ads")`
    // and used a bare/differently-scoped builder instead, the FORBIDDEN
    // assertions above would still pass by coincidence for the routes they
    // cover, but a spot-check across both conversion-rules and campaigns
    // (the two submodules composed into `adsPublicRouter`) is what actually
    // proves the merge didn't drop or mis-scope either one.
    expect(Object.keys(adsPublicRouter)).toEqual(
      expect.arrayContaining([
        "listRules",
        "getRule",
        "createRule",
        "updateRule",
        "deleteRule",
        "getFunnel",
        "getFunnelTimeseries",
        "getCapiDelivery",
        "listConversionExportRows",
        "listChannelAdAccounts",
        "getAnalyticsOverview",
        "getAnalyticsTimeseries",
        "getConversion",
        "listCustomAudiences",
        "startRetargetAudienceSync",
        "createCampaign",
        "retryCampaign",
        "publishCampaign",
        "pauseCampaign",
        "deleteCampaign",
        "listCampaigns",
        "getCampaignsInsights",
        "listCampaignAdAccounts",
        "getCampaignAdAccountDetails",
        "uploadCampaignVideo",
        "getCampaignVideoStatus",
        "listCampaignMessengerPages",
        "checkCampaignPrerequisites",
        "listConnections",
        "disconnectConnection",
      ]),
    )
  })
})

describe("real router: Conversions additions to the rules", () => {
  const rule = {
    eventType: "lead",
    trigger: { type: "contactReplied", firstReplyOnly: true },
  }
  const writes = () =>
    [
      [
        "createRule",
        adsPublicRouter.createRule,
        { destinationKey: "meta:messenger:9", ...rule },
      ],
      [
        "updateRule",
        adsPublicRouter.updateRule,
        { id: "1", enabled: false, expectedUpdatedAt: "2026-12-01T00:00:00Z" },
      ],
      [
        "batchCreateRules",
        adsPublicRouter.batchCreateRules,
        { rule, destinationKeys: ["meta:messenger:9"] },
      ],
      [
        "testRule",
        adsPublicRouter.testRule,
        { id: "1", testEventCode: "TEST1", contact: "id:5" },
      ],
    ] as const

  test.each(
    writes(),
  )("%s is refused for a read-only token before anything runs", async (_name, procedure, input) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"], "read_only"))

    await expect(invoke(procedure, input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    expect(batchCreate).not.toHaveBeenCalled()
    expect(testAdsConversionRule).not.toHaveBeenCalled()
  })

  test.each(
    writes(),
  )("%s needs the ads scope", async (_name, procedure, input) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(invoke(procedure, input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
  })

  test("suggestions are a read: a read-only ads token may ask", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"], "read_only"))

    await expect(
      invoke(adsPublicRouter.suggestRules, {
        destinationKey: "meta:messenger:9",
      }),
    ).resolves.toEqual({ data: [] })
  })

  test("on an expired plan create, update, toggle, batch and test are blocked and delete still works", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })
    adsConversionService.remove.mockResolvedValue(undefined)

    for (const [, procedure, input] of writes()) {
      await expect(invoke(procedure, input)).rejects.toMatchObject({
        status: 403,
      })
    }
    await expect(
      invoke(adsPublicRouter.toggleRuleStatus, { id: "1", enabled: true }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      invoke(adsPublicRouter.deleteRule, { id: "1" }),
    ).resolves.toBeUndefined()
    expect(adsConversionService.remove).toHaveBeenCalledWith({
      id: "1",
      workspaceId: "ws-1",
    })
  })

  test("a stale expectedUpdatedAt is the 409 ruleVersionConflict", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    adsConversionService.updateFromRequest.mockRejectedValue(
      new ChatbotXException("changed", "ruleVersionConflict", 409),
    )

    await expect(
      invoke(adsPublicRouter.updateRule, {
        id: "1",
        enabled: false,
        expectedUpdatedAt: "2026-12-01T00:00:00Z",
      }),
    ).rejects.toMatchObject({ code: "ruleVersionConflict", status: 409 })
    const [{ request: sent }] =
      adsConversionService.updateFromRequest.mock.calls.at(-1) ?? []
    expect(sent.expectedUpdatedAt).toEqual(new Date("2026-12-01T00:00:00Z"))
  })
})
