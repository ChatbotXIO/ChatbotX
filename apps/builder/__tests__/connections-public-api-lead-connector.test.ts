// @vitest-environment node

/**
 * The public connections API driving a LeadConnector connection from `create`
 * to `disconnect`. The procedures, their token middleware and output schemas,
 * the engine and the provider are all real; only HTTP, the repositories, the
 * satellite row, the lock and the transaction are replaced. Separate from
 * `connections-public-api.test.ts`, which mocks the engine for its whole file.
 */

import type * as DatabaseClientModule from "@chatbotx.io/database/client"
import type * as RepositoriesModule from "@chatbotx.io/database/repositories"
import type { AuthValue } from "@chatbotx.io/sdk"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type Row = Record<string, unknown>

const state = vi.hoisted(() => ({
  connections: new Map<string, Record<string, unknown>>(),
  satellites: new Map<string, { workspaceId: string; auth: unknown }>(),
  sessions: new Map<string, Record<string, unknown>>(),
  nextId: 1000,
}))

const connectionRepository = vi.hoisted(() => {
  const all = () => [...state.connections.values()]
  const find = (match: (row: Record<string, unknown>) => boolean) =>
    all().find(match)
  const update = (id: string, values: Record<string, unknown>) => {
    const row = state.connections.get(id)
    if (!row) {
      return
    }
    const updated = { ...row, ...values, updatedAt: new Date() }
    state.connections.set(id, updated)
    return updated
  }
  return {
    findByIdForWorkspace: vi.fn(
      async (input: { id: string; workspaceId: string }) =>
        find(
          (row) => row.id === input.id && row.workspaceId === input.workspaceId,
        ),
    ),
    findByProviderSourceId: vi.fn(
      async (input: {
        workspaceId: string
        provider: string
        sourceId: string
      }) =>
        find(
          (row) =>
            row.workspaceId === input.workspaceId &&
            row.provider === input.provider &&
            row.sourceId === input.sourceId,
        ),
    ),
    findByProviderAndSourceIdsAnyWorkspace: vi.fn(
      async (input: { provider: string; sourceIds: string[] }) =>
        all().filter(
          (row) =>
            row.provider === input.provider &&
            input.sourceIds.includes(row.sourceId as string),
        ),
    ),
    findById: vi.fn(async (input: { id: string }) =>
      state.connections.get(input.id),
    ),
    findByIdForUpdateById: vi.fn(async (input: { id: string }) =>
      state.connections.get(input.id),
    ),
    insert: vi.fn(async (values: Record<string, unknown>) => {
      await Promise.resolve()
      const id = String(state.nextId++)
      const row = {
        channel: null,
        statusReason: null,
        inboxId: null,
        lastError: null,
        authExpiresAt: null,
        connectedAt: null,
        disconnectedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...values,
        id,
      }
      state.connections.set(id, row)
      return row
    }),
    update: vi.fn(
      async (input: { id: string; values: Record<string, unknown> }) =>
        update(input.id, input.values),
    ),
  }
})

const updateSession = (id: string, values: Row) => {
  const updated = { ...state.sessions.get(id), ...values }
  state.sessions.set(id, updated)
  return updated
}

const sessionRepository = vi.hoisted(() => ({
  countActiveByWorkspaceId: vi.fn(),
  insert: vi.fn(),
  findByStateNonceHash: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  findById: vi.fn(),
  updateWhereStatusIn: vi.fn(),
  claimTarget: vi.fn(),
  releaseTarget: vi.fn(),
  appendResults: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const actual = await importOriginal<typeof RepositoriesModule>()
  return {
    ...actual,
    connectionRepository: {
      ...actual.connectionRepository,
      ...connectionRepository,
    },
    connectSessionRepository: {
      ...actual.connectSessionRepository,
      ...sessionRepository,
    },
    userRepository: {
      ...actual.userRepository,
      recordConnectionAuthorization: vi.fn(async () => undefined),
    },
  }
})

vi.mock("@chatbotx.io/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof DatabaseClientModule>()),
  db: { transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({}) },
}))

vi.mock("@chatbotx.io/business/audit", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dispatchAuditRecordSafely: vi.fn(async () => undefined),
  auditService: { record: vi.fn(async () => true) },
}))
vi.mock("@/lib/workspace/resolve-lead-connector-name", () => ({
  resolveLeadConnectorName: async () => "Acme CRM",
}))
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found")
  },
  redirect: (target: string) => target,
}))
vi.mock("@/env", () => ({ isCloud: () => false, env: {} }))
vi.mock("@/lib/oauth-broker", () => ({
  getBrokerOrigin: () => "https://broker.example.com",
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: async (_credential: unknown, path: string) =>
    `https://broker.example.com${path}`,
}))
vi.mock("@/lib/oauth-referer", () => ({
  resolveRelayTarget: async () => null,
  sanitizeReferer: async (referer: string) => referer,
  sanitizeOptionalReturnUrl: async (url: string | undefined) => url,
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: async () => "401",
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: async () => undefined,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUser: vi.fn(),
  getCurrentUserId: async () => null,
}))
// An API session is not bound to a browser: whoever gets the URL has no cookie.
vi.mock("@/lib/connect-session-browser-binding", () => ({
  readConnectSessionBindingSecret: async () => undefined,
}))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const logged = vi.hoisted(() => [] as unknown[])
vi.mock("@chatbotx.io/logger", () => {
  const record = (...args: unknown[]) => {
    const [first, ...rest] = args
    logged.push(first, ...rest)
    // An Error serializes as `{}`: follow its message, stack and causes.
    let err: unknown = (first as { err?: unknown } | undefined)?.err
    while (err instanceof Error) {
      logged.push(err.message, err.stack, { ...err })
      err = err.cause
    }
    logged.push(err)
  }
  const logger = {
    debug: record,
    info: record,
    warn: record,
    error: record,
    child: () => logger,
  }
  return { default: logger, logger, getChildLogger: () => logger }
})

// The callback also serves every other provider; none of these run here.
vi.mock("@/features/integration-messenger/actions/reconnect-callback", () => ({
  reconnectMessengerHandler: vi.fn(),
}))
vi.mock("@/features/integration-threads/actions/reconnect-callback", () => ({
  reconnectThreadsHandler: vi.fn(),
}))
vi.mock("@/features/integration-instagram/actions/reconnect-callback", () => ({
  reconnectInstagramHandler: vi.fn(),
  reconnectInstagramFacebookHandler: vi.fn(),
}))
vi.mock("@/features/integration-tiktok/actions/connect.action", () => ({
  connectTiktokHandler: vi.fn(),
}))
vi.mock("@/features/integration-zalo/actions/connect-zalo.action", () => ({
  connectZaloHandler: vi.fn(),
}))
vi.mock("@/features/integration-zalo/actions/reconnect-callback", () => ({
  reconnectZaloHandler: vi.fn(),
}))
vi.mock("../src/app/integrations/[...integration]/webhook", () => ({
  handleWebhook: vi.fn(),
}))

const { call } = await import("@orpc/server")
const {
  platformCredentialService,
  userQuotaService,
  workspaceApiTokenService,
  workspaceMemberService,
  workspaceService,
} = await import("@chatbotx.io/business")
const { CONNECTION_REGISTRY } = await import("@chatbotx.io/connections")
const { distributedLock } = await import("@chatbotx.io/redis")
const { connectionsPublicRouter, connectSessionsPublicRouter } = await import(
  "../src/features/connections/api/public"
)
const { connectLinksPublicRouter } = await import(
  "../src/features/connect-links/api/public"
)
const { GET } = await import("../src/app/integrations/[...integration]/route")

const WORKSPACE = "101"
const CREDENTIAL = {
  clientId: "app123-key456",
  clientSecret: "super-client-secret",
}
const SCOPES =
  "contacts.readonly contacts.write opportunities.readonly opportunities.write oauth.readonly oauth.write locations.readonly"
const SECRETS = [
  "agency-access",
  "agency-refresh",
  "sub-access",
  "sub-refresh",
  "new-access",
  "new-refresh",
  CREDENTIAL.clientSecret,
]
const UNINSTALL = "DELETE /marketplace/app/app123/installations"
const CREDENTIAL_KEYS =
  /"(auth|encryptedAuth|tokens|accessToken|refreshToken|clientSecret)"/
const VENDOR_NAME = /high\s?level/i

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

let calls: { key: string; body: string }[] = []
let uninstallStatus = 200
let locationTokenStatus = 201
/** A failure body that repeats the tokens, as the real endpoints can. */
const echoedTokens = {
  message: "failed for sub-access and agency-access",
  accessToken: "sub-access",
  refreshToken: "sub-refresh",
}
const respond = (key: string, body: string): Response => {
  switch (key) {
    case "POST /oauth/token":
      return new URLSearchParams(body).get("grant_type") === "refresh_token"
        ? json({
            access_token: "new-access",
            refresh_token: "new-refresh",
            expires_in: 86_400,
            scope: SCOPES,
          })
        : json({
            access_token: "agency-access",
            refresh_token: "agency-refresh",
            expires_in: 86_400,
            scope: SCOPES,
            userType: "Company",
            companyId: "comp1",
          })
    case "GET /oauth/installed-locations":
      return json({
        items: [{ _id: "loc1", installedAt: new Date().toISOString() }],
        pagination: { hasNextPage: false },
      })
    case "POST /oauth/location-token":
      if (locationTokenStatus !== 201) {
        return json(echoedTokens, locationTokenStatus)
      }
      return json(
        {
          access_token: "sub-access",
          refresh_token: "sub-refresh",
          expires_in: 86_400,
          scope: SCOPES,
        },
        201,
      )
    case "GET /locations/loc1":
      return json({ location: { name: "Main account" } })
    case UNINSTALL:
      return uninstallStatus === 200
        ? json({ success: true })
        : json(echoedTokens, uninstallStatus)
    default:
      throw new Error(`Unexpected request: ${key}`)
  }
}

const context = () => ({
  context: {
    headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
  },
})

/** What an API client receives: never a credential, under any key. */
const expectNoSecrets = (response: unknown) => {
  const text = JSON.stringify(response)
  expect(text).not.toMatch(CREDENTIAL_KEYS)
  for (const secret of SECRETS) {
    expect(text).not.toContain(secret)
    expect(JSON.stringify(logged)).not.toContain(secret)
  }
}

const createSession = async () => {
  const response = await call(
    connectionsPublicRouter.create,
    { provider: "leadConnector" },
    context(),
  )
  expectNoSecrets(response)
  const { session } = response
  if (session?.nextAction?.type !== "open_url") {
    throw new Error("expected an approval URL")
  }
  return { session, url: new URL(session.nextAction.url) }
}

/** `create`, then the person approving in their browser. */
const connect = async () => {
  const { session, url } = await createSession()
  const query = new URLSearchParams({
    code: "code-1",
    state: url.searchParams.get("state") ?? "",
  })
  const redirect = await GET(
    {
      url: `https://app.example.com/integrations/crm/callback?${query}`,
      headers: new Headers({
        "x-forwarded-host": "app.example.com",
        "x-forwarded-proto": "https",
      }),
    } as never,
    { params: Promise.resolve({ integration: ["crm", "callback"] }) } as never,
  )
  expectNoSecrets(redirect)
  const finished = await call(
    connectSessionsPublicRouter.get,
    { id: session.id },
    context(),
  )
  expectNoSecrets(finished)
  return finished
}

const connected = async () => {
  const session = await connect()
  const [id] = session.connectionIds
  if (!id) {
    throw new Error("expected a connection")
  }
  return id
}

const storedAuth = () =>
  [...state.satellites.values()][0]?.auth as
    | Extract<AuthValue, { authType: "oauth2" }>
    | undefined

const expireAccessToken = () => {
  const auth = storedAuth()
  if (auth) {
    auth.tokens.expiresAt = new Date(Date.now() - 1000).toISOString()
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.connections = new Map()
  state.satellites = new Map()
  state.sessions = new Map()
  calls = []
  logged.length = 0
  uninstallStatus = 200
  locationTokenStatus = 201

  vi.stubGlobal("fetch", async (request: Request) => {
    const key = `${request.method} ${new URL(request.url).pathname}`
    const body = await request.clone().text()
    calls.push({ key, body })
    return respond(key, body)
  })

  vi.spyOn(
    workspaceApiTokenService,
    "findWorkspaceByTokenHash",
  ).mockResolvedValue({
    workspace: { id: WORKSPACE, ownerId: "401" },
    apiToken: { id: "501", permission: "full", scopes: null },
  } as never)
  vi.spyOn(userQuotaService, "getAccessState").mockResolvedValue({
    blocked: false,
  } as never)
  vi.spyOn(workspaceService, "findById").mockResolvedValue({
    id: WORKSPACE,
    ownerId: "401",
  } as never)
  vi.spyOn(
    workspaceMemberService,
    "findOwnerUserIdByWorkspaceId",
  ).mockResolvedValue("401")
  vi.spyOn(platformCredentialService, "resolveForOwner").mockResolvedValue({
    config: CREDENTIAL,
    userId: null,
  } as never)
  vi.spyOn(distributedLock, "runExclusive").mockImplementation(
    async (input: { fn: () => Promise<unknown> }) =>
      (await input.fn()) as never,
  )

  sessionRepository.countActiveByWorkspaceId.mockResolvedValue(0)
  sessionRepository.insert.mockImplementation(async (values: Row) => {
    await Promise.resolve()
    const row = {
      createdAt: new Date(),
      errorCode: null,
      encryptedAuth: null,
      consumedAt: null,
      targets: [],
      results: [],
      resultConnectionIds: [],
      targetClaims: {},
      ...values,
    }
    state.sessions.set(values.id as string, row)
    return row
  })
  const byId = async (input: { id: string }) => state.sessions.get(input.id)
  sessionRepository.findById.mockImplementation(byId)
  sessionRepository.findByIdForWorkspace.mockImplementation(byId)
  sessionRepository.findByStateNonceHash.mockImplementation(
    async (input: { stateNonceHash: string }) =>
      [...state.sessions.values()].find(
        (row) => row.stateNonceHash === input.stateNonceHash,
      ),
  )
  sessionRepository.updateWhereStatusIn.mockImplementation(
    async (input: { id: string; statuses: string[]; values: Row }) => {
      await Promise.resolve()
      const row = state.sessions.get(input.id)
      return row && input.statuses.includes(row.status as string)
        ? updateSession(input.id, input.values)
        : undefined
    },
  )
  sessionRepository.claimTarget.mockResolvedValue(true)
  sessionRepository.appendResults.mockImplementation(
    async (input: {
      id: string
      results: unknown[]
      resultConnectionIds: string[]
    }) =>
      updateSession(input.id, {
        results: input.results,
        resultConnectionIds: input.resultConnectionIds,
        status: "completed",
        encryptedAuth: null,
      }),
  )

  const store = CONNECTION_REGISTRY.leadConnector?.store
  if (!store) {
    throw new Error("leadConnector has no store")
  }
  vi.spyOn(store, "insertRow").mockImplementation(async (input) => {
    await Promise.resolve()
    const integrationId = `int-${state.nextId++}`
    state.satellites.set(integrationId, {
      workspaceId: input.workspaceId,
      auth: input.auth,
    })
    return { id: `sat-${integrationId}`, integrationId }
  })
  vi.spyOn(store, "loadAuthByForeignKey").mockImplementation(
    async (integrationId) =>
      structuredClone(state.satellites.get(integrationId)?.auth) as AuthValue,
  )
  vi.spyOn(store, "saveAuthByForeignKey").mockImplementation(
    async (integrationId, workspaceId, auth: AuthValue) => {
      await Promise.resolve()
      state.satellites.set(integrationId, { workspaceId, auth })
      return true
    },
  )
  vi.spyOn(store, "deleteRowByForeignKey").mockImplementation(
    async (integrationId) => {
      await Promise.resolve()
      state.satellites.delete(integrationId)
      // It deletes the parent Integration row, which the foreign keys cascade
      // to the Connection and to the sessions reconnecting it.
      for (const [id, row] of state.connections) {
        if (row.integrationId === integrationId) {
          state.connections.delete(id)
          for (const [sessionId, session] of state.sessions) {
            if (session.targetConnectionId === id) {
              state.sessions.delete(sessionId)
            }
          }
        }
      }
    },
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("public connections API: LeadConnector", () => {
  test("create returns the approval URL with the crm return address", async () => {
    const { session, url } = await createSession()

    expect(session.status).toBe("pending")
    expect(url.origin).toBe("https://marketplace.leadconnectorhq.com")
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://broker.example.com/integrations/crm/callback",
    )
    expect(url.searchParams.get("client_id")).toBe(CREDENTIAL.clientId)
    expect(url.searchParams.get("scope")).toBe(SCOPES)
    expect(calls).toHaveLength(0)
  })

  test("the approved session completes and get returns the connection", async () => {
    const session = await connect()
    expect(session).toMatchObject({ status: "completed", errorCode: null })

    const connection = await call(
      connectionsPublicRouter.get,
      { id: session.connectionIds[0] ?? "" },
      context(),
    )

    expect(connection).toMatchObject({
      provider: "leadConnector",
      kind: "integration",
      sourceId: "loc1",
      displayName: "Main account",
      status: "connected",
      strategy: "oauth_redirect",
      capabilities: {
        refreshable: true,
        verifiable: true,
        multiAccount: false,
      },
    })
    expectNoSecrets(connection)
  })

  test("verify refreshes an expired token before checking", async () => {
    const id = await connected()
    expireAccessToken()
    calls = []

    const connection = await call(
      connectionsPublicRouter.verify,
      { id },
      context(),
    )

    expect(connection.status).toBe("connected")
    expect(calls.map((request) => request.key)).toEqual([
      "POST /oauth/token",
      "GET /locations/loc1",
    ])
    expect(storedAuth()?.tokens.refreshToken).toBe("new-refresh")
    expectNoSecrets(connection)
  })

  test("refresh rotates the token pair", async () => {
    const id = await connected()
    calls = []

    const connection = await call(
      connectionsPublicRouter.refresh,
      { id },
      context(),
    )

    expect(connection.status).toBe("connected")
    expect(calls.map((request) => request.key)).toEqual(["POST /oauth/token"])
    expect(storedAuth()?.tokens.accessToken).toBe("new-access")
    expectNoSecrets(connection)
  })

  test("disconnect removes the app from the account and our tokens", async () => {
    const id = await connected()
    calls = []

    const connection = await call(
      connectionsPublicRouter.disconnect,
      { id },
      context(),
    )

    expect(connection).toMatchObject({
      status: "disconnected",
      lastError: null,
    })
    expect(calls.map((request) => request.key)).toEqual([UNINSTALL])
    expect(JSON.parse(calls[0]?.body ?? "{}").locationId).toBe("loc1")
    expect(state.satellites.size).toBe(0)
    expectNoSecrets(connection)
    await expect(
      call(connectionsPublicRouter.get, { id }, context()),
    ).rejects.toMatchObject({ status: 404 })
  })

  test("disconnect keeps the app for another workspace, which is not a failure", async () => {
    const id = await connected()
    state.connections.set("other", {
      ...state.connections.get(id),
      id: "other",
      workspaceId: "770",
      integrationId: "int-other",
    })
    calls = []

    const connection = await call(
      connectionsPublicRouter.disconnect,
      { id },
      context(),
    )

    expect(connection).toMatchObject({
      status: "disconnected",
      lastError: null,
    })
    expect(calls).toHaveLength(0)
    expect([...state.connections.keys()]).toEqual(["other"])
  })

  test("disconnect still completes, and reports, when the app cannot be removed", async () => {
    const id = await connected()
    uninstallStatus = 500
    calls = []

    const connection = await call(
      connectionsPublicRouter.disconnect,
      { id },
      context(),
    )

    // The row is gone, so this response is the only place that can say it.
    expect(connection).toMatchObject({
      status: "disconnected",
      lastError: expect.any(String),
    })
    expect(calls.map((request) => request.key)).toEqual([UNINSTALL])
    expect(state.satellites.size).toBe(0)
    expectNoSecrets(connection)
    await expect(
      call(connectionsPublicRouter.get, { id }, context()),
    ).rejects.toMatchObject({ status: 404 })
  })

  test("a failed sign-in ends the session without leaking what came back", async () => {
    locationTokenStatus = 400

    const session = await connect()

    expect(session).toMatchObject({
      status: "failed",
      errorCode: "exchange_failed",
      connectionIds: [],
    })
    expect(calls.map((request) => request.key)).toContain(
      "POST /oauth/location-token",
    )
    expect(state.connections.size).toBe(0)
  })
})

describe("public API descriptions of LeadConnector behaviour", () => {
  const descriptionOf = (procedure: {
    "~orpc": { route: { description?: string } }
  }) => procedure["~orpc"].route.description ?? ""

  test("verify says an expired token is refreshed first", () => {
    const description = descriptionOf(connectionsPublicRouter.verify)

    expect(description).not.toContain("without refreshing auth")
    expect(description).toContain("leadConnector")
    expect(description).toContain("refreshed first")
  })

  test("disconnect says the app is removed and where a failure is reported", () => {
    const description = descriptionOf(connectionsPublicRouter.disconnect)

    expect(description).toContain("`leadConnector`")
    expect(description).toContain("`lastError` in this response")
    expect(description).not.toContain("connections.get")
  })

  test("the session explains each coarse errorCode of a failed sign-in", () => {
    const description = descriptionOf(connectSessionsPublicRouter.get)

    for (const code of [
      "exchange_failed",
      "already_connected",
      "provider_denied",
      "expired",
    ]) {
      expect(description).toContain(`\`${code}\``)
    }
    expect(description).toContain("remove the app from it")
    expect(description).toContain(
      "could not be selected, or may already have the app",
    )
  })

  test("already_connected says how to free an account that cannot be chosen", () => {
    const description = descriptionOf(connectSessionsPublicRouter.get)
    const [, section] = description.split("`already_connected`")

    expect(section?.split("`provider_denied`")[0]).toContain(
      "cannot be chosen next time, remove the app from it in the CRM first",
    )
  })

  test("connect links say leadConnector is not offered", () => {
    const description = descriptionOf(connectLinksPublicRouter.create)

    expect(description).toContain("`leadConnector`")
    expect(description).toContain("connections.create")
  })

  test("none of them names the vendor", () => {
    for (const procedure of [
      ...Object.values(connectionsPublicRouter),
      ...Object.values(connectSessionsPublicRouter),
      ...Object.values(connectLinksPublicRouter),
    ]) {
      expect(descriptionOf(procedure)).not.toMatch(VENDOR_NAME)
    }
  })
})
