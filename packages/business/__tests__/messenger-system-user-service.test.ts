import { and } from "@chatbotx.io/database/client"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  commitReconnect: vi.fn(),
  inTransaction: vi.fn(),
  findByIdForUpdate: vi.fn(),
  lockOwnerAppShared: vi.fn(),
  isSystemUserRow: vi.fn(),
  updated: vi.fn(),
  findFirst: vi.fn(),
  existing: [] as unknown[],
  whereArgs: [] as unknown[],
}))

vi.mock("@chatbotx.io/database/auth-cas", () => ({
  accessTokenMatches: vi.fn(),
}))
vi.mock("@chatbotx.io/database/client", () => {
  const tx = { marker: "tx" }
  return {
    and: vi.fn(),
    db: {
      query: { integrationMessengerModel: { findFirst: mocks.findFirst } },
      select: () => ({
        from: () => ({
          where: (condition: unknown) => {
            mocks.whereArgs.push(condition)
            return { limit: async () => mocks.existing }
          },
        }),
      }),
      update: () => ({
        set: () => ({ where: () => ({ returning: mocks.updated }) }),
      }),
    },
    eq: vi.fn(),
    findOrFail: vi.fn(),
    inArray: vi.fn(),
    sql: vi.fn(),
    __tx: tx,
  }
})
vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationMessengerRepository: {
    findByIdForUpdate: mocks.findByIdForUpdate,
    isSystemUserRow: mocks.isSystemUserRow,
    autoRefreshableFilter: vi.fn(() => "NOT_SYSTEM_USER"),
  },
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  integrationMessengerModel: {},
  tagChannelModel: {},
}))
vi.mock("../src/connection/state-service", () => ({
  connectionStateService: {
    commitReconnect: mocks.commitReconnect,
    markUnhealthyByIdentifier: vi.fn(),
  },
}))
vi.mock("../src/connection/record-refreshed-auth", () => ({
  recordRefreshedAuth: vi.fn(),
}))
vi.mock("../src/flow/service", () => ({ flowService: {} }))
vi.mock("../src/platform-credential/service", () => ({
  platformCredentialService: { lockOwnerAppShared: mocks.lockOwnerAppShared },
}))
vi.mock("../src/template/installed-resource.service", () => ({
  assertReferencable: vi.fn(),
}))
vi.mock("../src/template/template-resource-locks", () => ({
  withTemplateLockedTransaction: vi.fn(),
}))
vi.mock("../src/template/uninstall-references", () => ({
  referencedParentsOf: vi.fn(),
}))
vi.mock("../src/workspace-member/predicates", () => ({
  isWorkspaceAdminMember: vi.fn(),
}))
vi.mock("../src/workspace-member/service", () => ({
  workspaceMemberService: {},
}))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))

const { messengerIntegrationService } = await import(
  "../src/integration-messenger/service"
)
const database = await import("@chatbotx.io/database/client")
const tx = (database as unknown as { __tx: unknown }).__tx

const authOf = (
  overrides: {
    appId?: string
    secret?: string
    token?: string
    loginType?: "facebookLogin" | "systemUser"
    systemUserId?: string
  } = {},
) => ({
  authType: "oauth2",
  clientId: overrides.appId ?? "app-1",
  clientSecret: overrides.secret ?? "stale-secret",
  tokens: { accessToken: overrides.token ?? "old" },
  metadata: {
    ...(overrides.loginType ? { loginType: overrides.loginType } : {}),
    ...(overrides.systemUserId ? { systemUserId: overrides.systemUserId } : {}),
  },
})

const row = (auth: ReturnType<typeof authOf>) => ({
  id: "int-1",
  inboxId: "inbox-1",
  auth,
})

const incomingAuth = (overrides: Parameters<typeof authOf>[0] = {}) =>
  authOf({
    token: "new-page-token",
    loginType: "systemUser",
    systemUserId: "su-1",
    ...overrides,
  })

const input = (
  overrides: Partial<
    Parameters<typeof messengerIntegrationService.replaceSystemUserAuth>[0]
  > = {},
) => ({
  id: "int-1",
  workspaceId: "ws-1",
  auth: incomingAuth() as never,
  pageName: "Page",
  expectedAccessToken: "old",
  ownAppCredentialId: null,
  inTransaction: mocks.inTransaction,
  ...overrides,
})

let updateAuth: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findFirst.mockResolvedValue({ id: "int-1", inboxId: "inbox-1" })
  mocks.findByIdForUpdate.mockResolvedValue(
    row(authOf({ loginType: "systemUser", systemUserId: "su-1" })),
  )
  mocks.commitReconnect.mockImplementation(
    async ({
      lockFirst,
      writeAuth,
    }: {
      lockFirst?: (client: unknown) => Promise<void>
      writeAuth: (client: unknown) => Promise<void>
    }) => {
      await lockFirst?.(tx)
      await writeAuth(tx)
    },
  )
  updateAuth = vi
    .spyOn(messengerIntegrationService, "updateAuth")
    .mockResolvedValue(true)
})

describe("replaceSystemUserAuth", () => {
  test("rotates the token of the same app and System User through the reconnect transition", async () => {
    const result = await messengerIntegrationService.replaceSystemUserAuth(
      input(),
    )

    expect(result).toEqual({ replaced: true })
    expect(mocks.commitReconnect).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-1", workspaceId: "ws-1" }),
    )
    expect(updateAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "int-1",
        workspaceId: "ws-1",
        name: "Page",
        clearUserInfo: false,
        tx,
      }),
    )
    expect(mocks.inTransaction).toHaveBeenCalledWith(tx)
  })

  test("converts a Facebook Login Page of the same app and drops its personal profile", async () => {
    mocks.findByIdForUpdate.mockResolvedValue(row(authOf()))

    const result = await messengerIntegrationService.replaceSystemUserAuth(
      input(),
    )

    expect(result).toEqual({ replaced: true })
    expect(updateAuth).toHaveBeenCalledWith(
      expect.objectContaining({ clearUserInfo: true }),
    )
  })

  test("an unrelated edit of the row (same token) is no conflict", async () => {
    // Only the token the caller read is compared; `updatedAt` is not.
    mocks.findByIdForUpdate.mockResolvedValue({
      ...row(authOf({ loginType: "systemUser", systemUserId: "su-1" })),
      updatedAt: new Date(),
    })

    await expect(
      messengerIntegrationService.replaceSystemUserAuth(input()),
    ).resolves.toEqual({ replaced: true })
  })

  test.each([
    {
      name: "the row is gone before the transaction",
      arrange: () => mocks.findFirst.mockResolvedValue(undefined),
      reason: "gone",
    },
    {
      name: "the row vanished under the lock",
      arrange: () => mocks.findByIdForUpdate.mockResolvedValue(undefined),
      reason: "gone",
    },
    {
      name: "the Page now belongs to another app",
      arrange: () =>
        mocks.findByIdForUpdate.mockResolvedValue(
          row(
            authOf({
              appId: "app-2",
              loginType: "systemUser",
              systemUserId: "su-1",
            }),
          ),
        ),
      reason: "appChanged",
    },
    {
      name: "the Page now belongs to another System User",
      arrange: () =>
        mocks.findByIdForUpdate.mockResolvedValue(
          row(authOf({ loginType: "systemUser", systemUserId: "su-2" })),
        ),
      reason: "systemUserChanged",
    },
    {
      name: "the stored token changed since the caller read it",
      arrange: () =>
        mocks.findByIdForUpdate.mockResolvedValue(
          row(
            authOf({
              token: "rotated",
              loginType: "systemUser",
              systemUserId: "su-1",
            }),
          ),
        ),
      reason: "modified",
    },
  ])("conflict: $name", async ({ arrange, reason }) => {
    arrange()

    const result = await messengerIntegrationService.replaceSystemUserAuth(
      input(),
    )

    expect(result).toEqual({ replaced: false, reason })
    expect(updateAuth).not.toHaveBeenCalled()
    expect(mocks.inTransaction).not.toHaveBeenCalled()
  })

  test("locks the own-app credential and conflicts when it no longer holds the app", async () => {
    mocks.lockOwnerAppShared.mockResolvedValue({
      clientId: "app-9",
      clientSecret: "x",
    })

    const result = await messengerIntegrationService.replaceSystemUserAuth(
      input({ ownAppCredentialId: "cred-1" }),
    )

    expect(result).toEqual({ replaced: false, reason: "credentialChanged" })
    expect(updateAuth).not.toHaveBeenCalled()
  })

  test("a deleted own-app credential is a conflict too", async () => {
    mocks.lockOwnerAppShared.mockResolvedValue(undefined)

    const result = await messengerIntegrationService.replaceSystemUserAuth(
      input({ ownAppCredentialId: "cred-1" }),
    )

    expect(result).toEqual({ replaced: false, reason: "credentialChanged" })
  })

  test("stores the credential's current secret, read under its lock, never the stale one the caller carried", async () => {
    mocks.lockOwnerAppShared.mockResolvedValue({
      clientId: "app-1",
      clientSecret: "current-secret",
    })

    const result = await messengerIntegrationService.replaceSystemUserAuth(
      input({ ownAppCredentialId: "cred-1" }),
    )

    expect(result).toEqual({ replaced: true })
    expect(mocks.lockOwnerAppShared).toHaveBeenCalledWith({
      credentialId: "cred-1",
      tx,
    })
    expect(updateAuth.mock.calls[0]?.[0].auth).toMatchObject({
      clientSecret: "current-secret",
      tokens: { accessToken: "new-page-token" },
    })
  })

  test("without an own-app credential the auth is written as given", async () => {
    await messengerIntegrationService.replaceSystemUserAuth(input())

    expect(mocks.lockOwnerAppShared).not.toHaveBeenCalled()
    expect(updateAuth.mock.calls[0]?.[0].auth).toMatchObject({
      clientSecret: "stale-secret",
    })
  })

  test("a failure that is not a conflict is rethrown", async () => {
    mocks.commitReconnect.mockRejectedValue(new Error("quota"))

    await expect(
      messengerIntegrationService.replaceSystemUserAuth(input()),
    ).rejects.toThrow("quota")
  })
})

describe("token refresh selectors skip System User Pages", () => {
  test("the cron's selector filters them out in SQL", () => {
    mocks.whereArgs = []

    messengerIntegrationService.findAllForTokenRefresh()

    expect(mocks.whereArgs).toEqual(["NOT_SYSTEM_USER"])
  })

  test("the workspace selector filters them out in SQL", () => {
    messengerIntegrationService.findForTokenRefreshByWorkspaceIds(["ws-1"])

    expect(and).toHaveBeenCalledWith(undefined, "NOT_SYSTEM_USER")
  })
})

describe("updateAuth oauthOnly", () => {
  beforeEach(() => {
    updateAuth.mockRestore()
    mocks.updated.mockResolvedValue([])
  })

  const login = () =>
    messengerIntegrationService.updateAuth({
      id: "int-1",
      workspaceId: "ws-1",
      auth: {},
      oauthOnly: true,
    })

  test("refuses a row holding a pasted System User token with the typed error", async () => {
    mocks.isSystemUserRow.mockResolvedValue(true)

    await expect(login()).rejects.toMatchObject({
      code: "connectionManualTokenUpdateRequired",
    })
  })

  test("a row that does not exist is still not found", async () => {
    mocks.isSystemUserRow.mockResolvedValue(false)

    await expect(login()).rejects.toMatchObject({ code: "notFound" })
  })

  test("a failed token check on a Facebook Login row is a plain false, not a pasted-token refusal", async () => {
    mocks.isSystemUserRow.mockResolvedValue(false)

    await expect(
      messengerIntegrationService.updateAuth({
        id: "int-1",
        workspaceId: "ws-1",
        auth: {},
        oauthOnly: true,
        expectedAccessToken: "stale",
      }),
    ).resolves.toBe(false)
  })
})
