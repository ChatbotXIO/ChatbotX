import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByToken: vi.fn(),
  isIssuerLive: vi.fn(async () => true),
  bindSession: vi.fn(),
  releaseSession: vi.fn(async () => undefined),
  isActiveBrowser: vi.fn(async () => true),
  cancel: vi.fn(async () => undefined),
  findSession: vi.fn(),
  startSession: vi.fn(),
  reconnect: vi.fn(),
  findWorkspace: vi.fn(),
  ownerAccess: vi.fn(async () => null),
  resolveCredential: vi.fn(),
  sanitizeReturnUrl: vi.fn(
    async (url: string): Promise<string | undefined> => url,
  ),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  isWorkspaceScheduledForDeletion: (w: { scheduledDeletionAt?: Date | null }) =>
    Boolean(w.scheduledDeletionAt),
  workspaceService: { findById: mocks.findWorkspace },
  connectionStateService: {
    getForWorkspace: async (input: { id: string; workspaceId: string }) => ({
      id: input.id,
      workspaceId: input.workspaceId,
      provider: "instagram",
      inboxId: "inbox-1",
    }),
  },
}))
vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: {
    findByToken: mocks.findByToken,
    bindSession: mocks.bindSession,
    releaseSession: mocks.releaseSession,
    newBrowserNonce: () => "nonce-1",
    isActiveBrowser: mocks.isActiveBrowser,
    isIssuerLive: mocks.isIssuerLive,
  },
  deriveConnectLinkStatus: (link: { status: string }) => link.status,
}))
vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: { findById: mocks.findSession, cancel: mocks.cancel },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  connectLinkUnavailableException: () => new Error("connectLinkUnavailable"),
  connectionNotConfiguredException: (provider: string) =>
    new Error(`notConfigured:${provider}`),
}))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: {
    startSession: mocks.startSession,
    reconnect: mocks.reconnect,
  },
}))
vi.mock("@/lib/oauth-referer", () => ({
  sanitizeOptionalReturnUrl: mocks.sanitizeReturnUrl,
}))
vi.mock("@/lib/domain", () => ({
  getOriginFromHeader: async () => "https://app.example",
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: async () => "owner-1",
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess: mocks.ownerAccess,
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: async () => undefined,
}))
vi.mock("@/features/connections/lib/resolve-connect-credential", () => ({
  resolveOAuthCredential: mocks.resolveCredential,
  resolveReconnectOAuthCredential: mocks.resolveCredential,
}))

const { startConnectLinkSession } = await import(
  "../src/features/connect-links/lib/start-link-session"
)

const link = (overrides = {}) => ({
  id: "link-1",
  workspaceId: "ws-1",
  provider: "instagram",
  purpose: "connect",
  reconnectConnectionId: null,
  status: "pending",
  activeSessionId: null,
  issuerUserId: "u1",
  issuerTokenId: null,
  ...overrides,
})

describe("startConnectLinkSession", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByToken.mockResolvedValue(link())
    mocks.isIssuerLive.mockResolvedValue(true)
    mocks.findWorkspace.mockResolvedValue({ id: "ws-1", ownerId: "o1" })
    mocks.ownerAccess.mockResolvedValue(null)
    mocks.resolveCredential.mockResolvedValue({
      credential: { clientId: "c" },
      callbackUrl: "https://app.example/integrations/instagram/callback",
    })
    mocks.startSession.mockResolvedValue({
      session: { id: "s1" },
      nextAction: { type: "open_url", url: "https://provider.example/auth" },
      browserBindingSecret: "browser-secret",
    })
    mocks.bindSession.mockResolvedValue(true)
    mocks.isActiveBrowser.mockResolvedValue(true)
    mocks.sanitizeReturnUrl.mockImplementation(async (url) => url)
  })

  test("binds the session and returns the authorize url", async () => {
    const result = await startConnectLinkSession("cbx_cl_token")
    expect(result.redirectTo).toBe("https://provider.example/auth")
    // The cookie carries a per-start nonce, never the link token.
    expect(result.cookie).toBe("link-1.nonce-1")
    expect(mocks.bindSession).toHaveBeenCalledWith({
      id: "link-1",
      sessionId: "s1",
      browserNonce: "nonce-1",
    })
    expect(mocks.startSession.mock.calls[0][0]).toMatchObject({
      connectLinkId: "link-1",
      purpose: "connect",
      actorUserId: "u1",
      returnUrl: "/connect-link/continue",
      bindToBrowser: true,
    })
    // The action puts this secret in the visitor's own cbx_cs_<id> cookie.
    expect(result.browserBinding).toEqual({
      session: { id: "s1" },
      secret: "browser-secret",
    })
  })

  test("a local origin the return-URL check rejects still starts a bound session and returns the cookie secret", async () => {
    mocks.sanitizeReturnUrl.mockResolvedValue(undefined)

    const result = await startConnectLinkSession("cbx_cl_token")

    const input = mocks.startSession.mock.calls[0][0]
    expect(input).toMatchObject({ bindToBrowser: true })
    expect(input.originHost).toBeUndefined()
    expect(result.browserBinding).toEqual({
      session: { id: "s1" },
      secret: "browser-secret",
    })
  })

  test.each([
    "revoked",
    "expired",
    "connected",
  ])("refuses a %s link without creating a session", async (status) => {
    mocks.findByToken.mockResolvedValue(link({ status }))
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
    expect(mocks.startSession).not.toHaveBeenCalled()
  })

  test("refuses an unknown token", async () => {
    mocks.findByToken.mockResolvedValue(undefined)
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
  })

  test("refuses a link whose issuer no longer exists", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ issuerUserId: null, issuerTokenId: null }),
    )
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
    expect(mocks.startSession).not.toHaveBeenCalled()
  })

  test("a token-issued link acts as that token", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ issuerUserId: null, issuerTokenId: "tok-1" }),
    )
    await startConnectLinkSession("t")
    expect(mocks.startSession.mock.calls[0][0]).toMatchObject({
      actorTokenId: "tok-1",
    })
  })

  test("a non-redirect next action cancels the session before binding", async () => {
    mocks.startSession.mockResolvedValue({
      session: { id: "s1" },
      nextAction: { type: "none" },
    })
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
    expect(mocks.bindSession).not.toHaveBeenCalled()
    expect(mocks.cancel).toHaveBeenCalledWith({
      id: "s1",
      workspaceId: "ws-1",
    })
  })

  test("losing the bind race cancels the orphan session", async () => {
    mocks.bindSession.mockResolvedValue(false)
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
    expect(mocks.cancel).toHaveBeenCalledWith({
      id: "s1",
      workspaceId: "ws-1",
    })
  })

  test("resumes an in-flight authorization instead of starting a second", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ status: "in_progress", activeSessionId: "s0" }),
    )
    mocks.findSession.mockResolvedValue({
      id: "s0",
      status: "pending",
      nextAction: { type: "open_url", url: "https://provider.example/resume" },
    })
    const result = await startConnectLinkSession("t")
    expect(result.redirectTo).toBe("https://provider.example/resume")
    // The session cookie set at the first start is still in this browser.
    expect(result.browserBinding).toBeUndefined()
    expect(mocks.startSession).not.toHaveBeenCalled()
  })

  test("a second browser cannot adopt an in-flight authorization", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ status: "in_progress", activeSessionId: "s0" }),
    )
    mocks.findSession.mockResolvedValue({
      id: "s0",
      status: "awaiting_selection",
      nextAction: null,
    })
    mocks.isActiveBrowser.mockResolvedValue(false)
    await expect(startConnectLinkSession("t", "link-1.other")).rejects.toThrow(
      "connectLinkUnavailable",
    )
    expect(mocks.startSession).not.toHaveBeenCalled()
  })

  test("sends an awaiting-selection session to the continue page", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ status: "in_progress", activeSessionId: "s0" }),
    )
    mocks.findSession.mockResolvedValue({
      id: "s0",
      status: "awaiting_selection",
      nextAction: null,
    })
    const result = await startConnectLinkSession("t")
    expect(result.redirectTo).toBe("/connect-link/continue")
  })

  test("a dead previous session is released so the link is retryable", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ status: "in_progress", activeSessionId: "s0" }),
    )
    mocks.findSession.mockResolvedValue({ id: "s0", status: "failed" })
    await startConnectLinkSession("t")
    expect(mocks.releaseSession).toHaveBeenCalledWith({
      id: "link-1",
      sessionId: "s0",
    })
    expect(mocks.startSession).toHaveBeenCalled()
  })

  test("a fresh attempt of a standing link starts a browser-bound session and returns its secret for the cookie", async () => {
    mocks.findByToken.mockResolvedValue(link({ bundleId: "b1" }))
    const result = await startConnectLinkSession("t")
    expect(mocks.startSession.mock.calls[0][0]).toMatchObject({
      connectLinkId: "link-1",
      bindToBrowser: true,
    })
    expect(result.browserBinding).toEqual({
      session: { id: "s1" },
      secret: "browser-secret",
    })
  })

  test("an attempt of a standing link whose session ended starts nothing and keeps its binding", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ bundleId: "b1", status: "in_progress", activeSessionId: "s0" }),
    )
    mocks.findSession.mockResolvedValue({ id: "s0", status: "expired" })
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
    expect(mocks.releaseSession).not.toHaveBeenCalled()
    expect(mocks.startSession).not.toHaveBeenCalled()
  })

  test("an attempt of a standing link whose session is still in flight resumes it", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ bundleId: "b1", status: "in_progress", activeSessionId: "s0" }),
    )
    mocks.findSession.mockResolvedValue({
      id: "s0",
      status: "pending",
      nextAction: { type: "open_url", url: "https://provider.example/old" },
    })
    const result = await startConnectLinkSession("t")
    expect(result.redirectTo).toBe("https://provider.example/old")
    expect(result.browserBinding).toBeUndefined()
    expect(mocks.startSession).not.toHaveBeenCalled()
  })

  test("a reconnect link reconnects its stored target", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ purpose: "reconnect", reconnectConnectionId: "conn-9" }),
    )
    mocks.reconnect.mockResolvedValue({
      session: { id: "s2" },
      nextAction: { type: "open_url", url: "https://provider.example/re" },
      browserBindingSecret: "reconnect-secret",
    })
    const result = await startConnectLinkSession("t")
    expect(result.redirectTo).toBe("https://provider.example/re")
    expect(result.browserBinding?.secret).toBe("reconnect-secret")
    expect(mocks.reconnect.mock.calls[0][0]).toMatchObject({
      bindToBrowser: true,
      connectionId: "conn-9",
      connectLinkId: "link-1",
    })
    expect(mocks.startSession).not.toHaveBeenCalled()
  })

  test.each([
    ["a connect link", {}],
    [
      "a reconnect link",
      { purpose: "reconnect", reconnectConnectionId: "conn-9" },
    ],
  ])("starts nothing for %s whose issuer no longer stands", async (_name, overrides) => {
    mocks.findByToken.mockResolvedValue(link(overrides))
    mocks.isIssuerLive.mockResolvedValue(false)

    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
    expect(mocks.isIssuerLive).toHaveBeenCalledWith(
      expect.objectContaining({ id: "link-1" }),
    )
    expect(mocks.startSession).not.toHaveBeenCalled()
    expect(mocks.reconnect).not.toHaveBeenCalled()
    expect(mocks.bindSession).not.toHaveBeenCalled()
  })

  test("refuses a workspace scheduled for deletion", async () => {
    mocks.findWorkspace.mockResolvedValue({
      id: "ws-1",
      ownerId: "o1",
      scheduledDeletionAt: new Date(),
    })
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
  })

  test("refuses when the owner's access is denied (trial expired)", async () => {
    mocks.ownerAccess.mockResolvedValue("trialExpired" as never)
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "connectLinkUnavailable",
    )
  })

  test("reports an unconfigured provider", async () => {
    mocks.resolveCredential.mockResolvedValue(null)
    await expect(startConnectLinkSession("t")).rejects.toThrow(
      "notConfigured:instagram",
    )
  })

  test("an attempt of a standing link is returned to naming itself", async () => {
    mocks.findByToken.mockResolvedValue(
      link({ id: "child-9", bundleId: "bundle-1" }),
    )

    await startConnectLinkSession("cbx_cl_token")

    expect(mocks.startSession.mock.calls[0][0]).toMatchObject({
      returnUrl: "/connect-link/continue?link=child-9",
    })
  })

  test("a one-off link keeps the bare continue page", async () => {
    await startConnectLinkSession("cbx_cl_token")

    expect(mocks.startSession.mock.calls[0][0]).toMatchObject({
      returnUrl: "/connect-link/continue",
    })
  })
})
