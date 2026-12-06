// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  input: Record<string, unknown>
  context: unknown
}) => Promise<unknown>

type Gate = unknown

const { authorizedAPI, procedures } = vi.hoisted(() => {
  const procedures: Record<string, { handler?: Handler; gates: Gate[] }> = {}
  const makeProcedure = (path: string) => {
    const entry = { gates: [] as Gate[] } as {
      handler?: Handler
      gates: Gate[]
    }
    procedures[path] = entry
    const procedure = {
      input: () => procedure,
      use: (gate: Gate) => {
        entry.gates.push(gate)
        return procedure
      },
      output: () => procedure,
      handler: (handler: Handler) => {
        entry.handler = handler
        return { handler }
      },
    }
    return procedure
  }
  return {
    authorizedAPI: {
      route: (config: { path: string }) => makeProcedure(config.path),
    },
    procedures,
  }
})

const mocks = vi.hoisted(() => ({
  getOverview: vi.fn().mockResolvedValue({ overview: true }),
  listDestinations: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
  getDestination: vi.fn().mockResolvedValue({ destinationKey: "k" }),
  listEvents: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
  getEventDetail: vi.fn().mockResolvedValue({ id: "mc_1" }),
  findWorkspace: vi.fn().mockResolvedValue({ orderEventDedup: "oncePerOrder" }),
  listRules: vi.fn().mockResolvedValue([]),
  withRuleDestinations: vi.fn(async (_ws: string, rules: unknown[]) =>
    rules.map((rule) => ({ ...(rule as object), destination: null })),
  ),
  listRuleStats: vi.fn().mockResolvedValue([]),
  searchRuleOptions: vi.fn().mockResolvedValue([]),
  resolveRuleTriggerLabels: vi
    .fn()
    .mockResolvedValue({ tags: [], keywords: [], templates: [] }),
  suggestRules: vi.fn().mockResolvedValue([]),
  suggestRulesBatch: vi.fn().mockResolvedValue([]),
  listImports: vi.fn().mockResolvedValue({ data: [], pageCount: 0 }),
  findImport: vi.fn(),
  listOrders: vi.fn().mockResolvedValue({ data: [], pageCount: 0 }),
  guard: vi.fn().mockResolvedValue(undefined),
  limitActions: vi.fn(
    async (_caller: unknown, detail: unknown): Promise<unknown> => detail,
  ),
  resolveContactDestination: vi.fn().mockResolvedValue({
    destinationKey: "meta:messenger:1",
    conversation: { id: "c-1" },
    contactInbox: { channel: "messenger", referral: null },
  }),
}))

const READ_GATE = { gate: "conversionsRead" }
const WORKSPACE_GATE = { gate: "workspace" }

vi.mock("@/orpc", () => ({ authorizedAPI }))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: WORKSPACE_GATE,
  workspaceConversionsReadMiddleware: READ_GATE,
  workspacePermissionMiddleware: (key: string) => ({
    gate: `permission:${key}`,
  }),
}))
vi.mock("@chatbotx.io/business", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )),
  conversionsService: {
    getOverview: mocks.getOverview,
    listDestinations: mocks.listDestinations,
    getDestination: mocks.getDestination,
    listEvents: mocks.listEvents,
    getEventDetail: mocks.getEventDetail,
    getSettings: mocks.findWorkspace,
  },
  withRuleDestinations: mocks.withRuleDestinations,
  listRuleStats: mocks.listRuleStats,
  orderService: { list: mocks.listOrders },
  suggestRulesForDestination: mocks.suggestRules,
  suggestRulesForDestinations: mocks.suggestRulesBatch,
  adsConversionService: {
    list: mocks.listRules,
  },
}))
vi.mock("@chatbotx.io/business/ads-conversion/rule-options", async () => ({
  ...(await vi.importActual<
    typeof import("@chatbotx.io/business/ads-conversion/rule-options")
  >("@chatbotx.io/business/ads-conversion/rule-options")),
  searchRuleOptions: mocks.searchRuleOptions,
  resolveRuleTriggerLabels: mocks.resolveRuleTriggerLabels,
}))
vi.mock(
  "@chatbotx.io/business/import/conversion-event-import-view",
  async () => ({
    ...(await vi.importActual<
      typeof import("@chatbotx.io/business/import/conversion-event-import-view")
    >("@chatbotx.io/business/import/conversion-event-import-view")),
    listConversionImportsView: mocks.listImports,
    getConversionImportView: mocks.findImport,
  }),
)
vi.mock("@/features/conversions/lib/caller-scope", () => ({
  memberScopeOf: (context: unknown) => context,
  contactAccessGuardFor: () => mocks.guard,
  limitActionsToCallerScope: mocks.limitActions,
}))
vi.mock("@/features/conversions/lib/contact-destination", () => ({
  resolveContactDestination: mocks.resolveContactDestination,
}))
vi.mock("@/features/contacts/permissions", () => ({
  canViewContactEmailAndPhone: (permissions: { emailAndPhone?: boolean }) =>
    permissions.emailAndPhone === true,
}))

await import("@/features/conversions/api/private")

const BASE = "/workspaces/{workspaceId}/conversions"
const WORKSPACE_ID = "ws-1"

const call = (
  path: string,
  input: Record<string, unknown> = {},
  permissions = {},
) => {
  const handler = procedures[`${BASE}${path}`]?.handler
  if (!handler) {
    throw new Error(`no procedure at ${path}`)
  }
  return handler({
    input: { workspaceId: WORKSPACE_ID, ...input },
    context: {
      workspace: { id: WORKSPACE_ID, language: "en" },
      workspaceMember: { userId: "u-1", permissions },
    },
  })
}

beforeEach(() => vi.clearAllMocks())

describe("conversions private procedures: gates", () => {
  const SEND_GATED: Record<string, Gate[]> = {
    // A chat customer's destination is read to send: the `conversions` permission, as sending needs.
    [`${BASE}/contact-destination`]: [
      WORKSPACE_GATE,
      { gate: "permission:conversions" },
    ],
    // The order picker reads the orders: `conversions` and `ecommerce`, as the orders list itself needs.
    [`${BASE}/contact-orders`]: [
      WORKSPACE_GATE,
      { gate: "permission:conversions" },
      { gate: "permission:ecommerce" },
    ],
  }

  test("every read is gated by workspace access, then Conversions read access", () => {
    const paths = Object.keys(procedures).filter((path) => !SEND_GATED[path])
    expect(paths.length).toBeGreaterThanOrEqual(10)
    for (const path of paths) {
      expect(procedures[path]?.gates, path).toEqual([WORKSPACE_GATE, READ_GATE])
    }
  })

  test("what a send needs is read only by who may send, and orders only by who may read orders", () => {
    for (const [path, gates] of Object.entries(SEND_GATED)) {
      expect(procedures[path]?.gates, path).toEqual(gates)
    }
  })
})

describe("conversions private procedures: same services as the public routes", () => {
  test("the overview, destinations and events call conversionsService with the request", async () => {
    await call("/overview", { event: "lead" })
    await call("/destinations", { platform: "meta", connected: true })
    await call("/destinations/{destinationKey}", { destinationKey: "k" })
    await call("/events/{id}", { id: "mc_1" })

    expect(mocks.getOverview).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      event: "lead",
    })
    expect(mocks.listDestinations).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      platform: "meta",
      connected: true,
    })
    expect(mocks.getDestination).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      destinationKey: "k",
      includeTestEventCode: false,
    })
    expect(mocks.getEventDetail).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      id: "mc_1",
    })
  })

  test("the event detail is limited to what the caller's contact scope lets them act on", async () => {
    mocks.limitActions.mockResolvedValueOnce({ id: "mc_1", actions: "limited" })

    await expect(call("/events/{id}", { id: "mc_1" })).resolves.toEqual({
      id: "mc_1",
      actions: "limited",
    })
    expect(mocks.limitActions).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceMember: expect.any(Object) }),
      { id: "mc_1" },
    )
  })

  test("the Page-wide test code is requested only for a super admin, never for another reader (analytics-only, conversions)", async () => {
    await call("/destinations/{destinationKey}", { destinationKey: "k" }, {})
    await call(
      "/destinations/{destinationKey}",
      { destinationKey: "k" },
      { analytics: true, conversions: true },
    )
    await call(
      "/destinations/{destinationKey}",
      { destinationKey: "k" },
      { superAdmin: true },
    )

    expect(
      mocks.getDestination.mock.calls.map(
        ([arg]) =>
          (arg as { includeTestEventCode: boolean }).includeTestEventCode,
      ),
    ).toEqual([false, false, true])
  })

  test("a list answers { data, nextCursor } like the public envelope", async () => {
    mocks.listEvents.mockResolvedValueOnce({
      items: [{ id: "mc_1" }],
      nextCursor: "c",
    })

    await expect(call("/events")).resolves.toEqual({
      data: [{ id: "mc_1" }],
      nextCursor: "c",
    })
  })

  test("the settings are read from the workspace, as conversionSettings.get does", async () => {
    await expect(call("/settings")).resolves.toEqual({
      orderEventDedup: "oncePerOrder",
    })
    expect(mocks.findWorkspace).toHaveBeenCalledWith(WORKSPACE_ID)
  })

  test("rules come from adsConversionService and suggestions from the rule suggester", async () => {
    await call("/rules")
    await call("/rules/suggestions", { destinationKey: "k" })

    expect(mocks.listRules).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID })
    expect(mocks.suggestRules).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      destinationKey: "k",
    })
  })

  test("the bulk step's suggestions are one read for all its destinations, in the workspace of the route", async () => {
    mocks.suggestRulesBatch.mockResolvedValueOnce([
      { destinationKey: "a", suggestions: [] },
      { destinationKey: "b", suggestions: null },
    ])

    await expect(
      call("/rules/suggestions/batch", { destinationKeys: ["a", "b"] }),
    ).resolves.toEqual({
      data: [
        { destinationKey: "a", suggestions: [] },
        { destinationKey: "b", suggestions: null },
      ],
    })
    expect(mocks.suggestRulesBatch).toHaveBeenCalledExactlyOnceWith({
      workspaceId: WORKSPACE_ID,
      destinationKeys: ["a", "b"],
    })
  })

  test("the rule list names each rule's destination in one read for the whole list", async () => {
    mocks.listRules.mockResolvedValueOnce([{ id: "1" }, { id: "2" }])

    await expect(call("/rules")).resolves.toEqual({
      data: [
        { id: "1", destination: null },
        { id: "2", destination: null },
      ],
    })
    expect(mocks.withRuleDestinations).toHaveBeenCalledTimes(1)
    expect(mocks.withRuleDestinations).toHaveBeenCalledWith(WORKSPACE_ID, [
      { id: "1" },
      { id: "2" },
    ])
  })

  test("the rule figures are read for the workspace of the route, never one from the input", async () => {
    mocks.listRuleStats.mockResolvedValueOnce([{ ruleId: "1", sent: 3 }])

    await expect(
      call("/rules/stats", { workspaceId: WORKSPACE_ID }),
    ).resolves.toEqual({ data: [{ ruleId: "1", sent: 3 }] })
    expect(mocks.listRuleStats).toHaveBeenCalledWith(WORKSPACE_ID)
  })

  test("the trigger pickers search and name inside the workspace", async () => {
    mocks.searchRuleOptions.mockResolvedValueOnce([{ id: "1", name: "VIP" }])

    await expect(
      call("/rules/options", { kind: "tags", search: "vi" }),
    ).resolves.toEqual({ data: [{ id: "1", name: "VIP" }] })
    expect(mocks.searchRuleOptions).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID, kind: "tags" }),
    )

    await call("/rules/trigger-labels", { tagIds: ["1"] })
    expect(mocks.resolveRuleTriggerLabels).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID, tagIds: ["1"] }),
    )
  })

  test("an import is read for the workspace of the route", async () => {
    mocks.findImport.mockResolvedValueOnce({
      id: "5",
      type: "conversionEvents",
    })

    await expect(call("/imports/{id}", { id: "5" })).resolves.toEqual({
      id: "5",
      type: "conversionEvents",
    })
    expect(mocks.findImport).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      id: "5",
    })
  })
})

describe("conversions private procedures: email and phone follow the member", () => {
  test("a member with emailAndPhone may search by them", async () => {
    await call(
      "/events",
      { search: "ann@example.com" },
      { emailAndPhone: true },
    )

    expect(mocks.listEvents).toHaveBeenCalledWith(
      expect.objectContaining({ includeEmailAndPhone: true }),
    )
  })

  test("a member without emailAndPhone may not, whatever the request says", async () => {
    await call(
      "/events",
      { search: "ann@example.com", includeEmailAndPhone: true },
      { analytics: true },
    )

    expect(mocks.listEvents).toHaveBeenCalledWith(
      expect.objectContaining({ includeEmailAndPhone: false }),
    )
  })
})

describe("conversions private procedures: a chat customer's destination and orders", () => {
  test("the destination is the one of the customer's latest conversation, resolved for the signed-in member", async () => {
    await expect(
      call("/contact-destination", { contactId: "9" }),
    ).resolves.toEqual({
      destinationKey: "meta:messenger:1",
      conversationId: "c-1",
      blocker: null,
    })

    const [context, identifier] =
      mocks.resolveContactDestination.mock.calls[0] ?? []
    expect(identifier).toBe("id:9")
    expect(context).toMatchObject({ workspaceMember: { userId: "u-1" } })
  })

  test("a WhatsApp customer who did not come from an ad is reported as blocked before any event is chosen", async () => {
    mocks.resolveContactDestination.mockResolvedValueOnce({
      destinationKey: "meta:whatsapp:2",
      conversation: { id: "c-2" },
      contactInbox: { channel: "whatsapp", referral: null },
    })

    await expect(
      call("/contact-destination", { contactId: "9" }),
    ).resolves.toMatchObject({ blocker: "noClickId" })
  })

  test.each([
    "telegram",
    "zalo",
    "line",
    "webchat",
    "email",
    "tiktok",
  ])("a %s customer is reported as unsupported, so the dialog never ends in a silent dead end", async (channel) => {
    mocks.resolveContactDestination.mockResolvedValueOnce({
      destinationKey: `meta:${channel}:2`,
      conversation: { id: "c-2" },
      contactInbox: { channel, referral: null },
    })

    await expect(
      call("/contact-destination", { contactId: "9" }),
    ).resolves.toEqual({
      destinationKey: null,
      conversationId: "c-2",
      blocker: "channelUnsupported",
    })
  })

  test("a WhatsApp customer with an ad click is not blocked", async () => {
    mocks.resolveContactDestination.mockResolvedValueOnce({
      destinationKey: "meta:whatsapp:2",
      conversation: { id: "c-2" },
      contactInbox: { channel: "whatsapp", referral: { ctwaClid: "abc" } },
    })

    await expect(
      call("/contact-destination", { contactId: "9" }),
    ).resolves.toMatchObject({ blocker: null })
  })

  test("a customer outside the member's scope gets no orders: the scope guard runs before the read", async () => {
    mocks.guard.mockRejectedValueOnce(new Error("not found"))

    await expect(call("/contact-orders", { contactId: "9" })).rejects.toThrow(
      "not found",
    )
    expect(mocks.guard).toHaveBeenCalledWith("9")
    expect(mocks.listOrders).not.toHaveBeenCalled()
  })

  test("the customer's latest orders come from the order service, newest first, as a short picker list", async () => {
    mocks.listOrders.mockResolvedValueOnce({
      data: [
        {
          id: "o1",
          number: 12,
          status: "paid",
          total: 350_000,
          currency: "VND",
          createdAt: new Date("2026-12-01"),
          itemCount: 2,
          customerEmail: "hidden@example.com",
        },
      ],
      pageCount: 1,
    })

    const result = await call("/contact-orders", { contactId: "9" })

    expect(mocks.listOrders).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      contactId: "9",
      page: 1,
      perPage: 10,
    })
    expect(result).toEqual({
      data: [
        {
          id: "o1",
          number: 12,
          status: "paid",
          total: 350_000,
          currency: "VND",
          createdAt: new Date("2026-12-01"),
          itemCount: 2,
        },
      ],
    })
  })
})
