import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  hiddenFeatures: vi.fn(),
  googleConnected: vi.fn(),
  tiktokRow: vi.fn(),
  metaWorkspaceSource: vi.fn(),
  metaChannelSources: vi.fn(),
  channelConnection: vi.fn(),
}))
vi.mock("../src/messaging-ads-connection/service", () => ({
  messagingAdsConnectionService: {
    findForIntegration: mocks.channelConnection,
  },
}))

vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { resolveHiddenFeatures: mocks.hiddenFeatures },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: () => Promise.resolve({ tenantId: "t1" }) },
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: { hasIntegration: mocks.googleConnected },
}))
vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: { findByWorkspaceId: mocks.tiktokRow },
}))
vi.mock("../src/ads-analytics/reporting-sources", () => ({
  loadWorkspaceSource: mocks.metaWorkspaceSource,
  loadChannelSources: mocks.metaChannelSources,
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))

const { assertAdsConnectionAllowed, listHiddenNetworksWithConnection } =
  await import("../src/ads-analytics/network-visibility")

beforeEach(() => {
  mocks.hiddenFeatures.mockReset().mockResolvedValue(new Set())
  mocks.googleConnected.mockReset().mockResolvedValue(false)
  mocks.tiktokRow.mockReset().mockResolvedValue(null)
  mocks.metaWorkspaceSource.mockReset().mockResolvedValue(null)
  mocks.metaChannelSources.mockReset().mockResolvedValue([])
  mocks.channelConnection.mockReset().mockResolvedValue(null)
})

describe("a new ads connection of a hidden network", () => {
  test("is refused on the server when the tenant hides the network (or all of Ads)", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.tiktok"]))
    await expect(
      assertAdsConnectionAllowed({
        workspaceId: "w",
        target: { kind: "tiktokAds" },
      }),
    ).rejects.toMatchObject({ code: "adsNetworkHidden", httpStatusCode: 403 })
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads"]))
    await expect(
      assertAdsConnectionAllowed({
        workspaceId: "w",
        target: { kind: "googleAds" },
      }),
    ).rejects.toMatchObject({ code: "adsNetworkHidden" })
  })

  test("only the exact existing connection may be renewed: another channel's, or an Ads-wide one, is a new connection", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.meta"]))
    mocks.channelConnection.mockImplementation(
      async ({ integrationId }: { integrationId: string }) =>
        integrationId === "page-a" ? { id: "c1" } : null,
    )
    const channelTarget = (integrationId: string) => ({
      workspaceId: "w",
      target: {
        kind: "clickToMessage" as const,
        channel: "messenger" as const,
        integrationId,
      },
    })
    await expect(
      assertAdsConnectionAllowed(channelTarget("page-a")),
    ).resolves.toBeUndefined()
    await expect(
      assertAdsConnectionAllowed(channelTarget("page-b")),
    ).rejects.toMatchObject({ code: "adsNetworkHidden" })
    await expect(
      assertAdsConnectionAllowed({
        workspaceId: "w",
        target: { kind: "adsWide" },
      }),
    ).rejects.toMatchObject({ code: "adsNetworkHidden" })
  })

  test("a visible network connects without any lookup of existing connections", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.google"]))
    await expect(
      assertAdsConnectionAllowed({
        workspaceId: "w",
        target: { kind: "tiktokAds" },
      }),
    ).resolves.toBeUndefined()
    expect(mocks.tiktokRow).not.toHaveBeenCalled()
  })

  test("the hidden networks the workspace still has a connection of keep their pages; none is read when nothing is hidden", async () => {
    mocks.metaChannelSources.mockResolvedValue([{ ref: { kind: "channel" } }])
    expect(
      await listHiddenNetworksWithConnection(
        "w",
        new Set(["ads.meta", "ads.google"]),
      ),
    ).toEqual(new Set(["meta"]))
    mocks.googleConnected.mockClear()
    expect(await listHiddenNetworksWithConnection("w", new Set())).toEqual(
      new Set(),
    )
    expect(mocks.googleConnected).not.toHaveBeenCalled()
  })

  test("one network's failed lookup never rejects the layout's read: that network keeps its pages, the others answer as they are", async () => {
    mocks.tiktokRow.mockRejectedValue(new Error("db down"))
    mocks.googleConnected.mockResolvedValue(true)
    mocks.metaWorkspaceSource.mockRejectedValue(new Error("decrypt"))
    await expect(
      listHiddenNetworksWithConnection(
        "w",
        new Set(["ads.meta", "ads.google", "ads.tiktok"]),
      ),
    ).resolves.toEqual(new Set(["meta", "google", "tiktok"]))
    mocks.googleConnected.mockResolvedValue(false)
    expect(
      await listHiddenNetworksWithConnection(
        "w",
        new Set(["ads.google", "ads.tiktok"]),
      ),
    ).toEqual(new Set(["tiktok"]))
  })
})
