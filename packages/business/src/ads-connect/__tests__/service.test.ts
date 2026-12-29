import { FacebookAdsException } from "@chatbotx.io/integration-facebook-ads"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ChatbotXException } from "../../errors"

type FakeStatus = "pending" | "authorized" | "completed" | "failed" | "expired"

interface FakeSession {
  actorUserId: string | null
  id: string
  purpose: "facebook_ads" | "messaging_ads" | "connect"
  requestContext: unknown
  status: FakeStatus
  workspaceId: string
}

const ctx = vi.hoisted(() => ({
  session: undefined as unknown as { status: string },
  findIntegration: vi.fn(),
  upsertFacebookAds: vi.fn(),
  upsertMessagingAds: vi.fn(),
  recordAuthorization: vi.fn(),
  exchange: vi.fn(),
  findMembership: vi.fn(),
  resolveAccess: vi.fn(),
  create: vi.fn(),
  fail: vi.fn(),
  claimCompletion: vi.fn(),
  completeAuthorization: vi.fn(),
  releaseAuthorization: vi.fn(),
  /** The white-label answer of the callback's recheck. */
  isConnectionAllowed: true,
}))

vi.mock("../../ads-analytics/network-visibility", () => ({
  assertAdsConnectionAllowed: () => Promise.resolve(),
  isAdsConnectionAllowed: () => Promise.resolve(ctx.isConnectionAllowed),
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
vi.mock("../../integration-whatsapp", () => ({
  integrationWhatsappService: { findByIdForWorkspace: ctx.findIntegration },
}))
vi.mock("../../integration-messenger", () => ({
  messengerIntegrationService: { findByIdForWorkspace: ctx.findIntegration },
}))
vi.mock("../../integration-instagram", () => ({
  instagramIntegrationService: { findByIdForWorkspace: ctx.findIntegration },
}))
vi.mock("../../integration-facebook-ads", () => ({
  integrationFacebookAdsService: { upsert: ctx.upsertFacebookAds },
}))
vi.mock("../../messaging-ads-connection", () => ({
  messagingAdsConnectionService: { upsertFromOAuth: ctx.upsertMessagingAds },
}))
vi.mock("../../user", () => ({
  userService: { recordConnectionAuthorization: ctx.recordAuthorization },
}))
vi.mock("../../workspace-member", () => ({
  workspaceMemberService: { findMembership: ctx.findMembership },
}))
vi.mock("../../workspace-support-access/resolve-access", () => ({
  resolveWorkspaceAccess: ctx.resolveAccess,
}))
vi.mock("../exchange", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../exchange")>()),
  exchangeAdsGrant: ctx.exchange,
}))

const { adsConnectService } = await import("../service")
const { AdsCodeConsumedError } = await import("../exchange")

const ACTOR = { id: "user-1", email: "owner@example.com" }
const CREDENTIAL = { clientId: "client-1", clientSecret: "secret-1" }
const CALLBACK_URL =
  "https://broker.example.com/integrations/messenger/callback"

const PURPOSES = [
  { purpose: "facebook_ads", requestContext: {} },
  {
    purpose: "messaging_ads",
    requestContext: { channel: "whatsapp", integrationId: "9" },
  },
] as const

const buildSession = (
  purpose: (typeof PURPOSES)[number],
  overrides: Partial<FakeSession> = {},
): FakeSession => ({
  id: "session-1",
  workspaceId: "ws-1",
  purpose: purpose.purpose,
  status: "pending",
  actorUserId: ACTOR.id,
  requestContext: purpose.requestContext,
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
  overrides: Partial<{
    user: typeof ACTOR | null
    code: string
  }> = {},
) =>
  adsConnectService.completeAdsAuthorization({
    // The model has many columns the service never reads.
    session: session as never,
    user: ACTOR,
    code: "code-1",
    credentialConfig: CREDENTIAL,
    callbackUrl: CALLBACK_URL,
    request: { ipAddress: "1.2.3.4", userAgent: "vitest" },
    ...overrides,
  })

const expectNothingStored = () => {
  expect(ctx.exchange).not.toHaveBeenCalled()
  expect(ctx.upsertFacebookAds).not.toHaveBeenCalled()
  expect(ctx.upsertMessagingAds).not.toHaveBeenCalled()
}

describe.each(
  PURPOSES,
)("adsConnectService.completeAdsAuthorization ($purpose)", (purposeCase) => {
  beforeEach(() => {
    vi.resetAllMocks()
    ctx.isConnectionAllowed = true
    ctx.findIntegration.mockResolvedValue({ id: "9", workspaceId: "ws-1" })
    ctx.findMembership.mockResolvedValue({ userId: ACTOR.id })
    ctx.resolveAccess.mockResolvedValue({
      member: { permissions: { superAdmin: true } },
    })
    ctx.exchange.mockResolvedValue({
      auth: { accessToken: "ads-token" },
      tokenExpiresAt: new Date("2027-01-01T00:00:00Z"),
    })
  })

  it("stores the token, completes the session and reports no error", async () => {
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBeUndefined()
    expect(session.status).toBe("completed")
    expect(ctx.exchange).toHaveBeenCalledWith(
      CREDENTIAL,
      "code-1",
      CALLBACK_URL,
    )
    if (purposeCase.purpose === "facebook_ads") {
      expect(ctx.upsertFacebookAds).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "ws-1" }),
      )
      expect(ctx.recordAuthorization).toHaveBeenCalledWith(
        expect.objectContaining({ userId: ACTOR.id, provider: "facebookAds" }),
      )
      expect(ctx.upsertMessagingAds).not.toHaveBeenCalled()
    } else {
      expect(ctx.upsertMessagingAds).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          channel: "whatsapp",
          integrationId: "9",
        }),
      )
      // A per-integration grant must not take the user's provider backup slot.
      expect(ctx.recordAuthorization).not.toHaveBeenCalled()
      expect(ctx.upsertFacebookAds).not.toHaveBeenCalled()
    }
  })

  it("a network the tenant hid while the person was at Meta gets no new connection: the session fails, nothing is stored", async () => {
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)
    ctx.isConnectionAllowed = false

    const failure = await complete(session)

    expect(failure).toBe("permission_denied")
    expectNothingStored()
  })

  it("tells the user an expired session expired, without exchanging the code", async () => {
    const session = buildSession(purposeCase, { status: "expired" })
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("expired")
    expect(session.status).toBe("expired")
    expect(ctx.claimCompletion).not.toHaveBeenCalled()
    expectNothingStored()
  })

  it.each([
    "completed",
    "failed",
  ] as const)("ignores a %s replay silently without exchanging the code", async (status) => {
    const session = buildSession(purposeCase, { status })
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBeUndefined()
    expect(session.status).toBe(status)
    expect(ctx.claimCompletion).not.toHaveBeenCalled()
    expect(ctx.fail).not.toHaveBeenCalled()
    expectNothingStored()
  })

  it.each([
    ["another user", { user: { id: "user-2", email: "x@example.com" } }],
    ["nobody signed in", { user: null }],
  ])("fails the session when %s completes it (wrong actor)", async (_label, overrides) => {
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session, overrides)

    expect(failure).toBe("state_mismatch")
    expect(session.status).toBe("failed")
    expect(ctx.claimCompletion).not.toHaveBeenCalled()
    expectNothingStored()
  })

  it("fails the session when the actor no longer holds the ads permission", async () => {
    ctx.resolveAccess.mockResolvedValue({
      member: { permissions: { superAdmin: false, analytics: true } },
    })
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("permission_denied")
    expect(session.status).toBe("failed")
    expectNothingStored()
  })

  it("fails the session when the actor has no access to the session's workspace", async () => {
    ctx.findMembership.mockResolvedValue(undefined)
    ctx.resolveAccess.mockResolvedValue(undefined)
    const session = buildSession(purposeCase, { workspaceId: "ws-other" })
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("permission_denied")
    expect(ctx.findMembership).toHaveBeenCalledWith({
      workspaceId: "ws-other",
      userId: ACTOR.id,
    })
    expect(session.status).toBe("failed")
    expectNothingStored()
  })

  it.each([
    ["missing", null],
    ["unknown keys", { channel: "whatsapp", integrationId: "9", extra: 1 }],
    ["an ineligible channel", { channel: "tiktok", integrationId: "9" }],
  ])("fails the session on a malformed requestContext (%s)", async (_label, requestContext) => {
    const session = buildSession(purposeCase, { requestContext })
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("state_mismatch")
    expect(session.status).toBe("failed")
    expectNothingStored()
  })

  it("fails the session when the code is missing and never claims it", async () => {
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session, { code: "" })

    expect(failure).toBe("provider_error")
    expect(session.status).toBe("failed")
    expectNothingStored()
  })

  it("releases the claim and keeps the session active on a retryable provider error", async () => {
    ctx.exchange.mockRejectedValue(
      new FacebookAdsException(
        "timeout",
        400,
        "facebookAdsError",
        null,
        "network",
      ),
    )
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("provider_unavailable")
    expect(session.status).toBe("pending")
    expect(ctx.fail).not.toHaveBeenCalled()
    expect(ctx.upsertFacebookAds).not.toHaveBeenCalled()
    expect(ctx.upsertMessagingAds).not.toHaveBeenCalled()
  })

  it("fails the session terminally on a permanent provider error", async () => {
    ctx.exchange.mockRejectedValue(
      new FacebookAdsException("code expired", 400, 100),
    )
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("exchange_failed")
    expect(session.status).toBe("failed")
    expect(ctx.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "exchange_failed",
        statuses: ["authorized"],
      }),
    )
    expect(ctx.upsertFacebookAds).not.toHaveBeenCalled()
    expect(ctx.upsertMessagingAds).not.toHaveBeenCalled()
  })

  it("completes the session before storing the token", async () => {
    const order: string[] = []
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)
    ctx.completeAuthorization.mockImplementation(() => {
      order.push("complete")
      session.status = "completed"
      return Promise.resolve()
    })
    ctx.upsertFacebookAds.mockImplementation(() => {
      order.push("store")
      return Promise.resolve()
    })
    ctx.upsertMessagingAds.mockImplementation(() => {
      order.push("store")
      return Promise.resolve()
    })

    await complete(session)

    expect(order).toEqual(["complete", "store"])
  })

  it("fails the already completed session as internal when storing the token fails", async () => {
    ctx.upsertFacebookAds.mockRejectedValue(new Error("db down"))
    ctx.upsertMessagingAds.mockRejectedValue(new Error("db down"))
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("internal_error")
    expect(session.status).toBe("failed")
    expect(ctx.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "internal_error",
        statuses: ["completed"],
      }),
    )
  })

  it("stores nothing and tells the user when the session is cancelled during the exchange", async () => {
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)
    ctx.exchange.mockImplementation(() => {
      session.status = "cancelled" as FakeStatus
      return Promise.resolve({
        auth: { accessToken: "ads-token" },
        tokenExpiresAt: null,
      })
    })

    const failure = await complete(session)

    expect(failure).toBe("expired")
    expect(session.status).toBe("cancelled")
    expect(ctx.upsertFacebookAds).not.toHaveBeenCalled()
    expect(ctx.upsertMessagingAds).not.toHaveBeenCalled()
    expect(ctx.fail).not.toHaveBeenCalled()
  })

  it.each([
    [
      "transient",
      new FacebookAdsException(
        "reset",
        400,
        "facebookAdsError",
        null,
        "network",
      ),
      "provider_unavailable",
    ],
    [
      "permanent",
      new FacebookAdsException("bad token", 400, 190),
      "exchange_failed",
    ],
  ] as const)("fails the session terminally on a %s failure after the code was consumed", async (_kind, cause, expected) => {
    ctx.exchange.mockRejectedValue(new AdsCodeConsumedError(cause))
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe(expected)
    expect(session.status).toBe("failed")
    expect(ctx.releaseAuthorization).not.toHaveBeenCalled()
    expect(ctx.upsertFacebookAds).not.toHaveBeenCalled()
    expect(ctx.upsertMessagingAds).not.toHaveBeenCalled()
  })

  it("completes exactly once when callbacks run concurrently", async () => {
    const session = buildSession(purposeCase)
    installSessionStateMachine(session)

    const outcomes = await Promise.all([
      complete(session),
      complete(session),
      complete(session),
    ])

    expect(outcomes).toEqual([undefined, undefined, undefined])
    expect(ctx.exchange).toHaveBeenCalledTimes(1)
    expect(ctx.completeAuthorization).toHaveBeenCalledTimes(1)
    expect(session.status).toBe("completed")
    expect(
      ctx.upsertFacebookAds.mock.calls.length +
        ctx.upsertMessagingAds.mock.calls.length,
    ).toBe(1)
  })
})

describe("adsConnectService.completeAdsAuthorization — messaging_ads target", () => {
  const messagingCase = PURPOSES[1]

  beforeEach(() => {
    vi.resetAllMocks()
    ctx.findMembership.mockResolvedValue({ userId: ACTOR.id })
    ctx.resolveAccess.mockResolvedValue({
      member: { permissions: { superAdmin: true } },
    })
    ctx.exchange.mockResolvedValue({
      auth: { accessToken: "ads-token" },
      tokenExpiresAt: null,
    })
  })

  it("fails the session when the integration is gone or not this workspace's (target deleted, wrong or ineligible target)", async () => {
    ctx.findIntegration.mockResolvedValue(undefined)
    const session = buildSession(messagingCase)
    installSessionStateMachine(session)

    const failure = await complete(session)

    expect(failure).toBe("state_mismatch")
    expect(session.status).toBe("failed")
    expect(ctx.findIntegration).toHaveBeenCalledWith({
      id: "9",
      workspaceId: "ws-1",
    })
    expectNothingStored()
  })
})

describe("adsConnectService.startSession", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    ctx.create.mockResolvedValue({ session: { id: "s-1" }, nonce: "nonce" })
  })

  const START_BASE = {
    workspaceId: "ws-1",
    actorUserId: ACTOR.id,
    platformOwnerId: "owner-1",
    originHost: "app.example.com",
    returnUrl: "/space/ws-1/settings/integrations",
    bindToBrowser: true,
  }

  it("creates a messenger-provider session carrying the validated context", async () => {
    ctx.findIntegration.mockResolvedValue({ id: "9" })

    await adsConnectService.startSession({
      ...START_BASE,
      purpose: "messaging_ads",
      requestContext: { channel: "whatsapp", integrationId: "9" },
    })

    expect(ctx.create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "messenger",
        purpose: "messaging_ads",
        actorUserId: ACTOR.id,
        requestContext: { channel: "whatsapp", integrationId: "9" },
        bindToBrowser: true,
      }),
    )
  })

  it("creates a facebook_ads session bound to nothing but the workspace", async () => {
    await adsConnectService.startSession({
      ...START_BASE,
      purpose: "facebook_ads",
      requestContext: {},
    })

    expect(ctx.create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "messenger",
        purpose: "facebook_ads",
        requestContext: {},
      }),
    )
  })

  it("refuses to start for an integration outside the workspace", async () => {
    ctx.findIntegration.mockResolvedValue(undefined)

    await expect(
      adsConnectService.startSession({
        ...START_BASE,
        purpose: "messaging_ads",
        requestContext: { channel: "whatsapp", integrationId: "999" },
      }),
    ).rejects.toThrow("not found")

    expect(ctx.create).not.toHaveBeenCalled()
  })
})
