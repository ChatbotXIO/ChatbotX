import {
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"

const mocks = vi.hoisted(() => ({
  lockedRows: [] as unknown[],
  countPages: vi.fn(),
  updateSecret: vi.fn(),
  lockModes: [] as string[],
  decrypted: { current: undefined as unknown },
  findPlatformMessenger: vi.fn(),
}))

vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findByOwner: vi.fn() },
}))
vi.mock("../src/user-quota/service", () => ({
  userQuotaService: { getForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/database/client", () => {
  const tx = {
    execute: vi.fn(async () => undefined),
    select: () => ({
      from: () => ({
        where: () => ({
          for: (mode: string) => {
            mocks.lockModes.push(mode)
            return Promise.resolve(mocks.lockedRows)
          },
        }),
      }),
    }),
  }
  return {
    asc: vi.fn(),
    db: { transaction: async (fn: (client: unknown) => unknown) => fn(tx) },
    and: vi.fn(),
    eq: vi.fn(),
    inArray: vi.fn(),
    isNotNull: vi.fn(),
    isNull: vi.fn(),
    sql: vi.fn(),
  }
})
vi.mock("@chatbotx.io/database/partials", () => ({
  credentialEncryptedSchema: { parse: vi.fn((value) => value) },
  credentialPublicSchemas: {},
  credentialStoredPublicConfigSchemas: {},
  credentialSchemas: { metaOwnApp: {} },
  credentialAadFor: () => "aad",
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationMessengerRepository: {
    countSystemUserPagesForOwnerApp: mocks.countPages,
  },
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  platformCredentialModel: {
    id: "id",
    type: "type",
    userId: "userId",
    usePlatformCredential: "usePlatformCredential",
  },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: {
    decryptObject: vi.fn(async () => mocks.decrypted.current),
    encryptObject: vi.fn(),
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(async () => undefined),
  withCache: vi.fn(async (_key: string, fn: () => unknown) => fn()),
}))
vi.mock("../src/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }))

const { platformCredentialService } = await import(
  "../src/platform-credential/service"
)

const VERIFY_TOKEN_PATTERN = /^[0-9a-f]{48}$/

const existingApp = {
  clientId: "app-1",
  clientSecret: "secret-1",
  verifyToken: "verify-1",
  version: "v22.0",
}

// The suite restores spies after every test, so they are made fresh in `beforeEach`.
let upsert: MockInstance<typeof platformCredentialService.upsertForUser>
let resolveForOwner: MockInstance<
  typeof platformCredentialService.resolveForOwner
>

const hasRow = (exists: boolean) => {
  mocks.lockedRows = exists
    ? [{ id: "cred-1", type: "metaOwnApp", userId: "owner-1", value: {} }]
    : []
  mocks.decrypted.current = existingApp
}

beforeEach(() => {
  vi.clearAllMocks()
  upsert = vi.spyOn(platformCredentialService, "upsertForUser")
  resolveForOwner = vi.spyOn(platformCredentialService, "resolveForOwner")
  resolveForOwner.mockResolvedValue(undefined)
  upsert.mockResolvedValue({ id: "cred-1" })
  mocks.countPages.mockResolvedValue(0)
  mocks.lockModes = []
  vi.spyOn(
    platformCredentialService,
    "findDecryptedPlatform",
  ).mockResolvedValue(undefined)
})

describe("saveOwnerApp", () => {
  test("adds the app by its id alone: no App Secret, a generated verify token and the default version", async () => {
    hasRow(false)

    await platformCredentialService.saveOwnerApp({
      ownerId: "owner-1",
      credentialOwnerId: "owner-1",
      credentialType: "messenger",
      appId: "app-1",
      defaultVersion: "v23.0",
    })

    const config = upsert.mock.calls[0]?.[0].config
    expect(config).toMatchObject({
      clientId: "app-1",
      clientSecret: "",
      version: "v23.0",
    })
    expect(config?.verifyToken).toMatch(VERIFY_TOKEN_PATTERN)
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({
      userId: "owner-1",
      type: "metaOwnApp",
    })
  })

  test("takes the platform Messenger credential's version when it has one", async () => {
    hasRow(false)
    vi.spyOn(
      platformCredentialService,
      "findDecryptedPlatform",
    ).mockResolvedValue({ config: { version: "v21.0" } } as never)

    await platformCredentialService.saveOwnerApp({
      ownerId: "owner-1",
      credentialOwnerId: "owner-1",
      credentialType: "messenger",
      appId: "app-1",
      defaultVersion: "v23.0",
    })

    expect(upsert.mock.calls[0]?.[0].config.version).toBe("v21.0")
  })

  test("saving the app already held changes nothing, even while Pages use it", async () => {
    hasRow(true)
    mocks.countPages.mockResolvedValue(3)

    const saved = await platformCredentialService.saveOwnerApp({
      ownerId: "owner-1",
      credentialOwnerId: "owner-1",
      credentialType: "messenger",
      appId: "app-1",
      defaultVersion: "v23.0",
    })

    expect(saved).toEqual({ id: "cred-1" })
    expect(upsert).not.toHaveBeenCalled()
    expect(mocks.countPages).not.toHaveBeenCalled()
  })

  test("changing the app id is refused while Pages use the current app", async () => {
    hasRow(true)
    mocks.countPages.mockResolvedValue(2)

    await expect(
      platformCredentialService.saveOwnerApp({
        ownerId: "owner-1",
        credentialOwnerId: "owner-1",
        credentialType: "messenger",
        appId: "app-2",
        defaultVersion: "v23.0",
      }),
    ).rejects.toMatchObject({
      code: "metaOwnAppInUse",
      data: { connectedPageCount: 2 },
    })

    expect(mocks.countPages).toHaveBeenCalledWith(
      { ownerId: "owner-1", appId: "app-1" },
      expect.anything(),
    )
    expect(upsert).not.toHaveBeenCalled()
  })

  test("changing the app id is allowed while no Page uses the current app, and keeps the verify token", async () => {
    hasRow(true)

    await platformCredentialService.saveOwnerApp({
      ownerId: "owner-1",
      credentialOwnerId: "owner-1",
      credentialType: "messenger",
      appId: "app-2",
      defaultVersion: "v23.0",
    })

    expect(upsert.mock.calls[0]?.[0].config).toMatchObject({
      clientId: "app-2",
      clientSecret: "",
      verifyToken: "verify-1",
    })
  })

  test("an app ChatbotX already holds as the effective Messenger app is not saved as an own app", async () => {
    hasRow(false)
    resolveForOwner.mockResolvedValue({
      id: "cred-messenger",
      config: { ...existingApp, clientId: "app-9" },
    } as never)

    const saved = await platformCredentialService.saveOwnerApp({
      ownerId: "owner-1",
      credentialOwnerId: "reseller-1",
      credentialType: "messenger",
      appId: "app-9",
      defaultVersion: "v23.0",
    })

    expect(saved).toBeNull()
    expect(resolveForOwner).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "reseller-1", type: "messenger" }),
    )
    expect(upsert).not.toHaveBeenCalled()
  })
})

/** A transaction whose `select().from().where().for(mode)` records the lock mode and yields the locked rows. */
const lockingTx = () =>
  ({
    select: () => ({
      from: () => ({
        where: () => ({
          for: (mode: string) => {
            mocks.lockModes.push(mode)
            return Promise.resolve(mocks.lockedRows)
          },
        }),
      }),
    }),
  }) as never

describe("lockOwnerAppShared", () => {
  test("locks the credential FOR SHARE and returns its decrypted config", async () => {
    hasRow(true)

    const config = await platformCredentialService.lockOwnerAppShared({
      credentialId: "cred-1",
      tx: lockingTx(),
    })

    expect(config).toEqual(existingApp)
    expect(mocks.lockModes).toEqual(["share"])
  })

  test("a deleted credential reads as gone", async () => {
    hasRow(false)

    await expect(
      platformCredentialService.lockOwnerAppShared({
        credentialId: "cred-1",
        tx: lockingTx(),
      }),
    ).resolves.toBeUndefined()
  })
})
