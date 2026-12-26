import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
  successStatus?: number
}

type CapturedProcedure = {
  route: RouteConfig
  middleware: unknown[]
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig, middleware: unknown[]) => {
    const record: CapturedProcedure = { route, middleware }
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

  // `use` returns a builder that remembers its middleware, so each route
  // records the chain it was built on.
  type MockAPI = {
    route: (config: RouteConfig) => ReturnType<typeof makeProcedure>
    use: (middleware: unknown) => MockAPI
  }
  const makeAPI = (middleware: unknown[]): MockAPI => ({
    route: (config) => makeProcedure(config, middleware),
    use: (next) => makeAPI([...middleware, next]),
  })
  const workspaceTokenAuthAPI = makeAPI([])

  return {
    workspaceTokenAuthAPI,
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const requireFullAccessToken = vi.hoisted(() => ({ name: "requireFullToken" }))
vi.mock("@/middlewares/workspace-token-auth", () => ({
  requireFullAccessToken,
}))

const webhookService = {
  list: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
  findWithConditionsOrFail: vi.fn(),
  updateWithConditions: vi.fn(),
  updateSettings: vi.fn(),
  deleteMany: vi.fn(),
  resume: vi.fn(),
}
const webhookDeliveryService = {
  listHistory: vi.fn(),
  get: vi.fn(),
  resend: vi.fn(),
}
const listAttentionSummaryEvents = vi.fn()
vi.mock("@chatbotx.io/business", () => ({
  webhookService,
  webhookDeliveryService,
  listAttentionSummaryEvents,
}))

const signingSecretService = { reveal: vi.fn(), rotate: vi.fn() }
vi.mock("@chatbotx.io/business/webhook/signing-secret", () => ({
  webhookSigningSecretService: signingSecretService,
}))

vi.mock("@chatbotx.io/database/schema", () => {
  const schema = {
    parse: vi.fn((value: unknown) => value),
    pick: vi.fn(() => schema),
    extend: vi.fn(() => schema),
    omit: vi.fn(() => schema),
  }
  return {
    createSelectSchema: vi.fn(() => schema),
    webhookModel: {},
  }
})

await import("@/features/webhooks/api/public")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

// Captured before the first beforeEach's clearAllMocks() erases the
// import-time call record — the router calls
// workspaceTokenAuthAPIForScope("integrations") exactly once, at module load
// (line 59 above), never again during the test run.
const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]

beforeEach(() => {
  vi.clearAllMocks()
})

test("registers the webhooks public router under the integrations scope", () => {
  expect(scopeArgAtImport).toBe("integrations")
})

test.each([
  ["GET", "/v1/webhooks/{id}/signing-secret"],
  ["POST", "/v1/webhooks/{id}/signing-secret/rotate"],
  // The delivery body holds customer message content.
  ["GET", "/v1/webhooks/{id}/deliveries/{deliveryId}"],
  ["POST", "/v1/webhooks/{id}/deliveries/{deliveryId}/resend"],
])("%s %s needs a full-access token", (method, path) => {
  expect(findProcedure(method, path).middleware).toContain(
    requireFullAccessToken,
  )
})

test("listing deliveries (no message content) works with any token", () => {
  expect(
    findProcedure("GET", "/v1/webhooks/{id}/deliveries").middleware,
  ).toEqual([])
})

describe("GET /v1/webhooks", () => {
  const procedure = findProcedure("GET", "/v1/webhooks")

  test("route metadata", () => {
    expect(procedure.route).toEqual(
      expect.objectContaining({ method: "GET", path: "/v1/webhooks" }),
    )
  })

  test("delegates to webhookService.list", async () => {
    webhookService.list.mockResolvedValueOnce({
      data: [{ id: "webhook-1" }],
      pageCount: 1,
    })

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: { page: 1, perPage: 50 },
      }),
    ).resolves.toEqual({ data: [{ id: "webhook-1" }], pageCount: 1 })

    expect(webhookService.list).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      page: 1,
      perPage: 50,
    })
  })
})

describe("POST /v1/webhooks", () => {
  const procedure = findProcedure("POST", "/v1/webhooks")

  test("route metadata", () => {
    expect(procedure.route).toEqual(
      expect.objectContaining({
        method: "POST",
        path: "/v1/webhooks",
        successStatus: 201,
      }),
    )
  })

  test("passes conditions through unmapped and delegates to webhookService.register", async () => {
    // `register` normalizes each condition's columns (`?? null` defaults)
    // internally now — the handler forwards conditions as-is.
    webhookService.register.mockResolvedValueOnce({ id: "webhook-1" })
    const conditions = [
      { type: "newContact" },
      { type: "tagApplied", sourceId: "tag-1" },
    ]

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        name: "n8n trigger",
        url: "https://n8n.example.com/webhook/abc",
        conditions,
      },
    })

    expect(result).toEqual({ id: "webhook-1" })
    expect(webhookService.register).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      name: "n8n trigger",
      url: "https://n8n.example.com/webhook/abc",
      conditions,
    })
  })
})

describe("DELETE /v1/webhooks/{id}", () => {
  const procedure = findProcedure("DELETE", "/v1/webhooks/{id}")

  test("route metadata", () => {
    expect(procedure.route).toEqual(
      expect.objectContaining({
        method: "DELETE",
        path: "/v1/webhooks/{id}",
        successStatus: 204,
      }),
    )
  })

  test("delegates to webhookService.unregister", async () => {
    webhookService.unregister.mockResolvedValueOnce(undefined)

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { id: "webhook-1" },
    })

    expect(webhookService.unregister).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "webhook-1",
    })
  })
})

const context = { workspace: { id: "workspace-1" } }
const webhook = { id: "wh-1", url: "https://example.com", conditions: [] }

describe("GET /v1/webhooks/{id}", () => {
  test("reads the webhook with its conditions in the token workspace", async () => {
    webhookService.findWithConditionsOrFail.mockResolvedValueOnce(webhook)

    await expect(
      findProcedure("GET", "/v1/webhooks/{id}").handler?.({
        context,
        input: { id: "wh-1" },
      }),
    ).resolves.toEqual(webhook)
    expect(webhookService.findWithConditionsOrFail).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "wh-1",
    })
  })
})

describe("PUT /v1/webhooks/{id}", () => {
  const procedure = findProcedure("PUT", "/v1/webhooks/{id}")
  const input = {
    id: "wh-1",
    url: "https://example.com/new",
    conditions: [{ type: "newContact" }],
  }

  test("replaces url and conditions in the token workspace", async () => {
    webhookService.updateWithConditions.mockResolvedValueOnce({ id: "wh-1" })
    webhookService.findWithConditionsOrFail.mockResolvedValueOnce(webhook)

    await procedure.handler?.({ context, input })

    expect(webhookService.updateWithConditions).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "wh-1",
      url: "https://example.com/new",
      conditions: [{ type: "newContact" }],
    })
  })

  test("404s when the webhook is not in the workspace", async () => {
    webhookService.updateWithConditions.mockResolvedValueOnce(undefined)

    await expect(procedure.handler?.({ context, input })).rejects.toMatchObject(
      { code: "notFound" },
    )
  })
})

describe("PATCH /v1/webhooks/{id}/settings", () => {
  test("patches name/active without touching url or conditions", async () => {
    webhookService.findWithConditionsOrFail.mockResolvedValueOnce(webhook)

    await findProcedure("PATCH", "/v1/webhooks/{id}/settings").handler?.({
      context,
      input: { id: "wh-1", active: false },
    })

    expect(webhookService.updateSettings).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "wh-1",
      active: false,
    })
    expect(webhookService.updateWithConditions).not.toHaveBeenCalled()
  })
})

describe("POST /v1/webhooks/bulk-delete", () => {
  test("deletes the given ids in the token workspace", async () => {
    await findProcedure("POST", "/v1/webhooks/bulk-delete").handler?.({
      context,
      input: { ids: ["wh-1", "wh-2"] },
    })

    expect(webhookService.deleteMany).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      ids: ["wh-1", "wh-2"],
    })
  })
})

describe("POST /v1/webhooks/{id}/resume", () => {
  test("resumes in the token workspace and returns the webhook", async () => {
    webhookService.findWithConditionsOrFail.mockResolvedValueOnce(webhook)

    await expect(
      findProcedure("POST", "/v1/webhooks/{id}/resume").handler?.({
        context,
        input: { id: "wh-1" },
      }),
    ).resolves.toEqual(webhook)
    expect(webhookService.resume).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "wh-1",
    })
  })
})

describe("webhook deliveries", () => {
  const createdAt = new Date("2026-12-23T08:00:00.123Z")
  const row = {
    id: "900",
    createdAt,
    workspaceId: "workspace-1",
    webhookId: "wh-1",
    eventType: "message_received",
    eventId: "message_received-77",
    payload: { event: "message_received" },
    status: "failed",
    attemptCount: 3,
    nextAttemptAt: createdAt,
    claimToken: "secret-claim",
    leaseExpiresAt: createdAt,
    lastResponseStatus: 500,
    lastError: "HTTP 500",
    deliveredAt: null,
  }
  const publicId = `900.${createdAt.getTime()}`
  // What the path schema parses `publicId` to before the handler runs.
  const key = { id: "900", createdAt }
  const listPath = "/v1/webhooks/{id}/deliveries"
  const getPath = "/v1/webhooks/{id}/deliveries/{deliveryId}"

  test("the list gives each delivery one opaque id, filters, and no payload or worker fields", async () => {
    webhookService.findWithConditionsOrFail.mockResolvedValueOnce(webhook)
    webhookDeliveryService.listHistory.mockResolvedValueOnce({
      items: [row],
      nextCursor: "next",
    })

    const result = await findProcedure("GET", listPath).handler?.({
      context,
      input: {
        id: "wh-1",
        status: "failed",
        event: "message_received",
        limit: 10,
      },
    })

    expect(webhookDeliveryService.listHistory).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      webhookId: "wh-1",
      status: "failed",
      eventType: "message_received",
      cursor: undefined,
      limit: 10,
    })
    expect(result.nextCursor).toBe("next")
    expect(result.items[0]).toEqual({
      id: publicId,
      event: "message_received",
      eventId: "message_received-77",
      status: "failed",
      attemptCount: 3,
      nextAttemptAt: createdAt,
      lastResponseStatus: 500,
      lastError: "HTTP 500",
      deliveredAt: null,
      createdAt,
    })
  })

  test("an unknown webhook is a 404, not an empty history", async () => {
    webhookService.findWithConditionsOrFail.mockRejectedValueOnce(
      new Error("Webhook not found"),
    )

    await expect(
      findProcedure("GET", listPath).handler?.({
        context,
        input: { id: "nope", limit: 10 },
      }),
    ).rejects.toThrow("Webhook not found")
    expect(webhookDeliveryService.listHistory).not.toHaveBeenCalled()
  })

  test("later pages skip the existence check", async () => {
    webhookDeliveryService.listHistory.mockResolvedValueOnce({
      items: [],
      nextCursor: null,
    })

    await findProcedure("GET", listPath).handler?.({
      context,
      input: { id: "wh-1", cursor: "c", limit: 10 },
    })

    expect(webhookService.findWithConditionsOrFail).not.toHaveBeenCalled()
  })

  test("get resolves the id the list showed back to the stored key and adds the payload", async () => {
    webhookDeliveryService.get.mockResolvedValueOnce(row)

    const result = await findProcedure("GET", getPath).handler?.({
      context,
      input: { id: "wh-1", deliveryId: key },
    })

    expect(webhookDeliveryService.get).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      webhookId: "wh-1",
      id: "900",
      createdAt,
    })
    expect(result.payload).toEqual({ event: "message_received" })
    expect(result).not.toHaveProperty("claimToken")
  })

  describe("resend", () => {
    const procedure = findProcedure("POST", `${getPath}/resend`)
    const resent = {
      id: "901",
      createdAt: new Date("2026-12-23T09:00:00.000Z"),
      webhookId: "wh-1",
      workspaceId: "workspace-1",
    }
    const input = { id: "wh-1", deliveryId: key }

    test("copies the delivery and returns the new id", async () => {
      webhookDeliveryService.resend.mockResolvedValueOnce(resent)

      await expect(procedure.handler?.({ context, input })).resolves.toEqual({
        id: `901.${resent.createdAt.getTime()}`,
      })
      expect(webhookDeliveryService.resend).toHaveBeenCalledWith({
        workspaceId: "workspace-1",
        webhookId: "wh-1",
        id: "900",
        createdAt,
      })
    })
  })
})

describe("webhook signing secret", () => {
  const rotatePath = "/v1/webhooks/{id}/signing-secret/rotate"

  test("reveal returns the secret and is never cached", async () => {
    const resHeaders = new Headers()
    signingSecretService.reveal.mockResolvedValueOnce("whsec_abc")

    await expect(
      findProcedure("GET", "/v1/webhooks/{id}/signing-secret").handler?.({
        context: { ...context, resHeaders },
        input: { id: "wh-1" },
      }),
    ).resolves.toEqual({ signingSecret: "whsec_abc" })
    expect(signingSecretService.reveal).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      webhookId: "wh-1",
    })
    expect(resHeaders.get("Cache-Control")).toBe("no-store")
  })

  test("rotate returns the new secret and is never cached", async () => {
    const resHeaders = new Headers()
    signingSecretService.rotate.mockResolvedValueOnce("whsec_new")

    await expect(
      findProcedure("POST", rotatePath).handler?.({
        context: { ...context, resHeaders },
        input: { id: "wh-1" },
      }),
    ).resolves.toEqual({ signingSecret: "whsec_new" })
    expect(resHeaders.get("Cache-Control")).toBe("no-store")
  })

  test("a concurrent rotation conflict is passed on", async () => {
    signingSecretService.rotate.mockRejectedValueOnce(
      Object.assign(new Error("changed at the same time"), { status: 409 }),
    )

    await expect(
      findProcedure("POST", rotatePath).handler?.({
        context: { ...context, resHeaders: new Headers() },
        input: { id: "wh-1" },
      }),
    ).rejects.toMatchObject({ status: 409 })
  })
})

describe("listAttentionSummaryEvents", () => {
  const path = "/v1/webhooks/{id}/attention-summaries/{summaryId}/events"

  test("works with any integrations token (ids and codes only, no customer content)", () => {
    expect(findProcedure("GET", path).middleware).toEqual([])
  })

  test("lists the summary's transitions in the token workspace", async () => {
    const page = { items: [], nextCursor: null }
    listAttentionSummaryEvents.mockResolvedValue(page)
    const result = await findProcedure("GET", path).handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { id: "7", summaryId: "801", cursor: "55", limit: 10 },
    })
    expect(result).toBe(page)
    expect(listAttentionSummaryEvents).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      webhookId: "7",
      summaryId: "801",
      cursor: "55",
      limit: 10,
    })
  })
})
