// @vitest-environment node

import type { DatabaseClient } from "@chatbotx.io/database/client"
import { integrationLeadConnectorModel } from "@chatbotx.io/database/schema"
import { encryptUtils } from "@chatbotx.io/encryption"
import type { LeadConnectorAuthValue } from "@chatbotx.io/integration-leadconnector"
import { oauth2AuthSchema } from "@chatbotx.io/sdk"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const lockTails = new Map<string, Promise<unknown>>()
  return {
    execute: vi.fn(),
    select: vi.fn(),
    findByIntegrationId: vi.fn(),
    findDecryptedForUser: vi.fn(),
    findDecryptedPlatform: vi.fn(),
    resolveForOwner: vi.fn(),
    resolveCredentialOwnerId: vi.fn(),
    transition: vi.fn(),
    releasePendingQuota: vi.fn(),
    findByIdForUpdateById: vi.fn(),
    recordAuthSaved: vi.fn(),
    transaction: vi.fn(),
    lockKeys: [] as string[],
    lockTails,
    /** A real mutex per key: the second caller runs only after the first ends. */
    runExclusive: <T>(input: { key: string; fn: () => Promise<T> }) => {
      mocks.lockKeys.push(input.key)
      const previous = lockTails.get(input.key) ?? Promise.resolve()
      const next = previous.then(input.fn, input.fn)
      lockTails.set(
        input.key,
        next.catch(() => undefined),
      )
      return next
    },
  }
})

vi.mock("@chatbotx.io/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/database/client")>()),
  db: {
    execute: mocks.execute,
    select: mocks.select,
    transaction: mocks.transaction,
  },
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  connectionRepository: {
    findByIntegrationId: mocks.findByIntegrationId,
    findByIdForUpdateById: mocks.findByIdForUpdateById,
  },
}))

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  distributedLock: { runExclusive: mocks.runExclusive },
}))

vi.mock("../src/platform-credential/service", () => ({
  platformCredentialService: {
    findDecryptedForUser: mocks.findDecryptedForUser,
    findDecryptedPlatform: mocks.findDecryptedPlatform,
    resolveForOwner: mocks.resolveForOwner,
  },
}))

vi.mock("../src/google-ads/owner", () => ({
  resolveCredentialOwnerIdForWorkspace: mocks.resolveCredentialOwnerId,
}))

vi.mock("../src/connection/state-service", () => ({
  createPendingRelease: () => ({ current: null }),
  connectionStateService: {
    transition: mocks.transition,
    releasePendingQuota: mocks.releasePendingQuota,
    recordAuthSaved: mocks.recordAuthSaved,
  },
}))

vi.mock("../src/workspace-member/service", () => ({
  workspaceMemberService: {
    findOwnerUserIdByWorkspaceId: vi.fn(async () => "owner-1"),
  },
}))

const { CONNECTION_STORE_BINDINGS } = await import(
  "../src/connection/store-bindings"
)
const { makeAuthStore, makeAuthStoreForTable } = await import(
  "../src/integration-context/auth-store"
)
const { integrationLeadConnectorService, leadConnectorAuthCodec } =
  await import("../src/integration-lead-connector")

const HOUR_MS = 60 * 60 * 1000

const authValue = (
  overrides: { expiresInMs?: number } = {},
): LeadConnectorAuthValue => ({
  authType: "oauth2",
  clientId: "app123-key",
  clientSecret: "stored-client-secret",
  redirectUrl: "https://broker.example/integrations/crm/callback",
  tokens: {
    accessToken: "old-access-token",
    refreshToken: "old-refresh-token",
    expiresAt: new Date(
      Date.now() + (overrides.expiresInMs ?? HOUR_MS),
    ).toISOString(),
  },
  metadata: {
    scope: "contacts.readonly",
    locationId: "loc-1",
    companyId: "comp-1",
    locationName: "Acme",
  },
})

const credential = (clientId: string, clientSecret: string) => ({
  config: { clientId, clientSecret },
})

/** The stored satellite row, as the database would hold it. */
let row: { auth: unknown; workspaceId: string }
const queries: { sql: string; params: unknown[] }[] = []

const fakeExecute = (query: SQL) => {
  const built = new PgDialect().sqlToQuery(query)
  queries.push(built)
  if (built.sql.startsWith("UPDATE")) {
    row = { ...row, auth: JSON.parse(built.params[0] as string) }
    return Promise.resolve({ rows: [], rowCount: 1 })
  }
  return Promise.resolve({ rows: [{ ...row }], rowCount: 1 })
}

let summaryRows: Record<string, unknown>[]
let selectedColumns: string[]

const fakeSelect = (columns: Record<string, unknown>) => {
  selectedColumns = Object.keys(columns)
  const chain = {
    from: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(summaryRows),
  }
  return chain
}

const encodeStored = (auth: LeadConnectorAuthValue) =>
  leadConnectorAuthCodec.encode(auth, "ws-1")

const decodeStored = async (stored: unknown) =>
  (await leadConnectorAuthCodec.decode(
    stored,
    "ws-1",
  )) as LeadConnectorAuthValue

const fetchMock = vi.fn()

const tokenResponse = () =>
  Response.json({
    access_token: "new-access-token",
    refresh_token: "new-refresh-token",
    expires_in: 86_400,
  })

beforeEach(async () => {
  vi.clearAllMocks()
  queries.length = 0
  mocks.lockKeys.length = 0
  mocks.lockTails.clear()
  mocks.execute.mockImplementation(fakeExecute)
  mocks.transaction.mockImplementation(
    (callback: (tx: unknown) => Promise<unknown>) =>
      callback({ execute: mocks.execute }),
  )
  mocks.select.mockImplementation(fakeSelect)
  mocks.findByIntegrationId.mockResolvedValue({
    id: "conn-1",
    workspaceId: "ws-1",
  })
  mocks.resolveCredentialOwnerId.mockResolvedValue("owner-1")
  mocks.findDecryptedForUser.mockResolvedValue(undefined)
  mocks.findDecryptedPlatform.mockResolvedValue(undefined)
  mocks.resolveForOwner.mockResolvedValue(undefined)
  vi.stubGlobal("fetch", fetchMock)
  row = { auth: await encodeStored(authValue()), workspaceId: "ws-1" }
  summaryRows = [
    {
      id: "int-row-1",
      integrationId: "integration-1",
      locationName: "Acme",
      connectionStatus: "connected",
    },
  ]
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("leadConnectorAuthCodec", () => {
  test("stores no token or secret in clear and decodes back to the original", async () => {
    const auth = authValue()

    const stored = await leadConnectorAuthCodec.encode(auth, "ws-1")

    const serialized = JSON.stringify(stored)
    expect(serialized).not.toContain("old-access-token")
    expect(serialized).not.toContain("old-refresh-token")
    expect(serialized).not.toContain("stored-client-secret")
    expect(await decodeStored(stored)).toEqual(auth)
  })

  test("does not decrypt in another workspace", async () => {
    const stored = await leadConnectorAuthCodec.encode(authValue(), "ws-1")

    await expect(
      leadConnectorAuthCodec.decode(stored, "ws-2"),
    ).rejects.toThrow()
  })

  test("uses the workspace owner's configured secret when the client id matches", async () => {
    mocks.findDecryptedForUser.mockResolvedValue(
      credential("app123-key", "owner-secret"),
    )
    mocks.findDecryptedPlatform.mockResolvedValue(
      credential("app123-key", "platform-secret"),
    )

    expect((await decodeStored(row.auth)).clientSecret).toBe("owner-secret")
    expect(mocks.findDecryptedForUser).toHaveBeenCalledWith({
      userId: "owner-1",
      type: "leadConnector",
      requireOwnCredential: true,
    })
  })

  test("uses the platform default when the owner's app is another one", async () => {
    mocks.findDecryptedForUser.mockResolvedValue(
      credential("other-key", "owner-secret"),
    )
    mocks.findDecryptedPlatform.mockResolvedValue(
      credential("app123-key", "platform-secret"),
    )

    expect((await decodeStored(row.auth)).clientSecret).toBe("platform-secret")
  })

  test("keeps the stored secret when no configured client id matches", async () => {
    mocks.findDecryptedForUser.mockResolvedValue(
      credential("other-key", "owner-secret"),
    )
    mocks.findDecryptedPlatform.mockResolvedValue(
      credential("third-key", "platform-secret"),
    )

    expect((await decodeStored(row.auth)).clientSecret).toBe(
      "stored-client-secret",
    )
  })

  test("keeps the stored secret when the credential lookup fails", async () => {
    mocks.resolveCredentialOwnerId.mockRejectedValue(new Error("db down"))

    expect((await decodeStored(row.auth)).clientSecret).toBe(
      "stored-client-secret",
    )
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("skips the credential lookup when only the stored secret is wanted", async () => {
    mocks.findDecryptedForUser.mockResolvedValue(
      credential("app123-key", "owner-secret"),
    )

    const auth = await leadConnectorAuthCodec.decode(row.auth, "ws-1", {
      storedSecretOnly: true,
    })

    expect(auth).toMatchObject({ clientSecret: "stored-client-secret" })
    expect(mocks.resolveCredentialOwnerId).not.toHaveBeenCalled()
  })

  test("decodes an unchanged row the same way every time", async () => {
    expect(JSON.stringify(await decodeStored(row.auth))).toBe(
      JSON.stringify(await decodeStored(row.auth)),
    )
  })
})

describe("leadConnector store binding", () => {
  const binding = CONNECTION_STORE_BINDINGS.leadConnector
  if (!binding) {
    throw new Error("No leadConnector store binding")
  }

  test("writes the auth encrypted and reads it back decrypted", async () => {
    const inserted: Record<string, unknown>[] = []
    const tx = {
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => ({
          returning: () => {
            if (table === integrationLeadConnectorModel) {
              inserted.push(values)
            }
            return Promise.resolve([{ id: "row-1" }])
          },
        }),
      }),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([{ auth: inserted[0]?.auth }]),
          }),
        }),
      }),
    } as unknown as DatabaseClient
    const auth = authValue()

    await binding.insertRow(
      {
        kind: "integration",
        workspaceId: "ws-1",
        auth,
        descriptor: { sourceId: "loc-1", displayName: "Acme" },
        config: {
          locationId: "loc-1",
          companyId: "comp-1",
          locationName: "Acme",
        },
      },
      tx,
    )

    expect(inserted[0]).toMatchObject({
      workspaceId: "ws-1",
      locationId: "loc-1",
      companyId: "comp-1",
      locationName: "Acme",
    })
    expect(JSON.stringify(inserted[0])).not.toContain("old-refresh-token")
    expect(
      await binding.loadAuthByForeignKey("integration-1", "ws-1", tx),
    ).toEqual(auth)
    expect(binding.resolvesClientSecret).toBe(true)
    expect(binding.locksConnectionFirst).toBe(true)
    // Other providers' disconnects delete the satellite row first.
    expect(
      CONNECTION_STORE_BINDINGS.facebookAds?.locksConnectionFirst,
    ).toBeUndefined()
    expect(binding.duplicateConstraint).toBe(
      "IntegrationLeadConnector_workspaceId_key",
    )
    expect(binding.configColumns).toEqual([
      "locationId",
      "companyId",
      "locationName",
    ])
  })
})

describe("leadConnector store binding, locked read", () => {
  test("never looks up app keys while the row is locked", async () => {
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: () => Promise.resolve([{ auth: row.auth }]),
            }),
          }),
        }),
      }),
    } as unknown as DatabaseClient

    await CONNECTION_STORE_BINDINGS.leadConnector?.loadAuthByForeignKey(
      "integration-1",
      "ws-1",
      tx,
      { lockForUpdate: true },
    )

    expect(mocks.resolveCredentialOwnerId).not.toHaveBeenCalled()
  })
})

describe("makeAuthStore", () => {
  test("refuses LeadConnector, whose auth column is encrypted", () => {
    expect(() => makeAuthStore("leadConnector", { id: "row-1" })).toThrow(
      "getFreshAuth",
    )
  })
})

describe("makeAuthStoreForTable without a codec", () => {
  test("reads and writes the auth column as it is", async () => {
    row = { auth: { authType: "none" }, workspaceId: "ws-1" }
    const store = makeAuthStoreForTable("IntegrationOther", "other", {
      id: "row-1",
    })
    mocks.findByIntegrationId.mockResolvedValue(undefined)

    expect(await store.load()).toEqual({ authType: "none" })
    await store.save({ authType: "none" })

    expect(queries).toEqual([
      {
        sql: 'SELECT auth FROM "IntegrationOther" WHERE "id" = $1 LIMIT 1',
        params: ["row-1"],
      },
      {
        sql: 'UPDATE "IntegrationOther" SET auth = $1::jsonb WHERE "id" = $2',
        params: ['{"authType":"none"}', "row-1"],
      },
    ])
  })
})

describe("integrationLeadConnectorService.findByWorkspace", () => {
  test("returns id, connection status and location name without selecting auth", async () => {
    await expect(
      integrationLeadConnectorService.findByWorkspace({ workspaceId: "ws-1" }),
    ).resolves.toEqual({
      id: "int-row-1",
      connectionStatus: "connected",
      locationName: "Acme",
    })
    expect(selectedColumns).not.toContain("auth")
  })

  test("returns null when the workspace has no connection", async () => {
    summaryRows = []

    await expect(
      integrationLeadConnectorService.findByWorkspace({ workspaceId: "ws-1" }),
    ).resolves.toBeNull()
  })
})

describe("integrationLeadConnectorService.getFreshAuth", () => {
  const storeTokenExpiringIn = async (expiresInMs: number) => {
    row = {
      auth: await encodeStored(authValue({ expiresInMs })),
      workspaceId: "ws-1",
    }
  }
  const expireStoredToken = () => storeTokenExpiringIn(-HOUR_MS)

  const getFreshAuth = () =>
    integrationLeadConnectorService.getFreshAuth({ workspaceId: "ws-1" })

  test("returns a token that is still good without calling the provider", async () => {
    const auth = await getFreshAuth()

    expect(auth.tokens.accessToken).toBe("old-access-token")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.lockKeys).toEqual([])
  })

  test("sends one refresh for two parallel callers and saves the pair before returning it", async () => {
    await expireStoredToken()
    fetchMock.mockImplementation(async () => tokenResponse())
    const storedAtReturn: unknown[] = []

    const results = await Promise.all(
      [getFreshAuth(), getFreshAuth()].map(async (call) => {
        const auth = await call
        storedAtReturn.push(row.auth)
        return auth
      }),
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    for (const auth of results) {
      expect(auth.tokens.accessToken).toBe("new-access-token")
      expect(auth.tokens.refreshToken).toBe("new-refresh-token")
    }
    for (const stored of storedAtReturn) {
      expect(JSON.stringify(stored)).not.toContain("new-refresh-token")
      const saved = await encryptUtils.decryptObject(
        stored as Parameters<typeof encryptUtils.decryptObject>[0],
        oauth2AuthSchema,
        "leadConnector:ws-1",
      )
      expect(saved.tokens.refreshToken).toBe("new-refresh-token")
    }
    expect(mocks.lockKeys).toEqual([
      "auth:refresh:connection:conn-1",
      "auth:refresh:connection:conn-1",
    ])
  })

  test("marks the connection unhealthy when the refresh token is dead", async () => {
    await expireStoredToken()
    fetchMock.mockImplementation(async () =>
      Response.json(
        { error_description: "Invalid refresh token" },
        { status: 401 },
      ),
    )

    await expect(getFreshAuth()).rejects.toThrow()

    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        event: "auth.revoked",
        reason: "token_revoked",
        ownerId: "owner-1",
      }),
    )
  })

  test.each([
    ["times out", () => Promise.reject(new DOMException("t", "TimeoutError"))],
    ["is rate limited", async () => Response.json({}, { status: 429 })],
    ["hits a server error", async () => Response.json({}, { status: 503 })],
    [
      "is refused for the app secret",
      async () =>
        Response.json(
          { error_description: "Invalid client credentials!" },
          { status: 401 },
        ),
    ],
  ])("leaves the connection alone when the refresh %s", async (_, respond) => {
    await expireStoredToken()
    fetchMock.mockImplementation(respond)

    await expect(getFreshAuth()).rejects.toThrow()

    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("uses a token that has not expired when the refresh fails for a passing reason", async () => {
    await storeTokenExpiringIn(4 * 60 * 1000)
    fetchMock.mockImplementation(async () => Response.json({}, { status: 503 }))

    const auth = await getFreshAuth()

    expect(fetchMock).toHaveBeenCalled()
    expect(auth.tokens.accessToken).toBe("old-access-token")
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("a dead refresh token is final even while the access token works", async () => {
    await storeTokenExpiringIn(4 * 60 * 1000)
    fetchMock.mockImplementation(async () =>
      Response.json(
        { error_description: "Invalid refresh token" },
        { status: 401 },
      ),
    )
    mocks.transition.mockImplementation(() => {
      summaryRows = [{ ...summaryRows[0], connectionStatus: "needs_reauth" }]
      return Promise.resolve()
    })

    await expect(getFreshAuth()).rejects.toThrow()
  })

  const reconnectDuringRefresh = async (response: () => Response) => {
    await expireStoredToken()
    const reconnected = authValue()
    reconnected.tokens.accessToken = "reconnected-access-token"
    reconnected.tokens.refreshToken = "reconnected-refresh-token"
    fetchMock.mockImplementation(async () => {
      row = { ...row, auth: await encodeStored(reconnected) }
      return response()
    })
  }

  test("a reconnect landing during a failing refresh stays connected", async () => {
    await reconnectDuringRefresh(() =>
      Response.json(
        { error_description: "Invalid refresh token" },
        { status: 401 },
      ),
    )

    const auth = await getFreshAuth()

    expect(auth.tokens.accessToken).toBe("reconnected-access-token")
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("a reconnect landing during a successful refresh is not overwritten", async () => {
    await reconnectDuringRefresh(tokenResponse)

    const auth = await getFreshAuth()

    expect(auth.tokens.accessToken).toBe("reconnected-access-token")
    expect((await decodeStored(row.auth)).tokens.refreshToken).toBe(
      "reconnected-refresh-token",
    )
    expect(queries.some(({ sql }) => sql.startsWith("UPDATE"))).toBe(false)
    expect(mocks.recordAuthSaved).not.toHaveBeenCalled()
  })

  test("saves under the Connection lock first, then the row lock, reading nothing else after the provider answered", async () => {
    await expireStoredToken()
    const order: string[] = []
    fetchMock.mockImplementation(() => {
      order.push("provider")
      return Promise.resolve(tokenResponse())
    })
    mocks.findByIntegrationId.mockImplementation(() => {
      order.push("connection lookup")
      return Promise.resolve({ id: "conn-1", workspaceId: "ws-1" })
    })
    mocks.findByIdForUpdateById.mockImplementation(() => {
      order.push("connection lock")
      return Promise.resolve()
    })
    mocks.execute.mockImplementation((query: SQL) => {
      const { sql } = new PgDialect().sqlToQuery(query)
      order.push(sql.endsWith("FOR UPDATE") ? "row lock" : sql.slice(0, 6))
      return fakeExecute(query)
    })

    await getFreshAuth()

    expect(order.slice(order.indexOf("provider"))).toEqual([
      "provider",
      "connection lock",
      "row lock",
      "UPDATE",
      // The read back of what was saved.
      "SELECT",
    ])
    expect(mocks.recordAuthSaved).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "conn-1" }),
    )
  })

  test("saves the new pair even when the Connection can no longer be looked up", async () => {
    await expireStoredToken()
    fetchMock.mockImplementation(() => {
      mocks.findByIntegrationId.mockRejectedValue(new Error("db down"))
      return Promise.resolve(tokenResponse())
    })

    const auth = await getFreshAuth()

    expect(auth.tokens.refreshToken).toBe("new-refresh-token")
    expect((await decodeStored(row.auth)).tokens.refreshToken).toBe(
      "new-refresh-token",
    )
  })

  test("a caller that waited does not call the provider once the connection needs reauth", async () => {
    await expireStoredToken()
    fetchMock.mockImplementation(async () =>
      Response.json(
        { error_description: "Invalid refresh token" },
        { status: 401 },
      ),
    )
    mocks.transition.mockImplementation(() => {
      summaryRows = [{ ...summaryRows[0], connectionStatus: "needs_reauth" }]
      return Promise.resolve()
    })

    const [first, second] = await Promise.allSettled([
      getFreshAuth(),
      getFreshAuth(),
    ])

    expect(first.status).toBe("rejected")
    expect(second).toMatchObject({
      status: "rejected",
      reason: { message: "This connection is not active." },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test.each([
    "needs_reauth",
    "disconnected",
    null,
  ])("refuses a connection that is %s without calling the provider", async (connectionStatus) => {
    await expireStoredToken()
    summaryRows = [{ ...summaryRows[0], connectionStatus }]

    await expect(getFreshAuth()).rejects.toThrow("not active")

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.lockKeys).toEqual([])
  })

  test("never refreshes with the earlier token when the reload under the lock fails", async () => {
    await expireStoredToken()
    let reads = 0
    mocks.execute.mockImplementation((query: SQL) => {
      reads += 1
      return reads === 2
        ? Promise.reject(new Error("db down"))
        : fakeExecute(query)
    })

    await expect(getFreshAuth()).rejects.toThrow("db down")

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("throws when the workspace has no connection", async () => {
    summaryRows = []

    await expect(getFreshAuth()).rejects.toThrow("LeadConnector")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("integrationLeadConnectorService.isConfigured", () => {
  test("is true only when app keys resolve for the owner", async () => {
    await expect(
      integrationLeadConnectorService.isConfigured({ ownerId: "owner-1" }),
    ).resolves.toBe(false)

    mocks.resolveForOwner.mockResolvedValue(credential("app123-key", "secret"))

    await expect(
      integrationLeadConnectorService.isConfigured({ ownerId: "owner-1" }),
    ).resolves.toBe(true)
    expect(mocks.resolveForOwner).toHaveBeenLastCalledWith({
      ownerId: "owner-1",
      type: "leadConnector",
    })
  })
})
