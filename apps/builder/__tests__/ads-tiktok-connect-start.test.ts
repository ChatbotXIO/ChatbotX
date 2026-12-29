// @vitest-environment node

/**
 * The start of the TikTok Ads connect: `adsActionClient` (the `ads` permission
 * gate), a `tiktok_ads` session bound to the credential owner, host and the
 * Connections page, and the redirect to the authorization URL copied from the
 * TikTok app page with `state = "<sessionId>.<nonce>"`. Without the `tiktokAds`
 * platform credential nothing is created and nothing is called.
 */

import { beforeEach, describe, expect, test, vi } from "vitest"
import { connectTiktokAds } from "../src/features/integration-tiktok-ads/actions/connect.action"
import { CONNECT_SESSION_STATE_PATTERN } from "../src/lib/oauth-state"

type ActionHandler = (args: {
  ctx: { user: { id: string }; workspace: { id: string } }
}) => Promise<unknown>

const {
  mockStartSession,
  mockRedirect,
  mockResolveForOwner,
  mockSetBindingCookie,
} = vi.hoisted(() => ({
  mockStartSession: vi.fn(),
  mockRedirect: vi.fn(),
  mockResolveForOwner: vi.fn(),
  mockSetBindingCookie: vi.fn(),
}))

vi.mock("@/lib/connect-session-browser-binding", () => ({
  setConnectSessionBindingCookie: mockSetBindingCookie,
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.action = (handler: ActionHandler) => handler
  return { adsActionClient: chain }
})
vi.mock("@chatbotx.io/business/ads-connect", () => ({
  adsConnectService: { startSession: mockStartSession },
}))
vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: { resolveForOwner: mockResolveForOwner },
}))
vi.mock("next/navigation", () => ({ redirect: mockRedirect }))
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => `t:${key}`),
}))
vi.mock("@/lib/domain", () => ({
  getOriginUrlFromHeader: vi.fn(async () => "https://app.example.com/space"),
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
}))

const ctx = { user: { id: "user_1" }, workspace: { id: "ws_1" } }
const run = () => (connectTiktokAds as unknown as ActionHandler)({ ctx })

describe("TikTok Ads connect start", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockStartSession.mockResolvedValue({
      session: { id: "1001" },
      nonce: "abcDEF123_-",
      browserBindingSecret: "browser-secret",
    })
    mockResolveForOwner.mockResolvedValue({
      config: {
        appId: "app-1",
        secret: "secret-1",
        authorizationUrl:
          "https://business-api.tiktok.com/portal/auth?app_id=app-1&state=old&redirect_uri=https%3A%2F%2Fapp.example.com%2Fintegrations%2Ftiktok-ads%2Fcallback",
      },
    })
  })

  test("binds a tiktok_ads session to the owner, host and Connections page", async () => {
    await run()

    expect(mockResolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "tiktokAds",
    })
    expect(mockStartSession).toHaveBeenCalledWith({
      purpose: "tiktok_ads",
      requestContext: {},
      workspaceId: "ws_1",
      actorUserId: "user_1",
      platformOwnerId: "owner-1",
      originHost: "app.example.com",
      returnUrl: "/space/ws_1/ads/connections",
      bindToBrowser: true,
    })
    expect(mockSetBindingCookie).toHaveBeenCalledWith(
      { id: "1001" },
      "browser-secret",
    )
  })

  test("redirects to the configured URL with state replaced by the raw session state", async () => {
    await run()

    const url = new URL(mockRedirect.mock.calls[0][0])
    expect(url.hostname).toBe("business-api.tiktok.com")
    expect(url.searchParams.getAll("state")).toEqual(["1001.abcDEF123_-"])
    expect(url.searchParams.get("state")).toMatch(CONNECT_SESSION_STATE_PATTERN)
    expect(url.searchParams.get("app_id")).toBe("app-1")
  })

  test("without a platform credential it returns the not-yet-available message (no error) and creates nothing", async () => {
    mockResolveForOwner.mockResolvedValue(undefined)
    const fetchSpy = vi.spyOn(globalThis, "fetch")

    await expect(run()).resolves.toEqual({
      notYetAvailableMessage: "t:ads.errors.notYetAvailable",
    })

    expect(mockStartSession).not.toHaveBeenCalled()
    expect(mockSetBindingCookie).not.toHaveBeenCalled()
    expect(mockRedirect).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
