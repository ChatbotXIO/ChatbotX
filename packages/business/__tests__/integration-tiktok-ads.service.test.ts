import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteForWorkspace: vi.fn(),
  findByWorkspaceId: vi.fn(),
  replaceGrantForWorkspace: vi.fn(),
  resolveForOwner: vi.fn(),
  decrypt: vi.fn(),
  revoke: vi.fn(),
  audit: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationTiktokAdsRepository: {
    deleteForWorkspace: mocks.deleteForWorkspace,
    findByWorkspaceId: mocks.findByWorkspaceId,
    replaceGrantForWorkspace: mocks.replaceGrantForWorkspace,
  },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptObject: mocks.decrypt, encryptObject: vi.fn() },
  encryptedDataSchema: { parse: (value: unknown) => value },
}))
vi.mock("@chatbotx.io/integration-tiktok-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-tiktok-ads")
  >()),
  revokeAccessToken: mocks.revoke,
}))
vi.mock("../src/platform-credential/service", () => ({
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
}))
vi.mock("../src/google-ads/owner", () => ({
  resolveCredentialOwnerIdForWorkspace: () => Promise.resolve("owner-1"),
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: mocks.audit,
}))

const { integrationTiktokAdsService } = await import(
  "../src/integration-tiktok-ads/service"
)

const ROW = { id: "1", integrationId: "2", workspaceId: "w", auth: { blob: 1 } }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.deleteForWorkspace.mockResolvedValue(ROW)
  mocks.resolveForOwner.mockResolvedValue({
    config: { appId: "app-1", secret: "secret-1" },
  })
  mocks.decrypt.mockResolvedValue({ accessToken: "tok" })
  mocks.revoke.mockResolvedValue(undefined)
})

describe("integrationTiktokAdsService.disconnect", () => {
  test("deletes first, then revokes the token of the deleted row", async () => {
    await integrationTiktokAdsService.disconnect("w")

    expect(mocks.deleteForWorkspace).toHaveBeenCalledWith("w")
    expect(mocks.revoke).toHaveBeenCalledWith(
      { appId: "app-1", secret: "secret-1" },
      "tok",
    )
    expect(mocks.deleteForWorkspace.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.revoke.mock.invocationCallOrder[0] as number,
    )
  })

  test("is idempotent: nothing connected means nothing revoked", async () => {
    mocks.deleteForWorkspace.mockResolvedValue(null)

    await expect(
      integrationTiktokAdsService.disconnect("w"),
    ).resolves.toBeUndefined()
    expect(mocks.revoke).not.toHaveBeenCalled()
  })

  test("a failed revoke never fails the disconnect", async () => {
    mocks.revoke.mockRejectedValue(new Error("tiktok down"))

    await expect(
      integrationTiktokAdsService.disconnect("w"),
    ).resolves.toBeUndefined()
  })

  test("a missing platform credential skips the revoke but still disconnects", async () => {
    mocks.resolveForOwner.mockResolvedValue(undefined)

    await expect(
      integrationTiktokAdsService.disconnect("w"),
    ).resolves.toBeUndefined()
    expect(mocks.revoke).not.toHaveBeenCalled()
  })

  test("an undecryptable token skips the revoke but still disconnects", async () => {
    mocks.decrypt.mockRejectedValue(new Error("bad key"))

    await expect(
      integrationTiktokAdsService.disconnect("w"),
    ).resolves.toBeUndefined()
    expect(mocks.revoke).not.toHaveBeenCalled()
  })
})

describe("integrationTiktokAdsService.upsert", () => {
  const grant = (accessToken: string) => ({
    workspaceId: "w",
    auth: { accessToken } as never,
    scopes: [1],
    advertisers: [],
  })

  test("a reconnect revokes the token it replaced", async () => {
    mocks.replaceGrantForWorkspace.mockResolvedValue({
      previousAuth: { blob: 1 },
    })

    await integrationTiktokAdsService.upsert(grant("new"))

    expect(mocks.revoke).toHaveBeenCalledWith(
      { appId: "app-1", secret: "secret-1" },
      "tok",
    )
  })

  test("a reconnect that returns the same token revokes nothing", async () => {
    mocks.replaceGrantForWorkspace.mockResolvedValue({
      previousAuth: { blob: 1 },
    })

    await integrationTiktokAdsService.upsert(grant("tok"))

    expect(mocks.revoke).not.toHaveBeenCalled()
  })

  test("a failed revoke never fails the reconnect", async () => {
    mocks.replaceGrantForWorkspace.mockResolvedValue({
      previousAuth: { blob: 1 },
    })
    mocks.revoke.mockRejectedValue(new Error("tiktok down"))

    await expect(
      integrationTiktokAdsService.upsert(grant("new")),
    ).resolves.toBeUndefined()
  })
})

describe("integrationTiktokAdsService.discardUnstoredGrant", () => {
  const discard = (accessToken: string) =>
    integrationTiktokAdsService.discardUnstoredGrant({
      workspaceId: "w",
      accessToken,
    })

  test("revokes nothing when the stored row holds the same token", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(ROW)

    await discard("tok")

    expect(mocks.revoke).not.toHaveBeenCalled()
  })

  test("revokes a token that differs from the stored one", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(ROW)

    await discard("other")

    expect(mocks.revoke).toHaveBeenCalledWith(
      { appId: "app-1", secret: "secret-1" },
      "other",
    )
  })

  test("revokes the token when nothing is stored", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(undefined)

    await discard("tok")

    expect(mocks.revoke).toHaveBeenCalledWith(
      { appId: "app-1", secret: "secret-1" },
      "tok",
    )
  })

  test("revokes nothing when the stored row cannot be read", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(ROW)
    mocks.decrypt.mockRejectedValue(new Error("bad key"))

    await expect(discard("other")).resolves.toBeUndefined()
    expect(mocks.revoke).not.toHaveBeenCalled()
  })
})
