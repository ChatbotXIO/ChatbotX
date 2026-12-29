import {
  TiktokAdsException,
  TiktokAdsTransportError,
} from "@chatbotx.io/integration-tiktok-ads"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ChatbotXException } from "../../errors"

type FakeStatus = "pending" | "authorized" | "completed" | "failed" | "expired"

interface FakeSession {
  actorUserId: string | null
  id: string
  purpose: "tiktok_ads"
  requestContext: unknown
  status: FakeStatus
  workspaceId: string
}

const ctx = vi.hoisted(() => ({
  upsertTiktokAds: vi.fn(),
  exchange: vi.fn(),
  findMembership: vi.fn(),
  resolveAccess: vi.fn(),
  create: vi.fn(),
  fail: vi.fn(),
  claimCompletion: vi.fn(),
  completeAuthorization: vi.fn(),
  releaseAuthorization: vi.fn(),
  discard: vi.fn(),
}))

vi.mock("../../ads-analytics/network-visibility", () => ({
  assertAdsConnectionAllowed: () => Promise.resolve(),
  isAdsConnectionAllowed: () => Promise.resolve(true),
}))
vi.mock("../../connect-session", () => ({
  connectSessionService: {
    create: ctx.create,
    fail: ctx.fail,
    claimCompletion: ctx.claimCompletion,
    completeAuthorization: ctx.completeAuthorization,
    releaseAuthorization: ctx.releaseAuthorization,
  },
}))
vi.mock("../../integration-tiktok-ads", () => ({
  integrationTiktokAdsService: {
    upsert: ctx.upsertTiktokAds,
    discardUnstoredGrant: ctx.discard,
  },
}))
vi.mock("../../workspace-member", () => ({
  workspaceMemberService: { findMembership: ctx.findMembership },
}))
vi.mock("../../workspace-support-access/resolve-access", () => ({
  resolveWorkspaceAccess: ctx.resolveAccess,
}))
vi.mock("../tiktok-exchange", () => ({ exchangeTiktokAdsGrant: ctx.exchange }))

const { adsConnectService } = await import("../service")

const ACTOR = { id: "user-1", email: "owner@example.com" }
const CREDENTIAL = { appId: "app-1", secret: "secret-1" }

const buildSession = (overrides: Partial<FakeSession> = {}): FakeSession => ({
  id: "session-1",
  workspaceId: "ws-1",
  purpose: "tiktok_ads",
  status: "pending",
  actorUserId: ACTOR.id,
  requestContext: {},
  ...overrides,
})

const notActive = () =>
  Promise.reject(new ChatbotXException("not active", "connectSessionExpired"))

/** Mirrors the guarded status transitions of the real `connectSessionService`. */
const installSessionStateMachine = (session: FakeSession) => {
  ctx.claimCompletion.mockImplementation(() => {
    if (session.status !== "pending") {
      return notActive()
    }
    session.status = "authorized"
    return Promise.resolve()
  })
  ctx.completeAuthorization.mockImplementation(() => {
    if (session.status !== "authorized") {
      return notActive()
    }
    session.status = "completed"
    return Promise.resolve()
  })
  ctx.releaseAuthorization.mockImplementation(() => {
    if (session.status === "authorized") {
      session.status = "pending"
    }
    return Promise.resolve()
  })
  ctx.fail.mockImplementation(
    (input: { statuses?: FakeStatus[]; errorCode: string }) => {
      if (
        (input.statuses ?? ["pending", "authorized"]).includes(session.status)
      ) {
        session.status = "failed"
      }
      return Promise.resolve()
    },
  )
}

const complete = (
  session: FakeSession,
  overrides: Partial<{ user: typeof ACTOR | null; authCode: string }> = {},
) =>
  adsConnectService.completeTiktokAdsAuthorization({
    session: session as never,
    user: ACTOR,
    authCode: "auth-code-1",
    credential: CREDENTIAL,
    request: { ipAddress: "1.2.3.4", userAgent: "vitest" },
    ...overrides,
  })

const GRANT = {
  auth: { accessToken: "tiktok-token" },
  scopes: [4, 2],
  advertisers: [{ advertiserId: "111", name: "Shop" }],
}

describe("adsConnectService.completeTiktokAdsAuthorization", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    ctx.findMembership.mockResolvedValue({ userId: ACTOR.id })
    ctx.resolveAccess.mockResolvedValue({
      member: { permissions: { superAdmin: true } },
    })
    ctx.exchange.mockResolvedValue(GRANT)
  })

  it("stores the grant, completes the session and reports no error", async () => {
    const session = buildSession()
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBeUndefined()
    expect(session.status).toBe("completed")
    expect(ctx.exchange).toHaveBeenCalledWith(CREDENTIAL, "auth-code-1")
    expect(ctx.upsertTiktokAds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      auth: GRANT.auth,
      scopes: [4, 2],
      advertisers: GRANT.advertisers,
    })
  })

  it("fails a callback without an auth code, without calling TikTok", async () => {
    const session = buildSession()
    installSessionStateMachine(session)

    expect(await complete(session, { authCode: "" })).toBe("provider_error")
    expect(session.status).toBe("failed")
    expect(ctx.exchange).not.toHaveBeenCalled()
  })

  it("ends the session when TikTok rejects the code (code != 0 on HTTP 200)", async () => {
    const session = buildSession()
    installSessionStateMachine(session)
    ctx.exchange.mockRejectedValue(
      new TiktokAdsException("Invalid auth_code", 40_002),
    )

    expect(await complete(session)).toBe("exchange_failed")
    expect(session.status).toBe("failed")
    expect(ctx.upsertTiktokAds).not.toHaveBeenCalled()
  })

  it("releases the claim on a transport failure so the user can retry", async () => {
    const session = buildSession()
    installSessionStateMachine(session)
    ctx.exchange.mockRejectedValue(
      new TiktokAdsTransportError("oauth2/access_token", "timeout"),
    )

    expect(await complete(session)).toBe("provider_unavailable")
    expect(session.status).toBe("pending")
    expect(ctx.upsertTiktokAds).not.toHaveBeenCalled()
  })

  it("claims a second concurrent callback only once", async () => {
    const session = buildSession()
    installSessionStateMachine(session)

    const [first, second] = await Promise.all([
      complete(session),
      complete(session),
    ])

    expect([first, second]).toEqual([undefined, undefined])
    expect(ctx.exchange).toHaveBeenCalledTimes(1)
    expect(ctx.upsertTiktokAds).toHaveBeenCalledTimes(1)
  })

  it("fails the completed session and revokes the token when the store throws", async () => {
    const session = buildSession()
    installSessionStateMachine(session)
    ctx.upsertTiktokAds.mockRejectedValue(new Error("db down"))

    expect(await complete(session)).toBe("internal_error")
    expect(session.status).toBe("failed")
    expect(ctx.discard).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      accessToken: "tiktok-token",
    })
  })

  it("revokes the token when the session expired during the exchange, and stores nothing", async () => {
    const session = buildSession()
    installSessionStateMachine(session)
    ctx.completeAuthorization.mockImplementation(notActive)

    expect(await complete(session)).toBe("expired")
    expect(ctx.discard).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      accessToken: "tiktok-token",
    })
    expect(ctx.upsertTiktokAds).not.toHaveBeenCalled()
  })

  it("still reports the original failure when the revoke fails", async () => {
    const session = buildSession()
    installSessionStateMachine(session)
    ctx.upsertTiktokAds.mockRejectedValue(new Error("db down"))
    ctx.discard.mockRejectedValue(new Error("revoke down"))

    expect(await complete(session)).toBe("internal_error")
  })

  it("revokes nothing when the exchange itself failed", async () => {
    const session = buildSession()
    installSessionStateMachine(session)
    ctx.exchange.mockRejectedValue(
      new TiktokAdsException("Invalid auth_code", 40_002),
    )

    await complete(session)

    expect(ctx.discard).not.toHaveBeenCalled()
  })
})

describe("adsConnectService.startSession (tiktok_ads)", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    ctx.create.mockResolvedValue({ session: { id: "s" }, nonce: "n" })
  })

  const start = (requestContext: unknown) =>
    adsConnectService.startSession({
      actorUserId: ACTOR.id,
      bindToBrowser: true,
      originHost: "app.example.com",
      platformOwnerId: "owner-1",
      purpose: "tiktok_ads",
      requestContext: requestContext as Record<string, never>,
      returnUrl: "/space/ws-1/ads/connections",
      workspaceId: "ws-1",
    })

  it("creates a session on the tiktokAds provider", async () => {
    await start({})

    expect(ctx.create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "tiktokAds",
        purpose: "tiktok_ads",
        workspaceId: "ws-1",
        bindToBrowser: true,
      }),
    )
  })

  it("rejects a bound target the purpose does not take", async () => {
    await expect(start({ channel: "whatsapp" })).rejects.toThrow()
    expect(ctx.create).not.toHaveBeenCalled()
  })
})
