// @vitest-environment node

import type { WorkspaceApiTokenPermission } from "@chatbotx.io/database/partials"
import type { AnyProcedure, HTTPMethod } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  getOverview: vi.fn(),
  listDestinations: vi.fn(),
  getDestination: vi.fn(),
  listEvents: vi.fn(),
  getEventDetail: vi.fn(),
  retryConversionEvent: vi.fn(),
  resendMetaCapiEvent: vi.fn(),
  sendOfflineEvents: vi.fn(),
  createImportUpload: vi.fn(),
  findConversionEventImport: vi.fn(),
  listConversionEventImports: vi.fn(),
  startFromRequest: vi.fn(),
  sampleRowFromRequest: vi.fn(),
  requestCancel: vi.fn(),
  peekImportHeadersForApi: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workspaceApiTokenService: {
    findWorkspaceByTokenHash: mocks.findWorkspaceByTokenHash,
  },
  isBillingEnabled: async () => true,
  isWorkspaceScheduledForDeletion: mocks.isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState: mocks.getAccessState },
  quotaEnforcementService: { isAtLimit: mocks.isAtLimit },
  conversionsService: {
    getOverview: mocks.getOverview,
    listDestinations: mocks.listDestinations,
    getDestination: mocks.getDestination,
    listEvents: mocks.listEvents,
    getEventDetail: mocks.getEventDetail,
    getSettings: mocks.getSettings,
    updateSettings: mocks.updateSettings,
  },
  retryConversionEvent: mocks.retryConversionEvent,
  resendMetaCapiEvent: mocks.resendMetaCapiEvent,
  sendOfflineEvents: mocks.sendOfflineEvents,
}))

vi.mock("@chatbotx.io/business/import/conversion-event-import-view", () => ({
  getConversionImportView: mocks.findConversionEventImport,
  listConversionImportsView: mocks.listConversionEventImports,
}))

vi.mock("@chatbotx.io/business/import/conversion-event-import-request", () => ({
  startConversionEventImportFromRequest: mocks.startFromRequest,
  sendConversionImportSampleRowFromRequest: mocks.sampleRowFromRequest,
}))

vi.mock("@chatbotx.io/business/import", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createImportUpload: mocks.createImportUpload,
  importService: {
    requestCancel: mocks.requestCancel,
  },
}))

vi.mock("@/features/import/lib/peek-import-headers-for-api", () => ({
  peekImportHeadersForApi: mocks.peekImportHeadersForApi,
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

vi.mock("next-intl/server", async () => {
  const { default: messages } = await import("../messages/en.json")
  return {
    getTranslations: ({ namespace }: { namespace: string }) => {
      const table = namespace
        .split(".")
        .reduce<Record<string, unknown>>(
          (node, key) => node[key] as Record<string, unknown>,
          messages,
        )
      return Promise.resolve((key: string) => String(table[key]))
    },
  }
})

vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
}))

const { call } = await import("@orpc/server")
const { createOpenAPIHandler } = await import("@/lib/orpc/handlers")
const { isMobileMemberRoute } = await import(
  "@/lib/mobile-auth/member-route-allowlist"
)
const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const {
  ConversionsRequestError,
  conversionDestinationDetailsSchema,
  conversionDestinationDetailsWithTestCodeSchema,
  conversionDestinationItemSchema,
  conversionsErrors,
  MetaConversionsRequestError,
  metaConversionsErrors,
} = await import("@chatbotx.io/business")
const {
  conversionDestinationsPublicRouter,
  conversionEventsPublicRouter,
  conversionSettingsPublicRouter,
  conversionsPublicRouter,
} = await import("../src/features/conversions/api/public")

const TOKEN = "cbx_ws_fixture"
const LEAKED_EVENT_CONTACT = /leak@example|\+84900000000/
const LEAKED_SENT_CONTACT = /secret@example|\+84911111111/
const XLSX_FILE_NAME = /\.xlsx$/

const authResult = (
  scopes: string[] | null,
  permission: WorkspaceApiTokenPermission = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" },
  apiToken: { id: "token-1", permission, scopes },
})

const invoke = (procedure: AnyProcedure, input: Record<string, unknown> = {}) =>
  call(procedure, input, {
    context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
  })

const router = conversionEventsPublicRouter

const emptyCounts = {
  queued: 0,
  sent: 0,
  processing: 0,
  failed: 0,
  skipped: 0,
}

const eventItem = {
  id: "mc_77",
  platform: "meta" as const,
  destination: {
    key: "meta:messenger:3",
    kind: "messengerPage" as const,
    name: "Shoe Shop",
  },
  channel: "messenger" as const,
  event: "purchase" as const,
  eventName: "Purchase",
  source: "manual" as const,
  sourceLabel: "Minh",
  rule: null,
  rawSource: "manual",
  status: "sent" as const,
  failure: null,
  value: "19.99",
  currency: "USD",
  customer: { contactId: "5", name: "Lan Nguyen", matchedAs: "chat" as const },
  orderId: null,
  externalOrderId: null,
  importId: null,
  ruleId: null,
  flowId: null,
  createdById: null,
  resendOfId: null,
  isTest: false,
  attempts: 1,
  adId: null,
  occurredAt: new Date("2026-12-01T10:00:00.000Z"),
  receivedAt: new Date("2026-12-01T10:00:01.000Z"),
  sentAt: new Date("2026-12-01T10:00:02.000Z"),
}

/** What `conversionEvents.get` returns: the list item plus what only its own page needs. */
const eventDetail = {
  ...eventItem,
  products: [{ id: "SKU-1", quantity: 2, itemPrice: 9.99 }],
  errorCode: null,
  importRow: null,
  createdAt: new Date("2026-12-01T10:00:00.500Z"),
  conversationId: "c-9",
  resentAs: ["mc_80"],
  actions: {
    retry: { allowed: false, reason: "notFailed" as const },
    resend: { allowed: true },
  },
}

const overview = {
  range: {
    from: "2026-11-05",
    to: "2026-12-04",
    timezone: "UTC",
    previous: { from: "2026-10-06", to: "2026-11-04" },
  },
  totals: { counts: emptyCounts, purchases: 0, leads: 0, values: [] },
  previousTotals: { counts: emptyCounts, purchases: 0, leads: 0, values: [] },
  series: [],
  byEvent: [],
  bySource: [],
  destinationStatus: null,
  connectedDestinations: null,
  sources: [
    { part: "history", status: "ok" },
    { part: "googleAds", status: "error", errorCode: "readFailed" },
  ],
}

const readOperations: [string, AnyProcedure, Record<string, unknown>][] = [
  ["conversions.getOverview", conversionsPublicRouter.getOverview, {}],
  ["conversionDestinations.list", conversionDestinationsPublicRouter.list, {}],
  ["conversionEvents.list", router.list, {}],
  ["conversionEvents.listImports", router.listImports, {}],
  ["conversionSettings.get", conversionSettingsPublicRouter.get, {}],
]

const writeOperations: [string, AnyProcedure, Record<string, unknown>][] = [
  [
    "conversionEvents.send",
    router.send,
    { events: [{ event: "lead", customer: { email: "a@example.com" } }] },
  ],
  ["conversionEvents.retry", router.retry, { id: "mc_1" }],
  ["conversionEvents.resend", router.resend, { id: "mc_1" }],
  [
    "conversionSettings.update",
    conversionSettingsPublicRouter.update,
    { orderEventDedup: "perSource" },
  ],
  [
    "conversionEvents.createImportUpload",
    router.createImportUpload,
    { fileName: "sales.csv", mimeType: "text/csv", fileSize: 10 },
  ],
  ["conversionEvents.startImport", router.startImport, { fileId: "9" }],
  [
    "conversionEvents.testImportRow",
    router.testImportRow,
    { fileId: "9", testEventCode: "TEST123" },
  ],
]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.isWorkspaceScheduledForDeletion.mockReturnValue(false)
  mocks.getAccessState.mockResolvedValue({ blocked: false })
  mocks.isAtLimit.mockResolvedValue(false)
  mocks.assertApiNotRateLimited.mockResolvedValue(undefined)
  mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
})

describe("scope and token permission", () => {
  test.each([
    ...readOperations,
    ...writeOperations,
    ["conversionEvents.cancelImport", router.cancelImport, { id: "5" }],
  ])("%s refuses a token without the ads scope", async (_name, procedure, input) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(invoke(procedure, input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
  })

  test.each(
    writeOperations,
  )("%s refuses a read-only token and never reaches the service", async (_name, procedure, input) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )

    await expect(invoke(procedure, input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    for (const mock of [
      mocks.sendOfflineEvents,
      mocks.retryConversionEvent,
      mocks.resendMetaCapiEvent,
      mocks.createImportUpload,
      mocks.startFromRequest,
      mocks.updateSettings,
    ]) {
      expect(mock).not.toHaveBeenCalled()
    }
  })

  test("a read-only token cannot cancel an import either", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )

    await expect(
      invoke(router.cancelImport, { id: "5" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(mocks.requestCancel).not.toHaveBeenCalled()
  })

  test.each(
    readOperations,
  )("%s works with a read-only token", async (_name, procedure, input) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )
    mocks.getOverview.mockResolvedValue(overview)
    mocks.listDestinations.mockResolvedValue({ items: [], nextCursor: null })
    mocks.listEvents.mockResolvedValue({ items: [], nextCursor: null })
    mocks.listConversionEventImports.mockResolvedValue({
      data: [],
      pageCount: 0,
    })
    mocks.getSettings.mockResolvedValue({ orderEventDedup: "oncePerOrder" })

    await expect(invoke(procedure, input)).resolves.not.toMatchObject({
      code: "FORBIDDEN",
    })
  })
})

describe("expired trial", () => {
  beforeEach(() => {
    mocks.getAccessState.mockResolvedValue({ blocked: true, reason: "trial" })
  })

  test.each(
    writeOperations,
  )("%s is blocked", async (_name, procedure, input) => {
    await expect(invoke(procedure, input)).rejects.toMatchObject({
      code: "trialExpired",
      status: 403,
    })
  })

  test("cancelling an import is still allowed", async () => {
    mocks.requestCancel.mockResolvedValue({ status: "cancelling" })

    await expect(invoke(router.cancelImport, { id: "5" })).resolves.toEqual({
      status: "cancelling",
    })
    expect(mocks.requestCancel).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      importId: "5",
    })
  })

  test("reads stay open", async () => {
    mocks.listEvents.mockResolvedValue({ items: [], nextCursor: null })

    await expect(invoke(router.list)).resolves.toEqual({
      data: [],
      nextCursor: null,
    })
  })
})

describe("overview", () => {
  test("passes the workspace and the filters, and reports which parts failed", async () => {
    mocks.getOverview.mockResolvedValue(overview)

    const result = await invoke(conversionsPublicRouter.getOverview, {
      from: "2026-11-05",
      platform: "meta",
      destinationKeys: ["meta:messenger:3", "meta:messenger:4"],
      event: "purchase",
      source: "import",
    })

    expect(mocks.getOverview).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      from: "2026-11-05",
      platform: "meta",
      destinationKeys: ["meta:messenger:3", "meta:messenger:4"],
      event: "purchase",
      source: "import",
    })
    expect(result).toMatchObject({
      sources: [
        { part: "history", status: "ok" },
        { part: "googleAds", status: "error", errorCode: "readFailed" },
      ],
    })
  })

  test.each([
    ["a malformed day", { from: "yesterday" }],
    ["an unknown source", { source: "carrierPigeon" }],
    ["an unknown platform", { platform: "snapchat" }],
  ])("rejects %s with 422", async (_name, input) => {
    await expect(
      invoke(conversionsPublicRouter.getOverview, input),
    ).rejects.toMatchObject({ status: 422 })
    expect(mocks.getOverview).not.toHaveBeenCalled()
  })

  test("a range that starts before the raw history is a 400 rangeTooOld", async () => {
    mocks.getOverview.mockRejectedValue(
      new ConversionsRequestError("rangeTooOld"),
    )

    await expect(
      invoke(conversionsPublicRouter.getOverview, { from: "2020-01-01" }),
    ).rejects.toMatchObject({ code: "rangeTooOld", status: 400 })
  })

  test("a destination key of no known shape is a 404", async () => {
    mocks.getOverview.mockRejectedValue(
      new ConversionsRequestError("destinationNotFound"),
    )

    await expect(
      invoke(conversionsPublicRouter.getOverview, { destinationKey: "nope" }),
    ).rejects.toMatchObject({ code: "destinationNotFound", status: 404 })
  })
})

describe("events", () => {
  test("lists in the { data, nextCursor } envelope with the default page size", async () => {
    mocks.listEvents.mockResolvedValue({
      items: [eventItem],
      nextCursor: "abc",
    })

    const page = await invoke(router.list, { status: "failed" })

    expect(mocks.listEvents).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      status: "failed",
      limit: 30,
      // A token reads the whole workspace, so its search may match email and phone.
      includeEmailAndPhone: true,
    })
    expect(page).toEqual({ data: [eventItem], nextCursor: "abc" })
  })

  test.each([
    ["invalidCursor", 400],
    ["cursorFilterMismatch", 422],
    ["invalidRange", 422],
    ["rangeTooOld", 400],
    ["destinationNotFound", 404],
  ] as const)("a %s failure keeps its code and status", async (key, status) => {
    mocks.listEvents.mockRejectedValue(new ConversionsRequestError(key))

    await expect(
      invoke(router.list, { cursor: "garbage" }),
    ).rejects.toMatchObject({ code: key, status })
  })

  test("a client cannot widen or narrow the search's email and phone matching", async () => {
    mocks.listEvents.mockResolvedValue({ items: [], nextCursor: null })

    await invoke(router.list, { search: "lan", includeEmailAndPhone: false })

    expect(mocks.listEvents).toHaveBeenCalledWith(
      expect.objectContaining({ includeEmailAndPhone: true }),
    )
  })

  test("rejects a page size above the cap", async () => {
    await expect(invoke(router.list, { limit: 101 })).rejects.toMatchObject({
      status: 422,
    })
  })

  test("an event of another workspace is a 404 and the lookup is scoped to the caller's workspace", async () => {
    mocks.getEventDetail.mockRejectedValue(
      new ConversionsRequestError("eventNotFound"),
    )

    await expect(invoke(router.get, { id: "mc_99" })).rejects.toMatchObject({
      code: "eventNotFound",
      status: 404,
    })
    expect(mocks.getEventDetail).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "mc_99",
    })
  })

  test("the event detail adds the order lines, error text, copies and which actions are open to the list item", async () => {
    mocks.getEventDetail.mockResolvedValue(eventDetail)

    await expect(invoke(router.get, { id: "mc_77" })).resolves.toEqual(
      eventDetail,
    )
  })

  test("a malformed id is a 422", async () => {
    mocks.getEventDetail.mockRejectedValue(
      new ConversionsRequestError("invalidEventId"),
    )

    await expect(invoke(router.get, { id: "x1" })).rejects.toMatchObject({
      code: "invalidEventId",
      status: 422,
    })
  })

  test("the event exposes no customer email or phone", async () => {
    mocks.getEventDetail.mockResolvedValue({
      ...eventDetail,
      email: "leak@example.com",
      phoneNumber: "+84900000000",
    })

    const result = await invoke(router.get, { id: "mc_77" })

    expect(JSON.stringify(result)).not.toMatch(LEAKED_EVENT_CONTACT)
  })
})

describe("retry and resend", () => {
  test("retry only passes the workspace and the id", async () => {
    mocks.retryConversionEvent.mockResolvedValue({
      id: "mc_77",
      status: "pending",
      enqueued: true,
      duplicate: false,
    })

    await expect(invoke(router.retry, { id: "mc_77" })).resolves.toEqual({
      id: "mc_77",
      status: "pending",
      enqueued: true,
      duplicate: false,
    })
    expect(mocks.retryConversionEvent).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "mc_77",
    })
  })

  test.each([
    ["retry", () => mocks.retryConversionEvent, router.retry],
    ["resend", () => mocks.resendMetaCapiEvent, router.resend],
  ])("%s of an Auto send id is notRetryable", async (_name, service, procedure) => {
    service().mockRejectedValue(
      new MetaConversionsRequestError(
        "notRetryable",
        "Only Meta Conversions API events can be retried or resent.",
      ),
    )

    await expect(invoke(procedure, { id: "ac_5" })).rejects.toMatchObject({
      code: "notRetryable",
      status: 409,
      message: "Only Meta Conversions API events can be retried or resent.",
    })
  })

  test.each([
    ["retry", () => mocks.retryConversionEvent, router.retry],
    ["resend", () => mocks.resendMetaCapiEvent, router.resend],
  ])("%s spends the send bucket and, past it, is refused before it reaches Meta", async (_name, service, procedure) => {
    service().mockResolvedValueOnce({
      id: "mc_77",
      status: "pending",
      enqueued: true,
      duplicate: false,
    })
    await invoke(procedure, { id: "mc_77" })
    expect(mocks.assertApiNotRateLimited).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "conversion-events-send-rate-limit",
        key: "ws-1",
      }),
    )
    service().mockClear()

    mocks.assertApiNotRateLimited.mockRejectedValue(
      new ChatbotXException("Too many requests", "tooManyRequests", 429),
    )
    await expect(invoke(procedure, { id: "mc_77" })).rejects.toMatchObject({
      code: "tooManyRequests",
      status: 429,
    })
    expect(service()).not.toHaveBeenCalled()
  })

  test("resend returns the copy, and passes the caller's idempotencyKey to the service", async () => {
    mocks.resendMetaCapiEvent.mockResolvedValue({
      id: "mc_78",
      status: "pending",
      enqueued: false,
      duplicate: false,
    })

    await expect(
      invoke(router.resend, { id: "mc_77", idempotencyKey: "op-1" }),
    ).resolves.toEqual({
      id: "mc_78",
      status: "pending",
      enqueued: false,
      duplicate: false,
    })
    expect(mocks.resendMetaCapiEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        id: "mc_77",
        idempotencyKey: "op-1",
      }),
    )
  })

  test("a resend without a key passes none, so every call makes a new copy", async () => {
    mocks.resendMetaCapiEvent.mockResolvedValue({
      id: "mc_79",
      status: "pending",
      enqueued: true,
      duplicate: false,
    })

    await invoke(router.resend, { id: "mc_77" })

    expect(
      mocks.resendMetaCapiEvent.mock.calls.at(-1)?.[0].idempotencyKey,
    ).toBeUndefined()
  })

  test("an unknown or other workspace's event is a 404", async () => {
    mocks.retryConversionEvent.mockRejectedValue(
      new MetaConversionsRequestError("notFound"),
    )

    await expect(invoke(router.retry, { id: "mc_404" })).rejects.toMatchObject({
      code: "notFound",
      status: 404,
    })
  })
})

describe("conversion settings", () => {
  test("get answers the de-dup setting", async () => {
    mocks.getSettings.mockResolvedValue({ orderEventDedup: "perSource" })

    await expect(
      invoke(conversionSettingsPublicRouter.get, {}),
    ).resolves.toEqual({ orderEventDedup: "perSource" })
  })

  test("update changes only the de-dup setting and answers the new value", async () => {
    mocks.updateSettings.mockResolvedValue({
      orderEventDedup: "perSource",
    })

    await expect(
      invoke(conversionSettingsPublicRouter.update, {
        orderEventDedup: "perSource",
      }),
    ).resolves.toEqual({ orderEventDedup: "perSource" })
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith("ws-1", {
      orderEventDedup: "perSource",
    })
  })

  test("update refuses a value that is not a de-dup mode and writes nothing", async () => {
    await expect(
      invoke(conversionSettingsPublicRouter.update, {
        orderEventDedup: "everything",
      }),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  test("update does not accept workspace fields the other settings route owns", async () => {
    mocks.updateSettings.mockResolvedValue({
      orderEventDedup: "oncePerOrder",
    })

    await invoke(conversionSettingsPublicRouter.update, {
      orderEventDedup: "oncePerOrder",
      capiLimitedDataUse: true,
    })

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith("ws-1", {
      orderEventDedup: "oncePerOrder",
    })
  })
})

describe("destinations", () => {
  test("lists in the { data, nextCursor } envelope", async () => {
    mocks.listDestinations.mockResolvedValue({ items: [], nextCursor: "c1" })

    await expect(
      invoke(conversionDestinationsPublicRouter.list, {
        sort: "adCustomers",
        hasAdCustomers: true,
        connected: true,
      }),
    ).resolves.toEqual({ data: [], nextCursor: "c1" })
    expect(mocks.listDestinations).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      sort: "adCustomers",
      hasAdCustomers: true,
      connected: true,
      limit: 30,
    })
  })

  test("refuses connected=false", async () => {
    await expect(
      invoke(conversionDestinationsPublicRouter.list, { connected: false }),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(mocks.listDestinations).not.toHaveBeenCalled()
  })

  test("the public destination output carries testModeOn but never the Page-wide test code", () => {
    expect(conversionDestinationDetailsSchema.shape).toHaveProperty(
      "testModeOn",
    )
    expect(conversionDestinationDetailsSchema.shape).not.toHaveProperty(
      "testEventCode",
    )
    expect(
      conversionDestinationItemSchema.shape.details.unwrap().shape,
    ).not.toHaveProperty("testEventCode")
    // Only the signed-in builder's schema may carry it.
    expect(conversionDestinationDetailsWithTestCodeSchema.shape).toHaveProperty(
      "testEventCode",
    )
  })

  test("accepts the key of a destination whose inbox is gone and answers 404 for it", async () => {
    mocks.getDestination.mockRejectedValue(
      new ConversionsRequestError("destinationNotFound"),
    )

    await expect(
      invoke(conversionDestinationsPublicRouter.get, {
        destinationKey: "meta:messenger:integration:4",
      }),
    ).rejects.toMatchObject({ code: "destinationNotFound", status: 404 })
    expect(mocks.getDestination).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      destinationKey: "meta:messenger:integration:4",
    })
  })
})

describe("send", () => {
  const minimal = {
    events: [
      { event: "purchase", customer: { email: "a@example.com" }, value: "10" },
    ],
  }

  test("a minimal call needs no destination, currency or time", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "meta:messenger:3",
      dryRun: false,
      results: [
        {
          index: 0,
          eventId: "gen-1",
          status: "created",
          id: "mc_1",
          deduplicated: false,
          matchedAs: "inStore",
        },
      ],
    })

    const result = await invoke(router.send, minimal)

    expect(mocks.sendOfflineEvents).toHaveBeenCalledWith({
      ...minimal,
      workspaceId: "ws-1",
    })
    expect(result).toMatchObject({
      results: [
        { status: "created", deduplicated: false, matchedAs: "inStore" },
      ],
    })
  })

  test("reports replayed events and an eventId reused for other content per event, not as a failed call", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "meta:messenger:3",
      dryRun: false,
      results: [
        {
          index: 0,
          eventId: "e1",
          status: "replayed",
          id: "mc_1",
          deduplicated: true,
        },
        {
          index: 1,
          eventId: "e2",
          status: "rejected",
          error: {
            code: "idempotencyConflict",
            message: "This eventId was already used for a different event.",
          },
        },
      ],
    })

    const result = await invoke(router.send, minimal)

    expect(result).toMatchObject({
      results: [
        { status: "replayed", id: "mc_1" },
        { status: "rejected", error: { code: "idempotencyConflict" } },
      ],
    })
  })

  test("dryRun and testEventCode are passed through, and the verdict comes back", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "meta:messenger:3",
      dryRun: true,
      results: [{ index: 0, eventId: "e1", status: "created" }],
      readiness: { ready: true, issues: [] },
    })

    const result = await invoke(router.send, {
      ...minimal,
      dryRun: true,
      testEventCode: "TEST123",
    })

    expect(mocks.sendOfflineEvents).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: true, testEventCode: "TEST123" }),
    )
    expect(result).toMatchObject({
      dryRun: true,
      readiness: { ready: true, issues: [] },
    })
  })

  test("several connected destinations without destinationKey is a 422 that lists the valid keys", async () => {
    mocks.sendOfflineEvents.mockRejectedValue(
      new MetaConversionsRequestError(
        "destinationRequired",
        "Choose a destination with destinationKey. Valid keys: meta:messenger:3, meta:whatsapp:8.",
      ),
    )

    await expect(invoke(router.send, minimal)).rejects.toMatchObject({
      code: "destinationRequired",
      status: 422,
      message: expect.stringContaining("meta:whatsapp:8"),
    })
  })

  test.each([
    ["no events", { events: [] }],
    [
      "more than 100 events",
      { events: Array.from({ length: 101 }, () => minimal.events[0]) },
    ],
    ["an event without a customer", { events: [{ event: "lead" }] }],
    [
      "a customer with nothing to identify them",
      { events: [{ event: "lead", customer: {} }] },
    ],
    [
      "an unknown event",
      { events: [{ event: "refund", customer: { email: "a@b.co" } }] },
    ],
  ])("rejects %s with 422 before anything is sent", async (_name, body) => {
    await expect(invoke(router.send, body)).rejects.toMatchObject({
      status: 422,
    })
    expect(mocks.sendOfflineEvents).not.toHaveBeenCalled()
  })

  test("accepts exactly 100 events", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "meta:messenger:3",
      dryRun: false,
      results: [],
    })

    await expect(
      invoke(router.send, {
        events: Array.from({ length: 100 }, () => minimal.events[0]),
      }),
    ).resolves.toMatchObject({ results: [] })
  })

  test("the call never accepts a client-supplied workspace", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "k",
      dryRun: false,
      results: [],
    })

    await invoke(router.send, { ...minimal, workspaceId: "other" })

    expect(mocks.sendOfflineEvents).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1" }),
    )
  })

  test("the results never echo the customer's email or phone", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "meta:messenger:3",
      dryRun: false,
      results: [{ index: 0, eventId: "e1", status: "created", id: "mc_1" }],
    })

    const result = await invoke(router.send, {
      events: [
        {
          event: "lead",
          customer: { email: "secret@example.com", phone: "+84911111111" },
        },
      ],
    })

    expect(JSON.stringify(result)).not.toMatch(LEAKED_SENT_CONTACT)
  })
})

describe("imports", () => {
  test("start maps the friendly fields onto the import settings and resolves the column map", async () => {
    mocks.startFromRequest.mockResolvedValue({ importId: "55" })

    const result = await invoke(router.startImport, {
      fileId: "9",
      destinationKey: "meta:messenger:3",
      event: "purchase",
      currency: "USD",
      timezone: "Asia/Ho_Chi_Minh",
      dryRun: true,
    })

    expect(result).toEqual({ importId: "55" })
    expect(mocks.startFromRequest).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: null,
      request: {
        fileId: "9",
        destinationKey: "meta:messenger:3",
        event: "purchase",
        currency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
        dryRun: true,
      },
    })
  })

  test("a sample row goes to Test events with the import's own settings, and the code is never stored", async () => {
    mocks.sampleRowFromRequest.mockResolvedValue({
      rowNumber: 2,
      matchedAs: "chat",
      event: "Purchase",
      sent: true,
    })

    const result = await invoke(router.testImportRow, {
      fileId: "9",
      destinationKey: "meta:messenger:3",
      event: "purchase",
      currency: "USD",
      timezone: "Asia/Ho_Chi_Minh",
      allowDuplicates: true,
      rowNumber: 4,
      testEventCode: "TEST123",
    })

    expect(result).toEqual({
      rowNumber: 2,
      matchedAs: "chat",
      event: "Purchase",
      sent: true,
    })
    expect(mocks.sampleRowFromRequest).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      request: {
        fileId: "9",
        destinationKey: "meta:messenger:3",
        event: "purchase",
        currency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
        allowDuplicates: true,
        rowNumber: 4,
        testEventCode: "TEST123",
      },
    })
    expect(mocks.startFromRequest).not.toHaveBeenCalled()
  })

  test.each([
    1, 22,
  ])("a sample row number %i is outside the scanned rows and refused", async (rowNumber) => {
    await expect(
      invoke(router.testImportRow, {
        fileId: "9",
        testEventCode: "TEST123",
        rowNumber,
      }),
    ).rejects.toMatchObject({ status: 422 })
    expect(mocks.sampleRowFromRequest).not.toHaveBeenCalled()
  })

  test("a sample row needs the test code and is limited like a send", async () => {
    await expect(
      invoke(router.testImportRow, { fileId: "9" }),
    ).rejects.toMatchObject({ status: 422 })
    expect(mocks.sampleRowFromRequest).not.toHaveBeenCalled()

    mocks.sampleRowFromRequest.mockResolvedValue({
      rowNumber: 2,
      matchedAs: "inStore",
      event: "Lead",
      sent: true,
    })
    await invoke(router.testImportRow, {
      fileId: "9",
      testEventCode: "TEST123",
    })
    expect(mocks.assertApiNotRateLimited).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "conversion-events-send-rate-limit",
        key: "ws-1",
      }),
    )
  })

  test("a sample row over the limit is refused before the file is read", async () => {
    mocks.assertApiNotRateLimited.mockRejectedValue(
      new ChatbotXException("Too many requests", "tooManyRequests", 429),
    )

    await expect(
      invoke(router.testImportRow, { fileId: "9", testEventCode: "TEST123" }),
    ).rejects.toMatchObject({ code: "tooManyRequests", status: 429 })
    expect(mocks.sampleRowFromRequest).not.toHaveBeenCalled()
  })

  test("a row the import would refuse is a declared 422 that says why", async () => {
    const refused = new ChatbotXException(
      "The first row can't be sent.",
      "conversionImportSampleRowRefused",
      422,
    )
    refused.data = { reason: "expired", rowCode: "eventTooOld" }
    mocks.sampleRowFromRequest.mockRejectedValue(refused)

    await expect(
      invoke(router.testImportRow, { fileId: "9", testEventCode: "TEST123" }),
    ).rejects.toMatchObject({
      code: "conversionImportSampleRowRefused",
      status: 422,
      data: { reason: "expired", rowCode: "eventTooOld" },
    })
  })

  test("a row past the end of the file is a declared 422", async () => {
    mocks.sampleRowFromRequest.mockRejectedValue(
      new ChatbotXException(
        "The file has no such data row to test.",
        "conversionImportSampleRowNotFound",
        422,
      ),
    )

    await expect(
      invoke(router.testImportRow, {
        fileId: "9",
        rowNumber: 9,
        testEventCode: "TEST123",
      }),
    ).rejects.toMatchObject({
      code: "conversionImportSampleRowNotFound",
      status: 422,
    })
  })

  test("an unknown column field is rejected", async () => {
    await expect(
      invoke(router.startImport, {
        fileId: "9",
        columnMap: { shoeSize: "Size" },
      }),
    ).rejects.toMatchObject({ status: 422 })
    expect(mocks.startFromRequest).not.toHaveBeenCalled()
  })

  test("headers come with the recognised columns", async () => {
    mocks.peekImportHeadersForApi.mockResolvedValue([
      "Event ID",
      "Email",
      "Time",
    ])

    const result = await invoke(router.peekImportHeaders, { fileId: "9" })

    expect(mocks.peekImportHeadersForApi).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      fileId: "9",
      type: "conversionEvents",
    })
    expect(result).toEqual({
      headers: ["Event ID", "Email", "Time"],
      suggestedColumnMap: {
        eventId: "Event ID",
        email: "Email",
        eventTime: "Time",
      },
    })
  })

  test("the upload is created for the conversionEvents import type", async () => {
    mocks.createImportUpload.mockResolvedValue({
      fileId: "9",
      presignedPostUrl: "https://upload.example/x",
      publicUrl: "https://files.example/x",
      path: "workspaces/ws-1/imports/conversion-events/x.csv",
    })

    await invoke(router.createImportUpload, {
      fileName: "sales.csv",
      mimeType: "text/csv",
      fileSize: 100,
    })

    expect(mocks.createImportUpload).toHaveBeenCalledWith({
      fileName: "sales.csv",
      mimeType: "text/csv",
      fileSize: 100,
      workspaceId: "ws-1",
      userId: null,
      type: "conversionEvents",
    })
  })

  test("the template is an XLSX workbook", async () => {
    const result = (await invoke(router.getImportTemplate)) as {
      fileName: string
      contentBase64: string
    }

    expect(result.fileName).toMatch(XLSX_FILE_NAME)
    // An XLSX file is a zip archive.
    expect(
      Buffer.from(result.contentBase64, "base64").subarray(0, 2).toString(),
    ).toBe("PK")
  })

  test.each([
    [{ language: "ja" }, "conversion-events-import-ja.xlsx"],
    [{ language: "pt-BR" }, "conversion-events-import-pt-BR.xlsx"],
    [{}, "conversion-events-import-en.xlsx"],
  ])("the template comes in the asked builder language (%o), English by default", async (input, fileName) => {
    const result = (await invoke(router.getImportTemplate, input)) as {
      fileName: string
    }

    expect(result.fileName).toBe(fileName)
  })

  test("an unknown template language is a 422", async () => {
    await expect(
      invoke(router.getImportTemplate, { language: "xx" }),
    ).rejects.toMatchObject({ status: 422 })
  })

  test("get reads one import of the workspace and answers 404 for another's", async () => {
    mocks.findConversionEventImport.mockRejectedValueOnce(
      new ChatbotXException("Import not found", "notFound", 404),
    )

    await expect(invoke(router.getImport, { id: "5" })).rejects.toMatchObject({
      status: 404,
    })
    expect(mocks.findConversionEventImport).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "5",
    })
  })

  test("a finished import cannot be cancelled", async () => {
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    mocks.requestCancel.mockRejectedValue(
      new ChatbotXException(
        "This import has already finished",
        "conversionImportNotCancellable",
        409,
      ),
    )

    await expect(
      invoke(router.cancelImport, { id: "5" }),
    ).rejects.toMatchObject({
      code: "conversionImportNotCancellable",
      status: 409,
    })
  })
})

describe("declared errors", () => {
  const declaredBy = (procedure: AnyProcedure) =>
    (
      procedure as unknown as {
        "~orpc": { errorMap: Record<string, { status?: number }> }
      }
    )["~orpc"].errorMap

  const expectDeclared = (
    procedure: AnyProcedure,
    table: Record<string, { code: string; status: number }>,
    keys: string[],
  ) => {
    const declared = declaredBy(procedure)
    for (const key of keys) {
      const entry = table[key]
      expect(declared[entry?.code ?? key]?.status).toBe(entry?.status)
    }
  }

  test("every read of a range declares the range and destination failures the service throws", () => {
    for (const procedure of [
      conversionsPublicRouter.getOverview,
      router.list,
    ]) {
      expectDeclared(procedure, conversionsErrors, [
        "invalidRange",
        "rangeTooOld",
        "destinationNotFound",
      ])
    }
  })

  test("the events list also declares the cursor failures", () => {
    expectDeclared(router.list, conversionsErrors, [
      "invalidCursor",
      "cursorFilterMismatch",
    ])
  })

  test("a single event or destination declares its 404 and malformed-id failures", () => {
    expectDeclared(router.get, conversionsErrors, [
      "invalidEventId",
      "eventNotFound",
    ])
    expectDeclared(conversionDestinationsPublicRouter.get, conversionsErrors, [
      "destinationNotFound",
    ])
  })

  test("send declares the refusals of a check or a test send with a key", () => {
    expect(Object.keys(declaredBy(router.send))).toEqual(
      expect.arrayContaining(["dryRunNotIdempotent", "testNotIdempotent"]),
    )
  })

  test("retry and resend declare notRetryable and the idempotency codes", () => {
    for (const procedure of [router.retry, router.resend]) {
      expectDeclared(procedure, metaConversionsErrors, [
        "notRetryable",
        "notFound",
        "destinationNotConnected",
      ])
      expect(Object.keys(declaredBy(procedure))).toEqual(
        expect.arrayContaining(["idempotencyKeyInvalid"]),
      )
    }
  })

  test("a refused retry or resend carries its stable reason through to the caller", async () => {
    const declared = (
      declaredBy(router.retry) as Record<
        string,
        { data?: { safeParse: (value: unknown) => { success: boolean } } }
      >
    ).notRetryable
    const { forwardsErrorData } = await import("@/lib/orpc/forwards-error-data")
    const { eventActionRefusedError } = await import("@chatbotx.io/business")
    const error = eventActionRefusedError("outcomeUnknown")

    // The error forwards its data only for a structured code, and the spec declares that data.
    expect(forwardsErrorData(error)).toBe(true)
    expect(declared?.data?.safeParse(error.data).success).toBe(true)
    expect(declared?.data?.safeParse({ reason: "nonsense" }).success).toBe(
      false,
    )
    expect(declared?.data?.safeParse(undefined).success).toBe(true)
    // `orderEventSentAgain` shares the code, so it is declared by the same entry.
    expect(eventActionRefusedError("orderEventSentAgain").code).toBe(error.code)
  })

  test.each([
    ["retry", () => router.retry],
    ["resend", () => router.resend],
  ])("%s keeps data.reason for the destinationNotConnected and notFound refusals", async (_name, procedure) => {
    const { forwardsErrorData } = await import("@/lib/orpc/forwards-error-data")
    const { eventActionRefusedError } = await import("@chatbotx.io/business")
    const declared = declaredBy(procedure()) as Record<
      string,
      { data?: { safeParse: (value: unknown) => { success: boolean } } }
    >

    for (const reason of ["destinationNotConnected", "notFound"] as const) {
      const error = eventActionRefusedError(reason)

      expect(forwardsErrorData(error)).toBe(true)
      expect(error.data).toEqual({ reason })
      expect(declared[error.code]?.data?.safeParse(error.data).success).toBe(
        true,
      )
      expect(
        declared[error.code]?.data?.safeParse({ reason: "nonsense" }).success,
      ).toBe(false)
    }
  })

  test.each([
    ["send", () => router.send],
    ["startImport", () => router.startImport],
  ])("%s declares the destination failures of the whole request", (_name, procedure) => {
    expectDeclared(procedure(), metaConversionsErrors, [
      "destinationRequired",
      "destinationNotFound",
      "destinationNotConnected",
    ])
  })

  test("startImport declares the import's own failures with the statuses the service throws", () => {
    const declared = declaredBy(router.startImport)
    expect(declared.conversionImportAlreadyRunning?.status).toBe(409)
    expect(declared.conversionImportLimitReached?.status).toBe(429)
    expect(declared.conversionImportColumnMapInvalid?.status).toBe(422)
    expect(declared.conversionImportFileNotFound?.status).toBe(404)
  })

  test("reads declare no idempotency codes", () => {
    for (const procedure of [
      conversionsPublicRouter.getOverview,
      router.list,
      router.get,
      router.getImport,
    ]) {
      expect(Object.keys(declaredBy(procedure))).not.toContain(
        "idempotencyKeyInvalid",
      )
    }
  })
})

describe("every read route stays open on an expired trial", () => {
  const destination = {
    destinationKey: "meta:messenger:3",
    platform: "meta",
    channel: "messenger",
    integrationId: "9",
    inboxId: "3",
    name: "Shoe Shop",
    subtitle: null,
    setup: { classification: "ready", stage: null, steps: [] },
    adCustomers7d: 0,
    adCustomers30d: 0,
    lifetime: { sent: 1, failed: 0 },
    details: null,
    autoSendRules: { enabled: 0, total: 0 },
    lastSentAt: null,
    google: null,
  }
  const importRow = {
    id: "5",
    userId: null,
    fileId: "9",
    fileName: "sales.csv",
    type: "conversionEvents",
    status: "completed",
    totalCount: 1,
    processedCount: 1,
    successCount: 1,
    failedCount: 0,
    errorMessage: null,
    errorSample: [],
    completedAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    destinationKey: null,
    destination: null,
    failureCode: null,
    dryRun: false,
    cancelRequested: false,
    startedBy: null,
    countsByReason: {},
  }

  const reads: [string, AnyProcedure, Record<string, unknown>, () => void][] = [
    [
      "conversions.getOverview",
      conversionsPublicRouter.getOverview,
      {},
      () => mocks.getOverview.mockResolvedValue(overview),
    ],
    [
      "conversionDestinations.list",
      conversionDestinationsPublicRouter.list,
      {},
      () =>
        mocks.listDestinations.mockResolvedValue({
          items: [destination],
          nextCursor: null,
        }),
    ],
    [
      "conversionDestinations.get",
      conversionDestinationsPublicRouter.get,
      { destinationKey: "meta:messenger:3" },
      () => mocks.getDestination.mockResolvedValue(destination),
    ],
    [
      "conversionEvents.list",
      router.list,
      {},
      () =>
        mocks.listEvents.mockResolvedValue({
          items: [eventItem],
          nextCursor: null,
        }),
    ],
    [
      "conversionEvents.get",
      router.get,
      { id: "mc_77" },
      () => mocks.getEventDetail.mockResolvedValue(eventDetail),
    ],
    [
      "conversionEvents.getImportTemplate",
      router.getImportTemplate,
      {},
      () => undefined,
    ],
    [
      "conversionEvents.peekImportHeaders",
      router.peekImportHeaders,
      { fileId: "9" },
      () => mocks.peekImportHeadersForApi.mockResolvedValue(["Email"]),
    ],
    [
      "conversionEvents.listImports",
      router.listImports,
      {},
      () =>
        mocks.listConversionEventImports.mockResolvedValue({
          data: [importRow],
          pageCount: 1,
        }),
    ],
    [
      "conversionEvents.getImport",
      router.getImport,
      { id: "5" },
      () => mocks.findConversionEventImport.mockResolvedValue(importRow),
    ],
  ]

  test.each(
    reads,
  )("%s answers on an expired trial", async (_name, procedure, input, arrange) => {
    mocks.getAccessState.mockResolvedValue({ blocked: true, reason: "trial" })
    arrange()

    await expect(invoke(procedure, input)).resolves.toBeDefined()
  })
})

describe("who can reach the routes", () => {
  const routeKeys = [...readOperations, ...writeOperations].flatMap(
    ([, procedure]) => {
      const { route } = (
        procedure as unknown as {
          "~orpc": { route: { method?: string; path?: string } }
        }
      )["~orpc"]
      return route.path ? [`${route.method ?? "POST"} ${route.path}`] : []
    },
  )

  test("a mobile member session is refused every conversions route: none was reviewed for member scoping", () => {
    expect(routeKeys.length).toBeGreaterThan(5)
    for (const key of routeKeys) {
      const [method, path] = key.split(" ")
      expect(isMobileMemberRoute(method as HTTPMethod, path)).toBe(false)
    }
  })
})

describe("a mobile member and the ads scope", () => {
  test("no member scope grants `ads`, so even an allowlisted change could not reach the routes", async () => {
    const { deriveMemberScopes } = await import(
      "@/lib/mobile-auth/resolve-mobile-principal"
    )

    const allPermissions = {
      superAdmin: true,
      analytics: true,
      flows: true,
      contacts: true,
      onlyAssignedContacts: false,
      emailAndPhone: true,
      broadcast: true,
      ecommerce: true,
      triggers: true,
      webhooks: true,
      conversions: true,
      ads: true,
    }

    expect(deriveMemberScopes({ permissions: allPermissions })).not.toContain(
      "ads",
    )
  })
})

describe("route policies", () => {
  const specOf = (procedure: AnyProcedure) => {
    const { spec } = (
      procedure as unknown as {
        "~orpc": { route: { spec?: (operation: object) => object } }
      }
    )["~orpc"].route
    return (spec?.({}) as { "x-mcp"?: { hitlPolicy?: string } } | undefined)?.[
      "x-mcp"
    ]
  }

  test.each([
    ["retry", router.retry],
    ["resend", router.resend],
    ["send", router.send],
    ["startImport", router.startImport],
    ["testImportRow", router.testImportRow],
  ])("%s asks an agent to confirm with the person first", (_name, procedure) => {
    expect(specOf(procedure)?.hitlPolicy).toBe("confirm_outbound")
  })

  test("sending is limited per workspace before anything is read or sent", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "k",
      dryRun: false,
      results: [],
    })

    await invoke(router.send, {
      events: [{ event: "lead", customer: { email: "a@example.com" } }],
    })

    expect(mocks.assertApiNotRateLimited).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "conversion-events-send-rate-limit",
        key: "ws-1",
      }),
    )
  })

  test("a send over the limit is refused and sends nothing", async () => {
    mocks.assertApiNotRateLimited.mockImplementation(
      ({ scope }: { scope: string }) =>
        scope === "conversion-events-send-rate-limit"
          ? Promise.reject(
              new ChatbotXException(
                "Too many requests",
                "tooManyRequests",
                429,
              ),
            )
          : Promise.resolve(),
    )

    await expect(
      invoke(router.send, {
        events: [{ event: "lead", customer: { email: "a@example.com" } }],
      }),
    ).rejects.toMatchObject({ code: "tooManyRequests", status: 429 })
    expect(mocks.sendOfflineEvents).not.toHaveBeenCalled()
  })
})

describe("conversionEvents.send: a check or a test send takes no Idempotency-Key", () => {
  const events = [
    { event: "lead" as const, customer: { email: "a@example.com" } },
  ]
  const withKey = (extra: { dryRun?: boolean; testEventCode?: string } = {}) =>
    call(
      router.send,
      { events, ...extra },
      {
        context: {
          headers: new Headers({
            Authorization: `Bearer ${TOKEN}`,
            "Idempotency-Key": "k-1",
          }),
        },
      },
    )

  test.each([
    ["dryRun", { dryRun: true }, "dryRunNotIdempotent"],
    ["testEventCode", { testEventCode: "TEST123" }, "testNotIdempotent"],
  ])("%s with the header is refused before the limit is used or anything is sent", async (_name, extra, code) => {
    await expect(withKey(extra)).rejects.toMatchObject({
      code,
      status: 422,
    })

    expect(mocks.assertApiNotRateLimited).not.toHaveBeenCalledWith(
      expect.objectContaining({ scope: "conversion-events-send-rate-limit" }),
    )
    expect(mocks.sendOfflineEvents).not.toHaveBeenCalled()
  })

  test("a real send with the header is untouched", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "k",
      dryRun: false,
      results: [],
    })

    await withKey()

    expect(mocks.sendOfflineEvents).toHaveBeenCalledTimes(1)
  })

  test("a dry run without the header counts toward the limit and goes through", async () => {
    mocks.sendOfflineEvents.mockResolvedValue({
      destinationKey: "k",
      dryRun: true,
      results: [],
    })

    await invoke(router.send, { events, dryRun: true })

    expect(mocks.assertApiNotRateLimited).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "conversion-events-send-rate-limit" }),
    )
    expect(mocks.sendOfflineEvents).toHaveBeenCalledTimes(1)
  })
})

describe("real HTTP routing", () => {
  const handler = createOpenAPIHandler(
    {
      conversionEvents: conversionEventsPublicRouter,
      conversionDestinations: conversionDestinationsPublicRouter,
    },
    { title: "test", logLabel: "test" },
  )

  const get = async (path: string) => {
    const request = new Request(`http://localhost/api${path}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    })
    const { matched, response } = await handler.handle(request, {
      prefix: "/api",
      context: { headers: request.headers, url: request.url },
    })
    return {
      matched,
      status: response?.status,
      body: await response?.clone().text(),
    }
  }

  beforeEach(() => {
    mocks.listConversionEventImports.mockResolvedValue({
      data: [],
      pageCount: 0,
    })
    mocks.peekImportHeadersForApi.mockResolvedValue(["Email"])
    mocks.getEventDetail.mockResolvedValue(eventDetail)
  })

  test("the static imports paths win over /{id}", async () => {
    const first = await get("/v1/conversion-events/imports")
    expect(first).toMatchObject({
      matched: true,
      status: 200,
    })
    expect(mocks.listConversionEventImports).toHaveBeenCalledTimes(1)
    expect(mocks.getEventDetail).not.toHaveBeenCalled()

    expect(await get("/v1/conversion-events/import-template")).toMatchObject({
      status: 200,
    })
    expect(mocks.getEventDetail).not.toHaveBeenCalled()

    expect(
      await get("/v1/conversion-events/imports/files/9/headers"),
    ).toMatchObject({ status: 200 })
    expect(mocks.peekImportHeadersForApi).toHaveBeenCalledTimes(1)
    expect(mocks.getEventDetail).not.toHaveBeenCalled()
  })

  test("an event id still reaches the event", async () => {
    expect(await get("/v1/conversion-events/mc_77")).toMatchObject({
      status: 200,
    })
    expect(mocks.getEventDetail).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "mc_77",
    })
  })
})
