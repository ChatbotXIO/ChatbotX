import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  metaConnector,
  metaFailure,
  metaTool,
  TARGET,
  unknownOutcome,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"
import {
  createRedisModule,
  createRedisState,
  resetRedisState,
} from "./helpers/meta-business-agent-redis"

const mocks = vi.hoisted(() => ({
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  getStoreRow: vi.fn(),
  checkSsrfSafety: vi.fn(),
  loggerCalls: [] as unknown[][],
}))
const redis = createRedisState()

vi.mock("@chatbotx.io/redis", () => createRedisModule(redis))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))
vi.mock("../src/external-agent-connector/service", () => ({
  externalAgentConnectorService: {
    getByInbox: mocks.getStoreRow,
    isCleanupOverdue: vi.fn(),
  },
}))
vi.mock("../src/webshop/service", () => ({ webshopService: {} }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: vi.fn(),
}))
vi.mock("../src/platform/settings", () => ({}))
vi.mock("../src/net/ssrf-guard", () => ({
  checkSsrfSafety: mocks.checkSsrfSafety,
}))
vi.mock("../src/logger", () => {
  const record =
    (level: string) =>
    (...args: unknown[]) => {
      mocks.loggerCalls.push([level, ...args])
    }
  return {
    logger: {
      debug: record("debug"),
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
    },
  }
})

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)

const gateway = createFakeGateway()
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID, gateway }

const SECRET = "sk_live_SUPERSECRET_KEY_123"
const PEM_KEY =
  "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC-SECRET-PEM\n-----END PRIVATE KEY-----"
const CERT =
  "-----BEGIN CERTIFICATE-----\nMIIC6DCCAdCgAwIBAg\n-----END CERTIFICATE-----"
const HEADER_VALUE = "Bearer custom-header-value-777"

/** Meta echoing what was sent back in an error body: the failure that must never leak. */
const echoing = (secret: string) =>
  metaFailure("invalidRequest", {
    httpStatusCode: 400,
    detail: `Invalid request near "${secret}"`,
  })

const apiKeyConnector = (overrides = {}) =>
  metaConnector({
    id: "c-1",
    name: "crm_api",
    description: "CRM",
    base_url: "https://crm.example.com",
    auth_type: "API_KEY",
    connector_protocol: "HTTP",
    ...overrides,
  })

const createInput = {
  name: "crm_api",
  description: "CRM",
  baseUrl: "https://crm.example.com",
  protocol: "http" as const,
  auth: {
    type: "apiKey" as const,
    fields: [
      {
        location: "header" as const,
        name: "Authorization",
        prefix: "Bearer ",
        value: SECRET,
      },
    ],
  },
}

const loggedText = () =>
  JSON.stringify(mocks.loggerCalls, (_k, v) =>
    v instanceof Error ? { message: v.message, stack: v.stack, ...v } : v,
  )

beforeEach(() => {
  vi.resetAllMocks()
  resetRedisState(redis)
  mocks.loggerCalls.length = 0
  for (const fn of Object.values(gateway)) {
    fn.mockReset()
  }
  gateway.parseToolRunOutput.mockImplementation((run) => {
    try {
      return JSON.parse(run.output)
    } catch {
      return null
    }
  })
  mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "whatsapp" })
  mocks.findIntegration.mockResolvedValue({
    id: TARGET.integrationId,
    phoneNumberId: TARGET.entityId,
    wabaId: TARGET.accountId,
    businessId: "",
    auth: { tokens: { accessToken: TARGET.accessToken } },
  })
  mocks.getStoreRow.mockResolvedValue(null)
  mocks.checkSsrfSafety.mockResolvedValue({
    unsafe: false,
    resolvedIps: ["1.1.1.1"],
  })
})

describe("reading connections", () => {
  test("maps the detail shape and never shows a value: only the field and prefix", async () => {
    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({
        mtls_config: {
          has_certificate: true,
          fingerprint: "ab",
          expires_at: 1_764_000_000,
          subject: "CN=x",
        },
        mcp_tool_sync: {
          status: "READY",
          tool_count: 3,
          last_successful_at: 1_764_000_000,
        },
        user_auth_injection_config: {
          location: "headers",
          field_name: "X-User",
          prefix: "Token ",
        },
      }),
    ])

    const [detail] = await metaBusinessAgentService.listConnectors(request)

    expect(detail).toEqual({
      id: "c-1",
      name: "crm_api",
      description: "CRM",
      baseUrl: "https://crm.example.com",
      protocol: "http",
      auth: {
        type: "apiKey",
        apiKeyFields: [
          { location: "header", name: "Authorization", prefix: "Bearer " },
        ],
        oauthCredentials: "unknown",
      },
      userAuthInjection: {
        location: "headers",
        fieldName: "X-User",
        prefix: "Token ",
      },
      certificateRequired: true,
      certificate: {
        fingerprint: "ab",
        expiresAt: new Date(1_764_000_000_000),
        subject: "CN=x",
      },
      status: "active",
      statusMessage: null,
      mcpSync: {
        sync: "ready",
        toolCount: 3,
        lastSuccessAt: new Date(1_764_000_000_000),
      },
      managedByChatbotx: false,
    })
    expect(JSON.stringify(detail)).not.toContain("********")
  })

  test.each([
    ["OAUTH2_CLIENT_CREDENTIALS", "oauthClientCredentials"],
    ["NONE", "none"],
    ["BASIC", "other"],
    ["CUSTOM", "other"],
    ["OAUTH2", "other"],
  ] as const)("auth type %s reads as %s; OAuth credentials are unknown on a read", async (metaType, type) => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ auth_type: metaType, auth_config: null }),
    )

    const detail = await metaBusinessAgentService.getConnector(request, "c-1")

    expect(detail.auth).toMatchObject({
      type,
      oauthCredentials: "unknown",
      apiKeyFields: [],
    })
    expect(detail.certificateRequired).toBeNull()
    expect(detail.certificate).toBeNull()
  })

  test.each([
    ["ACTIVE", "active"],
    ["PENDING_OAUTH", "pendingOauth"],
    ["EXPIRED", "expired"],
    ["ERROR", "error"],
  ] as const)("status %s is %s", async (status, expected) => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({
        connection_status: { status, error_message: "x".repeat(500) },
      }),
    )

    const detail = await metaBusinessAgentService.getConnector(request, "c-1")

    expect(detail.status).toBe(expected)
    expect(detail.statusMessage).toHaveLength(300)
  })

  test("the store's connection is marked managed by its id, and by its reserved name while pending", async () => {
    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({ id: "store-1", name: "store_catalog" }),
      apiKeyConnector({ id: "c-2", name: "other" }),
    ])
    mocks.getStoreRow.mockResolvedValue({
      status: "active",
      externalConnectorId: "store-1",
    })

    const details = await metaBusinessAgentService.listConnectors(request)
    expect(details.map((detail) => detail.managedByChatbotx)).toEqual([
      true,
      false,
    ])

    mocks.getStoreRow.mockResolvedValue({
      status: "pending",
      externalConnectorId: null,
    })
    const pending = await metaBusinessAgentService.listConnectors(request)
    expect(pending.map((detail) => detail.managedByChatbotx)).toEqual([
      true,
      false,
    ])
  })
})

describe("createConnector", () => {
  test("sends the connector with its credentials grouped by location and returns the detail without them", async () => {
    gateway.listConnectors.mockResolvedValue([])
    gateway.createConnector.mockResolvedValue(apiKeyConnector())

    const detail = await metaBusinessAgentService.createConnector(request, {
      ...createInput,
      auth: {
        type: "apiKey",
        fields: [
          {
            location: "header",
            name: "Authorization",
            prefix: "Bearer ",
            value: SECRET,
          },
          { location: "query", name: "key", value: "q-1" },
        ],
      },
    })

    expect(gateway.createConnector).toHaveBeenCalledWith(TARGET, {
      name: "crm_api",
      description: "CRM",
      base_url: "https://crm.example.com",
      auth_type: "API_KEY",
      connector_protocol: "HTTP",
      auth_config: {
        api_key: {
          headers: [
            { field_name: "Authorization", value: SECRET, prefix: "Bearer " },
          ],
          query_params: [{ field_name: "key", value: "q-1" }],
        },
      },
    })
    expect(JSON.stringify(detail)).not.toContain(SECRET)
    expect(redis.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:store-connection`,
    )
  })

  test("OAuth client credentials are sent and reported as set by this call", async () => {
    gateway.listConnectors.mockResolvedValue([])
    gateway.createConnector.mockResolvedValue(
      apiKeyConnector({
        auth_type: "OAUTH2_CLIENT_CREDENTIALS",
        auth_config: null,
      }),
    )

    const detail = await metaBusinessAgentService.createConnector(request, {
      ...createInput,
      auth: {
        type: "oauthClientCredentials",
        tokenUrl: "https://auth.example.com/token",
        scopes: ["read"],
        clientId: "id-1",
        clientSecret: SECRET,
        tokenRequestContentType: "json",
      },
    })

    expect(gateway.createConnector).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({
        auth_type: "OAUTH2_CLIENT_CREDENTIALS",
        auth_config: {
          oauth2_client_credentials: {
            token_url: "https://auth.example.com/token",
            scopes_to_request: ["read"],
            client_id: "id-1",
            client_secret: SECRET,
            token_request_content_type: "application/json",
          },
        },
      }),
    )
    expect(detail.auth.oauthCredentials).toBe("set")
  })

  test.each([
    ["a double underscore", "a__b"],
    ["a leading underscore", "_a"],
    ["a trailing underscore", "a_"],
    ["a dash", "a-b"],
    ["a space", "a b"],
    ["an empty name", ""],
  ])("a name with %s is refused before Meta is asked", async (_name, name) => {
    await expect(
      metaBusinessAgentService.createConnector(request, {
        ...createInput,
        name,
      }),
    ).rejects.toMatchObject({ code: "validation", field: "name" })
    expect(gateway.listConnectors).not.toHaveBeenCalled()
  })

  test.each([
    ["an http base URL", { baseUrl: "http://crm.example.com" }, "baseUrl"],
    [
      "a token URL with credentials",
      {
        auth: {
          type: "oauthClientCredentials" as const,
          tokenUrl: "https://u:p@a.example.com/t",
          scopes: [],
          clientId: "i",
          clientSecret: "s",
        },
      },
      "tokenUrl",
    ],
  ])("%s is refused", async (_name, patch, field) => {
    await expect(
      metaBusinessAgentService.createConnector(request, {
        ...createInput,
        ...patch,
      }),
    ).rejects.toMatchObject({ field })
  })

  test("a private host is refused", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({ unsafe: true })

    await expect(
      metaBusinessAgentService.createConnector(request, createInput),
    ).rejects.toMatchObject({ field: "baseUrl" })
  })

  test.each([
    ["a masked value", "********"],
    ["a blank value", "  "],
  ])("%s is never sent", async (_name, value) => {
    await expect(
      metaBusinessAgentService.createConnector(request, {
        ...createInput,
        auth: {
          type: "apiKey",
          fields: [{ location: "header", name: "K", value }],
        },
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(gateway.createConnector).not.toHaveBeenCalled()
  })

  test("no keys, or the same key twice, is refused", async () => {
    for (const fields of [
      [],
      [
        { location: "header" as const, name: "K", value: "a" },
        { location: "header" as const, name: "k", value: "b" },
      ],
    ]) {
      await expect(
        metaBusinessAgentService.createConnector(request, {
          ...createInput,
          auth: { type: "apiKey", fields },
        }),
      ).rejects.toMatchObject({ field: "fields" })
    }
  })

  test("the store's reserved name is refused while a store connection is pending", async () => {
    mocks.getStoreRow.mockResolvedValue({
      status: "pending",
      externalConnectorId: null,
    })

    await expect(
      metaBusinessAgentService.createConnector(request, {
        ...createInput,
        name: "store_catalog",
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentConnectorManaged" })
    expect(gateway.createConnector).not.toHaveBeenCalled()
  })

  test("a connection with the same name and fields is the result: a retry never posts again, and re-applies the submitted credentials", async () => {
    gateway.listConnectors.mockResolvedValue([apiKeyConnector()])
    gateway.upsertConnectorApiKey.mockResolvedValue(apiKeyConnector())

    await expect(
      metaBusinessAgentService.createConnector(request, createInput),
    ).resolves.toMatchObject({ id: "c-1" })

    expect(gateway.createConnector).not.toHaveBeenCalled()
    expect(gateway.upsertConnectorApiKey).toHaveBeenCalledWith(TARGET, "c-1", {
      headers: [
        { field_name: "Authorization", value: SECRET, prefix: "Bearer " },
      ],
    })
  })

  test("a matching connection without auth needs no credential call; OAuth credentials go to the OAuth action", async () => {
    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({ auth_type: "NONE", auth_config: null }),
    ])
    await metaBusinessAgentService.createConnector(request, {
      ...createInput,
      auth: { type: "none" },
    })
    expect(gateway.upsertConnectorApiKey).not.toHaveBeenCalled()
    expect(gateway.upsertConnectorOAuth).not.toHaveBeenCalled()

    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({
        auth_type: "OAUTH2_CLIENT_CREDENTIALS",
        auth_config: null,
      }),
    ])
    gateway.upsertConnectorOAuth.mockResolvedValue(
      apiKeyConnector({
        auth_type: "OAUTH2_CLIENT_CREDENTIALS",
        auth_config: null,
      }),
    )
    const detail = await metaBusinessAgentService.createConnector(request, {
      ...createInput,
      auth: {
        type: "oauthClientCredentials",
        tokenUrl: "https://auth.example.com/token",
        scopes: [],
        clientId: "id",
        clientSecret: SECRET,
      },
    })
    expect(gateway.upsertConnectorOAuth).toHaveBeenCalledTimes(1)
    expect(detail.auth.oauthCredentials).toBe("set")
  })

  test("re-applying credentials on a retry never leaks their echo", async () => {
    gateway.listConnectors.mockResolvedValue([apiKeyConnector()])
    gateway.upsertConnectorApiKey.mockRejectedValue(echoing(SECRET))

    const error = await metaBusinessAgentService
      .createConnector(request, createInput)
      .catch((caught) => caught)

    expect(error).toMatchObject({ code: "metaBusinessAgentContentRejected" })
    expect(
      JSON.stringify(error, Object.getOwnPropertyNames(error)),
    ).not.toContain(SECRET)
  })

  test("the same name with other fields is nameTaken; so is a 409 from a concurrent create", async () => {
    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({ base_url: "https://other.example.com" }),
    ])
    await expect(
      metaBusinessAgentService.createConnector(request, createInput),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNameTaken" })

    gateway.listConnectors.mockResolvedValue([])
    gateway.createConnector.mockRejectedValue(
      metaFailure("alreadyExists", { httpStatusCode: 409 }),
    )
    await expect(
      metaBusinessAgentService.createConnector(request, createInput),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNameTaken" })
  })

  test.each([
    [
      "another user-auth injection",
      {
        userAuthInjection: {
          location: "headers" as const,
          fieldName: "X-User",
          prefix: "",
        },
      },
      apiKeyConnector(),
    ],
    [
      "a different user-auth injection",
      {
        userAuthInjection: {
          location: "headers" as const,
          fieldName: "X-User",
          prefix: "",
        },
      },
      apiKeyConnector({
        user_auth_injection_config: {
          location: "query",
          field_name: "user",
          prefix: "",
        },
      }),
    ],
    [
      "no certificate requirement while one is stored",
      {},
      apiKeyConnector({ mtls_config: { has_certificate: true } }),
    ],
  ])("the same name with %s is nameTaken, never re-credentialed", async (_name, extra, existing) => {
    gateway.listConnectors.mockResolvedValue([existing])

    await expect(
      metaBusinessAgentService.createConnector(request, {
        ...createInput,
        ...extra,
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNameTaken" })
    expect(gateway.upsertConnectorApiKey).not.toHaveBeenCalled()
  })

  test("a retry with the same injection and certificate need is the same connector", async () => {
    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({
        user_auth_injection_config: {
          location: "headers",
          field_name: "X-User",
          prefix: "",
        },
        mtls_config: { has_certificate: true },
      }),
    ])
    gateway.upsertConnectorApiKey.mockResolvedValue(apiKeyConnector())

    await expect(
      metaBusinessAgentService.createConnector(request, {
        ...createInput,
        userAuthInjection: {
          location: "headers",
          fieldName: "X-User",
          prefix: "",
        },
        requiresCertificate: true,
      }),
    ).resolves.toMatchObject({ id: "c-1" })
    expect(gateway.createConnector).not.toHaveBeenCalled()
  })

  test("an unknown outcome is settled by listing, never re-sent", async () => {
    gateway.listConnectors
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([apiKeyConnector()])
    gateway.createConnector.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.createConnector(request, createInput),
    ).resolves.toMatchObject({ id: "c-1" })
    expect(gateway.createConnector).toHaveBeenCalledTimes(1)
  })
})

describe("secrets never reach a log or an error", () => {
  const expectNoLeak = (error: unknown, ...secrets: string[]) => {
    const text = `${JSON.stringify(error, Object.getOwnPropertyNames(error as object))}${loggedText()}`
    for (const secret of secrets) {
      expect(text).not.toContain(secret)
    }
  }

  test("a create whose 400 echoes the API key", async () => {
    gateway.listConnectors.mockResolvedValue([])
    gateway.createConnector.mockRejectedValue(echoing(SECRET))

    const error = await metaBusinessAgentService
      .createConnector(request, createInput)
      .catch((caught) => caught)

    expect(error).toMatchObject({ code: "metaBusinessAgentContentRejected" })
    expectNoLeak(error, SECRET, "Invalid request near")
  })

  test("a create whose 400 echoes a custom header value, and the trace id still gets logged", async () => {
    gateway.listConnectors.mockResolvedValue([])
    gateway.createConnector.mockRejectedValue(echoing(HEADER_VALUE))

    const error = await metaBusinessAgentService
      .createConnector(request, {
        ...createInput,
        auth: {
          type: "apiKey",
          fields: [
            { location: "header", name: "X-Token", value: HEADER_VALUE },
          ],
        },
      })
      .catch((caught) => caught)

    expectNoLeak(error, HEADER_VALUE)
    expect(loggedText()).toContain("trace-1")
  })

  describe("tool writes", () => {
    test("a create whose error echoes a fixed header value", async () => {
      gateway.getConnector.mockResolvedValue(apiKeyConnector())
      gateway.listConnectorTools.mockResolvedValue([])
      gateway.createConnectorTool.mockRejectedValue(echoing(HEADER_VALUE))

      const error = await metaBusinessAgentService
        .createTool(request, "c-1", simpleTool())
        .catch((caught) => caught)

      expect(error).toMatchObject({ code: "metaBusinessAgentContentRejected" })
      expectNoLeak(error, HEADER_VALUE, "Invalid request near")
    })

    test("an update whose error echoes a fixed header value", async () => {
      gateway.getConnector.mockResolvedValue(apiKeyConnector())
      gateway.getConnectorTool.mockResolvedValue(metaLookup())
      gateway.updateConnectorTool.mockRejectedValue(echoing(HEADER_VALUE))

      const error = await metaBusinessAgentService
        .updateTool(request, "c-1", "t-1", { description: "Changed" })
        .catch((caught) => caught)

      expect(error).toMatchObject({ code: "metaBusinessAgentContentRejected" })
      expectNoLeak(error, HEADER_VALUE, "Invalid request near")
    })
  })

  test("setting credentials whose error echoes the secret", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.upsertConnectorApiKey.mockRejectedValue(echoing(SECRET))

    const error = await metaBusinessAgentService
      .setConnectorCredentials(request, "c-1", createInput.auth)
      .catch((caught) => caught)

    expect(error).toMatchObject({ code: "metaBusinessAgentContentRejected" })
    expectNoLeak(error, SECRET)
  })

  test("setting a certificate whose error echoes the PEM key", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.upsertConnectorCertificate.mockRejectedValue(echoing(PEM_KEY))

    const error = await metaBusinessAgentService
      .setConnectorCertificate(request, "c-1", {
        clientCertificate: CERT,
        clientKey: PEM_KEY,
      })
      .catch((caught) => caught)

    expectNoLeak(error, "SECRET-PEM", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC")
  })

  test("an update whose error echoes a header value", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.updateConnector.mockRejectedValue(echoing(HEADER_VALUE))

    const error = await metaBusinessAgentService
      .updateConnector(request, "c-1", { description: "new" })
      .catch((caught) => caught)

    expectNoLeak(error, HEADER_VALUE)
  })

  test("a tool run whose error echoes the input", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.getConnectorTool.mockResolvedValue(
      metaTool("lookup", {
        request_definition: {
          method: "GET",
          path: "/x",
          query_parameters: { q: { type: "string", required: true } },
        },
      }),
    )
    gateway.runConnectorTool.mockRejectedValue(echoing("customer-token-999"))

    const error = await metaBusinessAgentService
      .runToolTest(
        request,
        "c-1",
        "tool-lookup",
        { q: "customer-token-999" },
        vi.fn(),
      )
      .catch((caught) => caught)

    expect(error).toMatchObject({ code: "metaBusinessAgentContentRejected" })
    expectNoLeak(error, "customer-token-999")
  })

  test("a malformed 2xx body is an unavailable error without its text", async () => {
    gateway.listConnectors.mockResolvedValue([])
    gateway.createConnector.mockRejectedValue(
      metaFailure("invalidResponse", {
        httpStatusCode: 502,
        detail: `Expected object near ${SECRET}`,
        outcomeUnknown: false,
      }),
    )

    const error = await metaBusinessAgentService
      .createConnector(request, createInput)
      .catch((caught) => caught)

    expect(error).toMatchObject({ code: "metaBusinessAgentUnavailable" })
    expectNoLeak(error, SECRET)
  })

  test("what a non-redacted operation keeps is unchanged: the reading path still logs Meta's detail", async () => {
    gateway.getConnector.mockRejectedValue(
      metaFailure("invalidRequest", { detail: "visible detail" }),
    )

    await metaBusinessAgentService
      .getConnector(request, "c-1")
      .catch(() => undefined)

    expect(loggedText()).toContain("visible detail")
  })
})

describe("managed store connection", () => {
  const store = () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ id: "store-1", name: "store_catalog" }),
    )
    mocks.getStoreRow.mockResolvedValue({
      status: "active",
      externalConnectorId: "store-1",
    })
  }

  test.each([
    [
      "update",
      () =>
        metaBusinessAgentService.updateConnector(request, "store-1", {
          description: "x",
        }),
    ],
    [
      "remove",
      () => metaBusinessAgentService.removeConnector(request, "store-1"),
    ],
    [
      "credentials",
      () =>
        metaBusinessAgentService.setConnectorCredentials(
          request,
          "store-1",
          createInput.auth,
        ),
    ],
    [
      "certificate",
      () =>
        metaBusinessAgentService.setConnectorCertificate(request, "store-1", {
          clientCertificate: CERT,
          clientKey: PEM_KEY,
        }),
    ],
    [
      "tool refresh",
      () => metaBusinessAgentService.refreshConnectorTools(request, "store-1"),
    ],
    [
      "tool create",
      () =>
        metaBusinessAgentService.createTool(request, "store-1", simpleTool()),
    ],
    [
      "tool update",
      () =>
        metaBusinessAgentService.updateTool(request, "store-1", "t-1", {
          description: "x",
        }),
    ],
    [
      "tool remove",
      () => metaBusinessAgentService.removeTool(request, "store-1", "t-1"),
    ],
  ])("%s is refused and sends nothing", async (_name, act) => {
    store()

    await expect(act()).rejects.toMatchObject({
      code: "metaBusinessAgentConnectorManaged",
    })

    for (const call of [
      gateway.updateConnector,
      gateway.deleteConnector,
      gateway.upsertConnectorApiKey,
      gateway.upsertConnectorCertificate,
      gateway.refreshConnectorMcpTools,
      gateway.createConnectorTool,
      gateway.updateConnectorTool,
      gateway.deleteConnectorTool,
    ]) {
      expect(call).not.toHaveBeenCalled()
    }
  })

  test("reading its tools is allowed", async () => {
    store()
    gateway.listConnectorTools.mockResolvedValue([metaTool("search")])

    await expect(
      metaBusinessAgentService.listTools(request, "store-1"),
    ).resolves.toHaveLength(1)
  })
})

describe("updateConnector", () => {
  test("sends the current connector with the patch and never its credentials; the protocol and name stay", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ mtls_config: { has_certificate: true } }),
    )
    gateway.updateConnector.mockResolvedValue(
      apiKeyConnector({ description: "New" }),
    )

    await metaBusinessAgentService.updateConnector(request, "c-1", {
      description: "New",
    })

    expect(gateway.updateConnector).toHaveBeenCalledWith(TARGET, "c-1", {
      name: "crm_api",
      description: "New",
      base_url: "https://crm.example.com",
      auth_type: "API_KEY",
      connector_protocol: "HTTP",
      requires_certificate: true,
    })
  })

  test("an auth type that cannot be written is refused", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ auth_type: "BASIC" }),
    )

    await expect(
      metaBusinessAgentService.updateConnector(request, "c-1", {
        description: "x",
      }),
    ).rejects.toMatchObject({ field: "auth" })
    expect(gateway.updateConnector).not.toHaveBeenCalled()
  })

  test("a new base URL gets the URL checks; an unknown connection is not found", async () => {
    await expect(
      metaBusinessAgentService.updateConnector(request, "c-1", {
        baseUrl: "http://x.example.com",
      }),
    ).rejects.toMatchObject({ field: "baseUrl" })

    gateway.getConnector.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )
    await expect(
      metaBusinessAgentService.updateConnector(request, "gone", {
        description: "x",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})

describe("removeConnector", () => {
  test("deletes it; one that is already gone is done", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.deleteConnector.mockResolvedValue(undefined)
    await metaBusinessAgentService.removeConnector(request, "c-1")
    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "c-1")

    gateway.deleteConnector.mockClear()
    gateway.getConnector.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )
    await expect(
      metaBusinessAgentService.removeConnector(request, "c-1"),
    ).resolves.toBeUndefined()
    expect(gateway.deleteConnector).not.toHaveBeenCalled()
  })
})

describe("setConnectorCredentials", () => {
  test("replaces the whole API key set and returns the masked detail", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.upsertConnectorApiKey.mockResolvedValue(apiKeyConnector())

    const detail = await metaBusinessAgentService.setConnectorCredentials(
      request,
      "c-1",
      {
        type: "apiKey",
        fields: [{ location: "query", name: "key", value: "only-this" }],
      },
    )

    expect(gateway.upsertConnectorApiKey).toHaveBeenCalledWith(TARGET, "c-1", {
      query_params: [{ field_name: "key", value: "only-this" }],
    })
    expect(JSON.stringify(detail)).not.toContain("only-this")
  })

  test("OAuth credentials go to the OAuth action and are reported as set", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({
        auth_type: "OAUTH2_CLIENT_CREDENTIALS",
        auth_config: null,
      }),
    )
    gateway.upsertConnectorOAuth.mockResolvedValue(
      apiKeyConnector({
        auth_type: "OAUTH2_CLIENT_CREDENTIALS",
        auth_config: null,
      }),
    )

    const detail = await metaBusinessAgentService.setConnectorCredentials(
      request,
      "c-1",
      {
        type: "oauthClientCredentials",
        tokenUrl: "https://auth.example.com/token",
        scopes: [],
        clientId: "id",
        clientSecret: SECRET,
      },
    )

    expect(gateway.upsertConnectorOAuth).toHaveBeenCalledTimes(1)
    expect(detail.auth.oauthCredentials).toBe("set")
  })

  test("credentials of another kind than the connection's are refused", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ auth_type: "NONE" }),
    )

    await expect(
      metaBusinessAgentService.setConnectorCredentials(
        request,
        "c-1",
        createInput.auth,
      ),
    ).rejects.toMatchObject({ field: "auth" })
    expect(gateway.upsertConnectorApiKey).not.toHaveBeenCalled()
  })

  test("a masked value is never sent back", async () => {
    await expect(
      metaBusinessAgentService.setConnectorCredentials(request, "c-1", {
        type: "apiKey",
        fields: [{ location: "header", name: "K", value: "********" }],
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(gateway.getConnector).not.toHaveBeenCalled()
  })
})

describe("setConnectorCertificate", () => {
  test.each([
    [
      "a certificate that is not PEM",
      { clientCertificate: "x", clientKey: PEM_KEY },
      "clientCertificate",
    ],
    [
      "a key that is not PEM",
      { clientCertificate: CERT, clientKey: "x" },
      "clientKey",
    ],
    [
      "a CA that is not PEM",
      { clientCertificate: CERT, clientKey: PEM_KEY, caCertificate: "x" },
      "caCertificate",
    ],
  ])("%s is refused", async (_name, input, field) => {
    await expect(
      metaBusinessAgentService.setConnectorCertificate(request, "c-1", input),
    ).rejects.toMatchObject({ field })
    expect(gateway.getConnector).not.toHaveBeenCalled()
  })

  test.each([
    "-----BEGIN PRIVATE KEY-----\nx",
    "-----BEGIN RSA PRIVATE KEY-----\nx",
    "-----BEGIN EC PRIVATE KEY-----\nx",
  ])("accepts the documented key prefix %s", async (clientKey) => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.upsertConnectorCertificate.mockResolvedValue(apiKeyConnector())

    await metaBusinessAgentService.setConnectorCertificate(request, "c-1", {
      clientCertificate: CERT,
      clientKey,
      caCertificate: CERT,
    })

    expect(gateway.upsertConnectorCertificate).toHaveBeenCalledWith(
      TARGET,
      "c-1",
      {
        client_certificate: CERT,
        client_key: clientKey,
        ca_certificate: CERT,
      },
    )
  })

  test("blank lines around a pasted PEM are removed from what is checked and sent", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.upsertConnectorCertificate.mockResolvedValue(apiKeyConnector())

    await metaBusinessAgentService.setConnectorCertificate(request, "c-1", {
      clientCertificate: `\n  ${CERT}\n\n`,
      clientKey: `\n${PEM_KEY}`,
    })

    expect(gateway.upsertConnectorCertificate).toHaveBeenCalledWith(
      TARGET,
      "c-1",
      { client_certificate: CERT.trim(), client_key: PEM_KEY.trim() },
    )
  })
})

describe("refreshConnectorTools", () => {
  test("returns the sync from Meta; an ERROR sync with HTTP 200 is a result that kept the old tools", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ connector_protocol: "MCP" }),
    )
    gateway.refreshConnectorMcpTools.mockResolvedValue(
      apiKeyConnector({
        connector_protocol: "MCP",
        mcp_tool_sync: {
          status: "ERROR",
          tool_count: 3,
          last_successful_at: 1_764_000_000,
        },
      }),
    )

    await expect(
      metaBusinessAgentService.refreshConnectorTools(request, "c-1"),
    ).resolves.toEqual({
      sync: "error",
      toolCount: 3,
      lastSuccessAt: new Date(1_764_000_000_000),
    })
  })

  test("only MCP connections refresh; a response without a sync is unexpected", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    await expect(
      metaBusinessAgentService.refreshConnectorTools(request, "c-1"),
    ).rejects.toMatchObject({ code: "validation" })

    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ connector_protocol: "MCP" }),
    )
    gateway.refreshConnectorMcpTools.mockResolvedValue(
      apiKeyConnector({ connector_protocol: "MCP", mcp_tool_sync: null }),
    )
    await expect(
      metaBusinessAgentService.refreshConnectorTools(request, "c-1"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUnexpectedResponse" })
  })
})

describe("getConnectorLogs", () => {
  const now = () => Date.now()

  test("maps the filters to Meta's and the entries back, cutting long text at 64 KB", async () => {
    gateway.getConnectorLogs.mockResolvedValue({
      data: [
        {
          event_time: "t",
          failure_code_name: "F",
          error_message: "x".repeat(70_000),
          tool_name: "t1",
          occurrences: 2,
          last_seen: "l",
        },
      ],
      stats: {
        start_count: 3,
        success_count: 2,
        exception_count: 1,
        success_rate: 0.5,
        avg_latency_s: 1,
        p95_latency_s: 2,
        p99_latency_s: 3,
        time_window_seconds: 86_400,
      },
    })
    const since = new Date(now() - 3_600_000)

    const logs = await metaBusinessAgentService.getConnectorLogs(
      request,
      "c-1",
      {
        since,
        toolId: "t-1",
        limit: 50,
        view: "summary",
        topN: 5,
        includeStats: true,
      },
    )

    expect(gateway.getConnectorLogs).toHaveBeenCalledWith(TARGET, "c-1", {
      start_time: Math.floor(since.getTime() / 1000),
      tool_id: "t-1",
      limit: 50,
      summary_only: true,
      top_n: 5,
      include_stats: true,
    })
    expect(logs.entries[0]).toMatchObject({ failureCode: "F", truncated: true })
    expect(logs.entries[0]?.errorMessage).toHaveLength(65_536)
    expect(logs.stats).toMatchObject({
      startCount: 3,
      windowSeconds: 86_400,
      p99LatencySeconds: 3,
    })
  })

  test.each([
    [
      "since older than 7 days",
      { since: new Date(now() - 8 * 86_400_000) },
      "since",
    ],
    ["since in the future", { since: new Date(now() + 3_600_000) }, "since"],
    [
      "a range longer than 7 days",
      {
        since: new Date(now() - 6 * 86_400_000),
        until: new Date(now() + 2 * 86_400_000),
      },
      "until",
    ],
    [
      "an end before the start",
      {
        since: new Date(now() - 3_600_000),
        until: new Date(now() - 7_200_000),
      },
      "until",
    ],
    ["a limit of 0", { limit: 0 }, "limit"],
    ["a limit over 1000", { limit: 1001 }, "limit"],
    ["a top N over 50", { topN: 51 }, "topN"],
  ])("%s is refused before Meta is asked", async (_name, patch, field) => {
    await expect(
      metaBusinessAgentService.getConnectorLogs(request, "c-1", {
        view: "events",
        ...patch,
      }),
    ).rejects.toMatchObject({ field })
    expect(gateway.getConnectorLogs).not.toHaveBeenCalled()
  })

  test("logs are never cached", async () => {
    gateway.getConnectorLogs.mockResolvedValue({ data: [], stats: null })

    await metaBusinessAgentService.getConnectorLogs(request, "c-1", {
      view: "events",
    })

    expect(redis.cache.size).toBe(0)
  })
})

function simpleTool(overrides = {}) {
  return {
    name: "lookup",
    description: "Look up",
    requiresUserAuth: false,
    request: {
      method: "GET" as const,
      path: "/items/{id}",
      pathParameters: {
        id: {
          type: "string" as const,
          description: null,
          required: true,
          source: { source: "agent" as const },
        },
      },
      queryParameters: {},
      headers: {},
      body: null,
    },
    ...overrides,
  }
}

const metaLookup = (overrides = {}) =>
  metaTool("lookup", {
    id: "t-1",
    description: "Look up",
    request_definition: {
      method: "GET",
      path: "/items/{id}",
      path_parameters: { id: { type: "string" } },
    },
    ...overrides,
  })

describe("tools", () => {
  test("create validates, sends the encoded definition with the required fields, and returns the readable tool", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.listConnectorTools.mockResolvedValue([])
    gateway.createConnectorTool.mockResolvedValue(metaLookup())

    const tool = await metaBusinessAgentService.createTool(
      request,
      "c-1",
      simpleTool(),
    )

    expect(gateway.createConnectorTool).toHaveBeenCalledWith(TARGET, "c-1", {
      name: "lookup",
      description: "Look up",
      request_definition: {
        method: "GET",
        path: "/items/{id}",
        path_parameters: { id: { type: "string" } },
      },
      user_auth_required: false,
    })
    expect(tool).toMatchObject({
      id: "t-1",
      name: "lookup",
      requiresUserAuth: false,
    })
  })

  test("an invalid definition is refused before anything is read", async () => {
    await expect(
      metaBusinessAgentService.createTool(
        request,
        "c-1",
        simpleTool({ request: { ...simpleTool().request, path: "/items" } }),
      ),
    ).rejects.toMatchObject({ field: "tool" })
    expect(gateway.getConnector).not.toHaveBeenCalled()
  })

  test("a tool with the same name and definition is the result; the same name with another one is nameTaken", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.listConnectorTools.mockResolvedValue([metaLookup()])
    await expect(
      metaBusinessAgentService.createTool(request, "c-1", simpleTool()),
    ).resolves.toMatchObject({ id: "t-1" })
    expect(gateway.createConnectorTool).not.toHaveBeenCalled()

    await expect(
      metaBusinessAgentService.createTool(
        request,
        "c-1",
        simpleTool({ description: "Changed" }),
      ),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNameTaken" })
  })

  test("a 409 from a concurrent create is nameTaken, and an unknown outcome is settled by listing", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.listConnectorTools.mockResolvedValue([])
    gateway.createConnectorTool.mockRejectedValue(
      metaFailure("alreadyExists", { httpStatusCode: 409 }),
    )
    await expect(
      metaBusinessAgentService.createTool(request, "c-1", simpleTool()),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNameTaken" })

    gateway.createConnectorTool.mockRejectedValue(unknownOutcome())
    gateway.listConnectorTools
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([metaLookup()])
    await expect(
      metaBusinessAgentService.createTool(request, "c-1", simpleTool()),
    ).resolves.toMatchObject({ id: "t-1" })
    expect(gateway.createConnectorTool).toHaveBeenCalledTimes(2)
  })

  test("MCP tools are read-only: create, update and delete are refused like the managed connection", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ connector_protocol: "MCP" }),
    )

    for (const act of [
      () => metaBusinessAgentService.createTool(request, "c-1", simpleTool()),
      () =>
        metaBusinessAgentService.updateTool(request, "c-1", "t-1", {
          description: "x",
        }),
      () => metaBusinessAgentService.removeTool(request, "c-1", "t-1"),
    ]) {
      await expect(act()).rejects.toMatchObject({
        code: "metaBusinessAgentConnectorManaged",
      })
    }
    expect(gateway.createConnectorTool).not.toHaveBeenCalled()
    expect(gateway.updateConnectorTool).not.toHaveBeenCalled()
    expect(gateway.deleteConnectorTool).not.toHaveBeenCalled()
  })

  test("update reads, merges and sends the required fields; the advanced fields are resent as stored unless a new value is sent", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.getConnectorTool.mockResolvedValue(
      metaLookup({
        user_auth_required: true,
        transformation_spec: { version: 1, steps: [] },
      }),
    )
    gateway.updateConnectorTool.mockResolvedValue(
      metaLookup({ description: "New", user_auth_required: true }),
    )

    await metaBusinessAgentService.updateTool(request, "c-1", "t-1", {
      description: "New",
    })

    const sent = gateway.updateConnectorTool.mock.calls[0]?.[3]
    expect(sent).toMatchObject({
      name: "lookup",
      description: "New",
      user_auth_required: true,
    })
    // The stored advanced fields are sent again: Meta's PUT is not known to keep an omitted one.
    expect(sent).toMatchObject({
      transformation_spec: { version: 1, steps: [] },
    })
    expect(sent).not.toHaveProperty("user_auth_action_config")

    await metaBusinessAgentService.updateTool(request, "c-1", "t-1", {
      transformationSpec: { version: 2, steps: [] },
    })
    expect(gateway.updateConnectorTool.mock.calls[1]?.[3]).toMatchObject({
      transformation_spec: { version: 2, steps: [] },
    })
    expect(redis.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:store-connection`,
    )
  })

  test("an update that breaks the definition is refused after the read and sends nothing", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.getConnectorTool.mockResolvedValue(metaLookup())

    await expect(
      metaBusinessAgentService.updateTool(request, "c-1", "t-1", {
        request: { ...simpleTool().request, path: "/other" },
      }),
    ).rejects.toMatchObject({ field: "tool" })
    expect(gateway.updateConnectorTool).not.toHaveBeenCalled()
  })

  test("remove deletes the tool; a 404 is done", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.deleteConnectorTool.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await expect(
      metaBusinessAgentService.removeTool(request, "c-1", "t-1"),
    ).resolves.toBeUndefined()
  })

  test("listing and reading decode the definitions", async () => {
    gateway.listConnectorTools.mockResolvedValue([metaLookup()])
    gateway.getConnectorTool.mockResolvedValue(metaLookup())

    expect(
      await metaBusinessAgentService.listTools(request, "c-1"),
    ).toHaveLength(1)
    expect(
      await metaBusinessAgentService.getTool(request, "c-1", "t-1"),
    ).toMatchObject({
      request: { pathParameters: { id: { required: true } } },
    })
  })
})

describe("runToolTest", () => {
  const spendBudget = vi.fn()
  const run = (output: unknown) => ({
    status: "success" as const,
    output: JSON.stringify(output),
  })

  beforeEach(() => {
    spendBudget.mockReset().mockResolvedValue(undefined)
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.getConnectorTool.mockResolvedValue(metaLookup())
  })

  test("the store's own connection is refused before the budget is spent", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ id: "store-1", name: "store_catalog" }),
    )
    mocks.getStoreRow.mockResolvedValue({
      status: "active",
      externalConnectorId: "store-1",
    })

    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "store-1",
        "t-1",
        { id: "A1" },
        spendBudget,
      ),
    ).rejects.toMatchObject({ code: "metaBusinessAgentConnectorManaged" })
    expect(spendBudget).not.toHaveBeenCalled()
    expect(gateway.runConnectorTool).not.toHaveBeenCalled()
  })

  test("an MCP connection's tool is refused before the budget is spent: its input is unknown", async () => {
    gateway.getConnector.mockResolvedValue(
      apiKeyConnector({ connector_protocol: "MCP" }),
    )

    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "c-1",
        "t-1",
        { repoName: "owner/repo" },
        spendBudget,
      ),
    ).rejects.toMatchObject({ code: "metaBusinessAgentConnectorManaged" })
    expect(spendBudget).not.toHaveBeenCalled()
    expect(gateway.runConnectorTool).not.toHaveBeenCalled()
  })

  test("validates the input first, spends the budget, then sends the filled input once", async () => {
    gateway.runConnectorTool.mockResolvedValue(
      run({ code: 1, upstreamHttpStatus: 200, upstreamData: { ok: true } }),
    )

    const result = await metaBusinessAgentService.runToolTest(
      request,
      "c-1",
      "t-1",
      { id: "A1" },
      spendBudget,
    )

    expect(gateway.runConnectorTool).toHaveBeenCalledWith(
      TARGET,
      "c-1",
      "t-1",
      { id: "A1" },
    )
    expect(result).toEqual({
      outcome: "succeeded",
      upstreamHttpStatus: 200,
      failureMessage: null,
      failureCode: null,
      body: '{"ok":true}',
      truncated: false,
    })
  })

  test("the budget is spent before the tool is read from Meta", async () => {
    spendBudget.mockRejectedValue(new Error("limited"))

    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "c-1",
        "t-1",
        { id: "A1" },
        spendBudget,
      ),
    ).rejects.toThrow("limited")
    expect(gateway.getConnectorTool).not.toHaveBeenCalled()
  })

  test("a missing required field is refused before Meta runs the tool", async () => {
    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "c-1",
        "t-1",
        {},
        spendBudget,
      ),
    ).rejects.toMatchObject({ field: "input" })

    expect(gateway.runConnectorTool).not.toHaveBeenCalled()
  })

  test("a refused budget sends nothing", async () => {
    spendBudget.mockRejectedValue(new Error("limited"))

    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "c-1",
        "t-1",
        { id: "A1" },
        spendBudget,
      ),
    ).rejects.toThrow("limited")
    expect(gateway.runConnectorTool).not.toHaveBeenCalled()
  })

  test.each([
    [
      "an upstream 404",
      run({ code: 1, upstreamHttpStatus: 404, upstreamData: "nope" }),
      { outcome: "failed", upstreamHttpStatus: 404, body: "nope" },
    ],
    [
      "an external service error",
      run({ code: 2, message: "External service error", failureCode: 33 }),
      {
        outcome: "failed",
        failureMessage: "External service error",
        failureCode: 33,
        upstreamHttpStatus: null,
      },
    ],
    [
      "an unreadable envelope",
      { status: "success", output: "not json" },
      { outcome: "unknown", upstreamHttpStatus: null },
    ],
    [
      "a status code this version does not know",
      run({ code: 9, upstreamHttpStatus: 200 }),
      { outcome: "unknown" },
    ],
    [
      "a code 1 run without an upstream status",
      run({ code: 1, upstreamHttpStatus: null }),
      { outcome: "unknown" },
    ],
  ])("%s", async (_name, output, expected) => {
    gateway.runConnectorTool.mockResolvedValue(output)

    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "c-1",
        "t-1",
        { id: "A1" },
        spendBudget,
      ),
    ).resolves.toMatchObject(expected)
  })

  test("an outcome that never arrived is a result, not an error, and is not retried", async () => {
    gateway.runConnectorTool.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "c-1",
        "t-1",
        { id: "A1" },
        spendBudget,
      ),
    ).resolves.toEqual({
      outcome: "unknown",
      upstreamHttpStatus: null,
      failureMessage: null,
      failureCode: null,
      body: null,
      truncated: false,
    })
    expect(gateway.runConnectorTool).toHaveBeenCalledTimes(1)
  })

  test("a definitive refusal (tool not found) is an error", async () => {
    gateway.runConnectorTool.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await expect(
      metaBusinessAgentService.runToolTest(
        request,
        "c-1",
        "t-1",
        { id: "A1" },
        spendBudget,
      ),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("output over 64 KB is cut and flagged, and nothing of the run is cached", async () => {
    gateway.runConnectorTool.mockResolvedValue(
      run({
        code: 1,
        upstreamHttpStatus: 200,
        upstreamData: "x".repeat(70_000),
      }),
    )

    const result = await metaBusinessAgentService.runToolTest(
      request,
      "c-1",
      "t-1",
      { id: "A1" },
      spendBudget,
    )

    expect(result.truncated).toBe(true)
    expect(result.body).toHaveLength(65_536)
    expect(redis.cache.size).toBe(0)
  })
})

describe("review fixes", () => {
  test("a create that matches the connected store connection is refused before any credential is applied", async () => {
    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({ id: "store-1", name: "store_catalog" }),
    ])
    mocks.getStoreRow.mockResolvedValue({
      status: "active",
      externalConnectorId: "store-1",
    })

    await expect(
      metaBusinessAgentService.createConnector(request, {
        ...createInput,
        name: "store_catalog",
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentConnectorManaged" })

    expect(gateway.upsertConnectorApiKey).not.toHaveBeenCalled()
    expect(gateway.upsertConnectorOAuth).not.toHaveBeenCalled()
    expect(gateway.createConnector).not.toHaveBeenCalled()
  })

  test("a failing pre-list on tool create is a mapped error, not Meta's raw failure", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.listConnectorTools.mockRejectedValue(
      metaFailure("invalidRequest", { detail: "raw vendor detail" }),
    )

    const error = await metaBusinessAgentService
      .createTool(request, "c-1", simpleTool())
      .catch((caught) => caught)

    expect(error).toMatchObject({ code: "metaBusinessAgentContentRejected" })
    expect(error.name).toBe("ChatbotXException")
  })

  test("an update whose outcome is unknown is not confirmed by a row that only matches the old injection", async () => {
    const injection = {
      location: "headers" as const,
      field_name: "X-U",
      prefix: "T ",
    }
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.updateConnector.mockRejectedValue(unknownOutcome())
    // The listed connector still has the old (absent) injection: the update was not applied.
    gateway.listConnectors.mockResolvedValue([apiKeyConnector()])

    await expect(
      metaBusinessAgentService.updateConnector(request, "c-1", {
        userAuthInjection: {
          location: "headers",
          fieldName: "X-U",
          prefix: "T ",
        },
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUnavailable" })

    gateway.listConnectors.mockResolvedValue([
      apiKeyConnector({ user_auth_injection_config: injection }),
    ])
    await expect(
      metaBusinessAgentService.updateConnector(request, "c-1", {
        userAuthInjection: {
          location: "headers",
          fieldName: "X-U",
          prefix: "T ",
        },
      }),
    ).resolves.toMatchObject({ id: "c-1" })
  })

  test("an update that sets the certificate flag cannot be confirmed by listing: an unknown outcome stays unknown", async () => {
    gateway.getConnector.mockResolvedValue(apiKeyConnector())
    gateway.updateConnector.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateConnector(request, "c-1", {
        requiresCertificate: true,
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
    expect(gateway.listConnectors).not.toHaveBeenCalled()
  })
})

describe("listNoReplyChats wrapper", () => {
  test("an inbox that is not the workspace's is not found, before any row is read", async () => {
    mocks.findInbox.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.listNoReplyChats(request, {}),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})
