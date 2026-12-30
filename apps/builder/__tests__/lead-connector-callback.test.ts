// @vitest-environment node

/**
 * The whole LeadConnector sign-in, from the callback URL to the stored rows:
 * only HTTP, the repositories and the transaction are replaced.
 */

import type * as DatabaseClientModule from "@chatbotx.io/database/client"
import type * as RepositoriesModule from "@chatbotx.io/database/repositories"
import type {
  ConnectionModel,
  ConnectSessionModel,
} from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import type { AuthValue } from "@chatbotx.io/sdk"
import { browserMismatchPath } from "@chatbotx.io/utils/connection"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type Row = Record<string, unknown>

const state = vi.hoisted(() => ({
  connections: new Map<string, Record<string, unknown>>(),
  satellites: new Map<string, { workspaceId: string; auth: unknown }>(),
  sessions: new Map<string, Record<string, unknown>>(),
  /** The binding cookies this browser holds, by session id. */
  bindingCookies: new Map<string, string>(),
  nextId: 1000,
  inTransaction: false,
  /** The next transaction commits, then its caller sees an error. */
  failAfterCommit: false,
}))

const fakes = vi.hoisted(() => {
  const find = (match: (row: Record<string, unknown>) => boolean) =>
    [...state.connections.values()].find(match)
  return {
    recordAuthorization: vi.fn(async () => undefined),
    connectionRepository: {
      findByIdForWorkspace: vi.fn(
        async (input: { id: string; workspaceId: string }) =>
          find(
            (row) =>
              row.id === input.id && row.workspaceId === input.workspaceId,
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
          [...state.connections.values()]
            .filter(
              (row) =>
                row.provider === input.provider &&
                input.sourceIds.includes(row.sourceId as string),
            )
            // An active row first, as the repository orders them.
            .sort(
              (a, b) =>
                Number(b.status === "connected") -
                Number(a.status === "connected"),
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
        const row = { authExpiresAt: null, connectedAt: null, ...values, id }
        state.connections.set(id, row)
        return row
      }),
      update: vi.fn(
        async (input: { id: string; values: Record<string, unknown> }) => {
          await Promise.resolve()
          const row = state.connections.get(input.id)
          if (!row) {
            return
          }
          const updated = { ...row, ...input.values }
          state.connections.set(input.id, updated)
          return updated
        },
      ),
    },
  }
})

const updateSession = (id: string, values: Row) => {
  const updated = { ...state.sessions.get(id), ...values }
  state.sessions.set(id, updated)
  return updated
}

const sessionRepository = vi.hoisted(() => ({
  countActiveByWorkspaceId: vi.fn(async () => 0),
  insert: vi.fn(),
  findByStateNonceHash: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  findById: vi.fn(),
  updateWhereStatusIn: vi.fn(),
  claimTarget: vi.fn(),
  releaseTarget: vi.fn(),
  appendResults: vi.fn(),
  completeReconnect: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const actual = await importOriginal<typeof RepositoriesModule>()
  return {
    ...actual,
    connectionRepository: {
      ...actual.connectionRepository,
      ...fakes.connectionRepository,
    },
    connectSessionRepository: {
      ...actual.connectSessionRepository,
      ...sessionRepository,
    },
    userRepository: {
      ...actual.userRepository,
      recordConnectionAuthorization: fakes.recordAuthorization,
    },
  }
})

vi.mock("@chatbotx.io/database/client", async (importOriginal) => {
  const actual = await importOriginal<typeof DatabaseClientModule>()
  const transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    const connections = new Map(state.connections)
    const satellites = new Map(state.satellites)
    const sessions = new Map(state.sessions)
    state.inTransaction = true
    let result: unknown
    try {
      result = await fn({})
    } catch (err) {
      Object.assign(state, { connections, satellites, sessions })
      throw err
    } finally {
      state.inTransaction = false
    }
    if (state.failAfterCommit) {
      state.failAfterCommit = false
      throw new Error("connection lost after the commit")
    }
    return result
  }
  return { ...actual, db: { transaction } }
})

const auditRecord = vi.hoisted(() => vi.fn(async () => true))
vi.mock("@chatbotx.io/business/audit", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dispatchAuditRecordSafely: vi.fn(async () => undefined),
  auditService: { record: auditRecord },
}))
vi.mock("@chatbotx.io/business/ads-analytics/network-visibility", () => ({
  ADS_CONNECTION_TARGET_BY_PROVIDER: { googleAds: { kind: "googleAds" } },
  isAdsConnectionAllowed: () => Promise.resolve(true),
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
vi.mock("@/lib/oauth-referer", () => ({
  resolveRelayTarget: async () => null,
  sanitizeReferer: async (referer: string) => referer,
  sanitizeOptionalReturnUrl: async (url: string | undefined) => url,
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUser: vi.fn(),
  getCurrentUserId: async () => "301",
}))
vi.mock("@/lib/connect-session-browser-binding", () => ({
  readConnectSessionBindingSecret: async (sessionId: string) =>
    state.bindingCookies.get(sessionId),
}))

const logged = vi.hoisted(() => [] as unknown[])
vi.mock("@chatbotx.io/logger", () => {
  const record = (...args: unknown[]) => {
    const [first, ...rest] = args
    const err = (first as { err?: Error } | undefined)?.err
    logged.push(first, ...rest, err?.message, err?.stack)
  }
  const logger = {
    debug: record,
    info: record,
    warn: record,
    error: record,
    child: () => logger,
  }
  // `@chatbotx.io/redis` takes the default export.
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

const { DrizzleQueryError } = await import("@chatbotx.io/database/client")
const { platformCredentialService, workspaceService } = await import(
  "@chatbotx.io/business"
)
const { CONNECTION_REGISTRY, connectionService } = await import(
  "@chatbotx.io/connections"
)
const { GET } = await import("../src/app/integrations/[...integration]/route")

const WORKSPACE = "101"
const OTHER_WORKSPACE = "770077007700"
const USER = "301"
const RETURN_PATH = `/space/${WORKSPACE}/settings/integrations?tab=apps`
const RETURN_URL = `https://app.example.com${RETURN_PATH}`
const CREDENTIAL = {
  clientId: "app123-key456",
  clientSecret: "super-client-secret",
}
const CALLBACK_URL = "https://broker.example.com/integrations/crm/callback"
const SCOPES =
  "contacts.readonly contacts.write opportunities.readonly opportunities.write oauth.readonly oauth.write locations.readonly"

type Http = Record<string, () => Response>
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

const TOKEN = "POST /oauth/token"
const INSTALLED = "GET /oauth/installed-locations"
const LOCATION_TOKEN = "POST /oauth/location-token"
const UNINSTALL = "DELETE /marketplace/app/app123/installations"

/** A sign-in where the person approved `locationId`. */
const signIn = (locationId: string): Http => ({
  [TOKEN]: () =>
    json({
      access_token: "agency-access",
      refresh_token: "agency-refresh",
      expires_in: 86_400,
      scope: SCOPES,
      userType: "Company",
      companyId: "comp1",
    }),
  [INSTALLED]: () =>
    json({
      items: [{ _id: locationId, installedAt: new Date().toISOString() }],
      pagination: { hasNextPage: false },
    }),
  [LOCATION_TOKEN]: () =>
    json(
      {
        access_token: "sub-access",
        refresh_token: "sub-refresh",
        expires_in: 86_400,
        scope: SCOPES,
      },
      201,
    ),
  [`GET /locations/${locationId}`]: () =>
    json({ location: { name: `Name of ${locationId}` } }),
  [UNINSTALL]: () => json({ success: true }),
})

let calls: { key: string; body: string; inTransaction: boolean }[] = []
const mockHttp = (routes: Http) => {
  vi.stubGlobal("fetch", async (request: Request) => {
    const key = `${request.method} ${new URL(request.url).pathname}`
    calls.push({
      key,
      body: await request.clone().text(),
      inTransaction: state.inTransaction,
    })
    const respond = routes[key]
    if (!respond) {
      throw new Error(`Unexpected request: ${key}`)
    }
    return respond()
  })
}
const uninstalls = () => calls.filter((call) => call.key === UNINSTALL)

const seedConnection = (values: Partial<ConnectionModel>): string => {
  const id = String(state.nextId++)
  const integrationId = `int-${id}`
  state.connections.set(id, {
    id,
    workspaceId: WORKSPACE,
    provider: "leadConnector",
    kind: "integration",
    sourceId: "loc1",
    displayName: "Seeded",
    status: "connected",
    statusReason: null,
    inboxId: null,
    integrationId,
    connectedAt: new Date(Date.now() - 86_400_000),
    disconnectedAt: null,
    providerEventAt: null,
    lastError: null,
    ...values,
  })
  if (values.status !== "disconnected") {
    state.satellites.set(integrationId, {
      workspaceId: values.workspaceId ?? WORKSPACE,
      auth: { seeded: id },
    })
  }
  return id
}

const start = async (
  input: { reconnect?: string; actor?: "user" | "token" } = {},
) => {
  const isApiStart = input.actor === "token"
  const { session, nextAction, browserBindingSecret } =
    await connectionService.startSession({
      provider: "leadConnector",
      purpose: input.reconnect ? "reconnect" : "connect",
      credential: CREDENTIAL,
      callbackUrl: CALLBACK_URL,
      targetConnectionId: input.reconnect,
      platformOwnerId: "401",
      returnUrl: RETURN_PATH,
      workspaceId: WORKSPACE,
      // As the settings row does; an API caller hands the URL to anyone.
      bindToBrowser: !isApiStart,
      ...(isApiStart ? { actorTokenId: "501" } : { actorUserId: USER }),
    })
  if (nextAction.type !== "open_url") {
    throw new Error("expected an authorize URL")
  }
  if (browserBindingSecret) {
    state.bindingCookies.set(session.id, browserBindingSecret)
  }
  const authState = new URL(nextAction.url).searchParams.get("state") ?? ""
  return { id: session.id, authState }
}

const callback = (query: Record<string, string>, slug = "crm") => {
  const url = `https://app.example.com/integrations/${slug}/callback?${new URLSearchParams(query)}`
  return GET(
    {
      url,
      headers: new Headers({
        "x-forwarded-host": "app.example.com",
        "x-forwarded-proto": "https",
      }),
    } as never,
    {
      params: Promise.resolve({ integration: [slug, "callback"] }),
    } as never,
  ) as unknown as Promise<string>
}

const finish = async (session: { authState: string }) =>
  await callback({ code: "code-1", state: session.authState })

const sessionRow = (id: string) =>
  state.sessions.get(id) as unknown as ConnectSessionModel

const errorOf = (target: string) =>
  new URL(target).searchParams.get("connect_error")

const ownConnections = () =>
  [...state.connections.values()].filter((row) => row.workspaceId === WORKSPACE)

beforeEach(() => {
  state.connections = new Map()
  state.satellites = new Map()
  state.sessions = new Map()
  state.bindingCookies = new Map()
  state.failAfterCommit = false
  calls = []
  logged.length = 0
  auditRecord.mockClear()

  vi.spyOn(platformCredentialService, "resolveForOwner").mockResolvedValue({
    config: CREDENTIAL,
    userId: null,
  } as never)

  sessionRepository.countActiveByWorkspaceId.mockResolvedValue(0)
  sessionRepository.insert.mockImplementation(async (values: Row) => {
    await Promise.resolve()
    const row = {
      createdAt: new Date(),
      errorCode: null,
      encryptedAuth: null,
      consumedAt: null,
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
    async (input: {
      id: string
      statuses: string[]
      values: Row
      requireUnexpired?: boolean
    }) => {
      await Promise.resolve()
      const row = state.sessions.get(input.id)
      const isLive = (row?.expiresAt as Date | undefined) ?? new Date(0)
      if (
        !(row && input.statuses.includes(row.status as string)) ||
        (input.requireUnexpired && isLive.getTime() <= Date.now())
      ) {
        return
      }
      return updateSession(input.id, input.values)
    },
  )
  // Both only touch a session still waiting for its target, as in the SQL.
  sessionRepository.claimTarget.mockImplementation(
    async (input: {
      id: string
      targetId: string
      ownerToken: string
      leaseExpiresAt: Date
    }) => {
      await Promise.resolve()
      const row = sessionRow(input.id)
      if (
        row.status !== "awaiting_selection" ||
        row.targetClaims[input.targetId]
      ) {
        return false
      }
      updateSession(input.id, {
        targetClaims: {
          ...row.targetClaims,
          [input.targetId]: {
            ownerToken: input.ownerToken,
            expiresAt: input.leaseExpiresAt.toISOString(),
          },
        },
      })
      return true
    },
  )
  sessionRepository.releaseTarget.mockImplementation(
    async (input: { id: string; targetId: string; ownerToken: string }) => {
      await Promise.resolve()
      const row = sessionRow(input.id)
      const { [input.targetId]: claim, ...others } = row.targetClaims
      if (
        row.status === "awaiting_selection" &&
        claim?.ownerToken === input.ownerToken
      ) {
        updateSession(input.id, { targetClaims: others })
      }
    },
  )
  sessionRepository.appendResults.mockImplementation(
    async (input: {
      id: string
      results: { targetId: string; status: string }[]
      resultConnectionIds: string[]
    }) => {
      await Promise.resolve()
      const row = state.sessions.get(input.id) as Row & {
        targets: { id: string; selectable: boolean }[]
        results: { targetId: string; status: string }[]
        resultConnectionIds: string[]
      }
      if (row.status !== "awaiting_selection") {
        return
      }
      const results = [...row.results, ...input.results]
      const resolved = new Set(
        results
          .filter((r) => ["connected", "duplicated"].includes(r.status))
          .map((r) => r.targetId),
      )
      const isComplete = row.targets
        .filter((target) => target.selectable)
        .every((target) => resolved.has(target.id))
      return updateSession(input.id, {
        results,
        resultConnectionIds: [
          ...row.resultConnectionIds,
          ...input.resultConnectionIds,
        ],
        ...(isComplete ? { status: "completed", encryptedAuth: null } : {}),
      })
    },
  )
  sessionRepository.completeReconnect.mockImplementation(
    async (input: { id: string; result: { connectionId: string } }) =>
      updateSession(input.id, {
        status: "completed",
        results: [input.result],
        resultConnectionIds: [input.result.connectionId],
        encryptedAuth: null,
      }),
  )

  const store = CONNECTION_REGISTRY.leadConnector?.store
  if (store) {
    vi.spyOn(store, "insertRow").mockImplementation(async (input) => {
      await Promise.resolve()
      const taken = [...state.satellites.values()].some(
        (row) => row.workspaceId === input.workspaceId,
      )
      if (taken) {
        throw new DrizzleQueryError(
          "insert",
          [JSON.stringify(input.auth)],
          Object.assign(new Error("duplicate key"), {
            code: "23505",
            constraint: "IntegrationLeadConnector_workspaceId_key",
          }),
        )
      }
      const integrationId = `int-${state.nextId++}`
      state.satellites.set(integrationId, {
        workspaceId: input.workspaceId,
        auth: input.auth,
      })
      return { id: `sat-${integrationId}`, integrationId }
    })
    vi.spyOn(store, "saveAuthByForeignKey").mockImplementation(
      async (integrationId, workspaceId, auth: AuthValue) => {
        await Promise.resolve()
        if (!state.satellites.has(integrationId)) {
          return false
        }
        state.satellites.set(integrationId, { workspaceId, auth })
        return true
      },
    )
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Nothing a person, an operator or a log reader sees may hold a credential. */
const expectNoSecrets = (redirectTarget: string) => {
  const text = `${redirectTarget}${JSON.stringify(logged)}`
  for (const secret of [
    "agency-access",
    "agency-refresh",
    "sub-access",
    "sub-refresh",
    CREDENTIAL.clientSecret,
  ]) {
    expect(text).not.toContain(secret)
  }
}

describe("LeadConnector callback: connect", () => {
  test("a builder session connects its one account and returns to the page", async () => {
    mockHttp(signIn("loc1"))
    const session = await start()

    const target = await finish(session)

    expect(target).toBe(RETURN_URL)
    expect(ownConnections()).toEqual([
      expect.objectContaining({
        provider: "leadConnector",
        sourceId: "loc1",
        displayName: "Name of loc1",
        status: "connected",
        createdBy: USER,
      }),
    ])
    expect(sessionRow(session.id)).toMatchObject({
      status: "completed",
      encryptedAuth: null,
    })
    // The redirect URL sent to the token exchange is the registered one.
    expect(new URLSearchParams(calls[0]?.body).get("redirect_uri")).toBe(
      CALLBACK_URL,
    )
    expect(uninstalls()).toHaveLength(0)
    expectNoSecrets(target)
  })

  test("an API session connects the same way", async () => {
    mockHttp(signIn("loc1"))
    const session = await start({ actor: "token" })

    expect(await finish(session)).toBe(RETURN_URL)
    expect(sessionRow(session.id).status).toBe("completed")
    expect(ownConnections()).toHaveLength(1)
  })

  test("an account held by another workspace is refused without naming it, and is never uninstalled", async () => {
    seedConnection({
      workspaceId: OTHER_WORKSPACE,
      displayName: "Rival Workspace",
    })
    mockHttp(signIn("loc1"))
    const session = await start()

    const target = await finish(session)

    expect(target).toBe(`${RETURN_URL}&connect_error=account_in_use`)
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "already_connected",
    })
    expect(ownConnections()).toHaveLength(0)
    expect(uninstalls()).toHaveLength(0)
    const seen = `${target}${JSON.stringify(sessionRow(session.id))}${JSON.stringify(logged)}`
    expect(seen).not.toContain(OTHER_WORKSPACE)
    expect(seen).not.toContain("Rival Workspace")
    expectNoSecrets(target)
  })

  test("a workspace already on a different account gets already_connected, no second row, and the new install is removed", async () => {
    const held = seedConnection({ sourceId: "loc-old" })
    mockHttp(signIn("loc1"))
    const session = await start()

    const target = await finish(session)

    expect(errorOf(target)).toBe("already_connected")
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "already_connected",
    })
    expect(ownConnections().map((row) => row.id)).toEqual([held])
    expect(state.satellites.size).toBe(1)
    expect(
      uninstalls().map((call) => JSON.parse(call.body).locationId),
    ).toEqual(["loc1"])
    expect(uninstalls()[0]?.inTransaction).toBe(false)
    expectNoSecrets(target)
  })

  test("the new install stays while another workspace has that account paused", async () => {
    seedConnection({ sourceId: "loc-old" })
    seedConnection({ workspaceId: OTHER_WORKSPACE, status: "paused" })
    mockHttp(signIn("loc1"))

    expect(errorOf(await finish(await start()))).toBe("already_connected")
    expect(uninstalls()).toHaveLength(0)
  })

  test("a failed cleanup never hides why the connect failed", async () => {
    seedConnection({ sourceId: "loc-old" })
    mockHttp({ ...signIn("loc1"), [UNINSTALL]: () => json({}, 500) })

    expect(errorOf(await finish(await start()))).toBe("already_connected")
    expect(uninstalls()).toHaveLength(1)
  })

  test("signing in again to the account this workspace already has keeps it installed", async () => {
    seedConnection({})
    mockHttp(signIn("loc1"))
    const session = await start()

    expect(errorOf(await finish(session))).toBe("already_connected")
    expect(sessionRow(session.id).status).toBe("failed")
    expect(uninstalls()).toHaveLength(0)
  })

  test("losing to a request that just connected this account is a success, not a failure", async () => {
    const session = await start()
    const routes = signIn("loc1")
    mockHttp({
      ...routes,
      [LOCATION_TOKEN]: () => {
        seedConnection({ connectedAt: new Date(Date.now() + 1000) })
        return routes[LOCATION_TOKEN]()
      },
    })

    expect(await finish(session)).toBe(RETURN_URL)
    expect(sessionRow(session.id).status).toBe("completed")
    expect(uninstalls()).toHaveLength(0)
  })

  test("losing the lease to a request that connected this account completes the session", async () => {
    mockHttp(signIn("loc1"))
    const session = await start()
    sessionRepository.claimTarget.mockImplementation(async () => {
      await Promise.resolve()
      seedConnection({ connectedAt: new Date(Date.now() + 1000) })
      return false
    })

    expect(await finish(session)).toBe(RETURN_URL)
    expect(sessionRow(session.id).status).toBe("completed")
    expect(uninstalls()).toHaveLength(0)
  })

  test("a write that fails ends the session, tells the page and removes the install", async () => {
    mockHttp(signIn("loc1"))
    const session = await start()
    const store = CONNECTION_REGISTRY.leadConnector?.store
    vi.mocked(
      store?.insertRow as never as () => Promise<never>,
    ).mockRejectedValue(new Error("database is down"))

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "internal_error",
    })
    expect(uninstalls()).toHaveLength(1)
  })
})

describe("LeadConnector callback: refused sign-ins", () => {
  test("a cancelled sign-in says provider_denied and connects nothing", async () => {
    mockHttp({})
    const session = await start()

    const target = await callback({
      error: "access_denied",
      state: session.authState,
    })

    expect(errorOf(target)).toBe("provider_denied")
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "provider_denied",
    })
    expect(ownConnections()).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  test.each([
    [
      "multiple_accounts",
      {
        [INSTALLED]: () =>
          json({
            items: ["loc1", "loc2"].map((_id) => ({
              _id,
              installedAt: new Date().toISOString(),
            })),
            pagination: { hasNextPage: false },
          }),
      },
    ],
    [
      "no_account",
      {
        [INSTALLED]: () =>
          json({ items: [], pagination: { hasNextPage: false } }),
      },
    ],
    [
      "scope_missing",
      {
        [TOKEN]: () =>
          json({
            access_token: "sub-access",
            refresh_token: "sub-refresh",
            expires_in: 86_400,
            scope: "contacts.readonly",
            userType: "Location",
            locationId: "loc1",
          }),
      },
    ],
    [
      "exchange_failed",
      {
        [TOKEN]: () =>
          json({ error_description: "Invalid client credentials!" }, 401),
      },
    ],
  ])("%s reaches the page while the session stores a known code", async (code, routes: Http) => {
    mockHttp({ ...signIn("loc1"), ...routes })
    const session = await start()

    const target = await finish(session)

    expect(errorOf(target)).toBe(code)
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "exchange_failed",
    })
    expect(ownConnections()).toHaveLength(0)
    expectNoSecrets(target)
  })

  test("a passing outage leaves the session open and removes nothing", async () => {
    mockHttp({ ...signIn("loc1"), [TOKEN]: () => json({}, 503) })
    const session = await start()

    expect(errorOf(await finish(session))).toBe("provider_unavailable")
    expect(sessionRow(session.id).status).toBe("pending")
    expect(uninstalls()).toHaveLength(0)
  })

  test("an expired session says so", async () => {
    mockHttp({})
    const session = await start()
    updateSession(session.id, { expiresAt: new Date(Date.now() - 1000) })

    expect(errorOf(await finish(session))).toBe("expired")
    expect(calls).toHaveLength(0)
  })

  test("app keys removed during the sign-in still return to the page", async () => {
    mockHttp({})
    const session = await start()
    vi.mocked(platformCredentialService.resolveForOwner).mockResolvedValue(
      undefined as never,
    )

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(sessionRow(session.id).status).toBe("failed")
  })

  test("replaying a finished callback changes nothing", async () => {
    mockHttp(signIn("loc1"))
    const session = await start()
    await finish(session)
    const before = calls.length

    expect(await finish(session)).toBe(RETURN_URL)
    expect(sessionRow(session.id).status).toBe("completed")
    expect(calls).toHaveLength(before)
  })
})

describe("LeadConnector callback: a session that ends during the sign-in", () => {
  const cancel = (id: string) => updateSession(id, { status: "cancelled" })
  const expire = (id: string) =>
    updateSession(id, { expiresAt: new Date(Date.now() - 1000) })
  /** Runs `change` while the provider is exchanging the code. */
  const duringExchange = (change: () => void) => {
    const routes = signIn("loc1")
    mockHttp({
      ...routes,
      [LOCATION_TOKEN]: () => {
        change()
        return routes[LOCATION_TOKEN]()
      },
    })
  }
  const expectEndedAndReleased = (target: string) => {
    expect(errorOf(target)).toBe("expired")
    expect(ownConnections()).toHaveLength(0)
    expect(uninstalls()).toHaveLength(1)
  }

  test.each([
    ["cancelled", cancel],
    ["expired", expire],
  ])("%s during the exchange", async (_name, end) => {
    const session = await start()
    duringExchange(() => end(session.id))

    expectEndedAndReleased(await finish(session))
  })

  test.each([
    ["cancelled", cancel],
    ["expired", expire],
  ])("%s before the account is attached", async (_name, end) => {
    const session = await start()
    mockHttp(signIn("loc1"))
    fakes.recordAuthorization.mockImplementationOnce(() => {
      end(session.id)
      return Promise.resolve(undefined)
    })

    expectEndedAndReleased(await finish(session))
  })

  test("cancelled before the account is connected", async () => {
    const session = await start()
    mockHttp(signIn("loc1"))
    sessionRepository.findByIdForWorkspace.mockImplementation(
      (input: { id: string }) => {
        if (state.sessions.get(input.id)?.status === "awaiting_selection") {
          cancel(input.id)
        }
        return Promise.resolve(state.sessions.get(input.id))
      },
    )

    expectEndedAndReleased(await finish(session))
  })

  test("cancelled just before the account is claimed", async () => {
    const session = await start()
    mockHttp(signIn("loc1"))
    sessionRepository.claimTarget.mockImplementation(() => {
      cancel(session.id)
      return Promise.resolve(false)
    })

    expectEndedAndReleased(await finish(session))
  })

  test("a claim another request still holds is left alone", async () => {
    const session = await start()
    mockHttp(signIn("loc1"))
    sessionRepository.claimTarget.mockImplementation(() => {
      updateSession(session.id, {
        status: "cancelled",
        targetClaims: {
          loc1: {
            ownerToken: "other",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        },
      })
      return Promise.resolve(false)
    })

    expect(await finish(session)).toBe(RETURN_URL)
    expect(uninstalls()).toHaveLength(0)
  })

  test("completed by another request: nothing to say, nothing removed", async () => {
    const session = await start()
    mockHttp(signIn("loc1"))
    fakes.recordAuthorization.mockImplementationOnce(() => {
      updateSession(session.id, { status: "completed" })
      return Promise.resolve(undefined)
    })

    expect(await finish(session)).toBe(RETURN_URL)
    expect(sessionRow(session.id).status).toBe("completed")
    expect(uninstalls()).toHaveLength(0)
  })

  test("a claim in progress elsewhere on a live session stays a no-op", async () => {
    const session = await start()
    mockHttp(signIn("loc1"))
    sessionRepository.claimTarget.mockResolvedValue(false)

    expect(await finish(session)).toBe(RETURN_URL)
    expect(sessionRow(session.id).status).toBe("awaiting_selection")
    expect(uninstalls()).toHaveLength(0)
    expect(auditRecord).not.toHaveBeenCalled()
  })

  test("a callback resuming an authorized session releases a failed connect too", async () => {
    const session = await start()
    mockHttp(signIn("loc1"))
    // The first callback stops right after storing the authorization.
    let stored: Row | undefined
    fakes.connectionRepository.findByProviderAndSourceIdsAnyWorkspace.mockImplementationOnce(
      () => {
        stored = { ...state.sessions.get(session.id) }
        return Promise.reject(new Error("process stopped"))
      },
    )
    await finish(session)
    expect(stored).toMatchObject({ status: "authorized" })
    updateSession(session.id, { ...stored })
    calls = []
    fakes.connectionRepository.findByProviderAndSourceIdsAnyWorkspace.mockRejectedValueOnce(
      new Error("database is down"),
    )

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(calls.map((call) => call.key)).toEqual([UNINSTALL])
  })

  test.each([
    ["provider_denied", "provider_denied"],
    ["already_connected", "already_connected"],
    ["exchange_failed", "exchange_failed"],
    [null, "internal_error"],
  ])("replaying a callback that failed with %s says %s", async (errorCode, code) => {
    mockHttp({})
    const session = await start()
    updateSession(session.id, { status: "failed", errorCode })

    expect(errorOf(await finish(session))).toBe(code)
    expect(calls).toHaveLength(0)
  })

  test("candidates that cannot be read never hide the failure", async () => {
    const session = await start()
    mockHttp(signIn("loc1"))
    const store = CONNECTION_REGISTRY.leadConnector?.store
    vi.mocked(
      store?.insertRow as never as () => Promise<never>,
    ).mockImplementation(() => {
      vi.spyOn(encryptUtils, "decryptObject").mockRejectedValue(
        new Error("cannot decrypt"),
      )
      return Promise.reject(
        new DrizzleQueryError(
          "insert",
          [],
          Object.assign(new Error("duplicate key"), {
            code: "23505",
            constraint: "IntegrationLeadConnector_workspaceId_key",
          }),
        ),
      )
    })

    expect(errorOf(await finish(session))).toBe("already_connected")
  })
})

describe("LeadConnector callback: two callbacks of one session", () => {
  type Gate = {
    reached: Promise<void>
    arrive: () => void
    opened: Promise<void>
    open: () => void
  }
  const gate = (): Gate => {
    const { promise: reached, resolve: arrive } = Promise.withResolvers<void>()
    const { promise: opened, resolve: open } = Promise.withResolvers<void>()
    return { reached, arrive, opened, open }
  }
  /** Runs `real`, after stopping at the gate until the test opens it. */
  const stopAt = async <T>(at: Gate, real: () => Promise<T>): Promise<T> => {
    at.arrive()
    await at.opened
    return await real()
  }
  const databaseDown = () => Promise.reject(new Error("database is down"))

  /**
   * Both callbacks hold the same sign-in and stop just before they attach its
   * account: the second one arrived while the first was still at work. The
   * first stops where it backs up the authorization; a replay never does that,
   * so the second stops at the read that follows.
   */
  const startBoth = async () => {
    const [firstAttach, secondAttach] = [gate(), gate()]
    fakes.recordAuthorization.mockImplementationOnce(
      async () => await stopAt(firstAttach, async () => undefined),
    )
    const session = await start()
    const first = finish(session)
    await firstAttach.reached

    const findHolders =
      fakes.connectionRepository.findByProviderAndSourceIdsAnyWorkspace
    const readHolders = findHolders.getMockImplementation()
    if (!readHolders) {
      throw new Error("the account lookup is not faked")
    }
    let isSecondFailing = false
    findHolders.mockImplementationOnce(
      async (input) =>
        await stopAt(secondAttach, () =>
          isSecondFailing ? databaseDown() : readHolders(input),
        ),
    )
    const second = finish(session)
    await secondAttach.reached
    return {
      session,
      first,
      second,
      openFirst: firstAttach.open,
      openSecond: secondAttach.open,
      /** The database read the second one stopped at fails. */
      failSecond: () => {
        isSecondFailing = true
        secondAttach.open()
      },
    }
  }

  const insertRow = () => {
    const store = CONNECTION_REGISTRY.leadConnector?.store
    if (!store) {
      throw new Error("LeadConnector has no store")
    }
    const mock = vi.mocked(store.insertRow)
    const real = mock.getMockImplementation()
    if (!real) {
      throw new Error("insertRow is not faked")
    }
    return { mock, real }
  }
  /** Stops the next connect inside its transaction. */
  const stopNextInsert = () => {
    const at = gate()
    const { mock, real } = insertRow()
    mock.mockImplementationOnce(
      async (...args) => await stopAt(at, () => real(...args)),
    )
    return at
  }
  /** Stops the next connect once it has given its claim up, with the session still open. */
  const stopAfterNextClaim = () => {
    const at = gate()
    const real = sessionRepository.appendResults.getMockImplementation()
    sessionRepository.appendResults.mockImplementationOnce(
      async (input: unknown) =>
        await stopAt(at, async () => await real?.(input)),
    )
    return at
  }
  /** Stops the next removal of the app before it is answered. */
  const stopUninstall = () => {
    const at = gate()
    mockHttp({
      ...signIn("loc1"),
      [UNINSTALL]: (() =>
        stopAt(at, async () => json({ success: true }))) as never,
    })
    return at
  }
  const expectConnectedAndInstalled = () => {
    expect(ownConnections()).toEqual([
      expect.objectContaining({ sourceId: "loc1", status: "connected" }),
    ])
    expect(uninstalls()).toHaveLength(0)
  }

  test("a replay that hits a database error leaves the account the first one is connecting", async () => {
    mockHttp(signIn("loc1"))
    const both = await startBoth()
    const commit = stopNextInsert()
    both.openFirst()
    await commit.reached

    both.failSecond()
    expect(errorOf(await both.second)).toBe("internal_error")
    expect(uninstalls()).toHaveLength(0)

    commit.open()
    expect(await both.first).toBe(RETURN_URL)
    expectConnectedAndInstalled()
  })

  test("a replay that removes the app ends the session first, so the other one cannot connect", async () => {
    const removal = stopUninstall()
    const both = await startBoth()
    both.failSecond()
    await removal.reached

    both.openFirst()
    await both.first
    removal.open()

    expect(errorOf(await both.second)).toBe("internal_error")
    expect(ownConnections()).toHaveLength(0)
    expect(uninstalls()).toHaveLength(1)
  })

  test("a duplicate that claims the account after a failed connect keeps the app", async () => {
    mockHttp(signIn("loc1"))
    const both = await startBoth()
    insertRow().mock.mockImplementationOnce(databaseDown)
    const claimGivenUp = stopAfterNextClaim()
    both.openFirst()
    await claimGivenUp.reached
    const commit = stopNextInsert()
    both.openSecond()
    await commit.reached

    claimGivenUp.open()
    expect(errorOf(await both.first)).toBe("internal_error")
    expect(uninstalls()).toHaveLength(0)

    commit.open()
    expect(await both.second).toBe(RETURN_URL)
    expectConnectedAndInstalled()
  })

  test("a connect that breaks off ends the session before it removes the app", async () => {
    const removal = stopUninstall()
    const both = await startBoth()
    sessionRepository.claimTarget.mockImplementationOnce(databaseDown)
    both.openFirst()
    await removal.reached

    both.openSecond()
    await both.second
    removal.open()

    expect(errorOf(await both.first)).toBe("internal_error")
    expect(ownConnections()).toHaveLength(0)
    expect(uninstalls()).toHaveLength(1)
  })

  test("the last of two failed connects removes the app", async () => {
    mockHttp(signIn("loc1"))
    const both = await startBoth()
    const { mock } = insertRow()
    mock.mockImplementationOnce(databaseDown)
    const claimGivenUp = stopAfterNextClaim()
    both.openFirst()
    await claimGivenUp.reached
    const commit = gate()
    mock.mockImplementationOnce(async () => await stopAt(commit, databaseDown))
    both.openSecond()
    await commit.reached

    claimGivenUp.open()
    await both.first
    expect(uninstalls()).toHaveLength(0)

    // Its own claim outlives the session, and must not stop it.
    commit.open()
    expect(errorOf(await both.second)).toBe("internal_error")
    expect(ownConnections()).toHaveLength(0)
    expect(uninstalls()).toHaveLength(1)
  })

  test("a session cancelled while its account is being connected releases a failed connect", async () => {
    mockHttp(signIn("loc1"))
    const session = await start()
    insertRow().mock.mockImplementationOnce(() => {
      updateSession(session.id, { status: "cancelled" })
      return databaseDown()
    })

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(uninstalls()).toHaveLength(1)
  })

  test.each([
    ["cannot be read again", "read"],
    ["could not be ended", "end"],
  ])("removes nothing when the session %s", async (_name, step) => {
    mockHttp(signIn("loc1"))
    const session = await start()
    insertRow().mock.mockImplementationOnce(() => {
      if (step === "read") {
        sessionRepository.findByIdForWorkspace.mockImplementation(databaseDown)
      } else {
        sessionRepository.updateWhereStatusIn.mockImplementation(databaseDown)
      }
      return databaseDown()
    })

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(uninstalls()).toHaveLength(0)
  })
})

describe("LeadConnector callback: reconnect", () => {
  const failCommit = () => {
    const store = CONNECTION_REGISTRY.leadConnector?.store
    vi.mocked(
      store?.saveAuthByForeignKey as never as () => Promise<never>,
    ).mockRejectedValue(new Error("database is down"))
  }
  const releasedAccounts = () =>
    uninstalls().map((call) => JSON.parse(call.body).locationId)

  test("a failed reconnect of a needs_reauth connection releases its account", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    mockHttp(signIn("loc1"))
    const session = await start({ reconnect: id })
    failCommit()

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(state.connections.get(id)?.status).toBe("needs_reauth")
    expect(releasedAccounts()).toEqual(["loc1"])
    expect(uninstalls()[0]?.inTransaction).toBe(false)
  })

  test("a needs_reauth reconnect whose session ran out releases its account", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    mockHttp(signIn("loc1"))
    const session = await start({ reconnect: id })
    sessionRepository.completeReconnect.mockResolvedValue(undefined)

    expect(errorOf(await finish(session))).toBe("expired")
    expect(state.connections.get(id)?.status).toBe("needs_reauth")
    expect(releasedAccounts()).toEqual(["loc1"])
  })

  test.each([
    "connected",
    "degraded",
    "paused",
  ] as const)("a failed reconnect of a %s connection keeps its account", async (status) => {
    const id = seedConnection({ status })
    mockHttp(signIn("loc1"))
    const session = await start({ reconnect: id })
    failCommit()

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(state.connections.get(id)?.status).toBe(status)
    expect(uninstalls()).toHaveLength(0)
  })

  test("a reconnect whose connection was disconnected meanwhile releases its account", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    const session = await start({ reconnect: id })
    const routes = signIn("loc1")
    mockHttp({
      ...routes,
      [LOCATION_TOKEN]: () => {
        // The disconnect deletes the connection, and with it this session.
        state.connections.delete(id)
        state.satellites.delete(`int-${id}`)
        state.sessions.delete(session.id)
        return routes[LOCATION_TOKEN]()
      },
    })

    expect(errorOf(await finish(session))).toBe("internal_error")
    expect(ownConnections()).toHaveLength(0)
    expect(releasedAccounts()).toEqual(["loc1"])
  })

  test("a reconnect that was committed is kept even when a later step throws", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    mockHttp(signIn("loc1"))
    const session = await start({ reconnect: id })
    state.failAfterCommit = true

    await finish(session)

    expect(state.connections.get(id)?.status).toBe("connected")
    expect(sessionRow(session.id).status).toBe("completed")
    expect(uninstalls()).toHaveLength(0)
  })

  test("the same account becomes healthy again with the new tokens", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    mockHttp(signIn("loc1"))
    const session = await start({ reconnect: id })

    expect(await finish(session)).toBe(RETURN_URL)
    expect(state.connections.get(id)?.status).toBe("connected")
    expect(state.satellites.get(`int-${id}`)?.auth).toMatchObject({
      tokens: { accessToken: "sub-access" },
    })
    expect(sessionRow(session.id).status).toBe("completed")
  })

  test("a different account is account_mismatch: the stored auth stays and the new install is removed", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    mockHttp(signIn("loc2"))
    const session = await start({ reconnect: id })

    const target = await finish(session)

    expect(errorOf(target)).toBe("account_mismatch")
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "provider_denied",
    })
    expect(state.satellites.get(`int-${id}`)?.auth).toEqual({ seeded: id })
    expect(state.connections.get(id)?.status).toBe("needs_reauth")
    expect(
      uninstalls().map((call) => JSON.parse(call.body).locationId),
    ).toEqual(["loc2"])
    expectNoSecrets(target)
  })

  test("an account another workspace took over meanwhile is account_in_use", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    seedConnection({ workspaceId: OTHER_WORKSPACE })
    mockHttp(signIn("loc1"))
    const session = await start({ reconnect: id })

    const target = await finish(session)

    expect(errorOf(target)).toBe("account_in_use")
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "already_connected",
    })
    expect(state.satellites.get(`int-${id}`)?.auth).toEqual({ seeded: id })
    expect(uninstalls()).toHaveLength(0)
    expect(`${target}${JSON.stringify(logged)}`).not.toContain(OTHER_WORKSPACE)
  })
})

describe("LeadConnector callback: another browser", () => {
  test.each([
    ["without the cookie", undefined],
    ["with a wrong cookie", "not-the-secret"],
  ])("%s cannot finish the sign-in", async (_name, cookie) => {
    mockHttp(signIn("loc1"))
    const session = await start()
    state.bindingCookies.delete(session.id)
    if (cookie) {
      state.bindingCookies.set(session.id, cookie)
    }

    expect(await finish(session)).toBe(browserMismatchPath(session.id))

    expect(calls).toEqual([])
    expect(ownConnections()).toEqual([])
    expect(sessionRow(session.id)).toMatchObject({
      status: "failed",
      errorCode: "state_mismatch",
    })
  })
})

describe("other providers keep their behaviour", () => {
  const seedSession = (provider: string) => {
    const row = {
      id: "900",
      workspaceId: WORKSPACE,
      provider,
      purpose: "connect",
      status: "pending",
      actorUserId: USER,
      platformOwnerId: "401",
      returnUrl: RETURN_PATH,
      originHost: null,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      targets: [{ id: "acc-1", name: "Account", selectable: true }],
      nextAction: null,
    }
    sessionRepository.findByStateNonceHash.mockResolvedValue(row)
    state.sessions.set(row.id, row)
    return row
  }

  test("google-ads: a builder session with one account still waits for its picker", async () => {
    const row = seedSession("googleAds")
    const complete = vi
      .spyOn(connectionService, "completeAuthorization")
      .mockResolvedValue({ ...row, status: "awaiting_selection" } as never)
    const connect = vi.spyOn(connectionService, "connectTargets")

    const target = await callback(
      { code: "code-1", state: "900.nonce" },
      "google-ads",
    )

    expect(target).toBe(RETURN_URL)
    expect(complete).toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  test("google-ads: a cancel keeps the plain return URL", async () => {
    seedSession("googleAds")

    expect(
      await callback({ error: "access_denied", state: "900.n" }, "google-ads"),
    ).toBe(RETURN_URL)
  })

  test("google-sheets still maps to googleSheets, and crm is not another provider's", async () => {
    seedSession("googleSheets")

    expect(
      await callback(
        { error: "access_denied", state: "900.n" },
        "google-sheets",
      ),
    ).toBe(RETURN_URL)
    await expect(
      callback({ error: "access_denied", state: "900.n" }, "crm"),
    ).rejects.toThrow("not found")
  })
})

describe("LeadConnector callback: audit", () => {
  const connectEntry = expect.objectContaining({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "connect",
    detail: "connected a new Acme CRM integration",
  })

  test("a connect is audited as the person who started it", async () => {
    mockHttp(signIn("loc1"))

    await finish(await start())

    expect(auditRecord).toHaveBeenCalledExactlyOnceWith(connectEntry)
  })

  test("an API connect is attributed to the workspace owner", async () => {
    vi.spyOn(workspaceService, "findById").mockResolvedValue({
      ownerId: "900",
    } as never)
    mockHttp(signIn("loc1"))

    await finish(await start({ actor: "token" }))

    expect(auditRecord).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: "connect", userId: "900" }),
    )
  })

  test("a refused connect is not audited", async () => {
    seedConnection({ workspaceId: OTHER_WORKSPACE })
    mockHttp(signIn("loc1"))

    await finish(await start())

    expect(auditRecord).not.toHaveBeenCalled()
  })

  test("a reconnect is audited as an update", async () => {
    const id = seedConnection({ status: "needs_reauth" })
    mockHttp(signIn("loc1"))

    await finish(await start({ reconnect: id }))

    expect(auditRecord).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: "update",
        detail: "reconnected the Acme CRM integration",
      }),
    )
  })
})
