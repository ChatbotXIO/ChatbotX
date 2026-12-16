import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  removeForIntegration: vi.fn(),
  invalidateMessagingAdsCache: vi.fn(),
  release: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  messagingAdsConnectionRepository: {
    removeForIntegration: mocks.removeForIntegration,
  },
}))

vi.mock("../src/messaging-ads-connection/graph-cache", () => ({
  invalidateMessagingAdsCache: mocks.invalidateMessagingAdsCache,
}))

vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { encryptObject: vi.fn() },
}))

vi.mock("../src/meta-ads-grant", () => ({
  metaAdsGrantService: { releaseAdsPermissionsIfUnused: mocks.release },
}))

vi.mock("../src/logger", () => ({
  logger: { error: mocks.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { messagingAdsConnectionService } = await import(
  "../src/messaging-ads-connection/service"
)

describe("messagingAdsConnectionService.revokeAndDisconnect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("invalidates the cache, then releases the credentials of the row the delete returned", async () => {
    mocks.removeForIntegration.mockResolvedValue({
      id: "conn-1",
      facebookUserId: "fb-user-1",
      auth: { encrypted: true },
    })
    mocks.invalidateMessagingAdsCache.mockImplementation(() => {
      expect(mocks.release).not.toHaveBeenCalled()
    })

    await messagingAdsConnectionService.revokeAndDisconnect({
      workspaceId: "ws-1",
      channel: "messenger",
      integrationId: "im-1",
    })

    expect(mocks.removeForIntegration).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationWhatsappId: null,
      integrationMessengerId: "im-1",
      integrationInstagramId: null,
    })
    expect(mocks.release).toHaveBeenCalledWith({
      facebookUserId: "fb-user-1",
      auth: { encrypted: true },
      exclude: {
        table: "messagingAdsConnection",
        id: "conn-1",
        workspaceId: "ws-1",
      },
    })
    expect(mocks.invalidateMessagingAdsCache).toHaveBeenCalledWith(
      "ws-1:messenger:im-1",
    )
  })

  test("a cache failure after the delete is logged and the release still runs", async () => {
    mocks.removeForIntegration.mockResolvedValue({
      id: "conn-1",
      facebookUserId: "fb-user-1",
      auth: { encrypted: true },
    })
    mocks.invalidateMessagingAdsCache.mockRejectedValue(new Error("redis down"))

    await expect(
      messagingAdsConnectionService.revokeAndDisconnect({
        workspaceId: "ws-1",
        channel: "messenger",
        integrationId: "im-1",
      }),
    ).resolves.toBeUndefined()

    expect(mocks.error).toHaveBeenCalled()
    expect(mocks.release).toHaveBeenCalledTimes(1)
  })

  test("nothing deleted -> no release, no cache drop, never throws", async () => {
    mocks.removeForIntegration.mockResolvedValue(null)

    await expect(
      messagingAdsConnectionService.revokeAndDisconnect({
        workspaceId: "ws-1",
        channel: "messenger",
        integrationId: "im-1",
      }),
    ).resolves.toBeUndefined()

    expect(mocks.release).not.toHaveBeenCalled()
    expect(mocks.invalidateMessagingAdsCache).not.toHaveBeenCalled()
  })
})
