import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  loadWorkspaceSource: vi.fn(),
  loadChannelSources: vi.fn(),
  storedAuthorizationState: vi.fn(),
  getPublicSetup: vi.fn(),
}))

vi.mock("../src/ads-analytics/reporting-sources", () => ({
  loadWorkspaceSource: mocks.loadWorkspaceSource,
  loadChannelSources: mocks.loadChannelSources,
  storedAuthorizationState: mocks.storedAuthorizationState,
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: { getPublicSetup: mocks.getPublicSetup },
}))

const { readAuthorizationStates } = await import(
  "../src/ads-attention/authorization-state"
)

const NOW = new Date("2026-12-26T12:00:00Z")
const EXPIRES_AT = new Date("2026-12-27T12:00:00Z")

beforeEach(() => {
  mocks.loadWorkspaceSource
    .mockReset()
    .mockResolvedValue({ ref: { kind: "workspace", id: "source-1" } })
  mocks.loadChannelSources
    .mockReset()
    .mockResolvedValue([
      { ref: { kind: "channel", id: "conn-1" } },
      { ref: { kind: "channel", id: "conn-2" } },
    ])
  mocks.storedAuthorizationState
    .mockReset()
    .mockImplementation((source: { ref: { id: string } }) =>
      Promise.resolve(
        source.ref.id === "conn-2"
          ? { status: "reconnectRequired", expiresAt: null }
          : { status: "connected", expiresAt: EXPIRES_AT },
      ),
    )
  mocks.getPublicSetup
    .mockReset()
    .mockResolvedValue({ connected: true, readiness: "needs_reauth" })
})

describe("readAuthorizationStates", () => {
  test("each kind is read once and every path gets its own connection's stored state, in order", async () => {
    expect(
      await readAuthorizationStates(
        "w",
        [
          { kind: "messagingAdsConnection", id: "conn-1" },
          { kind: "messagingAdsConnection", id: "conn-2" },
          { kind: "facebookAdsWorkspace", id: "source-1" },
          { kind: "googleAds", id: "google-connection" },
          { kind: "tiktokAds", id: "tiktok-row" },
        ],
        NOW,
      ),
    ).toEqual([
      { status: "connected", expiresAt: EXPIRES_AT },
      { status: "reconnectRequired", expiresAt: null },
      { status: "connected", expiresAt: EXPIRES_AT },
      { status: "reconnectRequired", expiresAt: null },
      // A TikTok token never expires and has no stored state.
      { status: "unknown", expiresAt: null },
    ])
    expect(mocks.loadChannelSources).toHaveBeenCalledTimes(1)
  })

  test("a connection that is no longer stored, or a Google setup that is gone, is unknown (never a reconnect)", async () => {
    mocks.loadWorkspaceSource.mockResolvedValue(null)
    mocks.getPublicSetup.mockResolvedValue({
      connected: false,
      readiness: null,
    })
    expect(
      await readAuthorizationStates(
        "w",
        [
          { kind: "messagingAdsConnection", id: "removed" },
          { kind: "facebookAdsWorkspace", id: "source-1" },
          { kind: "googleAds", id: "google-connection" },
        ],
        NOW,
      ),
    ).toEqual([
      { status: "unknown", expiresAt: null },
      { status: "unknown", expiresAt: null },
      { status: "unknown", expiresAt: null },
    ])
  })
})
