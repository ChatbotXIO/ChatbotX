// @vitest-environment node

import type { NextRequest } from "next/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockConsumeOAuthNonce,
  mockFindMessengerIntegration,
  mockUpdateMessengerIntegrationAuth,
  mockFindInstagramIntegration,
  mockUpdateInstagramIntegrationAuth,
  mockFindWhatsappIntegration,
  mockUpsertMessagingAdsConnection,
  mockResolveForOwner,
  mockHasWorkspaceAccess,
  mockFindWorkspaceById,
  mockUpsertFacebookAds,
  mockFindFacebookAdsByWorkspaceId,
  mockExchangeMessengerCode,
  mockGetUserPages,
  mockGetMessengerFacebookUser,
  mockExchangeMessengerLongLivedToken,
  mockSubscribePageToAppWebhook,
  mockExchangeInstagramCode,
  mockExchangeUnifiedInstagramCode,
  mockGetInstagramAccount,
  mockSubscribeInstagramWebhook,
  mockExchangeInstagramFacebookCode,
  mockGetUserInstagramAccounts,
  mockGetInstagramFacebookUser,
  mockSubscribeInstagramFacebookWebhook,
  mockExchangeFacebookAdsCode,
  mockExchangeFacebookAdsLongLivedToken,
  mockReconnectMessengerHandler,
  mockReconnectInstagramHandler,
  mockReconnectInstagramFacebookHandler,
  mockReconnectZaloHandler,
  mockRecordConnectionAuthorization,
  mockConnectZaloHandler,
  mockConnectTiktokHandler,
  mockThreadsConnect,
  mockExchangeThreadsCode,
  mockGetThreadsProfile,
  mockReconnectThreadsHandler,
  mockIntegrationCreate,
  mockGoogleSheetsHandleRequest,
  mockExchangeAndVerifyGoogleCalendar,
  mockCreateGoogleFromOAuthCallback,
  mockResolveOwnerForWorkspace,
  mockGetCurrentUser,
  mockNotFound,
  mockRedirect,
  mockAuditRecord,
  mockWithAuditContext,
  mockFindConnectionByProviderSourceId,
  mockConnectionInsert,
  mockConnectionUpdate,
  mockConnectionTransition,
} = vi.hoisted(() => ({
  mockConsumeOAuthNonce: vi.fn(),
  mockFindMessengerIntegration: vi.fn(),
  mockUpdateMessengerIntegrationAuth: vi.fn(),
  mockFindInstagramIntegration: vi.fn(),
  mockUpdateInstagramIntegrationAuth: vi.fn(),
  mockFindWhatsappIntegration: vi.fn(),
  mockUpsertMessagingAdsConnection: vi.fn(),
  mockResolveForOwner: vi.fn(),
  mockHasWorkspaceAccess: vi.fn(),
  mockFindWorkspaceById: vi.fn(),
  mockUpsertFacebookAds: vi.fn(),
  mockFindFacebookAdsByWorkspaceId: vi.fn(),
  mockExchangeMessengerCode: vi.fn(),
  mockGetUserPages: vi.fn(),
  mockGetMessengerFacebookUser: vi.fn(),
  mockExchangeMessengerLongLivedToken: vi.fn(),
  mockSubscribePageToAppWebhook: vi.fn(),
  mockExchangeInstagramCode: vi.fn(),
  mockExchangeUnifiedInstagramCode: vi.fn(),
  mockGetInstagramAccount: vi.fn(),
  mockSubscribeInstagramWebhook: vi.fn(),
  mockExchangeInstagramFacebookCode: vi.fn(),
  mockGetUserInstagramAccounts: vi.fn(),
  mockGetInstagramFacebookUser: vi.fn(),
  mockSubscribeInstagramFacebookWebhook: vi.fn(),
  mockExchangeFacebookAdsCode: vi.fn(),
  mockExchangeFacebookAdsLongLivedToken: vi.fn(),
  mockReconnectMessengerHandler: vi.fn(),
  mockReconnectInstagramHandler: vi.fn(),
  mockReconnectInstagramFacebookHandler: vi.fn(),
  mockReconnectZaloHandler: vi.fn(),
  mockRecordConnectionAuthorization: vi.fn(async () => undefined),
  mockConnectZaloHandler: vi.fn(),
  mockConnectTiktokHandler: vi.fn(),
  mockThreadsConnect: vi.fn(),
  mockExchangeThreadsCode: vi.fn(),
  mockGetThreadsProfile: vi.fn(),
  mockReconnectThreadsHandler: vi.fn(),
  mockIntegrationCreate: vi.fn(async () => undefined),
  mockGoogleSheetsHandleRequest: vi.fn(),
  mockExchangeAndVerifyGoogleCalendar: vi.fn(),
  mockCreateGoogleFromOAuthCallback: vi.fn(),
  mockResolveOwnerForWorkspace: vi.fn(async () => "platform-owner-1"),
  mockGetCurrentUser: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error("not found")
  }),
  mockRedirect: vi.fn(),
  mockAuditRecord: vi.fn().mockResolvedValue(undefined),
  mockWithAuditContext: vi.fn(
    async (_ctx: unknown, fn: () => Promise<unknown>) => await fn(),
  ),
  mockFindConnectionByProviderSourceId: vi.fn(),
  mockConnectionInsert: vi.fn(),
  mockConnectionUpdate: vi.fn(),
  mockConnectionTransition: vi.fn(),
}))

/** The member row the super-admin recheck reads. */
const superAdmin = vi.hoisted(() => ({ currentMember: vi.fn() }))

const grantStores = vi.hoisted(() => ({
  storeMetaCatalog: vi.fn(async () => undefined),
  storeMarketingMessages: vi.fn(async () => undefined),
}))

vi.mock("../src/app/integrations/[...integration]/callback-stores", () => ({
  storeMetaCatalogConnection: grantStores.storeMetaCatalog,
  storeMarketingMessagesConnection: grantStores.storeMarketingMessages,
}))

const leadAds = vi.hoisted(() => ({
  enableLeadgen: vi.fn(async () => undefined),
  findMembership: vi.fn(),
  resolveWorkspaceAccess: vi.fn(),
}))

vi.mock("@/features/facebook-lead-ad-automation/lib/pages", () => ({
  enableLeadgenForWorkspacePages: leadAds.enableLeadgen,
}))

// Ads connects run on a ConnectSession (`ads-connect-callback.test.ts`); this
// file only needs the purpose guard to say "not an Ads session".
vi.mock("@chatbotx.io/business/ads-connect", () => ({
  isAdsConnectSession: vi.fn(() => false),
  adsConnectService: { completeAdsAuthorization: vi.fn() },
}))

vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mockAuditRecord },
  withAuditContext: mockWithAuditContext,
}))

vi.mock("@chatbotx.io/business", () => ({
  templateInstallIntentService: { clear: vi.fn(async () => undefined) },
  messengerIntegrationService: {
    findByIdForWorkspace: mockFindMessengerIntegration,
    updateAuth: mockUpdateMessengerIntegrationAuth,
  },
  instagramIntegrationService: {
    findByIdForWorkspace: mockFindInstagramIntegration,
    updateAuth: mockUpdateInstagramIntegrationAuth,
  },
  integrationWhatsappService: {
    findByIdForWorkspace: mockFindWhatsappIntegration,
  },
  messagingAdsConnectionService: {
    upsertFromOAuth: mockUpsertMessagingAdsConnection,
  },
  appointmentExternalCalendarService: {
    createGoogleFromOAuthCallback: mockCreateGoogleFromOAuthCallback,
  },
  integrationFacebookAdsService: {
    upsert: mockUpsertFacebookAds,
    findByWorkspaceId: mockFindFacebookAdsByWorkspaceId,
  },
  connectionStateService: { transition: mockConnectionTransition },
  userService: {
    recordConnectionAuthorization: mockRecordConnectionAuthorization,
  },
  integrationThreadsService: { connect: mockThreadsConnect },
  integrationService: { create: mockIntegrationCreate },
  platformCredentialService: { resolveForOwner: mockResolveForOwner },
  hasWorkspaceAccess: mockHasWorkspaceAccess,
  resolveWorkspaceAccess: leadAds.resolveWorkspaceAccess,
  workspaceMemberService: { findMembership: leadAds.findMembership },
  workspaceService: {
    findById: mockFindWorkspaceById,
    create: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  authExpiresAtOf: vi.fn(() => null),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: vi.fn((fn: (tx: unknown) => unknown) => fn({})) },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderSourceId: mockFindConnectionByProviderSourceId,
    insert: mockConnectionInsert,
    update: mockConnectionUpdate,
  },
}))

vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    findByNonce: vi.fn(),
    fail: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/connections", () => ({
  connectionService: {
    completeAuthorization: vi.fn(),
    connectTargets: vi.fn(),
    attachIntegrationConnectionRow: vi.fn(
      async (input: {
        workspaceId: string
        provider: string
        sourceId: string
        displayName: string
        integrationId: string
        ownerId: string | undefined
        actorUserId: string
      }) => {
        const existing = await mockFindConnectionByProviderSourceId(
          {
            workspaceId: input.workspaceId,
            provider: input.provider,
            sourceId: input.sourceId,
          },
          {},
        )
        if (existing) {
          await mockConnectionUpdate({
            id: existing.id,
            workspaceId: existing.workspaceId,
            values: {
              integrationId: input.integrationId,
              displayName: input.displayName,
              lastError: null,
            },
          })
          await mockConnectionTransition({
            connectionId: existing.id,
            event: "connect.completed",
            ownerId: input.ownerId,
          })
          return
        }
        const created = await mockConnectionInsert(
          {
            workspaceId: input.workspaceId,
            provider: input.provider,
            kind: "integration",
            channel: null,
            sourceId: input.sourceId,
            displayName: input.displayName,
            inboxId: null,
            integrationId: input.integrationId,
            status: "disconnected",
            statusReason: "manual",
            disconnectedAt: new Date(),
            createdBy: input.actorUserId,
          },
          {},
        )
        await mockConnectionTransition({
          connectionId: created.id,
          event: "connect.completed",
          ownerId: input.ownerId,
        })
      },
    ),
  },
  CONNECTION_REGISTRY: {},
}))

// The hidden-network check only matters for new Ads connections, covered in
// oauth-callback-connect-session.test.ts; reconnects are always allowed here.
vi.mock("@chatbotx.io/business/ads-analytics/network-visibility", () => ({
  ADS_CONNECTION_TARGET_BY_PROVIDER: { googleAds: { kind: "googleAds" } },
  isAdsConnectionAllowed: () => Promise.resolve(true),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  integrationGoogleSheetsModel: {},
  integrationModel: {},
  ROOT_TENANT_ID: "1",
}))

// create-first-workspace reaches the real tenant service through this module;
// the callback tests don't need request-host tenant resolution.
vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: vi.fn(async () => "1"),
}))

vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  exchangeCodeForToken: mockExchangeFacebookAdsCode,
  exchangeLongLivedToken: mockExchangeFacebookAdsLongLivedToken,
}))

vi.mock("@chatbotx.io/integration-instagram", async () => ({
  // The real decision: the callback must pick the same app the authorize URL did.
  resolveInstagramReconnectApp: (
    await vi.importActual<
      typeof import("@chatbotx.io/integration-instagram/apis/auth")
    >("@chatbotx.io/integration-instagram/apis/auth")
  ).resolveInstagramReconnectApp,
  exchangeCodeForToken: mockExchangeInstagramCode,
  exchangeUnifiedCodeForToken: mockExchangeUnifiedInstagramCode,
  getInstagramAccount: mockGetInstagramAccount,
  subscribePageToInstagramWebhook: mockSubscribeInstagramWebhook,
}))

vi.mock("@chatbotx.io/integration-instagram-facebook", () => ({
  exchangeCodeForToken: mockExchangeInstagramFacebookCode,
  getFacebookUser: mockGetInstagramFacebookUser,
  getUserInstagramAccounts: mockGetUserInstagramAccounts,
  subscribePageToInstagramWebhook: mockSubscribeInstagramFacebookWebhook,
}))

vi.mock("@chatbotx.io/integration-messenger", () => ({
  exchangeCodeForToken: mockExchangeMessengerCode,
  getFacebookUser: mockGetMessengerFacebookUser,
  getUserPages: mockGetUserPages,
}))

vi.mock("@chatbotx.io/integration-messenger/apis/page", () => ({
  exchangeLongLivedToken: mockExchangeMessengerLongLivedToken,
  subscribePageToAppWebhook: mockSubscribePageToAppWebhook,
}))

// Spread the real module: the Threads integration reaches this test through
// the reconnect route's import graph and needs `Integration` (and any other
// transitive export) to survive the mock.
vi.mock("@chatbotx.io/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/sdk")>()
  return {
    ...actual,
    AuthType: { ...actual.AuthType, oauth2: "oauth2", custom: "custom" },
    SdkException: class SdkException extends Error {},
  }
})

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

// A connect started from `/channels/create` carries no workspaceId: the
// callback creates the user's first workspace.
const { mockCreateFirstWorkspace } = vi.hoisted(() => ({
  mockCreateFirstWorkspace: vi.fn(),
}))

vi.mock("@/lib/workspace/create-first-workspace", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/workspace/create-first-workspace")
  >()),
  createFirstWorkspace: mockCreateFirstWorkspace,
}))

vi.mock("@/features/integration-messenger/actions/reconnect-callback", () => ({
  reconnectMessengerHandler: mockReconnectMessengerHandler,
}))

vi.mock("@/features/integration-instagram/actions/reconnect-callback", () => ({
  reconnectInstagramHandler: mockReconnectInstagramHandler,
  reconnectInstagramFacebookHandler: mockReconnectInstagramFacebookHandler,
}))

vi.mock("@/features/external-calendars/lib/google-calendar-provider", () => ({
  exchangeAndVerifyGoogleCalendar: mockExchangeAndVerifyGoogleCalendar,
}))

vi.mock("@/features/integration-tiktok/actions/connect.action", () => ({
  connectTiktokHandler: mockConnectTiktokHandler,
}))

vi.mock("@/features/integration-zalo/actions/connect-zalo.action", () => ({
  connectZaloHandler: mockConnectZaloHandler,
}))

vi.mock("@/features/integration-zalo/actions/reconnect-callback", () => ({
  reconnectZaloHandler: mockReconnectZaloHandler,
}))

vi.mock("@/features/integration-threads/actions/reconnect-callback", () => ({
  reconnectThreadsHandler: mockReconnectThreadsHandler,
}))

vi.mock("@chatbotx.io/integration-threads", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/integration-threads")>()
  return {
    ...actual,
    exchangeCodeForToken: mockExchangeThreadsCode,
    getThreadsProfile: mockGetThreadsProfile,
    buildThreadsAuthValue: vi.fn(() => ({
      authType: "oauth2",
      tokens: { accessToken: "threads-token" },
    })),
  }
})

vi.mock("@/integration", () => ({
  integrations: {
    messenger: {},
    instagram: {},
    instagramFacebook: {},
    facebookAds: {},
    tiktok: {},
    zalo: {},
    threads: {},
    googleCalendar: {},
    googleSheets: { handleRequest: mockGoogleSheetsHandleRequest },
  },
}))

vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: mockResolveOwnerForWorkspace,
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUser: mockGetCurrentUser,
  getCurrentUserAndTargetWorkspace: superAdmin.currentMember,
}))

vi.mock("@/lib/log", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/oauth-broker", () => ({
  buildBrokerCallbackUrl: (path: string) => `https://broker.example.com${path}`,
  getBrokerOrigin: () => "https://broker.example.com",
}))

vi.mock("@/lib/oauth-state-nonce", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/oauth-state-nonce")>()),
  consumeOAuthNonce: mockConsumeOAuthNonce,
}))

vi.mock("@/lib/oauth-referer", () => ({
  resolveRelayTarget: vi.fn(async () => null),
  sanitizeReferer: vi.fn(async (referer: string) => referer),
}))

const { handleCallback } = await import(
  "../src/app/integrations/[...integration]/callback"
)
const { sanitizeReferer } = await import("@/lib/oauth-referer")
const { templateInstallIntentService } = await import("@chatbotx.io/business")
const { OAUTH_BOUND_STATE_FIELDS } = await import("@/lib/oauth-state-nonce")
const { readCapiConnectResult } = await import(
  "@/features/meta-conversions/lib/capi-connect-result"
)
const { COMMENT_HELPER_RESULT_PARAM } = await import(
  "@/features/integration-messenger/comment-helpers/lib/paths"
)
const { ChatbotXException } = await import("@chatbotx.io/business/errors")

/** The nonce the browser's cookie holds: only a state that carries it is a reconnect this browser started. */
const BROWSER_NONCE = "browser-nonce"

type BoundState = Record<string, string | undefined>
type StartedFor = { provider: string; state: BoundState }
const bindingKey = (provider: string, state: BoundState) =>
  JSON.stringify([
    provider,
    ...OAUTH_BOUND_STATE_FIELDS.map((field) => state[field] ?? ""),
  ])
/**
 * What the browser's nonce was issued for (the real comparison is covered in
 * oauth-state-nonce.test.ts); `undefined` accepts whatever the state names.
 */
let startedFor: StartedFor | undefined

const REFERER =
  "https://app.example.com/space/1/settings/channels?channel=messenger"

const buildCallbackRequest = (
  integrationType: string,
  stateParams: Record<string, unknown>,
) => {
  const state = Buffer.from(JSON.stringify(stateParams)).toString("base64")
  return {
    headers: new Headers(),
    url: `https://app.example.com/integrations/${integrationType}/callback?code=code-1&state=${encodeURIComponent(state)}`,
  } as unknown as NextRequest
}

describe("handleCallback OAuth reconnect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetCurrentUser.mockResolvedValue({ id: "user-1" })
    startedFor = undefined
    mockConsumeOAuthNonce.mockImplementation(
      async (nonce: string | undefined, provider: string, state: BoundState) =>
        nonce === BROWSER_NONCE &&
        (startedFor === undefined ||
          bindingKey(provider, state) ===
            bindingKey(startedFor.provider, startedFor.state)),
    )
    superAdmin.currentMember.mockResolvedValue({
      targetWorkspaceMember: { permissions: { superAdmin: true } },
    })
    mockGetMessengerFacebookUser.mockResolvedValue({
      id: "fb-user-1",
      name: "FB User",
      avatarUrl: "https://fb.example/avatar.jpg",
    })
    mockGetInstagramFacebookUser.mockResolvedValue({
      id: "fb-user-1",
      name: "FB User",
      avatarUrl: "https://fb.example/avatar.jpg",
    })
    mockFindWorkspaceById.mockResolvedValue({
      id: "1",
      ownerId: "owner-1",
      tenantId: "1",
    })
    mockHasWorkspaceAccess.mockResolvedValue(true)
    mockResolveOwnerForWorkspace.mockResolvedValue("platform-owner-1")
    mockResolveForOwner.mockResolvedValue({
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
    })
    mockFindFacebookAdsByWorkspaceId.mockResolvedValue({
      id: "fb-ads-row-1",
      integrationId: "fb-ads-integration-1",
      workspaceId: "1",
    })
    mockFindConnectionByProviderSourceId.mockResolvedValue(undefined)
    mockConnectionInsert.mockResolvedValue({ id: "conn-new-1" })
    mockConnectionTransition.mockResolvedValue({
      id: "conn-new-1",
      status: "connected",
    })
  })

  describe("Lead Ads re-auth", () => {
    const run = () =>
      handleCallback(
        "messenger",
        buildCallbackRequest("messenger", {
          workspaceId: "1",
          referer: REFERER,
          flow: "facebookLeadAds",
          nonce: BROWSER_NONCE,
        }),
      )

    // Lead Ads is membership-only:
    // any member may re-subscribe the pages, whatever section permissions they hold.
    test.each([
      ["ads", { ads: true }],
      ["flows", { flows: true }],
      ["neither ads nor flows", { broadcast: true }],
    ])("subscribes the pages for a member holding %s", async (_name, permissions) => {
      leadAds.resolveWorkspaceAccess.mockResolvedValue({
        member: { permissions },
      })

      await run()

      expect(leadAds.enableLeadgen).toHaveBeenCalledWith("1")
    })
  })

  test("messenger reconnect skips the page-select flow and redirects with the result", async () => {
    mockReconnectMessengerHandler.mockResolvedValue({ status: "success" })

    await handleCallback(
      "messenger",
      buildCallbackRequest("messenger", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "5",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockReconnectMessengerHandler).toHaveBeenCalledWith({
      credentialConfig: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
      workspaceId: "1",
      integrationId: "5",
      userId: "user-1",
      code: "code-1",
      callbackUrl: "https://broker.example.com/integrations/messenger/callback",
    })
    expect(mockExchangeMessengerCode).not.toHaveBeenCalled()

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("reconnect")).toBe("success")
    expect(redirectTarget.searchParams.get("channel")).toBe("messenger")
  })

  // Plain legacy connect callbacks are superseded by the ConnectSession flow.
  test("messenger reconnect failure redirects with the error reason", async () => {
    mockReconnectMessengerHandler.mockResolvedValue({
      status: "error",
      reason: "pageNotFound",
    })

    await handleCallback(
      "messenger",
      buildCallbackRequest("messenger", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "5",
        nonce: BROWSER_NONCE,
      }),
    )

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("reconnect")).toBe("error")
    expect(redirectTarget.searchParams.get("reason")).toBe("pageNotFound")
  })

  test("cancelled consent during reconnect redirects with the cancelled reason", async () => {
    const state = Buffer.from(
      JSON.stringify({
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "5",
        nonce: BROWSER_NONCE,
      }),
    ).toString("base64")
    const request = {
      url: `https://app.example.com/integrations/messenger/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    } as unknown as NextRequest

    await handleCallback("messenger", request)

    expect(mockReconnectMessengerHandler).not.toHaveBeenCalled()
    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("reconnect")).toBe("error")
    expect(redirectTarget.searchParams.get("reason")).toBe("cancelled")
  })

  test("cancelled TikTok publishing consent consumes the single-use nonce", async () => {
    const state = Buffer.from(
      JSON.stringify({
        workspaceId: "1",
        referer: REFERER,
        flow: "socialAccount",
        socialProvider: "tiktok",
        nonce: BROWSER_NONCE,
      }),
    ).toString("base64")
    const request = {
      url: `https://app.example.com/integrations/tiktok/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    } as unknown as NextRequest

    await handleCallback("tiktok", request)

    expect(mockConsumeOAuthNonce).toHaveBeenCalledWith(
      BROWSER_NONCE,
      "tiktok",
      expect.objectContaining({
        workspaceId: "1",
        flow: "socialAccount",
        socialProvider: "tiktok",
      }),
    )
    expect(mockRedirect).toHaveBeenCalled()
  })

  test.each([
    ["messenger", "facebook"],
    ["instagram", "instagram"],
    ["threads", "threads"],
  ])("a socialAccount state at the %s callback is a 404: Meta networks have no publishing login", async (integrationType, socialProvider) => {
    const state = Buffer.from(
      JSON.stringify({
        workspaceId: "1",
        referer: REFERER,
        flow: "socialAccount",
        socialProvider,
        nonce: "n-1",
      }),
    ).toString("base64")
    const request = {
      url: `https://app.example.com/integrations/${integrationType}/callback?code=c&state=${encodeURIComponent(state)}`,
    } as unknown as NextRequest

    await expect(
      handleCallback(integrationType as never, request),
    ).rejects.toThrow()

    expect(mockNotFound).toHaveBeenCalled()
    expect(mockReconnectMessengerHandler).not.toHaveBeenCalled()
    expect(mockReconnectInstagramHandler).not.toHaveBeenCalled()
  })

  test("cancelled consent without reconnect state keeps the plain redirect", async () => {
    const state = Buffer.from(
      JSON.stringify({
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    ).toString("base64")
    const request = {
      url: `https://app.example.com/integrations/messenger/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    } as unknown as NextRequest

    await handleCallback("messenger", request)

    expect(mockRedirect).toHaveBeenCalledWith(REFERER)
  })

  test("reconnect result survives a relative referer fallback", async () => {
    // sanitizeReferer falls back to the relative "/manage" when the referer's
    // origin is not allowlisted; the redirect URL must stay relative instead
    // of throwing on `new URL`.
    vi.mocked(sanitizeReferer).mockResolvedValueOnce("/manage")
    mockReconnectMessengerHandler.mockResolvedValue({ status: "success" })

    await handleCallback(
      "messenger",
      buildCallbackRequest("messenger", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "5",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockRedirect).toHaveBeenCalledWith("/manage?reconnect=success")
  })

  describe.each([
    {
      integrationType: "messenger",
      exchange: mockExchangeMessengerCode,
      handler: mockReconnectMessengerHandler,
    },
    {
      integrationType: "instagram",
      exchange: mockExchangeInstagramCode,
      handler: mockReconnectInstagramHandler,
    },
    {
      integrationType: "instagramFacebook",
      exchange: mockExchangeInstagramFacebookCode,
      handler: mockReconnectInstagramFacebookHandler,
    },
    {
      integrationType: "threads",
      exchange: mockExchangeThreadsCode,
      handler: mockReconnectThreadsHandler,
    },
    {
      integrationType: "zalo",
      exchange: mockConnectZaloHandler,
      handler: mockReconnectZaloHandler,
    },
  ])("$integrationType reconnect browser binding", (scenario) => {
    test("a callback whose nonce does not match the browser cookie never exchanges the code or stores a grant", async () => {
      await handleCallback(
        scenario.integrationType as never,
        buildCallbackRequest(scenario.integrationType, {
          workspaceId: "1",
          referer: REFERER,
          reconnectIntegrationId: "7",
          nonce: "attacker-nonce",
        }),
      )

      expect(mockConsumeOAuthNonce).toHaveBeenCalledWith(
        "attacker-nonce",
        expect.anything(),
        expect.anything(),
      )
      expect(scenario.exchange).not.toHaveBeenCalled()
      expect(scenario.handler).not.toHaveBeenCalled()
      expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
      const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
      expect(redirectTarget.searchParams.get("reconnect")).toBe("error")
      expect(redirectTarget.searchParams.get("reason")).toBe("failed")
    })

    test("a state without any nonce is not one of ours: a 404 before anything", async () => {
      await expect(
        handleCallback(
          scenario.integrationType as never,
          buildCallbackRequest(scenario.integrationType, {
            workspaceId: "1",
            referer: REFERER,
            reconnectIntegrationId: "7",
          }),
        ),
      ).rejects.toThrow("not found")

      expect(mockConsumeOAuthNonce).not.toHaveBeenCalled()
      expect(scenario.exchange).not.toHaveBeenCalled()
      expect(scenario.handler).not.toHaveBeenCalled()
    })
  })

  // Every legacy-state connect that stores a grant or acts on the workspace's
  // pages: an attacker's code + a forged state must never reach the exchange.
  describe.each([
    {
      name: "Meta catalog connect",
      integrationType: "messenger",
      route: "messenger",
      state: { flow: "metaCatalog" },
      proceeds: grantStores.storeMetaCatalog,
      refusedAt: (target: URL) =>
        target.toString() === REFERER &&
        !target.searchParams.has("metaCatalog"),
    },
    {
      name: "Lead Ads re-auth",
      integrationType: "messenger",
      route: "messenger",
      state: { flow: "facebookLeadAds" },
      proceeds: leadAds.enableLeadgen,
      refusedAt: (target: URL) => target.toString() === REFERER,
    },
    {
      name: "Marketing Messages grant",
      integrationType: "messenger",
      route: "messenger",
      state: { flow: "facebookMarketingMessages" },
      proceeds: grantStores.storeMarketingMessages,
      refusedAt: (target: URL) => target.toString() === REFERER,
    },
    {
      name: "Threads connect",
      integrationType: "threads",
      route: "threads",
      state: {},
      arrange: () => {
        mockExchangeThreadsCode.mockResolvedValue({ accessToken: "t" })
        mockGetThreadsProfile.mockResolvedValue({ id: "th-1", username: "me" })
        mockThreadsConnect.mockResolvedValue({ id: "integration-1" })
      },
      proceeds: mockExchangeThreadsCode,
      refusedAt: (target: URL) =>
        target.pathname === "/channels/create" &&
        target.searchParams.get("error") === "sessionExpired" &&
        target.searchParams.get("workspaceId") === "1",
    },
    {
      name: "Zalo connect",
      integrationType: "zalo",
      route: "zalo",
      state: {},
      proceeds: mockConnectZaloHandler,
      refusedAt: (target: URL) =>
        target.pathname === "/channels/create" &&
        target.searchParams.get("error") === "sessionExpired",
    },
    {
      name: "TikTok connect",
      integrationType: "tiktok",
      route: "tiktok",
      state: {},
      proceeds: mockConnectTiktokHandler,
      refusedAt: (target: URL) =>
        target.pathname === "/channels/create" &&
        target.searchParams.get("error") === "sessionExpired",
    },
    {
      name: "Google Calendar connect",
      integrationType: "googleCalendar",
      route: "google-calendar",
      state: {},
      proceeds: mockExchangeAndVerifyGoogleCalendar,
      refusedAt: (target: URL) =>
        target.searchParams.get("externalCalendarConnect") === "error",
    },
    {
      name: "Google Sheets connect",
      integrationType: "googleSheets",
      route: "google-sheets",
      state: {},
      arrange: () => {
        mockGoogleSheetsHandleRequest.mockResolvedValue({
          authType: "oauth2",
          tokens: { accessToken: "gs-token" },
        })
      },
      proceeds: mockGoogleSheetsHandleRequest,
      refusedAt: (target: URL) => target.toString() === REFERER,
    },
  ])("$name browser binding", (scenario) => {
    const run = (nonce: string | undefined) =>
      handleCallback(
        scenario.integrationType as never,
        buildCallbackRequest(scenario.route, {
          workspaceId: "1",
          referer: REFERER,
          ...scenario.state,
          ...(nonce ? { nonce } : {}),
        }),
      )

    const expectRefused = () => {
      expect(scenario.proceeds).not.toHaveBeenCalled()
      expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
      expect(mockIntegrationCreate).not.toHaveBeenCalled()
      expect(mockThreadsConnect).not.toHaveBeenCalled()
      expect(mockCreateGoogleFromOAuthCallback).not.toHaveBeenCalled()
      expect(
        scenario.refusedAt(
          new URL(mockRedirect.mock.calls[0][0], "https://relative.invalid"),
        ),
      ).toBe(true)
    }

    test("a nonce that is not this browser's never exchanges the code", async () => {
      await run("attacker-nonce")

      expect(mockConsumeOAuthNonce).toHaveBeenCalledWith(
        "attacker-nonce",
        expect.anything(),
        expect.anything(),
      )
      expectRefused()
    })

    test("a state without a nonce is not one of ours: a 404 before anything", async () => {
      await expect(run(undefined)).rejects.toThrow("not found")

      expect(mockConsumeOAuthNonce).not.toHaveBeenCalled()
      expect(scenario.proceeds).not.toHaveBeenCalled()
      expect(mockIntegrationCreate).not.toHaveBeenCalled()
    })

    test("the nonce this browser holds lets the connect proceed", async () => {
      scenario.arrange?.()
      await run(BROWSER_NONCE)

      expect(mockConsumeOAuthNonce).toHaveBeenCalledWith(
        BROWSER_NONCE,
        scenario.integrationType,
        expect.objectContaining({ workspaceId: "1", ...scenario.state }),
      )
      expect(scenario.proceeds).toHaveBeenCalledTimes(1)
      expect(mockRedirect).toHaveBeenCalledTimes(1)
    })
  })

  describe("the nonce is bound to what the start was authorized for", () => {
    test("a state whose workspaceId was edited after the start is refused before the code exchange", async () => {
      startedFor = { provider: "threads", state: { workspaceId: "1" } }

      await handleCallback(
        "threads",
        buildCallbackRequest("threads", {
          workspaceId: "2",
          referer: REFERER,
          nonce: BROWSER_NONCE,
        }),
      )

      expect(mockExchangeThreadsCode).not.toHaveBeenCalled()
      expect(mockThreadsConnect).not.toHaveBeenCalled()
      expect(mockRedirect).toHaveBeenCalledWith(
        "/channels/create?workspaceId=2&error=sessionExpired",
      )
    })

    test("a state whose flow was edited after the start is refused before anything is stored", async () => {
      startedFor = {
        provider: "messenger",
        state: { workspaceId: "1", flow: "facebookLeadAds" },
      }

      await handleCallback(
        "messenger",
        buildCallbackRequest("messenger", {
          workspaceId: "1",
          referer: REFERER,
          flow: "metaCatalog",
          nonce: BROWSER_NONCE,
        }),
      )

      expect(grantStores.storeMetaCatalog).not.toHaveBeenCalled()
      expect(leadAds.enableLeadgen).not.toHaveBeenCalled()
      expect(mockRedirect).toHaveBeenCalledWith(REFERER)
    })

    test("a reconnect state naming another integration is refused", async () => {
      startedFor = {
        provider: "zalo",
        state: { workspaceId: "1", reconnectIntegrationId: "7" },
      }

      await handleCallback(
        "zalo",
        buildCallbackRequest("zalo", {
          workspaceId: "1",
          referer: REFERER,
          reconnectIntegrationId: "8",
          nonce: BROWSER_NONCE,
        }),
      )

      expect(mockReconnectZaloHandler).not.toHaveBeenCalled()
      const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
      expect(redirectTarget.searchParams.get("reason")).toBe("failed")
    })

    test("the state the start was authorized for proceeds", async () => {
      startedFor = { provider: "threads", state: { workspaceId: "1" } }
      mockExchangeThreadsCode.mockResolvedValue({ accessToken: "t" })
      mockGetThreadsProfile.mockResolvedValue({ id: "th-1", username: "me" })
      mockThreadsConnect.mockResolvedValue({ id: "integration-1" })

      await handleCallback(
        "threads",
        buildCallbackRequest("threads", {
          workspaceId: "1",
          referer: REFERER,
          nonce: BROWSER_NONCE,
        }),
      )

      expect(mockThreadsConnect).toHaveBeenCalledTimes(1)
      expect(mockRedirect).toHaveBeenCalledWith(REFERER)
    })
  })

  // The channel start routes and the settings that hold the reconnect buttons
  // are super-admin only; a role lost during the round trip writes nothing.
  test.each([
    {
      name: "Threads connect",
      integrationType: "threads",
      state: {},
      writes: mockExchangeThreadsCode,
    },
    {
      name: "Threads reconnect",
      integrationType: "threads",
      state: { reconnectIntegrationId: "7" },
      writes: mockExchangeThreadsCode,
    },
    {
      name: "Zalo connect",
      integrationType: "zalo",
      state: {},
      writes: mockConnectZaloHandler,
    },
    {
      name: "Zalo reconnect",
      integrationType: "zalo",
      state: { reconnectIntegrationId: "7" },
      writes: mockReconnectZaloHandler,
    },
    {
      name: "TikTok connect",
      integrationType: "tiktok",
      state: {},
      writes: mockConnectTiktokHandler,
    },
  ])("$name by a member who is no longer a super admin exchanges nothing", async (scenario) => {
    superAdmin.currentMember.mockResolvedValue({
      targetWorkspaceMember: { permissions: { inbox: true } },
    })

    await handleCallback(
      scenario.integrationType as never,
      buildCallbackRequest(scenario.integrationType, {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
        ...scenario.state,
      }),
    )

    expect(superAdmin.currentMember).toHaveBeenCalledWith("1")
    expect(scenario.writes).not.toHaveBeenCalled()
    expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledTimes(1)
  })

  // A flow names what the Meta and TikTok branches run; at any other route no
  // branch handles it, so it must never reach that route's plain connect.
  describe.each([
    "metaCapi",
    "facebookCommentHelper",
    "facebookCommentHelperInvite",
    "socialAccount",
    "metaCatalog",
    "facebookLeadAds",
    "facebookMarketingMessages",
  ])("a %s state at a callback route that does not run it", (flow) => {
    test.each([
      {
        integrationType: "threads",
        route: "threads",
        writes: mockExchangeThreadsCode,
      },
      {
        integrationType: "zalo",
        route: "zalo",
        writes: mockConnectZaloHandler,
      },
      {
        integrationType: "tiktok",
        route: "tiktok",
        writes: mockConnectTiktokHandler,
      },
      {
        integrationType: "googleCalendar",
        route: "google-calendar",
        writes: mockExchangeAndVerifyGoogleCalendar,
      },
      {
        integrationType: "googleSheets",
        route: "google-sheets",
        writes: mockGoogleSheetsHandleRequest,
      },
      {
        integrationType: "instagram",
        route: "instagram",
        writes: mockExchangeInstagramCode,
      },
    ])("$integrationType: refused before anything, the code is never exchanged", async (scenario) => {
      if (flow === "socialAccount" && scenario.integrationType === "tiktok") {
        return // TikTok runs the publishing connect (`socialAccount` tests).
      }
      await expect(
        handleCallback(
          scenario.integrationType as never,
          buildCallbackRequest(scenario.route, {
            workspaceId: "1",
            referer: REFERER,
            flow,
            socialProvider: "tiktok",
            nonce: BROWSER_NONCE,
          }),
        ),
      ).rejects.toThrow("not found")

      expect(mockConsumeOAuthNonce).not.toHaveBeenCalled()
      expect(scenario.writes).not.toHaveBeenCalled()
      expect(mockIntegrationCreate).not.toHaveBeenCalled()
      expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
    })
  })

  // These flows used to check the nonce inside their own completion; the one
  // check at the top now covers them like every other flow.
  test.each([
    {
      flow: "metaCapi",
      state: { capiChannel: "messenger", capiIntegrationId: "7" },
      outcome: (target: URL) =>
        readCapiConnectResult(target.searchParams)?.status === "error" &&
        target.searchParams.get("capiReason") === "sessionExpired",
    },
    {
      flow: "facebookCommentHelper",
      state: { helperChannelId: "11" },
      outcome: (target: URL) =>
        target.searchParams.get(COMMENT_HELPER_RESULT_PARAM) ===
        "sessionExpired",
    },
  ])("a $flow state edited after its start stores nothing", async (scenario) => {
    startedFor = {
      provider: "messenger",
      state: { workspaceId: "1", flow: scenario.flow, ...scenario.state },
    }

    await handleCallback(
      "messenger",
      buildCallbackRequest("messenger", {
        workspaceId: "2",
        referer: REFERER,
        flow: scenario.flow,
        ...scenario.state,
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockExchangeMessengerCode).not.toHaveBeenCalled()
    expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledTimes(1)
    expect(
      scenario.outcome(
        new URL(mockRedirect.mock.calls[0][0], "https://relative.invalid"),
      ),
    ).toBe(true)
  })

  test.each([
    {
      flow: "metaCapi",
      state: { capiChannel: "messenger", capiIntegrationId: "7" },
    },
    { flow: "facebookCommentHelper", state: { helperChannelId: "11" } },
  ])("this browser's $flow cancel spends the nonce", async (scenario) => {
    const state = Buffer.from(
      JSON.stringify({
        workspaceId: "1",
        referer: REFERER,
        flow: scenario.flow,
        ...scenario.state,
        nonce: BROWSER_NONCE,
      }),
    ).toString("base64")

    await handleCallback("messenger", {
      url: `https://app.example.com/integrations/messenger/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    } as unknown as NextRequest)

    expect(mockConsumeOAuthNonce).toHaveBeenCalledWith(
      BROWSER_NONCE,
      "messenger",
      expect.objectContaining({ flow: scenario.flow }),
    )
    expect(mockRedirect).toHaveBeenCalledTimes(1)
  })

  describe("nothing runs before the nonce check", () => {
    const cancelRequest = (stateParams: Record<string, unknown>) => {
      const state = Buffer.from(JSON.stringify(stateParams)).toString("base64")
      return {
        url: `https://app.example.com/integrations/messenger/callback?error=access_denied&state=${encodeURIComponent(state)}`,
      } as unknown as NextRequest
    }

    test("a forged cancel keeps the pending template install", async () => {
      await handleCallback(
        "messenger",
        cancelRequest({
          workspaceId: "1",
          referer: REFERER,
          reconnectIntegrationId: "5",
          nonce: "attacker-nonce",
        }),
      )

      expect(templateInstallIntentService.clear).not.toHaveBeenCalled()
      const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
      expect(redirectTarget.searchParams.get("reason")).toBe("failed")
    })

    test("a forged Conversions API cancel keeps the pending template install", async () => {
      await handleCallback(
        "messenger",
        cancelRequest({
          workspaceId: "1",
          referer: REFERER,
          flow: "metaCapi",
          capiChannel: "messenger",
          nonce: "attacker-nonce",
        }),
      )

      expect(templateInstallIntentService.clear).not.toHaveBeenCalled()
    })

    test("this browser's own cancel drops the pending template install", async () => {
      await handleCallback(
        "messenger",
        cancelRequest({
          workspaceId: "1",
          referer: REFERER,
          reconnectIntegrationId: "5",
          nonce: BROWSER_NONCE,
        }),
      )

      expect(templateInstallIntentService.clear).toHaveBeenCalledWith("user-1")
    })

    test("a forged first-channel connect creates no workspace", async () => {
      await handleCallback(
        "tiktok",
        buildCallbackRequest("tiktok", {
          referer: "https://app.example.com/",
          nonce: "attacker-nonce",
        }),
      )

      expect(mockCreateFirstWorkspace).not.toHaveBeenCalled()
      expect(mockConnectTiktokHandler).not.toHaveBeenCalled()
      expect(mockRedirect).toHaveBeenCalledWith(
        "/channels/create?error=sessionExpired",
      )
    })
  })

  test("reconnect state without a workspaceId is rejected", async () => {
    await expect(
      handleCallback(
        "messenger",
        buildCallbackRequest("messenger", {
          referer: REFERER,
          reconnectIntegrationId: "5",
          nonce: BROWSER_NONCE,
        }),
      ),
    ).rejects.toThrow("not found")

    expect(mockReconnectMessengerHandler).not.toHaveBeenCalled()
    expect(mockRedirect).not.toHaveBeenCalled()
  })

  test("messenger legacy callback with no flow/reconnectIntegrationId redirects to channel creation with an error instead of 404ing", async () => {
    await handleCallback(
      "messenger",
      buildCallbackRequest("messenger", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockReconnectMessengerHandler).not.toHaveBeenCalled()
    // Keeps the workspace so a retry connects there, not into a new one.
    expect(mockRedirect).toHaveBeenCalledWith(
      "/channels/create?workspaceId=1&error=sessionExpired",
    )
  })

  test.each([
    { flow: "facebookAds" },
    {
      flow: "messagingAds",
      messagingAdsChannel: "whatsapp",
      messagingAdsIntegrationId: "9",
    },
  ])("retired legacy Ads state $flow is accepted by no callback route", async (legacyState) => {
    await expect(
      handleCallback(
        "messenger",
        buildCallbackRequest("messenger", {
          workspaceId: "1",
          referer: REFERER,
          nonce: BROWSER_NONCE,
          ...legacyState,
        }),
      ),
    ).rejects.toThrow("not found")

    expect(mockConsumeOAuthNonce).not.toHaveBeenCalled()
    expect(mockExchangeFacebookAdsCode).not.toHaveBeenCalled()
    expect(mockUpsertFacebookAds).not.toHaveBeenCalled()
    expect(mockUpsertMessagingAdsConnection).not.toHaveBeenCalled()
  })

  test("a legacy facebook-ads callback state no longer exchanges or stores anything", async () => {
    await expect(
      handleCallback(
        "facebookAds",
        buildCallbackRequest("facebook-ads", {
          workspaceId: "1",
          referer: REFERER,
          nonce: BROWSER_NONCE,
        }),
      ),
    ).rejects.toThrow("not found")

    expect(mockExchangeFacebookAdsCode).not.toHaveBeenCalled()
    expect(mockUpsertFacebookAds).not.toHaveBeenCalled()
    expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
  })

  test("instagram legacy callback with no reconnectIntegrationId redirects with an error and never exchanges the single-use code", async () => {
    await handleCallback(
      "instagram",
      buildCallbackRequest("instagram", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockExchangeInstagramCode).not.toHaveBeenCalled()
    expect(mockReconnectInstagramHandler).not.toHaveBeenCalled()
    // Keeps the workspace so a retry connects there, not into a new one.
    expect(mockRedirect).toHaveBeenCalledWith(
      "/channels/create?workspaceId=1&error=sessionExpired",
    )
  })

  test("instagramFacebook legacy callback with no reconnectIntegrationId redirects with an error and never exchanges the single-use code", async () => {
    await handleCallback(
      "instagramFacebook",
      buildCallbackRequest("instagramFacebook", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockExchangeInstagramFacebookCode).not.toHaveBeenCalled()
    expect(mockReconnectInstagramFacebookHandler).not.toHaveBeenCalled()
    // Keeps the workspace so a retry connects there, not into a new one.
    expect(mockRedirect).toHaveBeenCalledWith(
      "/channels/create?workspaceId=1&error=sessionExpired",
    )
  })

  test("google calendar callback resolves credentials with the tenant-aware owner", async () => {
    mockExchangeAndVerifyGoogleCalendar.mockResolvedValue({
      auth: { type: "oauth2", tokens: { accessToken: "google-token" } },
      providerCalendarId: "primary",
      email: "owner@example.com",
    })

    await handleCallback(
      "googleCalendar",
      buildCallbackRequest("google-calendar", {
        workspaceId: "1",
        referer:
          "https://app.example.com/space/1/appointment-calendars/external-calendars",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockResolveOwnerForWorkspace).toHaveBeenCalledWith({
      id: "1",
      ownerId: "owner-1",
      tenantId: "1",
    })
    expect(mockResolveForOwner).toHaveBeenCalledWith({
      ownerId: "platform-owner-1",
      type: "google",
    })
    expect(mockExchangeAndVerifyGoogleCalendar).toHaveBeenCalledWith({
      credentialConfig: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
      req: expect.anything(),
      callbackUrl:
        "https://broker.example.com/integrations/google-calendar/callback",
      workspaceId: "1",
    })
    expect(mockCreateGoogleFromOAuthCallback).toHaveBeenCalledWith({
      workspaceId: "1",
      auth: { type: "oauth2", tokens: { accessToken: "google-token" } },
      providerCalendarId: "primary",
      email: "owner@example.com",
    })
    expect(mockRecordConnectionAuthorization).toHaveBeenCalledTimes(1)
    expect(mockRecordConnectionAuthorization).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "googleCalendar",
      auth: { type: "oauth2", tokens: { accessToken: "google-token" } },
      phase: "authorizationObtained",
      workspaceId: "1",
    })
    expect(
      mockRecordConnectionAuthorization.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mockCreateGoogleFromOAuthCallback.mock.invocationCallOrder[0] as number,
    )

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("externalCalendarConnect")).toBe(
      "success",
    )
  })

  test("google calendar callback also creates a Connection row for the new calendar integration", async () => {
    mockExchangeAndVerifyGoogleCalendar.mockResolvedValue({
      auth: { type: "oauth2", tokens: { accessToken: "google-token" } },
      providerCalendarId: "primary",
      email: "owner@example.com",
    })
    mockCreateGoogleFromOAuthCallback.mockResolvedValue(
      "google-calendar-integration-1",
    )

    await handleCallback(
      "googleCalendar",
      buildCallbackRequest("google-calendar", {
        workspaceId: "1",
        referer:
          "https://app.example.com/space/1/appointment-calendars/external-calendars",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockFindConnectionByProviderSourceId).toHaveBeenCalledWith(
      { workspaceId: "1", provider: "googleCalendar", sourceId: "primary" },
      expect.anything(),
    )
    expect(mockConnectionInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        provider: "googleCalendar",
        kind: "integration",
        sourceId: "primary",
        displayName: "owner@example.com",
        integrationId: "google-calendar-integration-1",
        status: "disconnected",
      }),
      expect.anything(),
    )
    expect(mockConnectionTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-new-1",
        event: "connect.completed",
        ownerId: "owner-1",
      }),
    )

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("externalCalendarConnect")).toBe(
      "success",
    )
  })

  test("zalo reconnect dispatches to the handler and skips the connect flow", async () => {
    mockReconnectZaloHandler.mockResolvedValue({ status: "success" })

    const request = buildCallbackRequest("zalo", {
      workspaceId: "1",
      referer: "https://app.example.com/space/1/settings/channels?channel=zalo",
      reconnectIntegrationId: "5",
      nonce: BROWSER_NONCE,
    })
    await handleCallback("zalo", request)

    expect(mockReconnectZaloHandler).toHaveBeenCalledWith({
      zaloSettings: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
      workspaceId: "1",
      integrationId: "5",
      userId: "user-1",
      req: request,
      callbackUrl: "https://broker.example.com/integrations/zalo/callback",
    })
    expect(mockConnectZaloHandler).not.toHaveBeenCalled()

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("reconnect")).toBe("success")
    expect(redirectTarget.searchParams.get("channel")).toBe("zalo")
  })

  test("zalo reconnect failure redirects with the error reason", async () => {
    mockReconnectZaloHandler.mockResolvedValue({
      status: "error",
      reason: "accountNotFound",
    })

    await handleCallback(
      "zalo",
      buildCallbackRequest("zalo", {
        workspaceId: "1",
        referer:
          "https://app.example.com/space/1/settings/channels?channel=zalo",
        reconnectIntegrationId: "5",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockConnectZaloHandler).not.toHaveBeenCalled()
    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("reconnect")).toBe("error")
    expect(redirectTarget.searchParams.get("reason")).toBe("accountNotFound")
  })

  test("zalo connect flow without reconnect state still runs the connect handler", async () => {
    await handleCallback(
      "zalo",
      buildCallbackRequest("zalo", {
        workspaceId: "1",
        referer:
          "https://app.example.com/space/1/settings/channels?channel=zalo",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockConnectZaloHandler).toHaveBeenCalled()
    expect(mockReconnectZaloHandler).not.toHaveBeenCalled()
  })

  test("instagram reconnect passes the exchanged user token to the handler", async () => {
    mockExchangeInstagramCode.mockResolvedValue({
      accessToken: "ig-user-token",
      grantedScopes: ["instagram_business_basic"],
      userId: "ig-user-1",
    })
    mockReconnectInstagramHandler.mockResolvedValue({ status: "success" })

    await handleCallback(
      "instagram",
      buildCallbackRequest("instagram", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "7",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockReconnectInstagramHandler).toHaveBeenCalledWith({
      credentialConfig: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
      workspaceId: "1",
      integrationId: "7",
      userId: "user-1",
      userToken: "ig-user-token",
      grantedScopes: ["instagram_business_basic"],
      loginType: "direct",
      clientBusinessId: undefined,
    })
    expect(mockExchangeUnifiedInstagramCode).not.toHaveBeenCalled()

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("reconnect")).toBe("success")
  })

  test("instagram reconnect exchanges a Unified Login code when the credential has a configuration", async () => {
    const unifiedConfig = {
      clientId: "meta-app-1",
      clientSecret: "meta-secret-1",
      version: "v23.0",
      unifiedLoginConfigId: "config-1",
    }
    mockResolveForOwner.mockResolvedValue({ config: unifiedConfig })
    mockExchangeUnifiedInstagramCode.mockResolvedValue({
      accessToken: "system-user-token",
      clientBusinessId: "business-1",
    })
    mockReconnectInstagramHandler.mockResolvedValue({ status: "success" })

    await handleCallback(
      "instagram",
      buildCallbackRequest("instagram", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "7",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockExchangeInstagramCode).not.toHaveBeenCalled()
    expect(mockReconnectInstagramHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialConfig: unifiedConfig,
        userToken: "system-user-token",
        grantedScopes: null,
        loginType: "unified",
        clientBusinessId: "business-1",
      }),
    )
  })

  test("instagram reconnect keeps a direct-login channel on its own Instagram app under a Unified Login credential", async () => {
    mockResolveForOwner.mockResolvedValue({
      config: {
        clientId: "meta-app-1",
        clientSecret: "meta-secret-1",
        version: "v23.0",
        unifiedLoginConfigId: "config-1",
      },
    })
    mockFindInstagramIntegration.mockResolvedValueOnce({
      id: "7",
      type: "instagram",
      auth: {
        clientId: "ig-app-old",
        clientSecret: "ig-secret-old",
        metadata: { loginType: "direct" },
      },
    })
    mockExchangeInstagramCode.mockResolvedValue({
      accessToken: "ig-user-token",
      grantedScopes: null,
      userId: "ig-user-1",
    })
    mockReconnectInstagramHandler.mockResolvedValue({ status: "success" })

    await handleCallback(
      "instagram",
      buildCallbackRequest("instagram", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "7",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockExchangeUnifiedInstagramCode).not.toHaveBeenCalled()
    expect(mockExchangeInstagramCode).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: "ig-app-old",
        clientSecret: "ig-secret-old",
      }),
      expect.any(String),
      expect.any(String),
    )
    expect(mockReconnectInstagramHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialConfig: expect.objectContaining({
          clientId: "ig-app-old",
          clientSecret: "ig-secret-old",
        }),
        loginType: "direct",
      }),
    )
  })

  test("instagram-facebook reconnect passes the exchanged user token to the handler", async () => {
    mockExchangeInstagramFacebookCode.mockResolvedValue("igfb-user-token")
    mockReconnectInstagramFacebookHandler.mockResolvedValue({
      status: "error",
      reason: "accountNotFound",
    })

    await handleCallback(
      "instagramFacebook",
      buildCallbackRequest("instagram-facebook", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "7",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockReconnectInstagramFacebookHandler).toHaveBeenCalledWith({
      credentialConfig: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
      workspaceId: "1",
      integrationId: "7",
      userId: "user-1",
      userToken: "igfb-user-token",
    })

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.searchParams.get("reconnect")).toBe("error")
    expect(redirectTarget.searchParams.get("reason")).toBe("accountNotFound")
  })

  test("threads reconnect hands the acting user to the handler", async () => {
    mockExchangeThreadsCode.mockResolvedValue({ accessToken: "threads-token" })
    mockReconnectThreadsHandler.mockResolvedValue({ status: "success" })

    await handleCallback(
      "threads",
      buildCallbackRequest("threads", {
        workspaceId: "1",
        referer: REFERER,
        reconnectIntegrationId: "9",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockReconnectThreadsHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        integrationId: "9",
        userId: "user-1",
        accessToken: "threads-token",
      }),
    )
    // The handler records its own validated reconnect; the callback adds none.
    expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
  })

  test("threads connect records the obtained auth once, before the integration is created", async () => {
    mockExchangeThreadsCode.mockResolvedValue({ accessToken: "threads-token" })
    mockGetThreadsProfile.mockResolvedValue({ id: "th-1", username: "me" })
    mockThreadsConnect.mockResolvedValue({ id: "integration-1" })

    await handleCallback(
      "threads",
      buildCallbackRequest("threads", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockRecordConnectionAuthorization).toHaveBeenCalledTimes(1)
    expect(mockRecordConnectionAuthorization).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "threads",
      auth: { authType: "oauth2", tokens: { accessToken: "threads-token" } },
      phase: "authorizationObtained",
      workspaceId: "1",
    })
    expect(
      mockRecordConnectionAuthorization.mock.invocationCallOrder[0],
    ).toBeLessThan(mockThreadsConnect.mock.invocationCallOrder[0] as number)
  })

  test("threads connect keeps the capture when creating the integration fails", async () => {
    mockExchangeThreadsCode.mockResolvedValue({ accessToken: "threads-token" })
    mockGetThreadsProfile.mockResolvedValue({ id: "th-1", username: "me" })
    mockThreadsConnect.mockRejectedValue(new Error("boom"))

    await expect(
      handleCallback(
        "threads",
        buildCallbackRequest("threads", {
          workspaceId: "1",
          referer: REFERER,
          nonce: BROWSER_NONCE,
        }),
      ),
    ).rejects.toThrow("boom")

    expect(mockRecordConnectionAuthorization).toHaveBeenCalledTimes(1)
  })

  test("google sheets connect records the obtained auth once, before the integration is created", async () => {
    const sheetsAuth = {
      authType: "oauth2",
      tokens: { accessToken: "gs-token" },
    }
    mockGoogleSheetsHandleRequest.mockResolvedValue(sheetsAuth)

    await handleCallback(
      "googleSheets",
      buildCallbackRequest("google-sheets", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockRecordConnectionAuthorization).toHaveBeenCalledTimes(1)
    expect(mockRecordConnectionAuthorization).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "googleSheets",
      auth: sheetsAuth,
      phase: "authorizationObtained",
      workspaceId: "1",
    })
    expect(
      mockRecordConnectionAuthorization.mock.invocationCallOrder[0],
    ).toBeLessThan(mockIntegrationCreate.mock.invocationCallOrder[0] as number)
  })

  test("zalo and tiktok connects add no capture at the callback (their handlers own it)", async () => {
    await handleCallback(
      "zalo",
      buildCallbackRequest("zalo", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )
    await handleCallback(
      "tiktok",
      buildCallbackRequest("tiktok", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockConnectZaloHandler).toHaveBeenCalled()
    expect(mockConnectTiktokHandler).toHaveBeenCalled()
    expect(mockRecordConnectionAuthorization).not.toHaveBeenCalled()
  })

  // Production case: a TikTok account held by another workspace surfaced as
  // `connectionAlreadyConnected` and the callback answered with a 500 page.
  test.each([
    ["channelDuplicated", "duplicated"],
    ["connectionAlreadyConnected", "duplicated"],
    ["channelLimitReached", "channelLimitReached"],
  ])("tiktok connect refused with %s redirects to the referer with error=%s", async (code, expectedError) => {
    mockConnectTiktokHandler.mockRejectedValueOnce(
      new ChatbotXException("refused", code),
    )

    await handleCallback(
      "tiktok",
      buildCallbackRequest("tiktok", {
        workspaceId: "1",
        referer: REFERER,
        nonce: BROWSER_NONCE,
      }),
    )

    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.origin).toBe("https://app.example.com")
    expect(redirectTarget.searchParams.get("error")).toBe(expectedError)
  })

  // Without a workspaceId the referer is the home page, which shows no
  // connect-error toast: the refusal lands on the new workspace's TikTok
  // settings instead, on the referer's origin.
  test.each([
    ["channelDuplicated", "duplicated"],
    ["channelLimitReached", "channelLimitReached"],
  ])("tiktok connect without a workspace refused with %s redirects to the new workspace's channel settings", async (code, expectedError) => {
    mockCreateFirstWorkspace.mockResolvedValueOnce({
      id: "77",
      ownerId: "user-1",
      tenantId: "1",
    })
    mockConnectTiktokHandler.mockRejectedValueOnce(
      new ChatbotXException("refused", code),
    )

    await handleCallback(
      "tiktok",
      buildCallbackRequest("tiktok", {
        referer: "https://app.example.com/",
        nonce: BROWSER_NONCE,
      }),
    )

    expect(mockCreateFirstWorkspace).toHaveBeenCalledWith("user-1")
    const redirectTarget = new URL(mockRedirect.mock.calls[0][0])
    expect(redirectTarget.origin).toBe("https://app.example.com")
    expect(redirectTarget.pathname).toBe("/space/77/settings/channels")
    expect(redirectTarget.searchParams.get("channel")).toBe("tiktok")
    expect(redirectTarget.searchParams.get("error")).toBe(expectedError)
  })

  test("tiktok connect failing for any other reason still throws", async () => {
    mockConnectTiktokHandler.mockRejectedValueOnce(new Error("boom"))

    await expect(
      handleCallback(
        "tiktok",
        buildCallbackRequest("tiktok", {
          workspaceId: "1",
          referer: REFERER,
          nonce: BROWSER_NONCE,
        }),
      ),
    ).rejects.toThrow("boom")
    expect(mockRedirect).not.toHaveBeenCalled()
  })

  // Zalo's referer is the bare workspace page, which drops `?error=`: a refusal
  // must land on the channel's settings page, on the referer's origin.
  describe.each([
    ["zalo", mockConnectZaloHandler],
    ["threads", mockThreadsConnect],
  ] as const)("%s connect", (channel, connect) => {
    const connectFrom = (workspaceId?: string) =>
      handleCallback(
        channel,
        buildCallbackRequest(channel, {
          ...(workspaceId ? { workspaceId } : {}),
          referer: workspaceId
            ? `https://app.example.com/space/${workspaceId}`
            : "https://app.example.com/",
          nonce: BROWSER_NONCE,
        }),
      )

    beforeEach(() => {
      mockExchangeThreadsCode.mockResolvedValue({
        accessToken: "threads-token",
      })
      mockGetThreadsProfile.mockResolvedValue({ id: "th-1", username: "me" })
    })

    test.each([
      ["channelDuplicated", "duplicated"],
      ["connectionAlreadyConnected", "duplicated"],
      ["channelLimitReached", "channelLimitReached"],
    ])("refused with %s lands on the channel settings with error=%s", async (code, expectedError) => {
      connect.mockRejectedValueOnce(new ChatbotXException("refused", code))

      await connectFrom("1")

      expect(mockRedirect.mock.calls[0][0]).toBe(
        `https://app.example.com/space/1/settings/channels?channel=${channel}&error=${expectedError}`,
      )
    })

    test("refused without a workspace lands on the new workspace's channel settings", async () => {
      mockCreateFirstWorkspace.mockResolvedValueOnce({
        id: "77",
        ownerId: "user-1",
        tenantId: "1",
      })
      connect.mockRejectedValueOnce(
        new ChatbotXException("refused", "channelLimitReached"),
      )

      await connectFrom()

      expect(mockRedirect.mock.calls[0][0]).toBe(
        `https://app.example.com/space/77/settings/channels?channel=${channel}&error=channelLimitReached`,
      )
    })

    test("failing for any other reason still throws", async () => {
      connect.mockRejectedValueOnce(new Error("boom"))

      await expect(connectFrom("1")).rejects.toThrow("boom")
      expect(mockRedirect).not.toHaveBeenCalled()
    })
  })
})
