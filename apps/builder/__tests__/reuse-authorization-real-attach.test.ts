// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// Drives `tryReuseAuthorization` through the REAL `listAndAttachCandidates` /
// `attachCandidates` / `failSession` of `@chatbotx.io/connections`; only the
// provider's listing, the session store and the user backup are stubbed. This
// is the path where a token that lists no account fails the session itself and
// throws, which the orchestrator must turn into "continue to OAuth".

const {
  mockCancel,
  mockCreateSession,
  mockFailSessionStore,
  mockFindAccount,
  mockFindSavedGrant,
  mockRecordAuthorization,
} = vi.hoisted(() => ({
  mockCancel: vi.fn(),
  mockCreateSession: vi.fn(),
  mockFailSessionStore: vi.fn(),
  mockFindAccount: vi.fn(),
  mockFindSavedGrant: vi.fn(),
  mockRecordAuthorization: vi.fn(),
}))

vi.mock("@chatbotx.io/business/connect-session", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/business/connect-session")
  >()),
  connectSessionService: {
    create: mockCreateSession,
    cancel: mockCancel,
    fail: mockFailSessionStore,
  },
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/business")>()
  return {
    ...actual,
    userService: {
      findReusableAuthorization: mockFindSavedGrant,
      recordConnectionAuthorization: mockRecordAuthorization,
    },
  }
})
// The shared flow records through this entry point.
vi.mock("@chatbotx.io/business/user", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/business/user")>()
  return {
    ...actual,
    userService: { recordConnectionAuthorization: mockRecordAuthorization },
  }
})
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/repositories")>()
  return {
    ...actual,
    authAccountRepository: { findByUserAndProvider: mockFindAccount },
  }
})
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { CONNECTION_REGISTRY } = await import("@chatbotx.io/connections")
const { connectionCredentialsRejectedException } = await import(
  "@chatbotx.io/business/errors"
)
const { tryReuseAuthorization } = await import(
  "@/features/channel-connect/lib/reuse-authorization"
)

const messenger = CONNECTION_REGISTRY.messenger
const reuseAuthorization = messenger?.provider.reuseAuthorization
if (!(messenger && reuseAuthorization)) {
  throw new Error("Messenger must declare reuseAuthorization")
}

const credential = {
  clientId: "app-1",
  clientSecret: "secret-1",
  version: "v23.0",
}
const session = { id: "session-1", workspaceId: "ws-1", provider: "messenger" }

const run = () =>
  tryReuseAuthorization({
    provider: "messenger",
    userId: "user-1",
    platformOwnerId: "owner-1",
    resolveTargetWorkspace: async () => ({ id: "ws-1" }) as never,
    callbackUrl: "https://app.example/cb",
    credential,
    // The token check is the provider's own and covered by its tests.
    reuseAuthorization: {
      ...reuseAuthorization,
      checkAccessToken: async () => "reusable",
    },
    selectPath: (id) => `/channels/messenger/select?session=${id}`,
  })

describe("tryReuseAuthorization on the real attach path", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    mockFindSavedGrant.mockResolvedValue({
      accessToken: "saved-token",
      clientId: "app-1",
    })
    mockFindAccount.mockResolvedValue(null)
    mockCreateSession.mockResolvedValue({ session })
    mockFailSessionStore.mockResolvedValue(session)
  })

  test("a token that lists no account fails the session once and continues to OAuth", async () => {
    vi.spyOn(messenger.provider, "listCandidates").mockResolvedValue([])

    await expect(run()).resolves.toEqual({ type: "continue" })

    expect(mockFailSessionStore).toHaveBeenCalledTimes(1)
    expect(mockFailSessionStore).toHaveBeenCalledWith(
      expect.objectContaining({ id: "session-1", errorCode: "no_candidates" }),
    )
    expect(mockCancel).not.toHaveBeenCalled()
  })

  test("a listing the provider rejects fails the session once and continues to OAuth", async () => {
    vi.spyOn(messenger.provider, "listCandidates").mockRejectedValue(
      connectionCredentialsRejectedException("rejected"),
    )

    await expect(run()).resolves.toEqual({ type: "continue" })

    expect(mockFailSessionStore).toHaveBeenCalledTimes(1)
    expect(mockFailSessionStore).toHaveBeenCalledWith(
      expect.objectContaining({ id: "session-1", errorCode: "provider_error" }),
    )
  })

  // The listing outcome is a failure here: a success would go on to the
  // database-backed attach. The backup is written (or skipped) before either.
  describe("the saved grant", () => {
    const rejectListing = () =>
      vi
        .spyOn(messenger.provider, "listCandidates")
        .mockRejectedValue(connectionCredentialsRejectedException("rejected"))

    test("is not re-saved by its own reuse", async () => {
      rejectListing()

      await run()

      expect(mockRecordAuthorization).not.toHaveBeenCalled()
    })

    test("a sign-in login token is saved when it is listed", async () => {
      mockFindSavedGrant.mockResolvedValue(null)
      mockFindAccount.mockResolvedValue({ accessToken: "sso-token" })
      rejectListing()

      await run()

      expect(mockRecordAuthorization).toHaveBeenCalledTimes(1)
      expect(mockRecordAuthorization).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "messenger", verifiedActor: true }),
      )
    })
  })
})
