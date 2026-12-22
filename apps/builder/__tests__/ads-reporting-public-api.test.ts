// @vitest-environment node

import type { WorkspaceApiTokenPermission } from "@chatbotx.io/database/partials"
import { OpenAPIGenerator } from "@orpc/openapi"
import type { AnyProcedure } from "@orpc/server"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  getAdPerformanceReport: vi.fn(),
  getDailyPerformanceReport: vi.fn(),
  getCampaignPerformanceReport: vi.fn(),
  getAdConversationsReport: vi.fn(),
  listReportingAdAccounts: vi.fn(),
  listConnectionStatuses: vi.fn(),
  revokeAndDisconnectWorkspace: vi.fn(),
  revokeAndDisconnectChannel: vi.fn(),
  disconnectTiktokAds: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workspaceApiTokenService: {
    findWorkspaceByTokenHash: mocks.findWorkspaceByTokenHash,
  },
  isWorkspaceScheduledForDeletion: mocks.isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState: mocks.getAccessState },
  quotaEnforcementService: { isAtLimit: mocks.isAtLimit },
  adsAnalyticsService: {
    getAdPerformanceReport: mocks.getAdPerformanceReport,
    getDailyPerformanceReport: mocks.getDailyPerformanceReport,
    getCampaignPerformanceReport: mocks.getCampaignPerformanceReport,
    getAdConversationsReport: mocks.getAdConversationsReport,
    listReportingAdAccounts: mocks.listReportingAdAccounts,
    listConnectionStatuses: mocks.listConnectionStatuses,
  },
  integrationFacebookAdsService: {
    revokeAndDisconnect: mocks.revokeAndDisconnectWorkspace,
  },
  integrationTiktokAdsService: { disconnect: mocks.disconnectTiktokAds },
  messagingAdsConnectionService: {
    revokeAndDisconnect: mocks.revokeAndDisconnectChannel,
  },
}))

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withCache: vi.fn((_key: string, loader: () => unknown) => loader()),
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: mocks.assertApiNotRateLimited,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const { call } = await import("@orpc/server")
const { ConversionsRequestError } = await import("@chatbotx.io/business")
const { adsPublicRouter } = await import("../src/features/ads/api/public")
const { adsReportingPublicRouter } = await import(
  "../src/features/ads/api/public-reporting"
)

const TOKEN = "cbx_ws_fixture"

const authResult = (
  scopes: string[] | null,
  permission: WorkspaceApiTokenPermission = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})

const invoke = (procedure: AnyProcedure, input: Record<string, unknown> = {}) =>
  call(procedure, input, {
    context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
  })

const REPORT_INPUT = {
  adAccountId: "act_1234567890",
  from: "2026-12-01",
  to: "2026-12-07",
}

const CAMPAIGN_INPUT = {
  network: "google",
  from: "2026-12-01",
  to: "2026-12-07",
}

const NOT_CONNECTED = { state: "notConnected" }
const NO_ACCOUNTS = { data: [], complete: true, sources: [] }
const NO_CONNECTIONS = { items: [] }

const reads = [
  [
    "getAdPerformanceReport",
    adsReportingPublicRouter.getAdPerformanceReport,
    mocks.getAdPerformanceReport,
    REPORT_INPUT,
    NOT_CONNECTED,
  ],
  [
    "getDailyPerformanceReport",
    adsReportingPublicRouter.getDailyPerformanceReport,
    mocks.getDailyPerformanceReport,
    REPORT_INPUT,
    NOT_CONNECTED,
  ],
  [
    "getCampaignPerformanceReport",
    adsReportingPublicRouter.getCampaignPerformanceReport,
    mocks.getCampaignPerformanceReport,
    CAMPAIGN_INPUT,
    NOT_CONNECTED,
  ],
  [
    "getAdConversationsReport",
    adsReportingPublicRouter.getAdConversationsReport,
    mocks.getAdConversationsReport,
    { from: "2026-12-01", to: "2026-12-07" },
    {
      timezone: "UTC",
      totals: { conversations: 0, leads: 0, purchases: 0 },
      ads: [],
      points: [],
    },
  ],
  [
    "listReportingAdAccounts",
    adsReportingPublicRouter.listReportingAdAccounts,
    mocks.listReportingAdAccounts,
    {},
    NO_ACCOUNTS,
  ],
  [
    "listConnectionStatuses",
    adsReportingPublicRouter.listConnectionStatuses,
    mocks.listConnectionStatuses,
    {},
    NO_CONNECTIONS,
  ],
] as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWorkspaceScheduledForDeletion.mockReturnValue(false)
  mocks.getAccessState.mockResolvedValue({ blocked: false })
  mocks.isAtLimit.mockResolvedValue(false)
  mocks.assertApiNotRateLimited.mockResolvedValue(undefined)
})

describe("ads reporting reads", () => {
  test.each(
    reads,
  )("%s runs for an ads-scoped read-only token with the token's workspace", async (_name, procedure, service, input, reply) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )
    service.mockResolvedValue(reply)

    await expect(invoke(procedure, input)).resolves.toEqual(reply)
    expect(service).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1" }),
    )
  })

  test.each(
    reads,
  )("%s is refused to a token without the ads scope, adsAdmin included", async (_name, procedure, service, input) => {
    for (const scopes of [["contacts"], ["adsAdmin"]]) {
      mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(scopes))

      await expect(invoke(procedure, input)).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Token is not authorized for the 'ads' scope",
      })
    }
    expect(service).not.toHaveBeenCalled()
  })

  test("the campaign report defaults its table options and reads the token's workspace", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    mocks.getCampaignPerformanceReport.mockResolvedValue(NOT_CONNECTED)

    await invoke(
      adsReportingPublicRouter.getCampaignPerformanceReport,
      CAMPAIGN_INPUT,
    )

    expect(mocks.getCampaignPerformanceReport).toHaveBeenCalledWith({
      ...CAMPAIGN_INPUT,
      workspaceId: "ws-1",
      sortBy: "spend",
      sortDirection: "desc",
      page: 1,
      perPage: 25,
    })
  })

  test.each([
    ["a network that is not google", { network: "meta" }],
    ["a range that ends before it starts", { from: "2026-12-08" }],
    ["a sort key of a column Google has not", { sortBy: "conversations" }],
  ])("the campaign report refuses %s before any read", async (_name, patch) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(null))

    await expect(
      invoke(adsReportingPublicRouter.getCampaignPerformanceReport, {
        ...CAMPAIGN_INPUT,
        ...patch,
      }),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(mocks.getCampaignPerformanceReport).not.toHaveBeenCalled()
  })

  test("the ad report defaults the network and the table options for the caller", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    mocks.getAdPerformanceReport.mockResolvedValue({ state: "notConnected" })

    await invoke(adsReportingPublicRouter.getAdPerformanceReport, REPORT_INPUT)

    expect(mocks.getAdPerformanceReport).toHaveBeenCalledWith({
      ...REPORT_INPUT,
      workspaceId: "ws-1",
      network: "meta",
      withConversationsOnly: false,
      sortBy: "spend",
      sortDirection: "desc",
      page: 1,
      perPage: 25,
    })
  })

  test.each([
    ["a malformed day", { from: "yesterday" }],
    ["a range that ends before it starts", { from: "2026-12-09" }],
    ["a Meta account id of the wrong shape", { adAccountId: "1234567890" }],
    ["an unknown channel", { conversationChannel: "telegram" }],
  ])("rejects %s with 422 before any read", async (_name, override) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(null))

    await expect(
      invoke(adsReportingPublicRouter.getDailyPerformanceReport, {
        ...REPORT_INPUT,
        ...override,
      }),
    ).rejects.toMatchObject({ status: 422 })
    expect(mocks.getDailyPerformanceReport).not.toHaveBeenCalled()
  })

  test.each([
    ["getAdPerformanceReport", mocks.getAdPerformanceReport],
    ["getDailyPerformanceReport", mocks.getDailyPerformanceReport],
  ] as const)("%s maps a range before the stored history to the Conversions 400 rangeTooOld", async (name, service) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    service.mockRejectedValue(new ConversionsRequestError("rangeTooOld"))

    await expect(
      invoke(adsReportingPublicRouter[name], REPORT_INPUT),
    ).rejects.toMatchObject({ code: "rangeTooOld", status: 400 })
  })
})

describe("ads reporting-connection disconnect", () => {
  const disconnect = adsReportingPublicRouter.disconnectReportingConnection

  test("an adsAdmin token disconnects the token's workspace", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))

    await expect(invoke(disconnect)).resolves.toBeUndefined()
    expect(mocks.revokeAndDisconnectWorkspace).toHaveBeenCalledWith("ws-1")
  })

  test("a token with only the ads scope cannot disconnect", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(invoke(disconnect)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'adsAdmin' scope",
    })
    expect(mocks.revokeAndDisconnectWorkspace).not.toHaveBeenCalled()
  })

  test("a read-only token is refused even with the right scope", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["adsAdmin"], "read_only"),
    )

    await expect(invoke(disconnect)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    expect(mocks.revokeAndDisconnectWorkspace).not.toHaveBeenCalled()
  })

  test("still allowed once the owner's plan has expired", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))
    mocks.getAccessState.mockResolvedValue({ blocked: true })

    await expect(invoke(disconnect)).resolves.toBeUndefined()
    expect(mocks.revokeAndDisconnectWorkspace).toHaveBeenCalledOnce()
  })
})

describe("ads TikTok authorization disconnect", () => {
  const disconnect = adsReportingPublicRouter.disconnectTikTokAds

  test("an adsAdmin token disconnects the token's workspace", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))

    await expect(invoke(disconnect)).resolves.toBeUndefined()
    expect(mocks.disconnectTiktokAds).toHaveBeenCalledWith("ws-1")
    expect(mocks.revokeAndDisconnectWorkspace).not.toHaveBeenCalled()
  })

  test("a token with only the ads scope cannot disconnect", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(invoke(disconnect)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'adsAdmin' scope",
    })
    expect(mocks.disconnectTiktokAds).not.toHaveBeenCalled()
  })

  test("a read-only token is refused even with the right scope", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["adsAdmin"], "read_only"),
    )

    await expect(invoke(disconnect)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    expect(mocks.disconnectTiktokAds).not.toHaveBeenCalled()
  })

  test("still allowed once the owner's plan has expired", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))
    mocks.getAccessState.mockResolvedValue({ blocked: true })

    await expect(invoke(disconnect)).resolves.toBeUndefined()
    expect(mocks.disconnectTiktokAds).toHaveBeenCalledOnce()
  })
})

describe("existing channel disconnect accepts either scope", () => {
  const input = { channel: "messenger", integrationId: "5" }

  test.each([
    ["ads"],
    ["adsAdmin"],
  ])("a token scoped to %s is accepted", async (scope) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult([scope]))

    await expect(
      invoke(adsPublicRouter.disconnectConnection, input),
    ).resolves.toBeUndefined()
    expect(mocks.revokeAndDisconnectChannel).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", ...input }),
    )
  })

  test("any other scope is refused naming both", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(
      invoke(adsPublicRouter.disconnectConnection, input),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' or 'adsAdmin' scope",
    })
  })
})

describe("OpenAPI", () => {
  test("every new operation documents an example and the DELETE answers 204", async () => {
    const spec = await new OpenAPIGenerator({
      schemaConverters: [new ZodToJsonSchemaConverter()],
    }).generate(
      { ads: adsReportingPublicRouter },
      { info: { title: "t", version: "1" } },
    )
    type Operation = {
      operationId: string
      responses: Record<
        string,
        { content?: Record<string, { schema?: { examples?: unknown[] } }> }
      >
    }
    const operations = Object.values(spec.paths ?? {}).flatMap(
      (methods) =>
        Object.values(methods as Record<string, unknown>) as Operation[],
    )

    expect(operations.map((op) => op.operationId).sort()).toEqual([
      "ads.disconnectReportingConnection",
      "ads.disconnectTikTokAds",
      "ads.getAdConversationsReport",
      "ads.getAdPerformanceReport",
      "ads.getCampaignPerformanceReport",
      "ads.getDailyPerformanceReport",
      "ads.listConnectionStatuses",
      "ads.listReportingAdAccounts",
    ])
    for (const op of operations.filter((o) => o.responses["200"])) {
      expect(
        op.responses["200"]?.content?.["application/json"]?.schema?.examples
          ?.length,
        op.operationId,
      ).toBeGreaterThan(0)
    }
    expect(
      operations.find(
        (op) => op.operationId === "ads.disconnectReportingConnection",
      )?.responses,
    ).toHaveProperty("204")
  })
})
