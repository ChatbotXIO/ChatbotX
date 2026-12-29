// @vitest-environment node

import { connectSessionTargetSchema } from "@chatbotx.io/database/partials"
import { connectionCandidateUnavailableReasons } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  description?: string
  tags: string[]
}

type ProcedureHandler = (...args: unknown[]) => unknown

type CapturedProcedure = {
  route: RouteConfig
  handler?: ProcedureHandler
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
      handler: vi.fn((fn: ProcedureHandler) => {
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

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  getForWorkspace: vi.fn(),
  updateDisplayName: vi.fn(),
  listConnectionProviderResources: vi.fn(),
  toConnectionResource: vi.fn((row: { id: string }) => ({
    id: row.id,
    resource: true,
  })),
  toConnectSessionResource: vi.fn((row: { id: string }) => ({
    id: row.id,
    sessionResource: true,
  })),
  resolveOAuthCredential: vi.fn(),
  sanitizeOptionalReturnUrl: vi.fn(async (url?: string) => url),
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
  resolveChannelPolicy: vi.fn(
    async (
      _workspaceId: string,
    ): Promise<{
      ownerId: string
      creatable: string[]
      visibleChannels: string[]
    } | null> => null,
  ),
  findSessionByIdForWorkspace: vi.fn(),
  cancelSession: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  connectionStateService: {
    list: mocks.list,
    getForWorkspace: mocks.getForWorkspace,
    updateDisplayName: mocks.updateDisplayName,
  },
  platformCredentialService: { resolveForOwner: vi.fn() },
}))

vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    findByIdForWorkspace: mocks.findSessionByIdForWorkspace,
    cancel: mocks.cancelSession,
  },
}))

const connectionServiceMocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  refresh: vi.fn(),
  verify: vi.fn(),
  connectFromCredentials: vi.fn(),
  connectSelfServeChannel: vi.fn(),
  startSession: vi.fn(),
  reconnect: vi.fn(),
  connectTargets: vi.fn(),
}))

vi.mock("@chatbotx.io/connections", () => ({
  connectionService: connectionServiceMocks,
  isCredentialStrategy: (strategy: string) =>
    strategy === "token" || strategy === "api_key" || strategy === "self_serve",
  toChannelType: (provider: string) =>
    provider === "instagramFacebook" ? "instagram" : provider,
  CONNECTION_REGISTRY: {
    claude: { provider: { strategy: "api_key", kind: "integration" } },
    messenger: { provider: { strategy: "oauth_redirect", kind: "channel" } },
    zalo: { provider: { strategy: "oauth_redirect", kind: "channel" } },
    webchat: {
      provider: { strategy: "self_serve", kind: "channel" },
      connect: vi.fn(),
    },
    api: {
      provider: { strategy: "self_serve", kind: "channel" },
      connect: vi.fn(),
    },
  },
}))

class MockChatbotXException extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

vi.mock("@chatbotx.io/business/errors", () => ({
  BROADCAST_PLAN_LIMIT_CODE: "broadcastPlanLimit",
  ChatbotXException: MockChatbotXException,
  notFoundException: (message: string) =>
    new MockChatbotXException(message, "notFound"),
  channelHiddenException: (channel: string) =>
    new MockChatbotXException(`${channel} hidden`, "channelHidden"),
  connectionProviderDedicatedOnlyException: (provider: string) =>
    new MockChatbotXException(
      `${provider} is dedicated-only`,
      "connectionProviderDedicatedOnly",
    ),
  connectionNotConfiguredException: (provider: string) =>
    new MockChatbotXException(
      `${provider} not configured`,
      "connectionNotConfigured",
    ),
}))

vi.mock("../src/features/connections/lib/resolve-provider", () => ({
  toConnectionResource: mocks.toConnectionResource,
  listConnectionProviderResources: mocks.listConnectionProviderResources,
}))

vi.mock("../src/features/connections/lib/connect-session-resource", () => ({
  toConnectSessionResource: mocks.toConnectSessionResource,
}))

vi.mock("../src/features/connections/lib/resolve-connect-credential", () => ({
  resolveOAuthCredential: mocks.resolveOAuthCredential,
  resolveReconnectOAuthCredential: mocks.resolveOAuthCredential,
}))

vi.mock("@/lib/oauth-referer", () => ({
  sanitizeOptionalReturnUrl: mocks.sanitizeOptionalReturnUrl,
}))

vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: mocks.resolveOwnerForWorkspace,
}))

vi.mock("@/lib/workspace/resolve-visible-channels", () => ({
  resolveChannelPolicy: mocks.resolveChannelPolicy,
}))

// Imported for its module-level side effect (populating `capturedProcedures`
// as each router's `.route(...)` calls run) — no test needs the router
// objects themselves.
await import("../src/features/connections/api/public")

const findProcedure = (method: string, path: string): CapturedProcedure => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure captured for ${method} ${path}`)
  }
  return found
}

const context = {
  workspace: { id: "workspace-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", kind: "workspace" },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveOwnerForWorkspace.mockResolvedValue("owner-1")
  mocks.resolveChannelPolicy.mockResolvedValue(null)
  mocks.sanitizeOptionalReturnUrl.mockImplementation(
    async (url?: string) => url,
  )
})

describe("GET /v1/connections", () => {
  const procedure = findProcedure("GET", "/v1/connections")

  test("passes filters through and computes pageCount from the total count", async () => {
    mocks.list.mockResolvedValueOnce({
      data: [{ id: "conn-1" }, { id: "conn-2" }],
      count: 45,
    })

    const result = await procedure.handler?.({
      context,
      input: {
        kind: "channel",
        provider: "messenger",
        page: 1,
        perPage: 20,
      },
    })

    expect(mocks.list).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      kind: "channel",
      provider: "messenger",
      channel: undefined,
      status: undefined,
      page: 1,
      perPage: 20,
    })
    expect(result).toEqual({
      data: [
        { id: "conn-1", resource: true },
        { id: "conn-2", resource: true },
      ],
      pageCount: 3,
    })
  })

  test("never returns fewer than 1 page even when count is 0", async () => {
    mocks.list.mockResolvedValueOnce({ data: [], count: 0 })

    const result = await procedure.handler?.({
      context,
      input: { page: 1, perPage: 20 },
    })

    expect((result as { pageCount: number }).pageCount).toBe(1)
  })
})

describe("GET /v1/connections/{id}", () => {
  const procedure = findProcedure("GET", "/v1/connections/{id}")

  test("throws notFoundException when the connection does not exist in this workspace", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce(undefined)

    await expect(
      procedure.handler?.({ context, input: { id: "missing" } }),
    ).rejects.toThrow("Connection not found")
  })

  test("returns the resolved resource, scoped to the token's workspace", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({ id: "conn-1" })

    const result = await procedure.handler?.({
      context,
      input: { id: "conn-1" },
    })

    expect(mocks.getForWorkspace).toHaveBeenCalledWith({
      id: "conn-1",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual({ id: "conn-1", resource: true })
  })
})

describe("GET /v1/connection-providers", () => {
  const procedure = findProcedure("GET", "/v1/connection-providers")

  test("delegates to listConnectionProviderResources scoped to the token's workspace", async () => {
    mocks.listConnectionProviderResources.mockResolvedValueOnce([
      { provider: "messenger", available: true },
    ])

    const result = await procedure.handler?.({
      context,
      input: { kind: "channel" },
    })

    expect(mocks.listConnectionProviderResources).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      kind: "channel",
    })
    expect(result).toEqual({
      data: [{ provider: "messenger", available: true }],
      pageCount: 1,
    })
  })
})

describe("DELETE /v1/connections/{id} of the workspace Meta Ads connection", () => {
  test("uses the same service call as every provider (the registry's facebookAds teardown releases the grant)", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-ads",
      provider: "facebookAds",
    })
    connectionServiceMocks.disconnect.mockResolvedValueOnce({ id: "conn-ads" })

    await findProcedure("DELETE", "/v1/connections/{id}").handler?.({
      context,
      input: { id: "conn-ads" },
    } as never)

    expect(connectionServiceMocks.disconnect).toHaveBeenCalledWith({
      connectionId: "conn-ads",
      workspaceId: context.workspace.id,
    })
  })
})

describe.each([
  {
    httpMethod: "DELETE",
    path: "/v1/connections/{id}",
    label: "disconnect",
    mock: connectionServiceMocks.disconnect,
  },
  {
    httpMethod: "POST",
    path: "/v1/connections/{id}/refresh",
    label: "refresh",
    mock: connectionServiceMocks.refresh,
  },
  {
    httpMethod: "POST",
    path: "/v1/connections/{id}/verify",
    label: "verify",
    mock: connectionServiceMocks.verify,
  },
])("$httpMethod $path", ({ httpMethod, path, label, mock }) => {
  const procedure = () => findProcedure(httpMethod, path)

  test(`loads the connection, then delegates to connectionService.${label} scoped to the token's workspace`, async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "messenger",
    })
    mock.mockResolvedValueOnce({ id: "conn-1" })

    const result = await procedure().handler?.({
      context,
      input: { id: "conn-1" },
    })

    expect(mocks.getForWorkspace).toHaveBeenCalledWith({
      id: "conn-1",
      workspaceId: "workspace-1",
    })
    expect(mock).toHaveBeenCalledWith({
      connectionId: "conn-1",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual({ id: "conn-1", resource: true })
  })

  test(`throws notFound before calling connectionService.${label} when the connection does not exist in this workspace`, async () => {
    mocks.getForWorkspace.mockResolvedValueOnce(undefined)

    await expect(
      procedure().handler?.({ context, input: { id: "missing" } }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mock).not.toHaveBeenCalled()
  })
})

describe("POST /v1/connections/{id}/refresh — provider error propagation", () => {
  const procedure = findProcedure("POST", "/v1/connections/{id}/refresh")

  test("propagates a connectionInactive failure without swallowing it", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "messenger",
    })
    connectionServiceMocks.refresh.mockRejectedValueOnce(
      new MockChatbotXException(
        "This connection is not active.",
        "connectionInactive",
      ),
    )

    await expect(
      procedure.handler?.({ context, input: { id: "conn-1" } }),
    ).rejects.toThrow("This connection is not active.")
  })
})

describe("POST /v1/connections", () => {
  const procedure = findProcedure("POST", "/v1/connections")

  test("connects a credential-strategy provider immediately and returns connection, session: null", async () => {
    connectionServiceMocks.connectFromCredentials.mockResolvedValueOnce({
      id: "conn-1",
    })

    const result = await procedure.handler?.({
      context,
      input: { provider: "claude", config: { apiKey: "sk-live" } },
    })

    expect(connectionServiceMocks.connectFromCredentials).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })
    expect(result).toEqual({
      connection: { id: "conn-1", resource: true },
      session: null,
      secret: null,
    })
    expect(connectionServiceMocks.startSession).not.toHaveBeenCalled()
  })

  test("creates a webchat immediately through the self-serve connector", async () => {
    connectionServiceMocks.connectSelfServeChannel.mockResolvedValueOnce({
      connection: { id: "conn-webchat" },
      secret: null,
    })

    const result = await procedure.handler?.({
      context,
      input: {
        provider: "webchat",
        config: { name: "Support", authorizedDomains: ["example.com"] },
      },
    })

    expect(connectionServiceMocks.connectSelfServeChannel).toHaveBeenCalledWith(
      {
        workspaceId: "workspace-1",
        provider: "webchat",
        config: { name: "Support", authorizedDomains: ["example.com"] },
        actor: { actorTokenId: "token-1" },
      },
    )
    expect(result).toEqual({
      connection: { id: "conn-webchat", resource: true },
      session: null,
      secret: null,
    })
  })

  test("returns the API channel token exactly once in the connect envelope", async () => {
    connectionServiceMocks.connectSelfServeChannel.mockResolvedValueOnce({
      connection: { id: "conn-api" },
      secret: { kind: "api_channel_token", token: "cbx_api_token" },
    })

    const result = await procedure.handler?.({
      context,
      input: { provider: "api", config: { name: "Orders" } },
    })

    expect(result).toEqual({
      connection: { id: "conn-api", resource: true },
      session: null,
      secret: { kind: "api_channel_token", token: "cbx_api_token" },
    })
  })

  test("starts an OAuth session and returns connection: null, session", async () => {
    mocks.resolveChannelPolicy.mockResolvedValueOnce({
      ownerId: "owner-1",
      creatable: ["messenger"],
      visibleChannels: ["messenger"],
    })
    mocks.resolveOAuthCredential.mockResolvedValueOnce({
      credential: { clientId: "id" },
      callbackUrl: "https://app.example.test/integrations/messenger/callback",
    })
    connectionServiceMocks.startSession.mockResolvedValueOnce({
      session: { id: "session-1" },
    })

    const result = await procedure.handler?.({
      context,
      input: { provider: "messenger" },
    })

    expect(connectionServiceMocks.startSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        provider: "messenger",
        purpose: "connect",
        actorTokenId: "token-1",
        platformOwnerId: "owner-1",
        // The returned URL is meant to be handed to whoever consents.
        bindToBrowser: false,
      }),
    )
    expect(result).toEqual({
      connection: null,
      session: { id: "session-1", sessionResource: true },
      secret: null,
    })
  })

  test("an account token starts the session as its user, never with the synthetic token id (FK to WorkspaceApiToken)", async () => {
    mocks.resolveChannelPolicy.mockResolvedValueOnce({
      ownerId: "owner-1",
      creatable: ["messenger"],
      visibleChannels: ["messenger"],
    })
    mocks.resolveOAuthCredential.mockResolvedValueOnce({
      credential: { clientId: "id" },
      callbackUrl: "https://app.example.test/integrations/messenger/callback",
    })
    connectionServiceMocks.startSession.mockResolvedValueOnce({
      session: { id: "session-1" },
    })

    await procedure.handler?.({
      context: {
        ...context,
        apiToken: { id: "account:9", kind: "account" },
        accountToken: { id: "9", userId: "user-5" },
      },
      input: { provider: "messenger" },
    })

    const [call] = connectionServiceMocks.startSession.mock.calls.at(-1) ?? []
    expect(call).toMatchObject({ actorUserId: "user-5" })
    expect(call).not.toHaveProperty("actorTokenId")
  })

  test("throws channelHidden when the channel is outside the tenant's visibleChannels policy", async () => {
    mocks.resolveChannelPolicy.mockResolvedValueOnce({
      ownerId: "owner-1",
      creatable: [],
      visibleChannels: [],
    })

    await expect(
      procedure.handler?.({ context, input: { provider: "messenger" } }),
    ).rejects.toMatchObject({ code: "channelHidden" })
    expect(connectionServiceMocks.startSession).not.toHaveBeenCalled()
  })

  test("does not hide a channel that is grandfathered into visibleChannels despite an empty creatable set (an already-connected channel stays connectable)", async () => {
    mocks.resolveChannelPolicy.mockResolvedValueOnce({
      ownerId: "owner-1",
      creatable: [],
      visibleChannels: ["messenger"],
    })
    mocks.resolveOAuthCredential.mockResolvedValueOnce({
      credential: {},
      callbackUrl: "https://app.example.test/callback",
    })
    connectionServiceMocks.startSession.mockResolvedValueOnce({
      session: { id: "session-1" },
    })

    const result = await procedure.handler?.({
      context,
      input: { provider: "messenger" },
    })

    expect(result).toEqual({
      connection: null,
      session: { id: "session-1", sessionResource: true },
      secret: null,
    })
  })
})

describe("POST /v1/connections/{id}/reconnect", () => {
  const procedure = findProcedure("POST", "/v1/connections/{id}/reconnect")

  test("throws notFound when the connection does not exist", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce(undefined)
    await expect(
      procedure.handler?.({ context, input: { id: "missing" } }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("starts a reconnect session for the connection's own provider", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "zalo",
    })
    mocks.resolveOAuthCredential.mockResolvedValueOnce({
      credential: { appId: "id" },
      callbackUrl: "https://app.example.test/integrations/zalo/callback",
    })
    connectionServiceMocks.reconnect.mockResolvedValueOnce({
      session: { id: "session-2" },
    })

    const result = await procedure.handler?.({
      context,
      input: { id: "conn-1" },
    })

    expect(connectionServiceMocks.reconnect).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        workspaceId: "workspace-1",
        actorTokenId: "token-1",
        platformOwnerId: "owner-1",
        bindToBrowser: false,
      }),
    )
    expect(result).toEqual({
      connection: null,
      session: { id: "session-2", sessionResource: true },
      secret: null,
    })
  })
})

describe("PUT /v1/connections/{id}", () => {
  const procedure = findProcedure("PUT", "/v1/connections/{id}")

  test("throws notFound when the connection does not exist in this workspace", async () => {
    await expect(
      procedure.handler?.({
        context,
        input: { id: "missing", displayName: "New name" },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("renames the connection scoped to the token's workspace", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "claude",
    })
    mocks.updateDisplayName.mockResolvedValueOnce({ id: "conn-1" })

    const result = await procedure.handler?.({
      context,
      input: { id: "conn-1", displayName: "New name" },
    })

    expect(mocks.updateDisplayName).toHaveBeenCalledWith({
      id: "conn-1",
      workspaceId: "workspace-1",
      displayName: "New name",
    })
    expect(result).toEqual({ id: "conn-1", resource: true })
  })
})

describe("GET /v1/connect-sessions/{id}", () => {
  const procedure = () => findProcedure("GET", "/v1/connect-sessions/{id}")

  test("throws notFound when the session does not exist in this workspace", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce(undefined)
    await expect(
      procedure().handler?.({ context, input: { id: "missing" } }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("returns the session resource scoped to the token's workspace", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce({ id: "session-1" })
    const result = await procedure().handler?.({
      context,
      input: { id: "session-1" },
    })
    expect(mocks.findSessionByIdForWorkspace).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual({ id: "session-1", sessionResource: true })
  })
})

describe("connect session target documentation", () => {
  test("the session description tells agents to pick selectable targets and to cancel and re-authorize when none is selectable", () => {
    const description =
      findProcedure("GET", "/v1/connect-sessions/{id}").route.description ?? ""
    expect(description).toContain("selectable: true")
    expect(description).toContain("disabledReason")
    expect(description).toContain("connectSessions.cancel")
    expect(description).toContain("connections.create")
    expect(description).toContain("connections.reconnect")
  })

  test("disabledReason stays an optional string and documents the known values", () => {
    const field = connectSessionTargetSchema.shape.disabledReason
    expect(field.safeParse(undefined).success).toBe(true)
    expect(field.safeParse("someFutureReason").success).toBe(true)
    for (const reason of connectionCandidateUnavailableReasons) {
      expect(field.description).toContain(reason)
    }
  })
})

describe("POST /v1/connect-sessions/{id}/targets", () => {
  const procedure = () =>
    findProcedure("POST", "/v1/connect-sessions/{id}/targets")

  test("throws notFound before calling connectTargets when the session does not exist", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce(undefined)
    await expect(
      procedure().handler?.({
        context,
        input: { id: "missing", targetIds: ["page-1"] },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(connectionServiceMocks.connectTargets).not.toHaveBeenCalled()
  })

  test("delegates to connectionService.connectTargets and maps the envelope", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce({
      id: "session-1",
      provider: "messenger",
    })
    connectionServiceMocks.connectTargets.mockResolvedValueOnce({
      session: { id: "session-1" },
      connections: [{ id: "conn-1" }],
      outcomes: [
        { targetId: "page-1", status: "connected", connectionId: "conn-1" },
      ],
    })

    const result = await procedure().handler?.({
      context,
      input: { id: "session-1", targetIds: ["page-1"] },
    })

    expect(connectionServiceMocks.connectTargets).toHaveBeenCalledWith({
      sessionId: "session-1",
      workspaceId: "workspace-1",
      targetIds: ["page-1"],
    })
    expect(result).toEqual({
      session: { id: "session-1", sessionResource: true },
      connections: [{ id: "conn-1", resource: true }],
      outcomes: [
        { targetId: "page-1", status: "connected", connectionId: "conn-1" },
      ],
    })
  })
})

describe("DELETE /v1/connect-sessions/{id}", () => {
  const procedure = () => findProcedure("DELETE", "/v1/connect-sessions/{id}")

  test("throws notFound before calling cancel when the session does not exist", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce(undefined)
    await expect(
      procedure().handler?.({ context, input: { id: "missing" } }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.cancelSession).not.toHaveBeenCalled()
  })

  test("delegates to connectSessionService.cancel scoped to the token's workspace", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce({
      id: "session-1",
      provider: "messenger",
    })
    mocks.cancelSession.mockResolvedValueOnce({ id: "session-1" })
    const result = await procedure().handler?.({
      context,
      input: { id: "session-1" },
    })
    expect(mocks.cancelSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual({ id: "session-1", sessionResource: true })
  })
})

describe("public connections API rejects the dedicated-only voice provider", () => {
  test("DELETE /v1/connections/{id} rejects a voice connection", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "voice",
    })
    await expect(
      findProcedure("DELETE", "/v1/connections/{id}").handler?.({
        context,
        input: { id: "conn-1" },
      }),
    ).rejects.toMatchObject({ code: "connectionProviderDedicatedOnly" })
    expect(connectionServiceMocks.disconnect).not.toHaveBeenCalled()
  })

  test("POST /v1/connections rejects voice before any connect work", async () => {
    await expect(
      findProcedure("POST", "/v1/connections").handler?.({
        context,
        input: { provider: "voice", config: {} },
      }),
    ).rejects.toMatchObject({ code: "connectionProviderDedicatedOnly" })
    expect(connectionServiceMocks.connectFromCredentials).not.toHaveBeenCalled()
  })
})

describe("public connections API rejects the dedicated-only googleAds provider", () => {
  const rejected = { code: "connectionProviderDedicatedOnly" }

  test("POST /v1/connections rejects googleAds before any connect work", async () => {
    await expect(
      findProcedure("POST", "/v1/connections").handler?.({
        context,
        input: { provider: "googleAds", config: {} },
      }),
    ).rejects.toMatchObject(rejected)
    expect(connectionServiceMocks.startSession).not.toHaveBeenCalled()
    expect(connectionServiceMocks.connectFromCredentials).not.toHaveBeenCalled()
  })

  test("POST /v1/connections/{id}/reconnect rejects a googleAds connection", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "googleAds",
    })
    await expect(
      findProcedure("POST", "/v1/connections/{id}/reconnect").handler?.({
        context,
        input: { id: "conn-1" },
      }),
    ).rejects.toMatchObject(rejected)
    expect(connectionServiceMocks.reconnect).not.toHaveBeenCalled()
  })

  test("PUT /v1/connections/{id} rejects a googleAds connection", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "googleAds",
    })
    await expect(
      findProcedure("PUT", "/v1/connections/{id}").handler?.({
        context,
        input: { id: "conn-1", displayName: "x" },
      }),
    ).rejects.toMatchObject(rejected)
    expect(mocks.updateDisplayName).not.toHaveBeenCalled()
  })

  test("POST /v1/connections/{id}/refresh rejects a googleAds connection", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "googleAds",
    })
    await expect(
      findProcedure("POST", "/v1/connections/{id}/refresh").handler?.({
        context,
        input: { id: "conn-1" },
      }),
    ).rejects.toMatchObject(rejected)
    expect(connectionServiceMocks.refresh).not.toHaveBeenCalled()
  })

  test("DELETE /v1/connections/{id} rejects a googleAds connection", async () => {
    mocks.getForWorkspace.mockResolvedValueOnce({
      id: "conn-1",
      provider: "googleAds",
    })
    await expect(
      findProcedure("DELETE", "/v1/connections/{id}").handler?.({
        context,
        input: { id: "conn-1" },
      }),
    ).rejects.toMatchObject(rejected)
    expect(connectionServiceMocks.disconnect).not.toHaveBeenCalled()
  })

  test("POST /v1/connect-sessions/{id}/targets rejects a googleAds session", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce({
      id: "session-1",
      provider: "googleAds",
    })
    await expect(
      findProcedure("POST", "/v1/connect-sessions/{id}/targets").handler?.({
        context,
        input: { id: "session-1", targetIds: ["t"] },
      }),
    ).rejects.toMatchObject(rejected)
    expect(connectionServiceMocks.connectTargets).not.toHaveBeenCalled()
  })

  test("DELETE /v1/connect-sessions/{id} rejects a googleAds session", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValueOnce({
      id: "session-1",
      provider: "googleAds",
    })
    await expect(
      findProcedure("DELETE", "/v1/connect-sessions/{id}").handler?.({
        context,
        input: { id: "session-1" },
      }),
    ).rejects.toMatchObject(rejected)
    expect(mocks.cancelSession).not.toHaveBeenCalled()
  })
})

test.each([
  "GET",
  "DELETE",
])("%s hides dedicated WhatsApp sessions", async (method) => {
  mocks.findSessionByIdForWorkspace.mockResolvedValueOnce({
    id: "session-1",
    provider: "whatsapp",
  })
  await expect(
    findProcedure(method, "/v1/connect-sessions/{id}").handler?.({
      context,
      input: { id: "session-1" },
    }),
  ).rejects.toMatchObject({ code: "notFound" })
  expect(mocks.cancelSession).not.toHaveBeenCalled()
})
