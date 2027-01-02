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
  getAdsTimeReport: vi.fn(),
  getAdsAttributedAds: vi.fn(),
  listAdsCreatives: vi.fn(),
  getAdsSettings: vi.fn(),
  updateAdsSettings: vi.fn(),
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
  getAdsTimeReport: mocks.getAdsTimeReport,
  getAdsAttributedAds: mocks.getAdsAttributedAds,
  listAdsCreatives: mocks.listAdsCreatives,
  adsSettingsService: {
    get: mocks.getAdsSettings,
    update: mocks.updateAdsSettings,
  },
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

const NO_ORDER_NUMBERS = {
  newOrders: null,
  closedOrders: null,
  unknownOrders: null,
  closeRate: null,
  revenueByCurrency: null,
  ordersByNetwork: null,
  orderCoverage: { countedSince: null, complete: false },
}
const NOT_COUNTED = {
  conversationsFromAds: null,
  organicConversations: null,
  allConversations: null,
  phonesFromAds: null,
  coverage: { countedSince: null, complete: false },
  ...NO_ORDER_NUMBERS,
}
const TIME_REPORT = {
  timezone: "UTC",
  phoneCountMode: "perAdClick",
  countedSince: null,
  provisionalSince: "2026-12-05T10:00:00.000Z",
  buckets: [
    {
      start: "2026-12-01T00:00:00.000Z",
      end: "2026-12-02T00:00:00.000Z",
      ...NOT_COUNTED,
    },
  ],
  totals: NOT_COUNTED,
}

const ATTRIBUTED_ADS = {
  state: "ready",
  level: "ad",
  timezone: "UTC",
  requestedRange: {
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-08T00:00:00.000Z",
  },
  effectiveRange: {
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-08T00:00:00.000Z",
  },
  expandedToWholeDays: false,
  attributionVersion: "last_touch_7d_v1",
  phoneCountMode: "perAdClick",
  dataAsOf: "2026-12-08T03:00:00.000Z",
  provisionalSince: "2026-12-05T03:00:00.000Z",
  coverage: {
    countedSince: "2026-11-01T00:00:00.000Z",
    complete: true,
    countedFrom: "2026-12-01T00:00:00.000Z",
  },
  orderCoverage: {
    countedSince: "2026-11-01T00:00:00.000Z",
    complete: true,
    countedFrom: "2026-12-01T00:00:00.000Z",
  },
  statusCounts: { on: 0, off: 0, deleted: 0, unknown: 1 },
  rows: [
    {
      key: "google:",
      network: "google",
      adKey: null,
      campaignId: null,
      name: null,
      campaignName: null,
      adSetId: null,
      adSetName: null,
      adAccountId: null,
      creativeId: null,
      creativeName: null,
      unnamedAd: null,
      entityStatus: null,
      conversations: 3,
      phones: 1,
      newOrders: 1,
      closedOrders: 1,
      unknownOrders: 0,
      closeRate: 1,
      revenueByCurrency: [{ currency: "USD", amount: "12.5" }],
      networkData: null,
    },
  ],
  totals: {
    conversations: 3,
    phones: 1,
    newOrders: 1,
    closedOrders: 1,
    unknownOrders: 0,
    closeRate: 1,
    revenueByCurrency: [{ currency: "USD", amount: "12.5" }],
    networkByCurrency: [],
  },
  page: 1,
  perPage: 25,
  totalCount: 1,
  pageCount: 1,
  networkCoverage: [
    {
      network: "google",
      state: "notConnected",
      dataLevel: null,
      metricBasis: null,
      timezone: null,
      dataAsOf: null,
      isStale: false,
    },
  ],
  networkCapabilities: [
    {
      network: "google",
      levels: ["campaign", "adSet", "ad"],
      columns: {},
      actions: {},
      operations: [],
    },
  ],
}

const NOT_CONNECTED = { state: "notConnected" }
const NO_ACCOUNTS = { data: [], otherNetworks: [], complete: true, sources: [] }
const NO_CONNECTIONS = { items: [], unavailableKinds: [] }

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
    "getTimeReport",
    adsReportingPublicRouter.getTimeReport,
    mocks.getAdsTimeReport,
    {
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-08T00:00:00+07:00",
      bucket: "day",
    },
    TIME_REPORT,
  ],
  [
    "getAttributedAds",
    adsReportingPublicRouter.getAttributedAds,
    mocks.getAdsAttributedAds,
    {
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-08T00:00:00+07:00",
    },
    ATTRIBUTED_ADS,
  ],
  [
    "listCreatives",
    adsReportingPublicRouter.listCreatives,
    mocks.listAdsCreatives,
    {
      adAccountId: "act_1234567890",
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-08T00:00:00+07:00",
    },
    { state: "notConnected" },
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

describe("ads settings read", () => {
  const read = adsReportingPublicRouter.getSettings

  test("an ads-scoped read-only token reads its workspace's mode", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )
    const settings = {
      phoneCountMode: "perAdClick",
      adAccounts: { meta: null, tiktok: null },
    }
    mocks.getAdsSettings.mockResolvedValue(settings)

    await expect(invoke(read)).resolves.toEqual(settings)
    expect(mocks.getAdsSettings).toHaveBeenCalledWith("ws-1")
  })

  test("a token without the ads scope is refused", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))

    await expect(invoke(read)).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(mocks.getAdsSettings).not.toHaveBeenCalled()
  })
})

describe("ads settings update", () => {
  const update = adsReportingPublicRouter.updateSettings

  test("an adsAdmin token saves the mode for the token's workspace", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))
    const saved = {
      phoneCountMode: "perContact",
      adAccounts: { meta: null, tiktok: null },
    }
    mocks.updateAdsSettings.mockResolvedValue(saved)

    await expect(
      invoke(update, { phoneCountMode: "perContact" }),
    ).resolves.toEqual(saved)
    expect(mocks.updateAdsSettings).toHaveBeenCalledWith("ws-1", {
      phoneCountMode: "perContact",
    })
  })

  test("a token with only the ads scope cannot save", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      invoke(update, { phoneCountMode: "perContact" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'adsAdmin' scope",
    })
    expect(mocks.updateAdsSettings).not.toHaveBeenCalled()
  })

  test("an adsAdmin token chooses the workspace's ad accounts; null returns a network to all", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))
    const saved = {
      phoneCountMode: "perAdClick",
      adAccounts: { meta: ["act_1"], tiktok: null },
    }
    mocks.updateAdsSettings.mockResolvedValue(saved)

    await expect(
      invoke(update, { adAccounts: { meta: ["act_1"], tiktok: null } }),
    ).resolves.toEqual(saved)
    expect(mocks.updateAdsSettings).toHaveBeenCalledWith("ws-1", {
      adAccounts: { meta: ["act_1"], tiktok: null },
    })
  })

  test("ids of the wrong shape and an empty list are refused", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))

    for (const adAccounts of [
      { meta: ["1234"] },
      { tiktok: ["act_1"] },
      { meta: [] },
    ]) {
      await expect(invoke(update, { adAccounts })).rejects.toMatchObject({
        code: "invalidRequestData",
      })
    }
    expect(mocks.updateAdsSettings).not.toHaveBeenCalled()
  })

  test("a value outside the three modes is refused", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))

    await expect(
      invoke(update, { phoneCountMode: "perEveryone" }),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(mocks.updateAdsSettings).not.toHaveBeenCalled()
  })
})

describe("ads time report input", () => {
  const range = {
    from: "2026-12-01T00:00:00+07:00",
    to: "2026-12-08T00:00:00+07:00",
  }

  test.each([
    ["to before from", { from: range.to, to: range.from, bucket: "day" }],
    [
      "a range over 366 days",
      { ...range, to: "2028-01-01T00:00:00Z", bucket: "day" },
    ],
    [
      "hour buckets over 31 days",
      { ...range, to: "2027-02-01T00:00:00+07:00", bucket: "hour" },
    ],
    [
      "a naive instant",
      { ...range, from: "2026-12-01T00:00:00", bucket: "day" },
    ],
    ["a date without a time", { ...range, from: "2026-12-01", bucket: "day" }],
    ["an unknown bucket", { ...range, bucket: "minute" }],
    ["an unknown network", { ...range, bucket: "day", network: "bing" }],
  ])("%s is a 400", async (_name, input) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      invoke(adsReportingPublicRouter.getTimeReport, input),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(mocks.getAdsTimeReport).not.toHaveBeenCalled()
  })

  test("order numbers of a counted bucket pass through the contract unchanged", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    const counted = {
      ...NOT_COUNTED,
      conversationsFromAds: [{ network: "meta", count: 3 }],
      organicConversations: 5,
      allConversations: 8,
      phonesFromAds: 1,
      coverage: { countedSince: "2026-12-01T00:00:00.000Z", complete: true },
      newOrders: 10,
      closedOrders: 6,
      unknownOrders: 2,
      closeRate: 0.75,
      revenueByCurrency: [
        { currency: "USD", amount: "120.5" },
        { currency: "VND", amount: "300000" },
      ],
      ordersByNetwork: [
        { network: "meta", newOrders: 10, closedOrders: 6, unknownOrders: 2 },
      ],
      orderCoverage: {
        countedSince: "2026-12-01T00:00:00.000Z",
        complete: true,
      },
    }
    mocks.getAdsTimeReport.mockResolvedValue({
      ...TIME_REPORT,
      buckets: [
        {
          start: "2026-12-01T00:00:00.000Z",
          end: "2026-12-02T00:00:00.000Z",
          ...counted,
        },
      ],
      totals: counted,
    })

    const report = await invoke(adsReportingPublicRouter.getTimeReport, {
      ...range,
      bucket: "day",
    })

    expect(report).toMatchObject({ totals: counted })
  })

  test("a report whose orders are missing a field is not served", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.getAdsTimeReport.mockResolvedValue({
      ...TIME_REPORT,
      totals: { ...NOT_COUNTED, orderCoverage: undefined },
    })

    await expect(
      invoke(adsReportingPublicRouter.getTimeReport, {
        ...range,
        bucket: "day",
      }),
    ).rejects.toBeDefined()
  })

  test("inboxIds are deduplicated, and more than 50 are refused", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.getAdsTimeReport.mockResolvedValue(TIME_REPORT)

    await invoke(adsReportingPublicRouter.getTimeReport, {
      ...range,
      bucket: "day",
      inboxIds: "11,11,12",
    })
    expect(mocks.getAdsTimeReport).toHaveBeenCalledWith(
      expect.objectContaining({ inboxIds: ["11", "12"] }),
    )

    await expect(
      invoke(adsReportingPublicRouter.getTimeReport, {
        ...range,
        bucket: "day",
        inboxIds: Array.from({ length: 51 }, (_, index) => String(index + 1)),
      }),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
  })
})

describe("ads attributed ads input", () => {
  const range = {
    from: "2026-12-01T00:00:00+07:00",
    to: "2026-12-08T00:00:00+07:00",
  }

  test.each([
    ["to before from", { from: range.to, to: range.from }],
    ["a range over 366 days", { ...range, to: "2028-01-01T00:00:00Z" }],
    ["a naive instant", { ...range, from: "2026-12-01T00:00:00" }],
    ["an unknown level", { ...range, level: "adGroup" }],
    ["an unknown status", { ...range, status: "running" }],
    ["a money sort without a currency", { ...range, sortBy: "revenue" }],
    ["more than 100 per page", { ...range, perPage: 101 }],
  ])("%s is a 400", async (_name, input) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      invoke(adsReportingPublicRouter.getAttributedAds, input),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(mocks.getAdsAttributedAds).not.toHaveBeenCalled()
  })

  test("a failed ownership write (the report build throws) propagates unmapped (the transport answers 500), never a ready report", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.getAdsAttributedAds.mockRejectedValue(new Error("db down"))

    await expect(
      invoke(adsReportingPublicRouter.getAttributedAds, range),
    ).rejects.toThrow("db down")
  })

  test("defaults the level, sort and page for the token's workspace", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.getAdsAttributedAds.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyRows",
    })

    await expect(
      invoke(adsReportingPublicRouter.getAttributedAds, range),
    ).resolves.toEqual({ state: "tooLarge", reason: "tooManyRows" })
    expect(mocks.getAdsAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        level: "ad",
        sortBy: "closedOrders",
        sortDirection: "desc",
        page: 1,
        perPage: 25,
        withConversationsOnly: false,
      }),
    )
  })

  test("passes the status filter, and leaves it out when omitted (all)", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.getAdsAttributedAds.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyRows",
    })

    await invoke(adsReportingPublicRouter.getAttributedAds, range)
    await invoke(adsReportingPublicRouter.getAttributedAds, {
      ...range,
      status: "allButDeleted",
    })

    expect(mocks.getAdsAttributedAds.mock.calls[0]?.[0].status).toBeUndefined()
    expect(mocks.getAdsAttributedAds.mock.calls[1]?.[0]).toMatchObject({
      status: "allButDeleted",
    })
  })

  test("passes the ad set level and an ad set filter to the shared function", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.getAdsAttributedAds.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyRows",
    })

    await invoke(adsReportingPublicRouter.getAttributedAds, {
      ...range,
      level: "adSet",
      adSetId: "s1",
      sortBy: "linkCpc",
      sortCurrency: "USD",
    })

    expect(mocks.getAdsAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        level: "adSet",
        adSetId: "s1",
        sortBy: "linkCpc",
      }),
    )
  })

  test("Google's ad groups, conversion columns and notes are served as the shared function returns them", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    const [row] = ATTRIBUTED_ADS.rows
    const googleReport = {
      ...ATTRIBUTED_ADS,
      level: "ad",
      rows: [
        {
          ...row,
          key: "google:ag~77",
          network: "google",
          adKey: "ag~77",
          campaignId: "g1",
          adSetId: "ag",
          name: "RESPONSIVE_SEARCH_AD 77",
          creativeId: null,
          creativeName: null,
          unnamedAd: { type: "RESPONSIVE_SEARCH_AD", id: "77" },
        },
      ],
      networkCoverage: [
        {
          network: "google",
          state: "connected",
          dataLevel: "ad",
          metricBasis: "native",
          timezone: "UTC",
          dataAsOf: "2026-12-08T03:00:00.000Z",
          isStale: false,
          performanceMaxCampaignIds: ["pmax"],
        },
      ],
    }
    mocks.getAdsAttributedAds.mockResolvedValue(googleReport)

    await expect(
      invoke(adsReportingPublicRouter.getAttributedAds, {
        ...range,
        network: "google",
        sortBy: "conversionsValue",
        sortCurrency: "USD",
      }),
    ).resolves.toEqual(googleReport)
    expect(mocks.getAdsAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        sortBy: "conversionsValue",
      }),
    )
  })

  test("a link CPC sort needs a currency", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      invoke(adsReportingPublicRouter.getAttributedAds, {
        ...range,
        sortBy: "linkCpc",
      }),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
  })

  test("a row missing a field is not served", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    const [row] = ATTRIBUTED_ADS.rows
    const { phones: _phones, ...withoutPhones } = row ?? {}
    mocks.getAdsAttributedAds.mockResolvedValue({
      ...ATTRIBUTED_ADS,
      rows: [withoutPhones],
    })

    await expect(
      invoke(adsReportingPublicRouter.getAttributedAds, range),
    ).rejects.toThrow()
  })
})

describe("ads creatives", () => {
  const range = {
    adAccountId: "act_1234567890",
    from: "2026-12-01T00:00:00+07:00",
    to: "2026-12-08T00:00:00+07:00",
  }

  beforeEach(() => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.listAdsCreatives.mockResolvedValue({ state: "notConnected" })
  })

  test("reads the token's workspace whatever workspace the request names", async () => {
    await invoke(adsReportingPublicRouter.listCreatives, {
      ...range,
      workspaceId: "ws-other",
    })

    expect(mocks.listAdsCreatives).toHaveBeenCalledTimes(1)
    expect(mocks.listAdsCreatives).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        adAccountId: range.adAccountId,
      }),
    )
    expect(mocks.listAdsCreatives.mock.calls[0]?.[0]).not.toMatchObject({
      workspaceId: "ws-other",
    })
  })

  test("a token that is not the workspace's is refused before any read", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(null)

    await expect(
      invoke(adsReportingPublicRouter.listCreatives, range),
    ).rejects.toMatchObject({ code: "INVALID_CHATBOT_TOKEN" })
    expect(mocks.listAdsCreatives).not.toHaveBeenCalled()
  })

  test("a token that has only a narrower scope is refused before any read", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["adsAdmin"]))

    await expect(
      invoke(adsReportingPublicRouter.listCreatives, range),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
    expect(mocks.listAdsCreatives).not.toHaveBeenCalled()
  })

  test.each([
    ["no ad account", { from: range.from, to: range.to }],
    [
      "an ad account that is not a Meta account id",
      { ...range, adAccountId: "1234" },
    ],
    ["revenue sort with no currency", { ...range, sortBy: "revenue" }],
    ["a page bigger than 48", { ...range, perPage: 49 }],
    ["an unknown sort key", { ...range, sortBy: "reach" }],
  ])("%s is a bad request", async (_name, input) => {
    await expect(
      invoke(adsReportingPublicRouter.listCreatives, input),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(mocks.listAdsCreatives).not.toHaveBeenCalled()
  })

  test("the defaults are the documented ones and the filters reach the service as asked", async () => {
    await invoke(adsReportingPublicRouter.listCreatives, {
      ...range,
      channel: "messenger",
      search: "summer",
    })

    expect(mocks.listAdsCreatives).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "allButDeleted",
        sortBy: "spend",
        page: 1,
        perPage: 24,
        channel: "messenger",
        search: "summer",
      }),
    )
  })

  test("a range Meta no longer keeps is a 4xx, as in the ad report", async () => {
    mocks.listAdsCreatives.mockRejectedValue(
      new ConversionsRequestError("rangeTooOld"),
    )

    await expect(
      invoke(adsReportingPublicRouter.listCreatives, range),
    ).rejects.toMatchObject({ code: "rangeTooOld", status: 400 })
  })

  test("the route is a read-only tool for an agent and says what its numbers are", async () => {
    const spec = await new OpenAPIGenerator({
      schemaConverters: [new ZodToJsonSchemaConverter()],
    }).generate(
      { ads: adsReportingPublicRouter },
      { info: { title: "t", version: "1" } },
    )
    type Operation = {
      operationId: string
      description?: string
      "x-mcp"?: Record<string, unknown>
    }
    const operation = Object.values(spec.paths ?? {})
      .flatMap(
        (methods) =>
          Object.values(methods as Record<string, unknown>) as Operation[],
      )
      .find((op) => op.operationId === "ads.listCreatives")

    expect(Object.keys(spec.paths ?? {})).toContain("/v1/ads/creatives")
    expect(operation?.["x-mcp"]).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    })
    expect(operation?.description).toContain("summedAds")
    expect(operation?.description).toContain("ads.listReportingAdAccounts")
    expect(operation?.description).toContain("costPerConversation")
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
      "ads.getAttributedAds",
      "ads.getCampaignPerformanceReport",
      "ads.getDailyPerformanceReport",
      "ads.getSettings",
      "ads.getTimeReport",
      "ads.listConnectionStatuses",
      "ads.listCreatives",
      "ads.listReportingAdAccounts",
      "ads.updateSettings",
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

  test("the attributed route says what inboxIds, channel and the counted range do; the time report keeps its own text", async () => {
    const spec = await new OpenAPIGenerator({
      schemaConverters: [new ZodToJsonSchemaConverter()],
    }).generate(
      { ads: adsReportingPublicRouter },
      { info: { title: "t", version: "1" } },
    )
    type Operation = {
      operationId: string
      description?: string
      parameters?: {
        name: string
        schema?: { description?: string }
      }[]
    }
    const operations = Object.values(spec.paths ?? {}).flatMap(
      (methods) =>
        Object.values(methods as Record<string, unknown>) as Operation[],
    )
    const attributed = operations.find(
      (op) => op.operationId === "ads.getAttributedAds",
    )
    const time = operations.find((op) => op.operationId === "ads.getTimeReport")
    const describeOf = (op: Operation | undefined, name: string) =>
      op?.parameters?.find((parameter) => parameter.name === name)?.schema
        ?.description

    expect(attributed?.description).toContain("Facebook Page")
    expect(attributed?.description).toContain("`coverage.countedFrom`")
    expect(attributed?.description).toContain("`statusCounts`")
    expect(describeOf(attributed, "inboxIds")).toContain("Facebook Page")
    expect(describeOf(attributed, "channel")).toContain("Facebook Pages")
    expect(describeOf(attributed, "status")).toContain("allButDeleted")
    expect(time?.description).not.toContain("Facebook Page")
    expect(describeOf(time, "inboxIds")).not.toContain("Facebook Page")
  })
})
