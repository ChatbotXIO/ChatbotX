// @vitest-environment node

import { broadcastPlanLimitException } from "@chatbotx.io/business/errors"
import { TRIAL_BROADCAST_PLAN_POLICY } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

// Mirrors analytics-public-api.test.ts: stub the real db client so the
// feature's transitive imports (queries -> broadcastService -> db) don't
// open a real pg.Pool at module load.
vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy }
})

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
  successStatus?: number
}

type CapturedProcedure = {
  errors?: unknown
  input?: { safeParse: (value: unknown) => { success: boolean } }
  route: RouteConfig
  handler?: (...args: unknown[]) => unknown
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn((schema: CapturedProcedure["input"]) => {
        record.input = schema
        return chain
      }),
      output: vi.fn(() => chain),
      errors: vi.fn((errors: unknown) => {
        record.errors = errors
        return chain
      }),
      handler: vi.fn((fn: (...args: unknown[]) => unknown) => {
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

const broadcastService = {
  list: vi.fn(),
  listAudience: vi.fn(),
  findByIdOrName: vi.fn(),
  listExistingIds: vi.fn(),
  listContactsPage: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateDraft: vi.fn(),
  scheduleDraft: vi.fn(),
  moveToDraft: vi.fn(),
  stopSending: vi.fn(),
  resumeSending: vi.fn(),
  resend: vi.fn(),
  cloneBroadcast: vi.fn(),
  softDeleteBroadcasts: vi.fn(),
}

const resolveTemplateParams = vi.fn()
const expandContentSetRows = vi.fn()
const resolveTemplateParamsFromContentSet = vi.fn(
  async (input: { entries: unknown[] }): Promise<unknown[]> =>
    input.entries.map(() => undefined),
)
vi.mock("@chatbotx.io/business", () => ({
  broadcastService,
  expandContentSetRows,
  resolveTemplateParams,
  resolveTemplateParamsFromContentSet,
  channelHasContentSet: (channel: string) => channel === "messenger",
}))

await import("@/features/broadcasts/api/public")
const {
  possibleErrorsOnActivatingBroadcast,
  possibleErrorsOnCreatingBroadcast,
} = await import("@/lib/orpc/orpc-error-helper")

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

test("declares broadcastPlanLimit on every activating route", () => {
  const routes = [
    findProcedure("POST", "/v1/broadcasts"),
    findProcedure("PUT", "/v1/broadcasts/{id}/draft"),
    findProcedure("POST", "/v1/broadcasts/{id}/schedule"),
    findProcedure("POST", "/v1/broadcasts/{id}/resume"),
    findProcedure("POST", "/v1/broadcasts/{id}/resend"),
  ]

  expect(routes[0]?.errors).toBe(possibleErrorsOnCreatingBroadcast)
  for (const route of routes.slice(1)) {
    expect(route.errors).toBe(possibleErrorsOnActivatingBroadcast)
  }
  for (const route of routes) {
    expect(route.errors).toHaveProperty("broadcastPlanLimit")
  }
})

test.each([
  ["POST", "/v1/broadcasts", "create", { channel: "messenger" }],
  [
    "PUT",
    "/v1/broadcasts/{id}/draft",
    "updateDraft",
    { id: "b-1", channel: "messenger" },
  ],
  [
    "POST",
    "/v1/broadcasts/{id}/schedule",
    "scheduleDraft",
    { id: "b-1", schedulesType: "now", schedulesAt: null },
  ],
  ["POST", "/v1/broadcasts/{id}/resume", "resumeSending", { id: "b-1" }],
  ["POST", "/v1/broadcasts/{id}/resend", "resend", { id: "b-1" }],
] as const)("%s %s propagates the plan-limit exception from %s", async (method, path, serviceMethod, input) => {
  const error = broadcastPlanLimitException("sendRate", {
    policy: TRIAL_BROADCAST_PLAN_POLICY,
    planName: "Trial",
  })
  broadcastService[serviceMethod].mockRejectedValueOnce(error)

  await expect(
    findProcedure(method, path).handler?.({
      context: { workspace: { id: "ws-1" } },
      input,
    }),
  ).rejects.toBe(error)
})

test("registers the broadcasts public router under the broadcasts scope", () => {
  expect(scopeArgAtImport).toBe("broadcasts")
})

describe("POST /v1/broadcasts", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts")

  test("sources workspaceId from context and treats the token caller as fully privileged", async () => {
    broadcastService.create.mockResolvedValueOnce({ id: "b-1" })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { channel: "whatsapp", flowId: "flow-1" },
    })

    expect(broadcastService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        channel: "whatsapp",
        flowId: "flow-1",
        canViewEmailAndPhone: true,
      }),
    )
    expect(result).toEqual({ id: "b-1" })
  })

  test("forwards saveAsDraft: true unchanged", async () => {
    broadcastService.create.mockResolvedValueOnce({ id: "b-1" })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { channel: "messenger", saveAsDraft: true },
    })

    expect(broadcastService.create).toHaveBeenCalledWith(
      expect.objectContaining({ saveAsDraft: true }),
    )
  })
})

describe("templateParams on create and updateDraft", () => {
  const nested = { body: [{ type: "text", text: "Ann" }] }

  test("create stores the templateData built from templateParams", async () => {
    resolveTemplateParams.mockResolvedValueOnce(nested)
    broadcastService.create.mockResolvedValueOnce({ id: "b-1" })

    await findProcedure("POST", "/v1/broadcasts").handler?.({
      context: { workspace: { id: "ws-1" } },
      input: {
        channel: "whatsapp",
        templateId: "t-1",
        templateParams: { "body.1": "Ann" },
      },
    })

    expect(resolveTemplateParams).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "whatsapp",
      templateId: "t-1",
      values: { "body.1": "Ann" },
      field: "templateParams",
    })
    const payload = broadcastService.create.mock.calls[0]?.[0]
    expect(payload.templateData).toEqual(nested)
    expect(payload).not.toHaveProperty("templateParams")
  })

  const tet = { templateName: "promo", language: "vi", setName: "Tết" }
  const rowsPayload = {
    channel: "messenger",
    subaction: "messengerTemplateMessage",
    schedulesType: "now",
    schedulesAt: null,
    contactFilter: { operator: "and", conditions: [] },
    saveAsDraft: true,
    contentSets: [tet],
  }
  const expandedFromRows = [
    {
      inboxId: "1",
      templateId: "11",
      contentSetName: "Tết",
      field: "contentSets.0",
    },
  ]

  test("create derives the Pages and templates from contentSets and fills them from the set", async () => {
    expandContentSetRows.mockResolvedValueOnce(expandedFromRows)
    resolveTemplateParamsFromContentSet.mockResolvedValueOnce([nested])
    broadcastService.create.mockResolvedValueOnce({ id: "b-1" })

    await findProcedure("POST", "/v1/broadcasts").handler?.({
      context: { workspace: { id: "ws-1" } },
      input: rowsPayload,
    })

    expect(expandContentSetRows).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      rows: [tet],
      targets: undefined,
    })
    expect(resolveTemplateParamsFromContentSet).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "messenger",
      entries: [
        { templateId: "11", field: "contentSets.0", contentSetName: "Tết" },
      ],
    })
    const payload = broadcastService.create.mock.calls[0]?.[0]
    expect(payload.targets).toEqual([
      { inboxId: "1", templateId: "11", templateData: nested },
    ])
    expect(payload).not.toHaveProperty("contentSets")
  })

  test("updateDraft expands contentSets the same way", async () => {
    expandContentSetRows.mockResolvedValueOnce(expandedFromRows)
    resolveTemplateParamsFromContentSet.mockResolvedValueOnce([nested])
    broadcastService.updateDraft.mockResolvedValueOnce({
      id: "b-1",
      status: "draft",
    })

    await findProcedure("PUT", "/v1/broadcasts/{id}/draft").handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1", ...rowsPayload },
    })

    expect(
      broadcastService.updateDraft.mock.calls[0]?.[0].data.targets,
    ).toEqual([{ inboxId: "1", templateId: "11", templateData: nested }])
  })

  test("updateDraft resolves per-target templateParams", async () => {
    resolveTemplateParams.mockResolvedValueOnce(nested)
    broadcastService.updateDraft.mockResolvedValueOnce({
      id: "b-1",
      status: "draft",
    })

    await findProcedure("PUT", "/v1/broadcasts/{id}/draft").handler?.({
      context: { workspace: { id: "ws-1" } },
      input: {
        id: "b-1",
        channel: "whatsapp",
        targets: [
          {
            inboxId: "1",
            templateId: "t-1",
            templateParams: { "body.1": "Ann" },
          },
        ],
      },
    })

    expect(resolveTemplateParams).toHaveBeenCalledWith(
      expect.objectContaining({ field: "targets.0.templateParams" }),
    )
    expect(
      broadcastService.updateDraft.mock.calls[0]?.[0].data.targets,
    ).toEqual([{ inboxId: "1", templateId: "t-1", templateData: nested }])
  })

  test("a template outside the workspace stops the create (declared 404)", async () => {
    resolveTemplateParams.mockRejectedValueOnce(
      Object.assign(new Error("Template not found"), { code: "notFound" }),
    )

    await expect(
      findProcedure("POST", "/v1/broadcasts").handler?.({
        context: { workspace: { id: "ws-1" } },
        input: {
          channel: "whatsapp",
          templateId: "t-x",
          templateParams: { "body.1": "Ann" },
        },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(broadcastService.create).not.toHaveBeenCalled()
    expect(possibleErrorsOnCreatingBroadcast).toHaveProperty("notFound")
  })
})

describe("PUT /v1/broadcasts/{id}", () => {
  const procedure = findProcedure("PUT", "/v1/broadcasts/{id}")

  test("renames the broadcast then re-fetches it from context's workspace", async () => {
    broadcastService.update.mockResolvedValueOnce(undefined)
    broadcastService.findByIdOrName.mockResolvedValueOnce({
      id: "b-1",
      name: "New name",
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1", name: "New name" },
    })

    expect(broadcastService.update).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "b-1" },
      { name: "New name" },
    )
    expect(broadcastService.findByIdOrName).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      idOrName: "b-1",
    })
    expect(result).toEqual({ id: "b-1", name: "New name" })
  })
})

describe("PUT /v1/broadcasts/{id}/draft", () => {
  const procedure = findProcedure("PUT", "/v1/broadcasts/{id}/draft")

  test("delegates to updateDraft with the token caller treated as fully privileged", async () => {
    broadcastService.updateDraft.mockResolvedValueOnce({
      id: "b-1",
      status: "draft",
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1", channel: "whatsapp", flowId: "flow-1" },
    })

    expect(broadcastService.updateDraft).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      broadcastId: "b-1",
      canViewEmailAndPhone: true,
      data: { channel: "whatsapp", flowId: "flow-1" },
    })
    expect(result).toEqual({ id: "b-1", status: "draft" })
  })

  test("forwards saveAsDraft: true unchanged", async () => {
    broadcastService.updateDraft.mockResolvedValueOnce({
      id: "b-1",
      status: "draft",
    })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1", channel: "messenger", saveAsDraft: true },
    })

    expect(broadcastService.updateDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ saveAsDraft: true }),
      }),
    )
  })
})

describe("POST /v1/broadcasts/{id}/schedule", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts/{id}/schedule")

  test("resolves 'now' to the current minute-truncated time", async () => {
    broadcastService.scheduleDraft.mockResolvedValueOnce({ id: "b-1" })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1", schedulesType: "now", schedulesAt: null },
    })

    const call = broadcastService.scheduleDraft.mock.calls[0][0]
    expect(call.workspaceId).toBe("ws-1")
    expect(call.broadcastId).toBe("b-1")
    expect(call.schedulesType).toBe("now")
    expect(call.schedulesAt.getSeconds()).toBe(0)
    expect(call.schedulesAt.getTime()).toBeLessThanOrEqual(Date.now())
  })

  test("passes a future time through unchanged (minute-truncated)", async () => {
    broadcastService.scheduleDraft.mockResolvedValueOnce({ id: "b-1" })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: {
        id: "b-1",
        schedulesType: "future",
        schedulesAt: "2030-01-01T09:30:20.000Z",
      },
    })

    const call = broadcastService.scheduleDraft.mock.calls[0][0]
    expect(call.schedulesAt.toISOString()).toBe("2030-01-01T09:30:00.000Z")
  })

  test("forwards the optional send rate", async () => {
    broadcastService.scheduleDraft.mockResolvedValueOnce({ id: "b-1" })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: {
        id: "b-1",
        schedulesType: "now",
        schedulesAt: null,
        sendRatePerMinute: 120,
      },
    })

    expect(broadcastService.scheduleDraft).toHaveBeenCalledWith(
      expect.objectContaining({ sendRatePerMinute: 120 }),
    )
  })
})

describe("POST /v1/broadcasts/{id}/move-to-draft", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts/{id}/move-to-draft")

  test("delegates to moveToDraft scoped to context's workspace", async () => {
    broadcastService.moveToDraft.mockResolvedValueOnce({ id: "b-1" })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1" },
    })

    expect(broadcastService.moveToDraft).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      broadcastId: "b-1",
    })
    expect(result).toEqual({ id: "b-1" })
  })
})

describe("POST /v1/broadcasts/{id}/stop", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts/{id}/stop")

  test("delegates to stopSending scoped to context's workspace", async () => {
    broadcastService.stopSending.mockResolvedValueOnce({ id: "b-1" })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1" },
    })

    expect(broadcastService.stopSending).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      broadcastId: "b-1",
    })
  })
})

describe("POST /v1/broadcasts/{id}/resume", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts/{id}/resume")

  test("declares the optional nullable send rate input", () => {
    expect(
      procedure.input?.safeParse({ id: "1", sendRatePerMinute: null }).success,
    ).toBe(true)
    expect(
      procedure.input?.safeParse({ id: "1", sendRatePerMinute: 1001 }).success,
    ).toBe(false)
  })

  test("delegates to resumeSending scoped to context's workspace", async () => {
    broadcastService.resumeSending.mockResolvedValueOnce({ id: "b-1" })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1", sendRatePerMinute: 120 },
    })

    expect(broadcastService.resumeSending).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      broadcastId: "b-1",
      sendRatePerMinute: 120,
    })
  })
})

describe("POST /v1/broadcasts/{id}/resend", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts/{id}/resend")

  test("delegates to resend treating the token caller as fully privileged", async () => {
    broadcastService.resend.mockResolvedValueOnce({
      id: "b-2",
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1" },
    })

    expect(broadcastService.resend).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "b-1",
      canViewEmailAndPhone: true,
    })
    expect(result).toEqual({ id: "b-2" })
  })
})

describe("POST /v1/broadcasts/{id}/duplicate", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts/{id}/duplicate")

  test("delegates to cloneBroadcast treating the token caller as fully privileged", async () => {
    broadcastService.cloneBroadcast.mockResolvedValueOnce({ id: "b-2" })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1" },
    })

    expect(broadcastService.cloneBroadcast).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      broadcastId: "b-1",
      canViewEmailAndPhone: true,
    })
    expect(result).toEqual({ id: "b-2" })
  })
})

// Deprecated back-compat alias for the pre-consolidation `/clone` path —
// same handler as `broadcasts.duplicate` above, verified here so the two
// can never silently drift onto different service calls.
describe("POST /v1/broadcasts/{id}/clone (deprecated alias)", () => {
  const procedure = findProcedure("POST", "/v1/broadcasts/{id}/clone")

  test("delegates to the same cloneBroadcast call as broadcasts.duplicate", async () => {
    broadcastService.cloneBroadcast.mockResolvedValueOnce({ id: "b-2" })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1" },
    })

    expect(broadcastService.cloneBroadcast).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      broadcastId: "b-1",
      canViewEmailAndPhone: true,
    })
    expect(result).toEqual({ id: "b-2" })
  })
})

describe("DELETE /v1/broadcasts/{id}", () => {
  const procedure = findProcedure("DELETE", "/v1/broadcasts/{id}")

  test("delegates to softDeleteBroadcasts with a single-id array, scoped to context's workspace", async () => {
    broadcastService.softDeleteBroadcasts.mockResolvedValueOnce({
      deletedCount: 1,
      requestedCount: 1,
    })

    await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1" },
    })

    expect(broadcastService.softDeleteBroadcasts).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["b-1"],
    })
  })

  test.each([
    ["nonexistent, foreign, or already-deleted", 0],
  ])("404s instead of a bare 204 when the id is %s", async (_label, deletedCount) => {
    // `softDeleteBroadcasts` is tolerant by design (bulk semantics) and
    // also skips a `sending` broadcast. A 204 there would tell the caller
    // the broadcast is gone while it keeps delivering.
    broadcastService.softDeleteBroadcasts.mockResolvedValueOnce({
      deletedCount,
      requestedCount: 1,
    })

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "ws-1" } },
        input: { id: "b-1" },
      }),
    ).rejects.toThrow("Broadcast not found or cannot be deleted")
  })
})

describe("GET /v1/broadcasts/{id}/contacts", () => {
  const procedure = findProcedure("GET", "/v1/broadcasts/{id}/contacts")

  // The existence check, analytics/contact-inbox joins, and row shaping now
  // live in `broadcastService.listContactsPage` (shared with the private
  // route) — see `packages/business/__tests__` for coverage of that
  // orchestration. This route's job is just to call it and pass the result
  // through; `conversationId` is a superset the public response schema
  // doesn't declare, so the handler returns it unfiltered and zod strips it.
  test("a member without the permission gets canViewEmailAndPhone false", async () => {
    broadcastService.listContactsPage.mockResolvedValueOnce({
      data: [],
      total: 0,
      pageCount: 0,
    })

    await procedure.handler?.({
      context: {
        workspace: { id: "ws-1" },
        member: { userId: "user-1", permissions: { contacts: true } },
      },
      input: { id: "b-1", eventType: "message:sent", page: 1, perPage: 20 },
    })

    expect(broadcastService.listContactsPage).toHaveBeenCalledWith(
      expect.objectContaining({ canViewEmailAndPhone: false }),
    )
  })

  test("propagates a not-found rejection from the service", async () => {
    broadcastService.listContactsPage.mockRejectedValueOnce(
      new Error("Broadcast not found"),
    )

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "ws-1" } },
        input: { id: "b-1", eventType: "message:sent", page: 1, perPage: 20 },
      }),
    ).rejects.toThrow("Broadcast not found")
  })

  test("scopes the lookup to the token's workspace and returns the service result", async () => {
    const row = {
      contactId: "contact-1",
      contactInboxId: "ci-1",
      firstName: "Ada",
      lastName: "Lovelace",
      fullName: "Ada Lovelace",
      sourceId: "src-1",
      avatar: null,
      channel: "whatsapp",
      errorContent: null,
      occurredAt: "2026-01-01T00:00:00.000Z",
      conversationId: "conv-1",
    }
    broadcastService.listContactsPage.mockResolvedValueOnce({
      data: [row],
      total: 1,
      pageCount: 1,
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "b-1", eventType: "message:sent", page: 1, perPage: 20 },
    })

    expect(broadcastService.listContactsPage).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      broadcastId: "b-1",
      eventType: "message:sent",
      page: 1,
      perPage: 20,
      canViewEmailAndPhone: true,
    })
    expect(result).toEqual({ data: [row], total: 1, pageCount: 1 })
  })
})

describe("a member without the email and phone permission on the write routes", () => {
  const context = {
    workspace: { id: "ws-1" },
    member: { userId: "user-1", permissions: { contacts: true } },
  }

  test.each([
    ["POST", "/v1/broadcasts", "create", { channel: "whatsapp", flowId: "f" }],
    ["PUT", "/v1/broadcasts/{id}/draft", "updateDraft", { id: "b-1" }],
    ["POST", "/v1/broadcasts/{id}/resend", "resend", { id: "b-1" }],
    ["POST", "/v1/broadcasts/{id}/duplicate", "cloneBroadcast", { id: "b-1" }],
    ["POST", "/v1/broadcasts/{id}/clone", "cloneBroadcast", { id: "b-1" }],
  ] as const)("%s %s passes canViewEmailAndPhone false to %s", async (method, path, serviceMethod, input) => {
    const service = broadcastService[serviceMethod]
    service.mockResolvedValueOnce({ id: "b-1" })

    await findProcedure(method, path).handler?.({ context, input })

    expect(service.mock.calls.at(-1)?.[0]).toMatchObject({
      canViewEmailAndPhone: false,
    })
  })
})
