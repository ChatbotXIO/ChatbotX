import { beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

const mocks = vi.hoisted(() => ({
  findByIdForWorkspace: vi.fn(),
  claimTarget: vi.fn(),
  releaseTarget: vi.fn(),
  recordResults: vi.fn(),
  resolveAdapter: vi.fn(),
  resolveOwnerId: vi.fn(),
  connectAndPersist: vi.fn(),
  connectSessionFail: vi.fn(),
  assertBoundToSession: vi.fn(),
  releaseSession: vi.fn(),
  completeConnect: vi.fn(),
  finishFailedAttempt: vi.fn(),
  findByProviderSourceId: vi.fn(),
}))

vi.mock("@chatbotx.io/business/inbox/service", () => ({
  inboxService: { create: vi.fn() },
}))

vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    findByIdForWorkspace: mocks.findByIdForWorkspace,
    claimTarget: mocks.claimTarget,
    releaseTarget: mocks.releaseTarget,
    recordResults: mocks.recordResults,
    fail: mocks.connectSessionFail,
  },
}))

vi.mock("@chatbotx.io/business/connect-link/issuer-access", () => ({
  resolveIssuerPolicy: async () => ({ supportConsentRequired: true }),
}))

vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: {
    assertBoundToSession: mocks.assertBoundToSession,
    releaseSession: mocks.releaseSession,
  },
}))

vi.mock("@chatbotx.io/business/connect-link-bundle", () => ({
  connectLinkBundleService: {
    completeConnect: mocks.completeConnect,
    finishFailedAttempt: mocks.finishFailedAttempt,
  },
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  connectionStateService: {},
  isActiveConnectionStatus: () => false,
  resolveOwnerId: mocks.resolveOwnerId,
}))

class MockChatbotXException extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: MockChatbotXException,
  connectionAlreadyConnectedException: () =>
    new MockChatbotXException(
      "already connected",
      "connectionAlreadyConnected",
    ),
  connectionCredentialsRejectedException: (message: string) =>
    new MockChatbotXException(message, "connectionCredentialsRejected"),
  connectionIdentityMismatchException: () =>
    new MockChatbotXException(
      "identity mismatch",
      "connectionIdentityMismatch",
    ),
  connectionNoCandidatesException: () =>
    new MockChatbotXException("no candidates", "connectionNoCandidates"),
  connectionNotConfiguredException: (provider: string) =>
    new MockChatbotXException(`${provider} not configured`, "notConfigured"),
  connectionNotOAuthException: () =>
    new MockChatbotXException("not oauth", "connectionNotOAuth"),
  connectionStateMismatchException: () =>
    new MockChatbotXException("state mismatch", "connectionStateMismatch"),
  connectSessionExpiredException: (message: string) =>
    new MockChatbotXException(message, "connectSessionExpired"),
  notFoundException: (message: string) =>
    new MockChatbotXException(message, "notFound"),
  toPublicErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {},
  isUniqueViolationError: () => false,
  toLoggableDatabaseError: (err: unknown) => err,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderSourceId: mocks.findByProviderSourceId,
  },
}))

// Re-declared rather than importing the real `./internal` — that module
// also pulls in `./registry` (every `integrations/<provider>` package),
// none of which this test needs: the tamper case throws before any of
// `internal.ts`'s other exports (`resolveAdapter`, `upsertConnectionRow`,
// …) are ever called.
const encryptedCandidatesSchema = z.array(
  z.object({
    sourceId: z.string(),
    displayName: z.string(),
    authExpiresAt: z.string().optional(),
    avatarUrl: z.string().optional(),
    alreadyConnected: z.enum(["this_workspace", "other_workspace"]).optional(),
    unavailableReason: z
      .enum(["insufficientPermissions", "missingAccessToken"])
      .optional(),
    auth: z.unknown(),
  }),
)

vi.mock("../src/internal", () => ({
  connectAndPersist: mocks.connectAndPersist,
  encryptedCandidatesSchema,
  resolveAdapter: mocks.resolveAdapter,
  toConnectionProviderError: (error: unknown) => error,
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { connectTargets, failSession } = await import("../src/connect-targets")
const { encryptUtils } = await import("@chatbotx.io/encryption")

// Regression guard for the shared connect flow: everything the connect-link
// feature added must be inert unless the session carries `connectLinkId`.

const session = {
  id: "session-1",
  workspaceId: "ws-1",
  provider: "messenger",
  status: "awaiting_selection",
  targets: [
    { id: "page-1", name: "Page One", selectable: true },
    { id: "page-2", name: "Page Two", selectable: true },
  ],
}

const encryptCandidates = () =>
  encryptUtils.encryptObject(
    ["page-1", "page-2"].map((sourceId) => ({
      sourceId,
      displayName: sourceId,
      auth: { authType: "none" },
    })),
    `connect-session:${session.id}`,
  )

const linkServiceCalls = () => [
  mocks.assertBoundToSession,
  mocks.releaseSession,
  mocks.completeConnect,
  mocks.finishFailedAttempt,
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveAdapter.mockReturnValue({
    provider: {
      kind: "integration",
      describe: (auth: unknown) => ({ sourceId: "page-1", auth }),
    },
  })
  mocks.findByProviderSourceId.mockResolvedValue(undefined)
  mocks.completeConnect.mockResolvedValue(undefined)
  mocks.claimTarget.mockResolvedValue(true)
  mocks.connectAndPersist.mockImplementation(
    async (input: { descriptor: { sourceId: string } }) => ({
      id: `conn-${input.descriptor.sourceId}`,
      status: "connected",
    }),
  )
  mocks.recordResults.mockResolvedValue({ ...session })
})

describe("connectTargets without connectLinkId (legacy flow)", () => {
  it("connects several accounts and never touches connectLinkService", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue({
      ...session,
      encryptedAuth: await encryptCandidates(),
    })

    const result = await connectTargets({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      targetIds: ["page-1", "page-2"],
    })

    expect(result.outcomes.map((o) => o.status)).toEqual([
      "connected",
      "connected",
    ])
    for (const spy of linkServiceCalls()) {
      expect(spy).not.toHaveBeenCalled()
    }
    // No onPersisted hook is passed, so persistence behaves as before.
    for (const [input] of mocks.connectAndPersist.mock.calls) {
      expect(input.onPersisted).toBeUndefined()
    }
  })
})

describe("connectTargets with connectLinkId", () => {
  it("rejects a selection of two accounts with a 400 before doing any work", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue({
      ...session,
      connectLinkId: "link-1",
      encryptedAuth: await encryptCandidates(),
    })

    await expect(
      connectTargets({
        sessionId: session.id,
        workspaceId: session.workspaceId,
        targetIds: ["page-1", "page-2"],
      }),
    ).rejects.toMatchObject({ code: "validation" })

    expect(mocks.claimTarget).not.toHaveBeenCalled()
    expect(mocks.connectAndPersist).not.toHaveBeenCalled()
  })

  it("completes the link inside the persisting transaction via onPersisted", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue({
      ...session,
      connectLinkId: "link-1",
      encryptedAuth: await encryptCandidates(),
    })

    await connectTargets({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      targetIds: ["page-1"],
    })

    expect(mocks.assertBoundToSession).toHaveBeenCalledWith({
      id: "link-1",
      sessionId: session.id,
    })
    const { onPersisted } = mocks.connectAndPersist.mock.calls[0][0]
    const tx = {}
    await onPersisted(
      tx,
      { id: "conn-1", inboxId: "inbox-1", displayName: "Page One" },
      undefined,
    )
    expect(mocks.completeConnect).toHaveBeenCalledWith({
      linkId: "link-1",
      sessionId: session.id,
      resultConnectionId: "conn-1",
      resultInboxId: "inbox-1",
      resultExternalAccountId: "page-1",
      tx,
      // Read before the persisting transaction opened.
      issuerPolicy: { supportConsentRequired: true },
    })
  })

  it("persists nothing when completing the link throws: the error surfaces as a failed outcome, no connection is returned", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue({
      ...session,
      connectLinkId: "link-1",
      encryptedAuth: await encryptCandidates(),
    })
    // `connectAndPersist` runs onPersisted inside its transaction; a throw
    // there rolls the whole connect back, so it rejects.
    mocks.completeConnect.mockRejectedValue(new Error("link already consumed"))
    mocks.connectAndPersist.mockImplementation(
      async (input: { onPersisted: (...args: unknown[]) => Promise<void> }) => {
        await input.onPersisted({}, { id: "conn-1" }, undefined)
        return { id: "conn-1", status: "connected" }
      },
    )

    const result = await connectTargets({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      targetIds: ["page-1"],
    })

    expect(result.connections).toEqual([])
    expect(result.outcomes).toEqual([
      expect.objectContaining({ targetId: "page-1", status: "failed" }),
    ])
    expect(mocks.recordResults).toHaveBeenCalledWith(
      expect.objectContaining({ resultConnectionIds: [] }),
    )
  })
})

describe("connectTargets when the link is revoked mid-selection", () => {
  it("reports a failed outcome and logs a warning, not an error", async () => {
    const { logger } = await import("../src/logger")
    mocks.findByIdForWorkspace.mockResolvedValue({
      ...session,
      connectLinkId: "link-1",
      encryptedAuth: await encryptCandidates(),
    })
    mocks.connectAndPersist.mockRejectedValue(
      new MockChatbotXException("gone", "connectLinkUnavailable"),
    )

    const result = await connectTargets({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      targetIds: ["page-1"],
    })

    expect(result.outcomes).toEqual([
      expect.objectContaining({
        targetId: "page-1",
        status: "failed",
        reason: "unknown",
      }),
    ])
    expect(logger.warn).toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })
})

describe("failSession", () => {
  it("records the failure and does not release a link when the session has none", async () => {
    mocks.connectSessionFail.mockResolvedValueOnce({ status: "failed" })
    await failSession(
      { id: "s1", workspaceId: "ws-1", provider: "messenger" },
      "providerRejected" as never,
    )
    expect(mocks.connectSessionFail).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1", workspaceId: "ws-1" }),
    )
    expect(mocks.releaseSession).not.toHaveBeenCalled()
  })

  it("still releases the link when recording the failure throws", async () => {
    mocks.connectSessionFail.mockRejectedValueOnce(new Error("db down"))
    await expect(
      failSession(
        {
          id: "s1",
          workspaceId: "ws-1",
          provider: "messenger",
          connectLinkId: "link-1",
        },
        "providerRejected" as never,
      ),
    ).resolves.toBeUndefined()
    expect(mocks.releaseSession).toHaveBeenCalledWith({
      id: "link-1",
      sessionId: "s1",
    })
  })

  it("releases the link so the invitation stays retryable", async () => {
    mocks.connectSessionFail.mockResolvedValueOnce({ status: "failed" })
    await failSession(
      {
        id: "s1",
        workspaceId: "ws-1",
        provider: "messenger",
        connectLinkId: "link-1",
      },
      "providerRejected" as never,
    )
    expect(mocks.releaseSession).toHaveBeenCalledWith({
      id: "link-1",
      sessionId: "s1",
    })
  })

  it("ends an attempt of a standing link (so refusals never fill its cap) before releasing the session", async () => {
    const { logger } = await import("../src/logger")
    mocks.connectSessionFail.mockResolvedValueOnce({ status: "failed" })
    await failSession(
      {
        id: "s1",
        workspaceId: "ws-1",
        provider: "messenger",
        connectLinkId: "link-1",
      },
      "providerRejected" as never,
    )
    expect(mocks.finishFailedAttempt).toHaveBeenCalledWith({
      linkId: "link-1",
      sessionId: "s1",
    })
    expect(mocks.finishFailedAttempt.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.releaseSession.mock.invocationCallOrder[0],
    )
    expect(logger.error).not.toHaveBeenCalled()
  })

  it("still releases the one-off link when ending the standing-link attempt throws, and logs it", async () => {
    const { logger } = await import("../src/logger")
    mocks.connectSessionFail.mockResolvedValueOnce({ status: "failed" })
    mocks.finishFailedAttempt.mockRejectedValueOnce(new Error("db down"))
    await expect(
      failSession(
        {
          id: "s1",
          workspaceId: "ws-1",
          provider: "messenger",
          connectLinkId: "link-1",
        },
        "providerRejected" as never,
      ),
    ).resolves.toBeUndefined()
    expect(mocks.releaseSession).toHaveBeenCalledWith({
      id: "link-1",
      sessionId: "s1",
    })
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "connection OAuth: failed to end connect link attempt after failure",
    )
  })

  it("does not touch the standing-link attempt of a session that has no link", async () => {
    await failSession(
      { id: "s1", workspaceId: "ws-1", provider: "messenger" },
      "providerRejected" as never,
    )
    expect(mocks.finishFailedAttempt).not.toHaveBeenCalled()
  })

  it.each([
    "pending",
    "authorized",
    "awaiting_selection",
  ])("neither ends nor releases the link when the guarded fail changed nothing and the session is still %s", async (status) => {
    mocks.connectSessionFail.mockResolvedValueOnce({ status })
    await failSession(
      {
        id: "s1",
        workspaceId: "ws-1",
        provider: "messenger",
        connectLinkId: "link-1",
      },
      "state_mismatch" as never,
      ["pending"],
    )
    expect(mocks.connectSessionFail).toHaveBeenCalledWith(
      expect.objectContaining({ statuses: ["pending"] }),
    )
    expect(mocks.finishFailedAttempt).not.toHaveBeenCalled()
    expect(mocks.releaseSession).not.toHaveBeenCalled()
  })

  it("ends and releases the link when the session was already terminal", async () => {
    mocks.connectSessionFail.mockResolvedValueOnce({ status: "expired" })
    await failSession(
      {
        id: "s1",
        workspaceId: "ws-1",
        provider: "messenger",
        connectLinkId: "link-1",
      },
      "state_mismatch" as never,
      ["pending"],
    )
    expect(mocks.finishFailedAttempt).toHaveBeenCalledWith({
      linkId: "link-1",
      sessionId: "s1",
    })
    expect(mocks.releaseSession).toHaveBeenCalledWith({
      id: "link-1",
      sessionId: "s1",
    })
  })
})
