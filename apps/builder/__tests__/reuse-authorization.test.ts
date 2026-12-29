// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockAttach,
  mockCancel,
  mockCheckAccessToken,
  mockCreateSession,
  mockFailSession,
  mockFindAccount,
  mockFindSavedGrant,
  mockLoggerWarn,
  mockResolveWorkspace,
} = vi.hoisted(() => ({
  mockAttach: vi.fn(),
  mockCancel: vi.fn(),
  mockCheckAccessToken: vi.fn(),
  mockCreateSession: vi.fn(),
  mockFailSession: vi.fn(),
  mockFindAccount: vi.fn(),
  mockFindSavedGrant: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockResolveWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  userService: { findReusableAuthorization: mockFindSavedGrant },
}))
vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: { create: mockCreateSession, cancel: mockCancel },
}))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: { listAndAttachCandidates: mockAttach },
  failSession: mockFailSession,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  authAccountRepository: { findByUserAndProvider: mockFindAccount },
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: mockLoggerWarn, error: vi.fn(), info: vi.fn() },
}))

const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { tryReuseAuthorization } = await import(
  "@/features/channel-connect/lib/reuse-authorization"
)

const credential = { clientId: "app-1", clientSecret: "secret-1" }
const builtAuth = { authType: "oauth2" }
const buildAuth = vi.fn(() => builtAuth as never)

const context = () => ({
  provider: "messenger" as const,
  userId: "user-1",
  platformOwnerId: "owner-1",
  resolveTargetWorkspace: mockResolveWorkspace,
  callbackUrl: "https://app.example/cb",
  credential,
  reuseAuthorization: {
    signInProviderId: "facebook",
    checkAccessToken: mockCheckAccessToken,
    buildAuth,
  },
  selectPath: (sessionId: string) =>
    `/channels/messenger/select?session=${sessionId}`,
})

const SELECT_URL = "/channels/messenger/select?session=session-1"
const savedGrant = (override: Record<string, unknown> = {}) => ({
  accessToken: "saved-token",
  clientId: "app-1",
  ...override,
})

describe("tryReuseAuthorization", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindSavedGrant.mockResolvedValue(null)
    mockFindAccount.mockResolvedValue(null)
    mockCheckAccessToken.mockResolvedValue("reusable")
    mockResolveWorkspace.mockResolvedValue({ id: "ws-1" })
    mockCreateSession.mockResolvedValue({ session: { id: "session-1" } })
    mockAttach.mockResolvedValue({
      id: "session-1",
      targets: [{ id: "page-1", selectable: true }],
    })
    mockCancel.mockResolvedValue({ id: "session-1" })
    mockFailSession.mockResolvedValue(undefined)
  })

  test("opens the picker from the saved grant without reading the sign-in login", async () => {
    mockFindSavedGrant.mockResolvedValue(savedGrant())

    await expect(tryReuseAuthorization(context())).resolves.toEqual({
      type: "redirect",
      url: SELECT_URL,
    })

    expect(mockFindSavedGrant).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "messenger",
    })
    expect(mockFindAccount).not.toHaveBeenCalled()
    expect(mockCheckAccessToken).toHaveBeenCalledTimes(1)
    expect(mockCheckAccessToken).toHaveBeenCalledWith({
      accessToken: "saved-token",
      credential,
    })
    expect(mockCreateSession).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "connect",
      actorUserId: "user-1",
      platformOwnerId: "owner-1",
      // No OAuth round trip, so nothing to bind to a browser.
      bindToBrowser: false,
    })
    expect(buildAuth).toHaveBeenCalledWith({
      accessToken: "saved-token",
      credential,
      callbackUrl: "https://app.example/cb",
    })
    // The grant is already saved: listing it must not re-stamp it.
    expect(mockAttach).toHaveBeenCalledWith({ id: "session-1" }, builtAuth, {
      recordAuthorization: false,
      verifiedActor: true,
    })
  })

  test("skips the Graph check of a saved grant made for another app, then tries the sign-in login", async () => {
    mockFindSavedGrant.mockResolvedValue(savedGrant({ clientId: "old-app" }))
    mockFindAccount.mockResolvedValue({ accessToken: "sso-token" })

    await expect(tryReuseAuthorization(context())).resolves.toEqual({
      type: "redirect",
      url: SELECT_URL,
    })

    expect(mockFindAccount).toHaveBeenCalledWith({
      userId: "user-1",
      providerId: "facebook",
    })
    expect(mockCheckAccessToken).toHaveBeenCalledTimes(1)
    expect(mockCheckAccessToken).toHaveBeenCalledWith({
      accessToken: "sso-token",
      credential,
    })
  })

  test("an invalid saved grant falls through to the sign-in login", async () => {
    mockFindSavedGrant.mockResolvedValue(savedGrant())
    mockFindAccount.mockResolvedValue({ accessToken: "sso-token" })
    mockCheckAccessToken
      .mockResolvedValueOnce("invalid")
      .mockResolvedValueOnce("reusable")

    await expect(tryReuseAuthorization(context())).resolves.toEqual({
      type: "redirect",
      url: SELECT_URL,
    })

    expect(
      mockCheckAccessToken.mock.calls.map(([call]) => call.accessToken),
    ).toEqual(["saved-token", "sso-token"])
    expect(buildAuth).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "sso-token" }),
    )
    // The sign-in login is not saved yet, so listing it saves it.
    expect(mockAttach).toHaveBeenCalledWith({ id: "session-1" }, builtAuth, {
      recordAuthorization: true,
      verifiedActor: true,
    })
  })

  test("continues to OAuth, with no session or workspace, when every source is invalid", async () => {
    mockFindSavedGrant.mockResolvedValue(savedGrant())
    mockFindAccount.mockResolvedValue({ accessToken: "sso-token" })
    mockCheckAccessToken.mockResolvedValue("invalid")

    await expect(tryReuseAuthorization(context())).resolves.toEqual({
      type: "continue",
    })

    expect(mockCheckAccessToken).toHaveBeenCalledTimes(2)
    expect(mockResolveWorkspace).not.toHaveBeenCalled()
    expect(mockCreateSession).not.toHaveBeenCalled()
  })

  test("goes straight to OAuth after exactly one Graph check when the provider is unavailable", async () => {
    mockFindSavedGrant.mockResolvedValue(savedGrant())
    mockFindAccount.mockResolvedValue({ accessToken: "sso-token" })
    mockCheckAccessToken.mockResolvedValue("unavailable")

    await expect(tryReuseAuthorization(context())).resolves.toEqual({
      type: "continue",
    })

    expect(mockCheckAccessToken).toHaveBeenCalledTimes(1)
    expect(mockFindAccount).not.toHaveBeenCalled()
    expect(mockCreateSession).not.toHaveBeenCalled()
  })

  test("checks a token both sources share only once", async () => {
    mockFindSavedGrant.mockResolvedValue(savedGrant({ accessToken: "same" }))
    mockFindAccount.mockResolvedValue({ accessToken: "same" })
    mockCheckAccessToken.mockResolvedValue("invalid")

    await tryReuseAuthorization(context())

    expect(mockCheckAccessToken).toHaveBeenCalledTimes(1)
  })

  test("never reads the sign-in login for a provider that declares none", async () => {
    mockFindSavedGrant.mockResolvedValue(null)
    mockFindAccount.mockResolvedValue({ accessToken: "sso-token" })
    const base = context()

    await expect(
      tryReuseAuthorization({
        ...base,
        reuseAuthorization: {
          checkAccessToken: base.reuseAuthorization.checkAccessToken,
          buildAuth: base.reuseAuthorization.buildAuth,
        },
      }),
    ).resolves.toEqual({ type: "continue" })

    expect(mockFindAccount).not.toHaveBeenCalled()
    expect(mockCheckAccessToken).not.toHaveBeenCalled()
  })

  test("continues to OAuth without any Graph call when there is no saved grant and no sign-in login", async () => {
    mockFindAccount.mockResolvedValue({ accessToken: null })

    await expect(tryReuseAuthorization(context())).resolves.toEqual({
      type: "continue",
    })

    expect(mockCheckAccessToken).not.toHaveBeenCalled()
  })

  describe("a reusable token whose picker has nothing to select", () => {
    test.each([
      [
        "every account is unavailable",
        [
          {
            id: "page-1",
            selectable: false,
            disabledReason: "insufficientPermissions",
          },
        ],
      ],
      [
        "every account is already connected",
        [
          {
            id: "page-1",
            selectable: false,
            alreadyConnected: "this_workspace",
          },
        ],
      ],
    ])("cancels the session and continues to OAuth when %s", async (_name, targets) => {
      mockFindSavedGrant.mockResolvedValue(savedGrant())
      mockAttach.mockResolvedValue({ id: "session-1", targets })

      await expect(tryReuseAuthorization(context())).resolves.toEqual({
        type: "continue",
      })

      expect(mockCancel).toHaveBeenCalledWith({
        id: "session-1",
        workspaceId: "ws-1",
      })
      expect(mockFailSession).not.toHaveBeenCalled()
    })

    test("still continues to OAuth and warns when the cancel fails", async () => {
      mockFindSavedGrant.mockResolvedValue(savedGrant())
      mockAttach.mockResolvedValue({ id: "session-1", targets: [] })
      const cancelError = new Error("cancel failed")
      mockCancel.mockRejectedValue(cancelError)

      await expect(tryReuseAuthorization(context())).resolves.toEqual({
        type: "continue",
      })

      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ err: cancelError, sessionId: "session-1" }),
        expect.any(String),
      )
    })
  })

  describe("a listing that leaves OAuth as the only remedy", () => {
    test("another business error still propagates after failing the session", async () => {
      mockFindSavedGrant.mockResolvedValue(savedGrant())
      const other = new ChatbotXException(
        "busy",
        "connectionProviderUnavailable",
        503,
      )
      mockAttach.mockRejectedValue(other)

      await expect(tryReuseAuthorization(context())).rejects.toBe(other)

      expect(mockFailSession).toHaveBeenCalledTimes(1)
    })
  })

  describe("failures propagate", () => {
    test("a saved-grant read or decrypt failure, with no Graph call", async () => {
      const readError = new Error("decrypt failed")
      mockFindSavedGrant.mockRejectedValue(readError)

      await expect(tryReuseAuthorization(context())).rejects.toBe(readError)

      expect(mockCheckAccessToken).not.toHaveBeenCalled()
      expect(mockCreateSession).not.toHaveBeenCalled()
    })

    test("a sign-in login read failure", async () => {
      const readError = new Error("db down")
      mockFindAccount.mockRejectedValue(readError)

      await expect(tryReuseAuthorization(context())).rejects.toBe(readError)
    })

    test("a workspace resolve failure, before any session exists", async () => {
      mockFindSavedGrant.mockResolvedValue(savedGrant())
      const workspaceError = new Error("plan limit")
      mockResolveWorkspace.mockRejectedValue(workspaceError)

      await expect(tryReuseAuthorization(context())).rejects.toBe(
        workspaceError,
      )

      expect(mockCreateSession).not.toHaveBeenCalled()
    })

    test("a session-create failure, with nothing to clean up", async () => {
      mockFindSavedGrant.mockResolvedValue(savedGrant())
      const createError = new Error("session cap")
      mockCreateSession.mockRejectedValue(createError)

      await expect(tryReuseAuthorization(context())).rejects.toBe(createError)

      expect(mockFailSession).not.toHaveBeenCalled()
      expect(mockCancel).not.toHaveBeenCalled()
    })

    test("an attach failure, after failing the session", async () => {
      mockFindSavedGrant.mockResolvedValue(savedGrant())
      const attachError = new Error("list failed")
      mockAttach.mockRejectedValue(attachError)

      await expect(tryReuseAuthorization(context())).rejects.toBe(attachError)

      expect(mockFailSession).toHaveBeenCalledWith(
        { id: "session-1", workspaceId: "ws-1", provider: "messenger" },
        "internal_error",
      )
    })
  })
})
