// @vitest-environment node

/**
 * The reconnect that grants the partnership-ads permissions: it asks for them
 * on top of the Instagram scopes and binds the Instagram integration, while the
 * base Ads scopes and the other connects stay as they are.
 */

import {
  FACEBOOK_ADS_SCOPES,
  PARTNERSHIP_ADS_SCOPES,
} from "@chatbotx.io/integration-facebook-ads"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { connectPartnershipAdsAction } from "../src/features/ads-campaign/actions/connect.action"
import {
  messagingAdsScopesForChannel,
  partnershipAdsScopes,
} from "../src/features/ads-campaign/lib/messaging-ads-scopes"

type ActionHandler = (args: {
  bindArgsParsedInputs: readonly string[]
  parsedInput?: { channel: "whatsapp" | "messenger" | "instagram" }
  ctx: { user: { id: string }; workspace: { id: string } }
}) => Promise<unknown>

const { mockStartSession, mockRedirect } = vi.hoisted(() => ({
  mockStartSession: vi.fn(),
  mockRedirect: vi.fn(),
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

describe("partnership ads connect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockStartSession.mockResolvedValue({
      session: { id: "1001" },
      nonce: "abcDEF123_-",
    })
  })

  test("binds the Instagram integration, returns to its page and asks for the extra scopes", async () => {
    await (connectPartnershipAdsAction as unknown as ActionHandler)({
      bindArgsParsedInputs: ["ws_1", "integration_1"],
      ctx,
    })

    expect(mockStartSession).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: "messaging_ads",
        requestContext: {
          channel: "instagram",
          integrationId: "integration_1",
        },
        returnUrl:
          "/space/ws_1/ads/click-to-message?channel=instagram&integration=integration_1",
      }),
    )
    const scope = new URL(mockRedirect.mock.calls[0][0]).searchParams.get(
      "scope",
    )
    expect(scope).toBe(partnershipAdsScopes().join(","))
    for (const extra of PARTNERSHIP_ADS_SCOPES) {
      expect(scope?.split(",")).toContain(extra)
    }
  })

  test("the extra scopes are asked only for this feature, never by the base or Click to Message connects", () => {
    for (const extra of PARTNERSHIP_ADS_SCOPES) {
      expect(FACEBOOK_ADS_SCOPES).not.toContain(extra)
      for (const channel of ["whatsapp", "messenger", "instagram"] as const) {
        expect(messagingAdsScopesForChannel(channel)).not.toContain(extra)
      }
    }
    expect(partnershipAdsScopes()).toEqual(
      expect.arrayContaining([
        ...messagingAdsScopesForChannel("instagram"),
        ...PARTNERSHIP_ADS_SCOPES,
      ]),
    )
  })
})
