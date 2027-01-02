// @vitest-environment node

/**
 * The start of an Ads OAuth connect: both buttons run on `adsActionClient` (the
 * `ads` permission gate) and bind the session to the credential
 * owner, host, return page and (for Click to Message) the integration, and
 * send the user to Meta with `state = "<sessionId>.<nonce>"`, the raw form the
 * callback hub resolves.
 */

import { FACEBOOK_ADS_SCOPES } from "@chatbotx.io/integration-facebook-ads"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { connectMessagingAdsAction } from "../src/features/ads-campaign/actions/connect.action"
import { messagingAdsScopesForChannel } from "../src/features/ads-campaign/lib/messaging-ads-scopes"
import { connectFacebookAds } from "../src/features/integration-facebook-ads/actions/connect.action"
import { CONNECT_SESSION_STATE_PATTERN } from "../src/lib/oauth-state"

type ActionHandler = (args: {
  bindArgsParsedInputs: readonly string[]
  parsedInput?: { channel: "whatsapp" | "messenger" | "instagram" }
  ctx: { user: { id: string }; workspace: { id: string } }
}) => Promise<unknown>

const { mockStartSession, mockRedirect, mockSetBindingCookie } = vi.hoisted(
  () => ({
    mockStartSession: vi.fn(),
    mockRedirect: vi.fn(),
    mockSetBindingCookie: vi.fn(),
  }),
)

vi.mock("@/lib/connect-session-browser-binding", () => ({
  setConnectSessionBindingCookie: mockSetBindingCookie,
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (handler: ActionHandler) => handler
  return { adsActionClient: chain }
})
vi.mock("@chatbotx.io/business/ads-connect", () => ({
  adsConnectService: { startSession: mockStartSession },
}))
vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: {
    resolveForOwner: vi.fn(async () => ({
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
    })),
  },
}))
vi.mock("next/navigation", () => ({ redirect: mockRedirect }))
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }))
vi.mock("@/lib/domain", () => ({
  getOriginUrlFromHeader: vi.fn(
    async () => "https://app.example.com/space/ws_1/settings/integrations",
  ),
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(
    async (_credential: unknown, path: string) =>
      `https://broker.example.com${path}`,
  ),
}))

const ctx = { user: { id: "user_1" }, workspace: { id: "ws_1" } }

const authorizeUrl = () => new URL(mockRedirect.mock.calls[0][0])

describe("Ads connect start", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockStartSession.mockResolvedValue({
      session: { id: "1001" },
      nonce: "abcDEF123_-",
      browserBindingSecret: "browser-secret",
    })
  })

  test("Ads-wide connect binds a facebook_ads session and sends the base scopes", async () => {
    await (connectFacebookAds as unknown as ActionHandler)({
      bindArgsParsedInputs: ["ws_1"],
      parsedInput: "settings" as unknown as { channel: "whatsapp" },
      ctx,
    })

    expect(mockStartSession).toHaveBeenCalledWith({
      purpose: "facebook_ads",
      requestContext: {},
      workspaceId: "ws_1",
      actorUserId: "user_1",
      platformOwnerId: "owner-1",
      originHost: "app.example.com",
      returnUrl: "/space/ws_1/settings/integrations/facebook-ads",
      bindToBrowser: true,
    })
    expect(mockSetBindingCookie).toHaveBeenCalledWith(
      { id: "1001" },
      "browser-secret",
    )
    const url = authorizeUrl()
    // The Ads API version is code-owned: the Messenger credential's v23.0 is ignored.
    expect(url.pathname).toBe("/v27.0/dialog/oauth")
    expect(url.searchParams.get("state")).toBe("1001.abcDEF123_-")
    expect(url.searchParams.get("state")).toMatch(CONNECT_SESSION_STATE_PATTERN)
    expect(url.searchParams.get("scope")).toBe(FACEBOOK_ADS_SCOPES.join(","))
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://broker.example.com/integrations/messenger/callback",
    )
  })

  test("Ads-wide connect started from Overview returns to Overview", async () => {
    await (connectFacebookAds as unknown as ActionHandler)({
      bindArgsParsedInputs: ["ws_1"],
      parsedInput: "adsOverview" as unknown as { channel: "whatsapp" },
      ctx,
    })

    expect(mockStartSession).toHaveBeenCalledWith(
      expect.objectContaining({ returnUrl: "/space/ws_1/ads/overview" }),
    )
  })

  test("Ads-wide connect started from Creatives returns to Creatives, from the fixed server map", async () => {
    await (connectFacebookAds as unknown as ActionHandler)({
      bindArgsParsedInputs: ["ws_1"],
      parsedInput: "adsCreatives" as unknown as { channel: "whatsapp" },
      ctx,
    })

    expect(mockStartSession).toHaveBeenCalledWith(
      expect.objectContaining({ returnUrl: "/space/ws_1/ads/creatives" }),
    )
  })

  test("Ads-wide connect started from Connections returns to Connections", async () => {
    await (connectFacebookAds as unknown as ActionHandler)({
      bindArgsParsedInputs: ["ws_1"],
      parsedInput: "adsConnections" as unknown as { channel: "whatsapp" },
      ctx,
    })

    expect(mockStartSession).toHaveBeenCalledWith(
      expect.objectContaining({ returnUrl: "/space/ws_1/ads/connections" }),
    )
  })

  test.each([
    "whatsapp",
    "messenger",
    "instagram",
  ] as const)("Click to Message connect (%s) binds the integration and returns to its page", async (channel) => {
    await (connectMessagingAdsAction as unknown as ActionHandler)({
      bindArgsParsedInputs: ["ws_1", "integration_1"],
      parsedInput: { channel },
      ctx,
    })

    expect(mockStartSession).toHaveBeenCalledWith({
      purpose: "messaging_ads",
      requestContext: { channel, integrationId: "integration_1" },
      workspaceId: "ws_1",
      actorUserId: "user_1",
      platformOwnerId: "owner-1",
      originHost: "app.example.com",
      returnUrl: `/space/ws_1/ads/click-to-message?channel=${channel}&integration=integration_1`,
      bindToBrowser: true,
    })
    expect(mockSetBindingCookie).toHaveBeenCalledWith(
      { id: "1001" },
      "browser-secret",
    )
    const url = authorizeUrl()
    expect(url.searchParams.get("state")).toMatch(CONNECT_SESSION_STATE_PATTERN)
    expect(url.searchParams.get("scope")).toBe(
      messagingAdsScopesForChannel(channel).join(","),
    )
  })
})
