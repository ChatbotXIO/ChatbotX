import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const tx = { tag: "tx" }
  return {
    tx,
    transaction: vi.fn(
      async (fn: (t: unknown) => Promise<unknown>) => await fn(tx),
    ),
    deleteByIdForUser: vi.fn(),
    deleteAllForUser: vi.fn(),
    revokeByIssuerCredential: vi.fn(async () => 1),
    invalidateCacheTags: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/partials", () => ({
  MAX_ACCOUNT_API_TOKENS: 10,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  accountApiTokenRepository: {
    deleteByIdForUser: mocks.deleteByIdForUser,
    deleteAllForUser: mocks.deleteAllForUser,
  },
  connectLinkBundleRepository: {
    revokeByIssuerCredential: mocks.revokeByIssuerCredential,
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn(),
  invalidateCacheByTags: mocks.invalidateCacheTags,
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: mocks.audit,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const { accountCredentialId } = await import(
  "../src/account-api-token/credential-id"
)
const { accountApiTokenService } = await import(
  "../src/account-api-token/service"
)

describe("accountApiTokenService.deleteToken", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.revokeByIssuerCredential.mockResolvedValue(1)
  })

  test("revokes the token's links with the account:<id> credential, in the delete transaction", async () => {
    mocks.deleteByIdForUser.mockResolvedValue(true)
    await expect(
      accountApiTokenService.deleteToken({ userId: "u1", id: "42" }),
    ).resolves.toBe(true)
    expect(mocks.deleteByIdForUser).toHaveBeenCalledWith(
      { userId: "u1", id: "42" },
      mocks.tx,
    )
    expect(mocks.revokeByIssuerCredential).toHaveBeenCalledWith(
      { issuerCredentialId: accountCredentialId("42") },
      mocks.tx,
    )
    // The id stored on a link at issue time is the same shared helper's output.
    expect(accountCredentialId("42")).toBe("account:42")
  })

  test("a failed link revoke fails the delete (rolled back) and leaves the cache alone", async () => {
    mocks.deleteByIdForUser.mockResolvedValue(true)
    mocks.revokeByIssuerCredential.mockRejectedValue(new Error("db down"))
    await expect(
      accountApiTokenService.deleteToken({ userId: "u1", id: "42" }),
    ).rejects.toThrow("db down")
    expect(mocks.invalidateCacheTags).not.toHaveBeenCalled()
  })

  test("a token that does not exist revokes nothing", async () => {
    mocks.deleteByIdForUser.mockResolvedValue(false)
    await expect(
      accountApiTokenService.deleteToken({ userId: "u1", id: "42" }),
    ).resolves.toBe(false)
    expect(mocks.revokeByIssuerCredential).not.toHaveBeenCalled()
  })
})

describe("accountApiTokenService.deleteAllForUser", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.revokeByIssuerCredential.mockResolvedValue(1)
  })

  test("deletes every token and the links each one issued, in one transaction", async () => {
    mocks.deleteAllForUser.mockResolvedValue(["41", "42"])

    await accountApiTokenService.deleteAllForUser({ userId: "u1" })

    expect(mocks.deleteAllForUser).toHaveBeenCalledWith("u1", mocks.tx)
    for (const id of ["41", "42"]) {
      expect(mocks.revokeByIssuerCredential).toHaveBeenCalledWith(
        { issuerCredentialId: accountCredentialId(id) },
        mocks.tx,
      )
    }
    expect(mocks.invalidateCacheTags).toHaveBeenCalledOnce()
  })

  test("leaves the cache alone when the user had no token", async () => {
    mocks.deleteAllForUser.mockResolvedValue([])

    await accountApiTokenService.deleteAllForUser({ userId: "u1" })

    expect(mocks.invalidateCacheTags).not.toHaveBeenCalled()
  })
})
