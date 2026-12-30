// @vitest-environment node

/**
 * The OAuth callback of an Ads `ConnectSession` (`facebook_ads` /
 * `messaging_ads`): state verification, white-label relay, consent
 * cancellation, dispatch to `adsConnectService`, the `connect_error` redirect,
 * and that Messenger's own page-connect session still takes the generic path.
 * The completion rules themselves are covered in
 * `packages/business/src/ads-connect/__tests__/service.test.ts`.
 */

import type * as DatabaseSchema from "@chatbotx.io/database/schema"
import type { NextRequest } from "next/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockFindByNonce,
  mockFailSession,
  mockCompleteAdsAuthorization,
  mockCompleteTiktokAdsAuthorization,
  mockCompleteAuthorization,
  mockConnectTargets,
  mockResolveForOwner,
  mockResolveOAuthCredential,
  mockGetCurrentUser,
  mockResolveRelayTarget,
  mockNotFound,
  mockRedirect,
} = vi.hoisted(() => ({
  mockFindByNonce: vi.fn(),
  mockFailSession: vi.fn(),
  mockCompleteAdsAuthorization: vi.fn(),
  mockCompleteTiktokAdsAuthorization: vi.fn(),
  mockCompleteAuthorization: vi.fn(),
  mockConnectTargets: vi.fn(),
  mockResolveForOwner: vi.fn(),
  mockResolveOAuthCredential: vi.fn(),
  mockGetCurrentUser: vi.fn(),
  mockResolveRelayTarget: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error("not found")
  }),
  mockRedirect: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: { resolveForOwner: mockResolveForOwner },
  integrationFacebookAdsService: { upsert: vi.fn() },
  userService: { recordConnectionAuthorization: vi.fn() },
  facebookMarketingMessagesService: {},
  integrationMetaCatalogService: {},
  appointmentExternalCalendarService: {},
  instagramIntegrationService: {},
  integrationService: {},
  integrationThreadsService: {},
  templateInstallIntentService: { clear: vi.fn() },
  hasWorkspaceAccess: vi.fn(),
  workspaceService: { findById: vi.fn(), create: vi.fn() },
}))

vi.mock("@chatbotx.io/business/ads-connect", () => ({
  isAdsConnectSession: (session: { purpose: string }) =>
    session.purpose === "facebook_ads" ||
    session.purpose === "messaging_ads" ||
    session.purpose === "tiktok_ads",
  adsConnectService: {
    completeAdsAuthorization: mockCompleteAdsAuthorization,
    completeTiktokAdsAuthorization: mockCompleteTiktokAdsAuthorization,
  },
}))

vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: vi.fn() },
  withAuditContext: vi.fn(),
}))

vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    findByNonce: mockFindByNonce,
    // Every session here is unbound, so anyone may finish it (the bound
    // cases are in `oauth-callback-connect-session.test.ts`).
    browserMayComplete: async () => true,
  },
}))

vi.mock("@/lib/connect-session-browser-binding", () => ({
  readConnectSessionBindingSecret: async () => undefined,
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  authExpiresAtOf: vi.fn(() => null),
}))

vi.mock("@chatbotx.io/connections", () => ({
  connectionService: {
    completeAuthorization: mockCompleteAuthorization,
    connectTargets: mockConnectTargets,
  },
  CONNECTION_REGISTRY: {
    messenger: { credentialType: "messenger", provider: {} },
  },
  failSession: mockFailSession,
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: vi.fn() },
}))

vi.mock("@chatbotx.io/database/schema", async (importOriginal) => {
  const actual = await importOriginal<typeof DatabaseSchema>()
  return {
    ...actual,
    integrationGoogleSheetsModel: {},
    integrationModel: {},
    ROOT_TENANT_ID: "1",
  }
})

vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  exchangeCodeForToken: vi.fn(),
  exchangeLongLivedToken: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-instagram", () => ({
  exchangeCodeForToken: vi.fn(),
  exchangeUnifiedCodeForToken: vi.fn(),
  resolveInstagramReconnectApp: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-instagram-facebook", () => ({
  exchangeCodeForToken: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-messenger", () => ({
  getFacebookUser: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-threads", () => ({
  buildThreadsAuthValue: vi.fn(),
  exchangeCodeForToken: vi.fn(),
  getThreadsProfile: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-tiktok", () => ({
  TiktokMissingScopesError: class TiktokMissingScopesError extends Error {},
}))

vi.mock("@chatbotx.io/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/sdk")>()),
  AuthType: { oauth2: "oauth2", custom: "custom" },
  SdkException: class SdkException extends Error {},
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return {
    ...actual,
    getPublicUrlFromRequest: (request: { url: string }) => request.url,
  }
})

vi.mock("next/navigation", () => ({
  notFound: mockNotFound,
  redirect: mockRedirect,
}))

vi.mock("@/features/connections/lib/resolve-connect-credential", () => ({
  resolveOAuthCredential: mockResolveOAuthCredential,
  sessionInstagramLoginType: vi.fn(),
}))
vi.mock("@/features/external-calendars/lib/google-calendar-provider", () => ({
  exchangeAndVerifyGoogleCalendar: vi.fn(),
}))
vi.mock("@/features/facebook-lead-ad-automation/lib/pages", () => ({
  enableLeadgenForWorkspacePages: vi.fn(),
}))
vi.mock("@/features/integration-instagram/actions/reconnect-callback", () => ({
  reconnectInstagramHandler: vi.fn(),
  reconnectInstagramFacebookHandler: vi.fn(),
}))
vi.mock("@/features/integration-messenger/actions/reconnect-callback", () => ({
  reconnectMessengerHandler: vi.fn(),
}))
vi.mock("@/features/integration-threads/actions/reconnect-callback", () => ({
  reconnectThreadsHandler: vi.fn(),
}))
vi.mock("@/features/integration-tiktok/actions/connect.action", () => ({
  connectTiktokHandler: vi.fn(),
}))
vi.mock("@/features/integration-zalo/actions/connect-zalo.action", () => ({
  connectZaloHandler: vi.fn(),
}))
vi.mock("@/features/integration-zalo/actions/reconnect-callback", () => ({
  reconnectZaloHandler: vi.fn(),
}))
vi.mock("@/integration", () => ({
  integrations: { messenger: {}, facebookAds: {} },
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUser: mockGetCurrentUser,
  getCurrentUserId: vi.fn(async () => null),
}))
vi.mock("@/lib/log", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/oauth-referer", () => ({
  resolveRelayTarget: mockResolveRelayTarget,
  sanitizeReferer: vi.fn(async (referer: string) => referer),
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(),
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(
    async (_credential: unknown, path: string) =>
      `https://broker.example.com${path}`,
  ),
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: vi.fn(() => "1.2.3.4"),
}))
vi.mock("@/lib/workspace/create-first-workspace", () => ({
  createChannelPath: vi.fn(),
  createFirstWorkspace: vi.fn(),
}))

const { handleCallback } = await import(
  "../src/app/integrations/[...integration]/callback"
)

const ORIGIN = "https://app.example.com"
const RETURN_URL = "/space/1/settings/integrations"
const NONCE = "abcDEF123_-"

const buildRequest = (query: Record<string, string>) => {
  const params = new URLSearchParams({ state: `1001.${NONCE}`, ...query })
  return {
    headers: new Headers({ "user-agent": "vitest" }),
    url: `${ORIGIN}/integrations/messenger/callback?${params.toString()}`,
  } as unknown as NextRequest
}

const buildSession = (overrides: Record<string, unknown> = {}) => ({
  id: "1001",
  workspaceId: "1",
  provider: "messenger",
  purpose: "facebook_ads",
  status: "pending",
  actorUserId: "user-1",
  platformOwnerId: "owner-1",
  originHost: "app.example.com",
  returnUrl: RETURN_URL,
  requestContext: {},
  ...overrides,
})

const buildTiktokRequest = (query: Record<string, string>) => {
  const params = new URLSearchParams({ state: `1001.${NONCE}`, ...query })
  return {
    headers: new Headers({ "user-agent": "vitest" }),
    url: `${ORIGIN}/integrations/tiktok-ads/callback?${params.toString()}`,
  } as unknown as NextRequest
}

describe("handleCallback — TikTok Ads ConnectSession", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindByNonce.mockResolvedValue(
      buildSession({ provider: "tiktokAds", purpose: "tiktok_ads" }),
    )
    mockResolveRelayTarget.mockResolvedValue(null)
    mockGetCurrentUser.mockResolvedValue({ id: "user-1", email: "a@b.c" })
    mockResolveForOwner.mockResolvedValue({
      config: {
        appId: "app-1",
        secret: "secret-1",
        authorizationUrl: "https://business-api.tiktok.com/portal/auth",
      },
    })
    mockCompleteTiktokAdsAuthorization.mockResolvedValue(undefined)
  })

  test("completes the session with the auth_code and the app credential, then returns to the returnUrl", async () => {
    await handleCallback(
      "tiktokAds",
      buildTiktokRequest({ auth_code: "auth-1", code: "other" }),
    )

    expect(mockResolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "tiktokAds",
    })
    expect(mockCompleteTiktokAdsAuthorization).toHaveBeenCalledWith({
      session: expect.objectContaining({ id: "1001", purpose: "tiktok_ads" }),
      user: { id: "user-1", email: "a@b.c" },
      authCode: "auth-1",
      credential: { appId: "app-1", secret: "secret-1" },
      request: { ipAddress: "1.2.3.4", userAgent: "vitest" },
    })
    expect(mockCompleteAdsAuthorization).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledWith(`${ORIGIN}${RETURN_URL}`)
  })

  test("falls back to code only when auth_code is absent", async () => {
    await handleCallback("tiktokAds", buildTiktokRequest({ code: "code-1" }))

    expect(mockCompleteTiktokAdsAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ authCode: "code-1" }),
    )
  })

  test("a callback without any code still reaches the service, which fails the session", async () => {
    await handleCallback("tiktokAds", buildTiktokRequest({}))

    expect(mockCompleteTiktokAdsAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ authCode: "" }),
    )
  })

  test("appends connect_error when the service reports a failure", async () => {
    mockCompleteTiktokAdsAuthorization.mockResolvedValue("exchange_failed")

    await handleCallback("tiktokAds", buildTiktokRequest({ auth_code: "a" }))

    const target = new URL(mockRedirect.mock.calls[0][0])
    expect(target.pathname).toBe(RETURN_URL)
    expect(target.searchParams.get("connect_error")).toBe("exchange_failed")
  })

  test("a cancelled authorization fails the pending session as provider_denied", async () => {
    await handleCallback(
      "tiktokAds",
      buildTiktokRequest({ error: "access_denied" }),
    )

    expect(mockFailSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1001" }),
      "provider_denied",
      ["pending"],
    )
    expect(mockCompleteTiktokAdsAuthorization).not.toHaveBeenCalled()
    const target = new URL(mockRedirect.mock.calls[0][0])
    expect(target.searchParams.get("connect_error")).toBe("provider_denied")
  })

  test("fails the session when the platform credential is gone", async () => {
    mockResolveForOwner.mockResolvedValue(null)

    await handleCallback("tiktokAds", buildTiktokRequest({ auth_code: "a" }))

    expect(mockFailSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1001" }),
      "internal_error",
      ["pending"],
    )
    expect(mockCompleteTiktokAdsAuthorization).not.toHaveBeenCalled()
  })

  test.each([
    ["an unknown nonce (forged state)", undefined],
    [
      "a session of another provider",
      buildSession({ provider: "messenger", purpose: "facebook_ads" }),
    ],
  ])("rejects %s with a 404", async (_label, found) => {
    mockFindByNonce.mockResolvedValue(found)

    await expect(
      handleCallback("tiktokAds", buildTiktokRequest({ auth_code: "a" })),
    ).rejects.toThrow("not found")
    expect(mockCompleteTiktokAdsAuthorization).not.toHaveBeenCalled()
  })

  test("a state that is not a connect session is a 404: there is no legacy flow for TikTok Ads", async () => {
    await expect(
      handleCallback("tiktokAds", {
        headers: new Headers(),
        url: `${ORIGIN}/integrations/tiktok-ads/callback?state=not-a-session&auth_code=a`,
      } as unknown as NextRequest),
    ).rejects.toThrow("not found")
    expect(mockCompleteTiktokAdsAuthorization).not.toHaveBeenCalled()
  })
})

describe("handleCallback — Ads ConnectSession", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindByNonce.mockResolvedValue(buildSession())
    mockResolveRelayTarget.mockResolvedValue(null)
    mockGetCurrentUser.mockResolvedValue({ id: "user-1", email: "a@b.c" })
    mockResolveForOwner.mockResolvedValue({
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
    })
    mockCompleteAdsAuthorization.mockResolvedValue(undefined)
    mockResolveOAuthCredential.mockResolvedValue({
      credential: { clientId: "client-1" },
      callbackUrl: "https://broker.example.com/integrations/messenger/callback",
    })
  })

  test.each([
    "facebook_ads",
    "messaging_ads",
  ])("completes a %s session through adsConnectService and returns to the session's returnUrl", async (purpose) => {
    mockFindByNonce.mockResolvedValue(buildSession({ purpose }))

    await handleCallback("messenger", buildRequest({ code: "code-1" }))

    expect(mockFindByNonce).toHaveBeenCalledWith(NONCE)
    expect(mockCompleteAdsAuthorization).toHaveBeenCalledWith({
      session: expect.objectContaining({ id: "1001", purpose }),
      user: { id: "user-1", email: "a@b.c" },
      code: "code-1",
      credentialConfig: expect.objectContaining({ clientId: "client-1" }),
      callbackUrl: "https://broker.example.com/integrations/messenger/callback",
      request: { ipAddress: "1.2.3.4", userAgent: "vitest" },
    })
    expect(mockCompleteAuthorization).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledWith(`${ORIGIN}${RETURN_URL}`)
  })

  test("passes a null user when nobody is signed in so the service can reject it", async () => {
    mockGetCurrentUser.mockResolvedValue(null)

    await handleCallback("messenger", buildRequest({ code: "code-1" }))

    expect(mockCompleteAdsAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ user: null }),
    )
  })

  test("appends connect_error when the service reports a failure", async () => {
    mockCompleteAdsAuthorization.mockResolvedValue("permission_denied")

    await handleCallback("messenger", buildRequest({ code: "code-1" }))

    const target = new URL(mockRedirect.mock.calls[0][0])
    expect(target.pathname).toBe(RETURN_URL)
    expect(target.searchParams.get("connect_error")).toBe("permission_denied")
  })

  test.each([
    ["an unknown nonce (forged state)", undefined],
    [
      "a nonce that belongs to another session id",
      buildSession({ id: "1002" }),
    ],
    ["a session of another provider", buildSession({ provider: "instagram" })],
  ])("rejects %s with a 404 and never completes anything", async (_label, found) => {
    mockFindByNonce.mockResolvedValue(found)

    await expect(
      handleCallback("messenger", buildRequest({ code: "code-1" })),
    ).rejects.toThrow("not found")

    expect(mockCompleteAdsAuthorization).not.toHaveBeenCalled()
    expect(mockCompleteAuthorization).not.toHaveBeenCalled()
  })

  test("relays to the origin host before touching the session (white-label)", async () => {
    mockResolveRelayTarget.mockResolvedValue(
      "https://tenant.example.com/integrations/messenger/callback?x=1",
    )

    await handleCallback("messenger", buildRequest({ code: "code-1" }))

    expect(mockResolveRelayTarget).toHaveBeenCalledWith(
      expect.any(URL),
      "https://app.example.com",
    )
    expect(mockRedirect).toHaveBeenCalledWith(
      "https://tenant.example.com/integrations/messenger/callback?x=1",
    )
    expect(mockCompleteAdsAuthorization).not.toHaveBeenCalled()
  })

  test.each([
    ["access_denied", "provider_denied"],
    ["server_error", "provider_error"],
  ])("a ?error=%s fails the pending session as %s and returns with connect_error", async (oauthError, code) => {
    await handleCallback("messenger", buildRequest({ error: oauthError }))

    expect(mockFailSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1001" }),
      code,
      ["pending"],
    )
    expect(mockCompleteAdsAuthorization).not.toHaveBeenCalled()
    const target = new URL(mockRedirect.mock.calls[0][0])
    expect(target.pathname).toBe(RETURN_URL)
    expect(target.searchParams.get("connect_error")).toBe(code)
  })

  test("a cancel on a non-Ads session keeps the bare return URL", async () => {
    mockFindByNonce.mockResolvedValue(
      buildSession({ purpose: "connect", returnUrl: "/channels/create" }),
    )

    await handleCallback("messenger", buildRequest({ error: "access_denied" }))

    expect(mockRedirect).toHaveBeenCalledWith(`${ORIGIN}/channels/create`)
  })

  test("fails the session when the platform credential is gone", async () => {
    mockResolveForOwner.mockResolvedValue(null)

    await handleCallback("messenger", buildRequest({ code: "code-1" }))

    expect(mockFailSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1001", workspaceId: "1" }),
      "internal_error",
      ["pending"],
    )
    expect(mockCompleteAdsAuthorization).not.toHaveBeenCalled()
    const target = new URL(mockRedirect.mock.calls[0][0])
    expect(target.searchParams.get("connect_error")).toBe("internal_error")
  })

  test("a Messenger page-connect session still takes the generic connection path", async () => {
    mockFindByNonce.mockResolvedValue(
      buildSession({ purpose: "connect", returnUrl: "/channels/create" }),
    )
    mockCompleteAuthorization.mockResolvedValue({
      id: "1001",
      status: "awaiting_selection",
      actorUserId: "user-1",
      targets: [],
    })

    await handleCallback("messenger", buildRequest({ code: "code-1" }))

    expect(mockCompleteAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "1001",
        nonce: NONCE,
        code: "code-1",
      }),
    )
    expect(mockCompleteAdsAuthorization).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledWith(`${ORIGIN}/channels/create`)
  })
})
