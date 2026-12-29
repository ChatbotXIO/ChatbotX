import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  deleteForWorkspace: vi.fn(),
  encryptObject: vi.fn(),
  updateWhere: vi.fn(),
  revoke: vi.fn(),
  loggerError: vi.fn(),
  audit: vi.fn(),
  markInvalidIfUnchanged: vi.fn(),
  invalidateCacheTags: vi.fn(),
  markAccountsDue: vi.fn(),
}))

vi.mock("../src/ads-attention/health-due", () => ({
  markAuthorizationAccountsDue: mocks.markAccountsDue,
}))

vi.mock("../src/ads-sync/rediscovery", () => ({
  requestRediscoveryAfterChange: () => Promise.resolve(),
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { integrationFacebookAdsModel: { findFirst: mocks.findFirst } },
    update: () => ({ set: () => ({ where: mocks.updateWhere }) }),
  },
  eq: vi.fn(),
  isDatabaseError: vi.fn(() => false),
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  integrationFacebookAdsModel: {},
  integrationModel: {},
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationFacebookAdsRepository: {
    deleteForWorkspace: mocks.deleteForWorkspace,
  },
  metaAdsGrantRepository: {
    markInvalidIfUnchanged: mocks.markInvalidIfUnchanged,
  },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { encryptObject: mocks.encryptObject },
}))
vi.mock("../src/meta-ads-grant", () => ({
  metaAdsGrantService: { releaseAdsPermissionsIfUnused: mocks.revoke },
}))
vi.mock("../src/logger", () => ({ logger: { error: mocks.loggerError } }))
vi.mock("../src/base.service", () => ({
  BaseService: class {
    audit = mocks.audit
    invalidateCacheTags = mocks.invalidateCacheTags
  },
}))

const { integrationFacebookAdsService } = await import(
  "../src/integration-facebook-ads/service"
)

const BOTH_TAGS = ["fb-ads:lists:ws-1", "fb-ads:insights:ws-1"]

const row = {
  id: "fb-1",
  integrationId: "int-1",
  workspaceId: "ws-1",
  facebookUserId: "fb-user-1",
  auth: { encrypted: true },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findFirst.mockResolvedValue(row)
  mocks.deleteForWorkspace.mockResolvedValue(row)
})

describe("integrationFacebookAdsService.revokeAndDisconnect", () => {
  test("releases the credentials of the row the delete returned, after dropping the cache", async () => {
    mocks.deleteForWorkspace.mockResolvedValue({
      ...row,
      id: "fb-2",
      facebookUserId: "fb-user-2",
      auth: { encrypted: "reconnected" },
    })
    mocks.invalidateCacheTags.mockImplementation(() => {
      expect(mocks.revoke).not.toHaveBeenCalled()
    })

    await integrationFacebookAdsService.revokeAndDisconnect("ws-1")

    expect(mocks.deleteForWorkspace).toHaveBeenCalledWith("ws-1")
    expect(mocks.invalidateCacheTags).toHaveBeenCalledWith(BOTH_TAGS)
    expect(mocks.revoke).toHaveBeenCalledWith({
      facebookUserId: "fb-user-2",
      auth: { encrypted: "reconnected" },
      exclude: {
        table: "integrationFacebookAds",
        id: "fb-2",
        workspaceId: "ws-1",
      },
    })
  })

  test("a row of an unknown Facebook user is still handed over (the service decides)", async () => {
    mocks.deleteForWorkspace.mockResolvedValue({ ...row, facebookUserId: null })

    await integrationFacebookAdsService.revokeAndDisconnect("ws-1")

    expect(mocks.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ facebookUserId: null }),
    )
  })

  test("a failing cache drop does not skip the release", async () => {
    mocks.invalidateCacheTags.mockRejectedValue(new Error("redis down"))

    await integrationFacebookAdsService.revokeAndDisconnect("ws-1")

    expect(mocks.revoke).toHaveBeenCalledTimes(1)
  })

  test("deleting nothing releases nothing and drops no cache", async () => {
    mocks.deleteForWorkspace.mockResolvedValue(null)

    await expect(
      integrationFacebookAdsService.revokeAndDisconnect("ws-1"),
    ).resolves.toBeUndefined()

    expect(mocks.revoke).not.toHaveBeenCalled()
    expect(mocks.invalidateCacheTags).not.toHaveBeenCalled()
  })
})

describe("integrationFacebookAdsService cache invalidation", () => {
  test("reconnecting an existing connection drops both cached tag sets", async () => {
    mocks.encryptObject.mockResolvedValue({ encrypted: true })

    await integrationFacebookAdsService.upsert({
      workspaceId: "ws-1",
      auth: { accessToken: "new" } as never,
      tokenExpiresAt: null,
    })

    expect(mocks.invalidateCacheTags).toHaveBeenCalledWith(BOTH_TAGS)
  })
})

describe("integrationFacebookAdsService.markInvalidIfUnchanged", () => {
  const input = { id: "fb-1", workspaceId: "ws-1", authSnapshot: { a: 1 } }

  test("drops the workspace's cached Graph reads when the row was updated", async () => {
    mocks.markInvalidIfUnchanged.mockResolvedValue(true)

    await integrationFacebookAdsService.markInvalidIfUnchanged(input)

    // Both TTL classes: the list set (60 s) must not be the only one dropped.
    expect(mocks.invalidateCacheTags).toHaveBeenCalledWith([
      "fb-ads:lists:ws-1",
      "fb-ads:insights:ws-1",
    ])
    // Its ad accounts are checked at the next health scan (reconnect, with no sync running).
    expect(mocks.markAccountsDue).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      authorizationKind: "facebookAdsWorkspace",
      authorizationId: "fb-1",
    })
  })

  test("keeps the caches when the auth changed in the meantime (reconnect won)", async () => {
    mocks.markInvalidIfUnchanged.mockResolvedValue(false)

    await integrationFacebookAdsService.markInvalidIfUnchanged(input)

    expect(mocks.invalidateCacheTags).not.toHaveBeenCalled()
    expect(mocks.markAccountsDue).not.toHaveBeenCalled()
  })
})
