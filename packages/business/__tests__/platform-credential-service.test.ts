import { db, eq, isNotNull } from "@chatbotx.io/database/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const tenantService = { findByOwner: vi.fn() }
vi.mock("../src/ads-sync/credential-reassignment", () => ({
  reassignSyncCredentials: () => Promise.resolve(),
}))
vi.mock("../src/enterprise/tenant/service", () => ({ tenantService }))

const userQuotaService = { getForUser: vi.fn() }
vi.mock("../src/user-quota/service", () => ({ userQuotaService }))

vi.mock("@chatbotx.io/database/client", () => ({
  asc: vi.fn((value) => value),
  db: {},
  and: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
  isNotNull: vi.fn(),
  isNull: vi.fn(),
  sql: vi.fn((_strings: TemplateStringsArray, ...values: unknown[]) => values),
}))
vi.mock("@chatbotx.io/database/partials", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/partials")>()
  return {
    // The real rule and stored-row schemas: the notice and proof tests are
    // about what they return for a stored row.
    resolveCredentialNotice: actual.resolveCredentialNotice,
    credentialStoredPublicConfigSchemas:
      actual.credentialStoredPublicConfigSchemas,
    credentialEncryptedSchema: { parse: vi.fn((value) => value) },
    credentialPublicSchemas: {
      messenger: {
        parse: vi.fn((config: { clientId: string }) => ({
          clientId: config.clientId,
        })),
      },
    },
    credentialSchemas: {
      threads: {},
    },
    credentialAadFor: ({
      userId,
      type,
    }: {
      userId: string | null
      type: string
    }) =>
      userId === null
        ? `platform:${type}:false`
        : `user:${userId}:${type}:false`,
  }
})
vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationMessengerRepository: {
    countSystemUserPagesForOwnerApp: vi.fn(),
  },
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  platformCredentialModel: {
    id: "id",
    isVerified: "isVerified",
    publicConfig: "publicConfig",
    type: "type",
    usePlatformCredential: "usePlatformCredential",
    userId: "userId",
    value: "value",
  },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptObject: vi.fn(), encryptObject: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(async () => undefined),
  withCache: vi.fn(async (_key: string, fn: () => unknown) => fn()),
}))
vi.mock("../src/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }))

const { platformCredentialService } = await import(
  "../src/platform-credential/service"
)
const { encryptUtils } = await import("@chatbotx.io/encryption")
const { invalidateCacheByTags } = await import("@chatbotx.io/redis")

const OWN = { id: "own", type: "messenger", publicConfig: { clientId: "own" } }
const PLATFORM = {
  id: "plat",
  type: "messenger",
  publicConfig: { clientId: "plat" },
}

beforeEach(() => {
  tenantService.findByOwner.mockReset()
  userQuotaService.getForUser.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("a credential that cannot be decrypted", () => {
  // What WebCrypto throws when the AAD or key does not match the ciphertext.
  const operationError = () =>
    new DOMException("The operation failed", "OperationError")

  test("reads as no platform credential and is logged, instead of failing the caller", async () => {
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue({
      ...PLATFORM,
      userId: null,
      value: { aad: "8997070520321:messenger" },
    } as never)
    vi.mocked(encryptUtils.decryptObject).mockRejectedValue(operationError())

    await expect(
      platformCredentialService.findDecryptedPlatform({ type: "messenger" }),
    ).resolves.toBeUndefined()
    const { logger } = await import("../src/logger")
    expect(logger.error).toHaveBeenCalled()
  })

  test("reads as no own credential for a user", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue({
      ...OWN,
      userId: "user-1",
      value: { aad: "8997070520321:messenger" },
    } as never)
    vi.mocked(encryptUtils.decryptObject).mockRejectedValue(operationError())

    await expect(
      platformCredentialService.findDecryptedForUser({
        userId: "user-1",
        type: "messenger",
      }),
    ).resolves.toBeUndefined()
  })

  test("still throws in strict mode", async () => {
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue({
      ...PLATFORM,
      userId: null,
      value: {},
    } as never)
    vi.mocked(encryptUtils.decryptObject).mockRejectedValue(operationError())

    await expect(
      platformCredentialService.findDecryptedPlatform({
        type: "messenger",
        strict: true,
      }),
    ).rejects.toThrow("The operation failed")
  })
})

describe("credential decryption AAD", () => {
  test("passes the user credential AAD to decryptObject", async () => {
    const row = {
      ...OWN,
      userId: "user-1",
      value: { aad: "user:user-1:messenger:false" },
    }
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      row as never,
    )
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "client-1",
      clientSecret: "secret-1",
    } as never)

    await platformCredentialService.findDecryptedForUser({
      userId: "user-1",
      type: "messenger",
      strict: true,
    })

    expect(encryptUtils.decryptObject).toHaveBeenCalledWith(
      row.value,
      undefined,
      "user:user-1:messenger:false",
    )
  })

  test("passes the platform credential AAD to decryptObject", async () => {
    const row = {
      ...PLATFORM,
      userId: null,
      value: { aad: "platform:messenger:false" },
    }
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      row as never,
    )
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "client-1",
      clientSecret: "secret-1",
    } as never)

    await platformCredentialService.findDecryptedPlatform({
      type: "messenger",
      strict: true,
    })

    expect(encryptUtils.decryptObject).toHaveBeenCalledWith(
      row.value,
      undefined,
      "platform:messenger:false",
    )
  })

  test("rejects a ciphertext bound to another user's credential row", async () => {
    const row = {
      ...OWN,
      userId: "user-1",
      value: { aad: "user:user-2:messenger:false" },
    }
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      row as never,
    )
    vi.mocked(encryptUtils.decryptObject).mockImplementation(
      (blob, _schema, aad) => {
        if (aad === undefined || aad === blob.aad) {
          return {
            clientId: "client-1",
            clientSecret: "secret-1",
          } as never
        }
        throw new Error("AAD mismatch")
      },
    )

    await expect(
      platformCredentialService.findDecryptedForUser({
        userId: "user-1",
        type: "messenger",
        strict: true,
      }),
    ).rejects.toThrow("AAD mismatch")
  })
})

describe("resolveForOwner", () => {
  test("returns an own credential", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue({
      ...OWN,
      userId: "owner-1",
      usePlatformCredential: false,
    } as never)
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "own",
    } as never)
    const platform = vi.spyOn(
      platformCredentialService,
      "findDecryptedPlatform",
    )

    const result = await platformCredentialService.resolveForOwner({
      ownerId: "owner-1",
      type: "messenger",
    })

    expect(result).toMatchObject({ id: "own", config: { clientId: "own" } })
    expect(platform).not.toHaveBeenCalled()
  })

  test("falls back to the platform credential when no own row exists", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      undefined,
    )
    const platform = vi
      .spyOn(platformCredentialService, "findDecryptedPlatform")
      .mockResolvedValue(PLATFORM as never)

    const result = await platformCredentialService.resolveForOwner({
      ownerId: "owner-1",
      type: "messenger",
    })

    expect(result).toBe(PLATFORM)
    expect(platform).toHaveBeenCalledTimes(1)
  })

  test("does not fall back to the platform credential when an own credential cannot decrypt", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue({
      ...OWN,
      userId: "owner-1",
      usePlatformCredential: false,
    } as never)
    vi.mocked(encryptUtils.decryptObject).mockRejectedValueOnce(
      new Error("AAD mismatch"),
    )
    const platform = vi
      .spyOn(platformCredentialService, "findDecryptedPlatform")
      .mockResolvedValue(PLATFORM as never)

    await expect(
      platformCredentialService.resolveForOwner({
        ownerId: "owner-1",
        type: "messenger",
      }),
    ).resolves.toBeUndefined()

    expect(platform).not.toHaveBeenCalled()
  })

  test("falls back to the platform credential when an owner delegates", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue({
      ...OWN,
      userId: "owner-1",
      usePlatformCredential: true,
    } as never)
    const platform = vi
      .spyOn(platformCredentialService, "findDecryptedPlatform")
      .mockResolvedValue(PLATFORM as never)

    const result = await platformCredentialService.resolveForOwner({
      ownerId: "owner-1",
      type: "messenger",
    })

    expect(result).toBe(PLATFORM)
    expect(platform).toHaveBeenCalledTimes(1)
  })
})

describe("upsertForUser", () => {
  test("persists a caller-provided credential id", async () => {
    vi.mocked(encryptUtils.encryptObject).mockResolvedValue({
      encrypted: true,
    } as never)
    const returning = vi.fn().mockResolvedValue([{ id: "credential-1" }])
    const onConflictDoUpdate = vi.fn(() => ({ returning }))
    const values = vi.fn(() => ({ onConflictDoUpdate }))
    Object.assign(db, { insert: vi.fn(() => ({ values })) })

    await platformCredentialService.upsertForUser({
      id: "credential-1",
      userId: "user-1",
      type: "messenger",
      config: { clientId: "client-1" },
    })

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ id: "credential-1" }),
    )
  })
})

describe("findDecryptedForWebhook", () => {
  test("decrypts the matching user-owned credential and returns undefined when none exists", async () => {
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "client-1",
      clientSecret: "secret-1",
      verifyToken: "verify-1",
      version: "v1.0",
    })
    const row = {
      createdAt: new Date("2026-08-12T00:00:00Z"),
      id: "credential-1",
      publicConfig: { clientId: "client-1" },
      type: "messenger",
      updatedAt: new Date("2026-08-12T00:00:00Z"),
      userId: "user-1",
      value: { encrypted: true },
    }
    const limit = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([])
    const where = vi.fn(() => ({ limit }))
    const from = vi.fn(() => ({ where }))
    Object.assign(db, { select: vi.fn(() => ({ from })) })

    await expect(
      platformCredentialService.findDecryptedForWebhook({
        id: "credential-1",
        types: ["messenger"],
      }),
    ).resolves.toEqual({
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        verifyToken: "verify-1",
        version: "v1.0",
      },
      createdAt: row.createdAt,
      id: row.id,
      publicConfig: row.publicConfig,
      type: row.type,
      updatedAt: row.updatedAt,
      userId: row.userId,
    })
    await expect(
      platformCredentialService.findDecryptedForWebhook({
        id: "missing-credential",
        types: ["messenger"],
      }),
    ).resolves.toBeUndefined()

    expect(isNotNull).toHaveBeenCalledWith("userId")
    expect(eq).toHaveBeenCalledWith("usePlatformCredential", false)
  })
})

describe("resolveWhatsappSystemUserToken", () => {
  test("returns the systemUserToken from the resolved whatsapp credential", async () => {
    const resolve = vi
      .spyOn(platformCredentialService, "resolveForOwner")
      .mockResolvedValue({
        config: { systemUserToken: "sys-token-1" },
      } as never)

    const result =
      await platformCredentialService.resolveWhatsappSystemUserToken({
        ownerId: "owner-1",
      })

    expect(result).toBe("sys-token-1")
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "owner-1", type: "whatsapp" }),
    )
  })

  test("returns null when the owner has no whatsapp credential", async () => {
    vi.spyOn(platformCredentialService, "resolveForOwner").mockResolvedValue(
      undefined,
    )

    const result =
      await platformCredentialService.resolveWhatsappSystemUserToken({
        ownerId: "owner-1",
      })

    expect(result).toBeNull()
  })
})

describe("resolvePublicForUser", () => {
  test("own credential set returns it as not inherited", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      OWN as never,
    )
    const platform = vi.spyOn(platformCredentialService, "findPlatform")

    const result = await platformCredentialService.resolvePublicForUser({
      userId: "user-1",
      type: "messenger",
    })

    expect(result).toEqual({
      credentialId: OWN.id,
      publicConfig: OWN.publicConfig,
      isInherited: false,
      notice: null,
    })
    expect(platform).not.toHaveBeenCalled()
  })

  test("no own credential falls back to platform as inherited", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      undefined,
    )
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      PLATFORM as never,
    )

    const result = await platformCredentialService.resolvePublicForUser({
      userId: "user-1",
      type: "messenger",
    })

    expect(result).toEqual({
      publicConfig: PLATFORM.publicConfig,
      isInherited: true,
      notice: null,
    })
  })

  test("own credential flagged usePlatformCredential falls back to platform", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue({
      ...OWN,
      usePlatformCredential: true,
    } as never)
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      PLATFORM as never,
    )

    const result = await platformCredentialService.resolvePublicForUser({
      userId: "user-1",
      type: "messenger",
    })

    expect(result?.isInherited).toBe(true)
  })

  test("neither own nor platform returns undefined", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      undefined,
    )
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      undefined,
    )

    const result = await platformCredentialService.resolvePublicForUser({
      userId: "user-1",
      type: "messenger",
    })

    expect(result).toBeUndefined()
  })
})

describe("resolvePlatformAppAccessToken", () => {
  test("returns clientId and clientSecret joined as a Meta app token", async () => {
    vi.spyOn(
      platformCredentialService,
      "findDecryptedPlatform",
    ).mockResolvedValue({
      config: { clientId: "client-1", clientSecret: "secret-1" },
    } as never)

    await expect(
      platformCredentialService.resolvePlatformAppAccessToken("messenger"),
    ).resolves.toBe("client-1|secret-1")
  })

  test("returns undefined when the platform credential is missing", async () => {
    vi.spyOn(
      platformCredentialService,
      "findDecryptedPlatform",
    ).mockResolvedValue(undefined)

    await expect(
      platformCredentialService.resolvePlatformAppAccessToken("instagram"),
    ).resolves.toBeUndefined()
  })
})

describe("findDecryptedThreadsByClientId", () => {
  test("queries non-delegated threads credentials and decrypts the first deterministic match", async () => {
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "thread-app",
      clientSecret: "secret-1",
      verifyToken: "verify-1",
      version: "v1.0",
    })

    const row = {
      createdAt: new Date("2026-08-12T00:00:00Z"),
      id: "platform-row",
      publicConfig: { clientId: "thread-app" },
      type: "threads",
      updatedAt: new Date("2026-08-12T00:00:00Z"),
      userId: null,
      value: { encrypted: true },
    }

    const limit = vi.fn().mockResolvedValue([row])
    const orderBy = vi.fn(() => ({ limit }))
    const where = vi.fn(() => ({ orderBy }))
    const from = vi.fn(() => ({ where }))
    const tx = { select: vi.fn(() => ({ from })) } as never

    const result =
      await platformCredentialService.findDecryptedThreadsByClientId({
        clientId: "thread-app",
        tx,
      })

    expect(result).toEqual({
      config: {
        clientId: "thread-app",
        clientSecret: "secret-1",
        verifyToken: "verify-1",
        version: "v1.0",
      },
      createdAt: row.createdAt,
      id: "platform-row",
      publicConfig: { clientId: "thread-app" },
      type: "threads",
      updatedAt: row.updatedAt,
      userId: null,
    })
    expect(orderBy).toHaveBeenCalledOnce()
    expect(limit).toHaveBeenCalledWith(1)
    expect(encryptUtils.decryptObject).toHaveBeenCalledOnce()
  })

  test("returns undefined when no threads credential matches the clientId", async () => {
    const limit = vi.fn().mockResolvedValue([])
    const orderBy = vi.fn(() => ({ limit }))
    const where = vi.fn(() => ({ orderBy }))
    const from = vi.fn(() => ({ where }))
    const tx = { select: vi.fn(() => ({ from })) } as never

    await expect(
      platformCredentialService.findDecryptedThreadsByClientId({
        clientId: "missing-app",
        tx,
      }),
    ).resolves.toBeUndefined()
  })
})

describe("strict credential lookups", () => {
  const failure = new Error("decrypt failed")

  test("non-strict findDecryptedForUser swallows failures", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockRejectedValue(
      failure,
    )
    expect(
      await platformCredentialService.findDecryptedForUser({
        userId: "u1",
        type: "messenger",
      }),
    ).toBeUndefined()
  })

  test("strict findDecryptedForUser rethrows failures", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockRejectedValue(
      failure,
    )
    await expect(
      platformCredentialService.findDecryptedForUser({
        userId: "u1",
        type: "messenger",
        strict: true,
      }),
    ).rejects.toBe(failure)
  })

  test("non-strict findDecryptedPlatform swallows failures", async () => {
    vi.spyOn(platformCredentialService, "findPlatform").mockRejectedValue(
      failure,
    )
    expect(
      await platformCredentialService.findDecryptedPlatform({
        type: "messenger",
      }),
    ).toBeUndefined()
  })

  test("strict findDecryptedPlatform rethrows failures", async () => {
    vi.spyOn(platformCredentialService, "findPlatform").mockRejectedValue(
      failure,
    )
    await expect(
      platformCredentialService.findDecryptedPlatform({
        type: "messenger",
        strict: true,
      }),
    ).rejects.toBe(failure)
  })

  test("resolveForOwner forwards strict to the platform fallback", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      undefined,
    )
    const platform = vi
      .spyOn(platformCredentialService, "findDecryptedPlatform")
      .mockResolvedValue(PLATFORM as never)

    await platformCredentialService.resolveForOwner({
      ownerId: "owner-1",
      type: "messenger",
      strict: true,
    })

    expect(platform).toHaveBeenCalledWith(
      expect.objectContaining({ strict: true }),
    )
  })

  test("non-strict resolveForOwner swallows an own lookup failure without falling back", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockRejectedValue(
      failure,
    )
    const platform = vi.spyOn(
      platformCredentialService,
      "findDecryptedPlatform",
    )

    await expect(
      platformCredentialService.resolveForOwner({
        ownerId: "owner-1",
        type: "messenger",
      }),
    ).resolves.toBeUndefined()

    expect(platform).not.toHaveBeenCalled()
  })

  test("strict resolveForOwner propagates an own-credential failure without falling back", async () => {
    tenantService.findByOwner.mockResolvedValue({ status: "active" })
    vi.spyOn(platformCredentialService, "findForUser").mockRejectedValue(
      failure,
    )
    const platform = vi.spyOn(
      platformCredentialService,
      "findDecryptedPlatform",
    )
    await expect(
      platformCredentialService.resolveForOwner({
        ownerId: "owner-1",
        type: "messenger",
        strict: true,
      }),
    ).rejects.toBe(failure)
    expect(platform).not.toHaveBeenCalled()
  })
})

describe("credential upserts", () => {
  test("returns the user credential ID from the database upsert", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "credential-1" }])
    const onConflictDoUpdate = vi.fn(() => ({ returning }))
    const values = vi.fn(() => ({ onConflictDoUpdate }))
    Object.assign(db, { insert: vi.fn(() => ({ values })) })
    vi.mocked(encryptUtils.encryptObject).mockResolvedValue("encrypted-value")

    await expect(
      platformCredentialService.upsert({
        userId: "user-1",
        type: "messenger",
        config: { clientId: "client-1", clientSecret: "secret-1" },
      }),
    ).resolves.toEqual({ id: "credential-1" })
    expect(returning).toHaveBeenCalledWith({ id: "id" })
  })
})

describe("googleAds hasDeveloperToken derivation (legacy rows)", () => {
  const legacyRow = {
    id: "g1",
    type: "googleAds",
    userId: null,
    value: {},
    publicConfig: { clientId: "cid", uploadMethod: "dataManager" },
  }

  test("legacy row whose encrypted value holds a token reads true, token never leaked", async () => {
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      legacyRow as never,
    )
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "cid",
      clientSecret: "s3cret",
      developerToken: "tok-123",
    } as never)

    const result = await platformCredentialService.findPlatformPublic({
      type: "googleAds",
    })

    expect(result?.publicConfig).toEqual({
      clientId: "cid",
      uploadMethod: "dataManager",
      hasDeveloperToken: true,
    })
    expect(JSON.stringify(result)).not.toContain("tok-123")
    expect(JSON.stringify(result)).not.toContain("s3cret")
  })

  test("legacy row without a token reads false", async () => {
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      legacyRow as never,
    )
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "cid",
      clientSecret: "s3cret",
    } as never)

    const result = await platformCredentialService.findPlatformPublic({
      type: "googleAds",
    })

    expect(result?.publicConfig).toMatchObject({ hasDeveloperToken: false })
  })

  test("row already carrying the flag is not decrypted", async () => {
    vi.mocked(encryptUtils.decryptObject).mockClear()
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue({
      ...legacyRow,
      publicConfig: { ...legacyRow.publicConfig, hasDeveloperToken: true },
    } as never)

    const result = await platformCredentialService.findPlatformPublic({
      type: "googleAds",
    })

    expect(result?.publicConfig).toMatchObject({ hasDeveloperToken: true })
    expect(encryptUtils.decryptObject).not.toHaveBeenCalled()
  })

  test("resolvePublicForUser derives the flag for the user's own legacy row", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue({
      ...legacyRow,
      userId: "user-1",
    } as never)
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({
      clientId: "cid",
      clientSecret: "s",
      developerToken: "tok",
    } as never)

    const result = await platformCredentialService.resolvePublicForUser({
      userId: "user-1",
      type: "googleAds",
    })

    expect(result?.publicConfig).toMatchObject({ hasDeveloperToken: true })
  })

  test("non-googleAds rows are never decrypted", async () => {
    vi.mocked(encryptUtils.decryptObject).mockClear()
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      PLATFORM as never,
    )

    const result = await platformCredentialService.findPlatformPublic({
      type: "messenger",
    })

    expect(result?.publicConfig).toEqual(PLATFORM.publicConfig)
    expect(encryptUtils.decryptObject).not.toHaveBeenCalled()
  })
})

describe("webhook secret proof", () => {
  const row = {
    id: "z1",
    type: "zalo",
    userId: null,
    value: { cipher: "v1" },
    isVerified: false,
    verifiedAt: null,
    publicConfig: { clientId: "app", version: "v2.0", hasVerifyToken: true },
  }

  const proofOf = async (overrides: object = {}) => {
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue({
      ...row,
      ...overrides,
    } as never)
    vi.mocked(encryptUtils.decryptObject).mockResolvedValue({} as never)
    const credential = await platformCredentialService.findDecryptedPlatform({
      type: "zalo",
    })
    return credential?.webhookSecretProof
  }

  const mockUpdate = (where = vi.fn().mockResolvedValue(undefined)) => {
    const set = vi.fn(() => ({ where }))
    Object.assign(db, { update: vi.fn(() => ({ set })) })
    return { set, where }
  }

  const mockCurrentRow = (current: object[]) => {
    const limit = vi.fn().mockResolvedValue(current)
    const where = vi.fn(() => ({ limit }))
    Object.assign(db, { select: vi.fn(() => ({ from: () => ({ where }) })) })
  }

  beforeEach(() => {
    vi.mocked(eq).mockClear()
    vi.mocked(invalidateCacheByTags).mockClear()
  })

  test("a key not entered cannot be proven", async () => {
    await expect(
      proofOf({
        publicConfig: {
          clientId: "app",
          version: "v2.0",
          hasVerifyToken: false,
        },
      }),
    ).resolves.toBeUndefined()
  })

  test("a credential without publicConfig decrypts and has no proof", async () => {
    await expect(proofOf({ publicConfig: undefined })).resolves.toBeUndefined()
  })

  test("marks only the exact secret that was read, then refreshes the cache", async () => {
    const proof = await proofOf()
    const { set } = mockUpdate()

    await proof?.markProven()

    expect(proof?.isProven).toBe(false)
    expect(set).toHaveBeenCalledWith({
      isVerified: true,
      verifiedAt: expect.any(Date),
    })
    expect(eq).toHaveBeenCalledWith("id", "z1")
    expect(eq).toHaveBeenCalledWith("value", { cipher: "v1" })
    expect(eq).toHaveBeenCalledWith("isVerified", false)
    expect(invalidateCacheByTags).toHaveBeenCalledWith(["cred:p:zalo"])
  })

  test("a failed write does not fail the delivery", async () => {
    const proof = await proofOf()
    mockUpdate(vi.fn().mockRejectedValue(new Error("db down")))

    await expect(proof?.markProven()).resolves.toBeUndefined()
  })

  test("a failed cache refresh does not fail markProven", async () => {
    const proof = await proofOf()
    mockUpdate()
    vi.mocked(invalidateCacheByTags).mockRejectedValueOnce(
      new Error("redis down"),
    )

    await expect(proof?.markProven()).resolves.toBeUndefined()

    const { logger } = await import("../src/logger")
    expect(logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error), credentialId: "z1" },
      expect.any(String),
    )
  })

  test("a failed cache refresh does not fail isCurrentlyProven", async () => {
    const proof = await proofOf({ isVerified: true })
    mockCurrentRow([])
    vi.mocked(invalidateCacheByTags).mockRejectedValueOnce(
      new Error("redis down"),
    )

    await expect(proof?.isCurrentlyProven()).resolves.toBe(false)
  })

  test("a failed database read in isCurrentlyProven still throws", async () => {
    const proof = await proofOf()
    const limit = vi.fn().mockRejectedValue(new Error("db down"))
    Object.assign(db, {
      select: vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })),
    })

    await expect(proof?.isCurrentlyProven()).rejects.toThrow("db down")
  })

  test("a decrypted old-form row exposes no key and no proof", async () => {
    await proofOf({
      publicConfig: {
        clientId: "app",
        version: "v2.0",
        verifyToken: "made-up",
      },
    })
    const credential = await platformCredentialService.findDecryptedPlatform({
      type: "zalo",
    })

    expect(credential?.publicConfig).toEqual({
      clientId: "app",
      version: "v2.0",
      hasVerifyToken: false,
    })
    expect(credential?.webhookSecretProof).toBeUndefined()
  })

  test("an unverified key that is still unverified does not purge the cache", async () => {
    const proof = await proofOf()
    mockCurrentRow([{ isVerified: false }])

    await expect(proof?.isCurrentlyProven()).resolves.toBe(false)
    expect(invalidateCacheByTags).not.toHaveBeenCalled()
  })

  test("a stale proof is refused and the cache refreshed", async () => {
    const proof = await proofOf({ isVerified: true, userId: "user-1" })

    mockCurrentRow([{ isVerified: true }])
    await expect(proof?.isCurrentlyProven()).resolves.toBe(true)
    expect(invalidateCacheByTags).not.toHaveBeenCalled()

    mockCurrentRow([])
    await expect(proof?.isCurrentlyProven()).resolves.toBe(false)
    expect(invalidateCacheByTags).toHaveBeenCalledWith(["cred:u:user-1"])
  })

  test("a key proven since the cache was filled is accepted and the cache refreshed", async () => {
    const proof = await proofOf()
    mockCurrentRow([{ isVerified: true }])

    await expect(proof?.isCurrentlyProven()).resolves.toBe(true)
    expect(invalidateCacheByTags).toHaveBeenCalledWith(["cred:p:zalo"])
  })

  test("the public view never carries a key saved by the old form", async () => {
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue({
      ...row,
      publicConfig: {
        clientId: "app",
        version: "v2.0",
        verifyToken: "made-up",
      },
    } as never)

    await expect(
      platformCredentialService.findPlatformPublic({ type: "zalo" }),
    ).resolves.toEqual({
      publicConfig: { clientId: "app", version: "v2.0", hasVerifyToken: false },
      isVerified: false,
      notice: "reenterWebhookSecret",
    })
  })

  test("saving the platform credential resets the verification unless it is kept", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "z1" }])
    const onConflictDoUpdate = vi.fn(() => ({ returning }))
    Object.assign(db, {
      insert: vi.fn(() => ({ values: () => ({ onConflictDoUpdate }) })),
    })
    const verifiedAt = new Date("2026-12-31T00:00:00Z")
    const save = (kept: object) =>
      platformCredentialService.upsertPlatform({
        type: "messenger",
        config: { clientId: "c" } as never,
        ...kept,
      })

    await save({})
    await save({ isVerified: true, verifiedAt })

    expect(onConflictDoUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        set: expect.objectContaining({ isVerified: false, verifiedAt: null }),
      }),
    )
    expect(onConflictDoUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        set: expect.objectContaining({ isVerified: true, verifiedAt }),
      }),
    )
  })
})

describe("credential notice", () => {
  const oldZaloRow = {
    id: "z1",
    type: "zalo",
    isVerified: false,
    publicConfig: { clientId: "app", version: "v2.0", verifyToken: "made-up" },
  }

  test("the user's own old row carries the notice, and the token stays out of the view", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue({
      ...oldZaloRow,
      userId: "user-1",
    } as never)

    const result = await platformCredentialService.resolvePublicForUser({
      userId: "user-1",
      type: "zalo",
    })

    expect(result?.notice).toBe("reenterWebhookSecret")
    expect(result?.publicConfig).not.toHaveProperty("verifyToken")
  })

  test("an inherited platform row gives a reseller no notice", async () => {
    vi.spyOn(platformCredentialService, "findForUser").mockResolvedValue(
      undefined,
    )
    vi.spyOn(platformCredentialService, "findPlatform").mockResolvedValue(
      oldZaloRow as never,
    )

    const result = await platformCredentialService.resolvePublicForUser({
      userId: "user-1",
      type: "zalo",
    })

    expect(result).toMatchObject({ isInherited: true, notice: null })
  })
})
