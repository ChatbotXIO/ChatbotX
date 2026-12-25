// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveOwnerId: vi.fn(),
  resolveCredentialOwnerId: vi.fn(),
  findOwnerApp: vi.fn(),
  lockOwnerAppShared: vi.fn(),
  resolveForOwner: vi.fn(),
  order: [] as string[],
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  resolveOwnerId: mocks.resolveOwnerId,
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  resolveCredentialOwnerIdForWorkspace: mocks.resolveCredentialOwnerId,
  platformCredentialService: {
    findOwnerApp: mocks.findOwnerApp,
    lockOwnerAppShared: mocks.lockOwnerAppShared,
    resolveForOwner: mocks.resolveForOwner,
  },
}))

const { messengerAuthWriteGuard } = await import(
  "../src/messenger-auth-write-guard"
)

const TX = { marker: "tx" } as never

const auth = (
  overrides: {
    appId?: string
    secret?: string
    loginType?: "facebookLogin" | "systemUser"
    systemUserId?: string
  } = {},
) =>
  ({
    authType: "oauth2",
    clientId: overrides.appId ?? "app-1",
    clientSecret: overrides.secret ?? "secret-1",
    redirectUrl: "",
    tokens: { accessToken: "t" },
    metadata: {
      pageId: "p-1",
      pageName: "Page",
      version: "v23.0",
      ...(overrides.loginType ? { loginType: overrides.loginType } : {}),
      ...(overrides.systemUserId
        ? { systemUserId: overrides.systemUserId }
        : {}),
    },
  }) as never

const systemUser = (overrides: Parameters<typeof auth>[0] = {}) =>
  auth({ loginType: "systemUser", systemUserId: "su-1", ...overrides })

const guard = (input: { stored?: never; incoming: never }) =>
  messengerAuthWriteGuard({
    tx: TX,
    workspaceId: "ws-1",
    lockConnection: () => {
      mocks.order.push("lockConnection")
      return Promise.resolve()
    },
    loadStored: () => {
      mocks.order.push("loadStored")
      return Promise.resolve(input.stored)
    },
    incoming: input.incoming,
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveOwnerId.mockResolvedValue("owner-1")
  mocks.resolveCredentialOwnerId.mockResolvedValue("owner-1")
  mocks.order = []
  mocks.findOwnerApp.mockResolvedValue(undefined)
  // The effective Messenger app: the platform's, here.
  mocks.resolveForOwner.mockResolvedValue({
    config: { clientId: "app-1", clientSecret: "secret-1" },
  })
  mocks.lockOwnerAppShared.mockImplementation(() => {
    mocks.order.push("lockOwnerAppShared")
    return Promise.resolve({ clientId: "app-1", clientSecret: "secret-1" })
  })
})

describe("a login over a Page", () => {
  test("is left to guardAuthWrite's generic pasted-token rule: this guard locks and reads nothing", async () => {
    await expect(
      guard({ stored: systemUser(), incoming: auth() }),
    ).resolves.toBeUndefined()
    expect(mocks.order).toEqual([])
  })
})

describe("a System User auth over a Page", () => {
  test("rotates the same app and System User", async () => {
    await expect(
      guard({ stored: systemUser(), incoming: systemUser() }),
    ).resolves.toBeUndefined()
  })

  test("converts a Facebook Login Page of the same app", async () => {
    await expect(
      guard({ stored: auth(), incoming: systemUser() }),
    ).resolves.toBeUndefined()
  })

  test("cannot move a Page to another app, as the token update cannot", async () => {
    // The other app is one the owner does have: the replacement rule is what refuses it.
    mocks.resolveForOwner.mockResolvedValue({
      config: { clientId: "app-2", clientSecret: "secret-2" },
    })
    await expect(
      guard({ stored: auth(), incoming: systemUser({ appId: "app-2" }) }),
    ).rejects.toMatchObject({ code: "metaTokenForAnotherApp" })
  })

  test("cannot move a System User Page to another System User", async () => {
    await expect(
      guard({
        stored: systemUser(),
        incoming: systemUser({ systemUserId: "su-2" }),
      }),
    ).rejects.toMatchObject({ code: "messengerSystemUserMismatch" })
  })
})

describe("a System User auth and the app it was made with", () => {
  const ownApp = {
    id: "cred-1",
    config: { clientId: "app-1", clientSecret: "secret-1" },
  }

  test("with the own app: its shared lock is taken BEFORE the Page row is read, and the current app id and secret pass", async () => {
    mocks.findOwnerApp.mockResolvedValue(ownApp)

    await expect(
      guard({ stored: systemUser(), incoming: systemUser() }),
    ).resolves.toBeUndefined()

    expect(mocks.findOwnerApp).toHaveBeenCalledWith({
      ownerId: "owner-1",
      tx: TX,
    })
    expect(mocks.lockOwnerAppShared).toHaveBeenCalledWith({
      credentialId: "cred-1",
      tx: TX,
    })
    expect(mocks.order).toEqual([
      "lockOwnerAppShared",
      "lockConnection",
      "loadStored",
    ])
  })

  test.each([
    {
      name: "the secret was rotated",
      locked: { clientId: "app-1", clientSecret: "rotated" },
    },
    {
      name: "the app id was changed under the lock",
      locked: { clientId: "app-9", clientSecret: "secret-1" },
    },
    { name: "the app was deleted under the lock", locked: undefined },
  ])("refuses when $name while the picker was open, before the Page row is read", async ({
    locked,
  }) => {
    mocks.findOwnerApp.mockResolvedValue(ownApp)
    mocks.lockOwnerAppShared.mockResolvedValue(locked)

    await expect(guard({ incoming: systemUser() })).rejects.toMatchObject({
      code: "metaOwnAppChanged",
    })
    expect(mocks.order).not.toContain("loadStored")
  })

  test("the own app was deleted while the picker was open: the candidate's app is no longer held", async () => {
    mocks.findOwnerApp.mockResolvedValue(undefined)
    mocks.resolveForOwner.mockResolvedValue({
      config: { clientId: "platform-app", clientSecret: "platform-secret" },
    })

    await expect(guard({ incoming: systemUser() })).rejects.toMatchObject({
      code: "metaOwnAppChanged",
    })
    expect(mocks.lockOwnerAppShared).not.toHaveBeenCalled()
  })

  test("the own app's id was changed while the picker was open", async () => {
    mocks.findOwnerApp.mockResolvedValue({
      id: "cred-1",
      config: { clientId: "app-2", clientSecret: "secret-2" },
    })
    mocks.resolveForOwner.mockResolvedValue({
      config: { clientId: "platform-app", clientSecret: "platform-secret" },
    })

    await expect(guard({ incoming: systemUser() })).rejects.toMatchObject({
      code: "metaOwnAppChanged",
    })
  })

  test("the effective Messenger app (platform or reseller) is still accepted without an own-app lock", async () => {
    mocks.resolveForOwner.mockResolvedValue({
      config: { clientId: "platform-app", clientSecret: "platform-secret" },
    })

    await expect(
      guard({ incoming: systemUser({ appId: "platform-app" }) }),
    ).resolves.toBeUndefined()

    expect(mocks.lockOwnerAppShared).not.toHaveBeenCalled()
    expect(mocks.resolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "messenger",
      tx: TX,
      strict: true,
    })
  })

  test("under a reseller tenant the effective app is the reseller's, the own app is the workspace owner's", async () => {
    mocks.resolveCredentialOwnerId.mockResolvedValue("reseller-1")
    mocks.resolveForOwner.mockResolvedValue({
      config: { clientId: "reseller-app", clientSecret: "reseller-secret" },
    })

    await expect(
      guard({ incoming: systemUser({ appId: "reseller-app" }) }),
    ).resolves.toBeUndefined()

    expect(mocks.resolveForOwner).toHaveBeenCalledWith({
      ownerId: "reseller-1",
      type: "messenger",
      tx: TX,
      strict: true,
    })
    expect(mocks.findOwnerApp).toHaveBeenCalledWith({
      ownerId: "owner-1",
      tx: TX,
    })
  })

  test("under a reseller tenant a Facebook Login Page of the reseller's app converts", async () => {
    mocks.resolveCredentialOwnerId.mockResolvedValue("reseller-1")
    mocks.resolveForOwner.mockResolvedValue({
      config: { clientId: "reseller-app", clientSecret: "reseller-secret" },
    })

    await expect(
      guard({
        stored: auth({ appId: "reseller-app" }),
        incoming: systemUser({ appId: "reseller-app" }),
      }),
    ).resolves.toBeUndefined()
  })

  test("no workspace owner means no app can be held", async () => {
    mocks.resolveOwnerId.mockResolvedValue(undefined)

    await expect(guard({ incoming: systemUser() })).rejects.toMatchObject({
      code: "metaOwnAppChanged",
    })
  })
})
