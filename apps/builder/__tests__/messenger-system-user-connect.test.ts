// @vitest-environment node
const SECRET_FIELDS = /verifyToken|clientSecret/

import { beforeEach, describe, expect, test, vi } from "vitest"

const SECRET_TOKEN = "SYSTEM-USER-TOKEN-SECRET"

const mocks = vi.hoisted(() => ({
  previewSystemUserPages: vi.fn(),
  connectSystemUserPages: vi.fn(),
  startSystemUserPickerSession: vi.fn(),
  assertChannelCreatable: vi.fn(),
  canManageOwnMetaApp: vi.fn(),
  saveOwnMetaApp: vi.fn(),
  runMessengerFollowUps: vi.fn(),
  resolveMessengerFollowUpContext: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/connections/messenger-system-user-connect", () => ({
  previewSystemUserPages: mocks.previewSystemUserPages,
  connectSystemUserPages: mocks.connectSystemUserPages,
  startSystemUserPickerSession: mocks.startSystemUserPickerSession,
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: mocks.assertChannelCreatable,
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(async () => "https://app.test/callback"),
}))
vi.mock("@/features/integration-messenger/lib/own-meta-app", () => ({
  canManageOwnMetaApp: mocks.canManageOwnMetaApp,
  saveOwnMetaApp: mocks.saveOwnMetaApp,
}))
vi.mock("@/features/integration-messenger/lib/messenger-follow-ups", () => ({
  runMessengerFollowUps: mocks.runMessengerFollowUps,
  resolveMessengerFollowUpContext: mocks.resolveMessengerFollowUpContext,
}))

const {
  connectSystemUserPagesAsOwner,
  previewSystemUserPagesAsOwner,
  startSystemUserConnectSession,
} = await import("@/features/integration-messenger/lib/system-user-connect")
const { metaTokenForAnotherAppException, metaTokenInvalidException } =
  await import("@chatbotx.io/business/errors")

const workspace = { id: "ws-1", ownerId: "owner-1", tenantId: "t-1" }
const previewResult = { mode: "preview", pages: [] }
const connectResult = { mode: "connect", pages: [] }

const unknownApp = () =>
  metaTokenForAnotherAppException({ appId: "7654321", appName: "Acme Bot" })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.assertChannelCreatable.mockResolvedValue(undefined)
  mocks.previewSystemUserPages.mockResolvedValue(previewResult)
  mocks.connectSystemUserPages.mockResolvedValue(connectResult)
  mocks.startSystemUserPickerSession.mockResolvedValue({
    selectPath: "/channels/messenger/select?session=session-1",
  })
  mocks.saveOwnMetaApp.mockResolvedValue(true)
  mocks.resolveMessengerFollowUpContext.mockResolvedValue({})
  mocks.runMessengerFollowUps.mockResolvedValue(undefined)
})

describe("the wiring the shared preview and connect get", () => {
  test("the preview is gated by the tenant's channel check for Messenger", async () => {
    await previewSystemUserPagesAsOwner({
      workspace,
      userId: "owner-1",
      accessToken: SECRET_TOKEN,
    })

    const call = mocks.previewSystemUserPages.mock.calls[0]?.[0]
    expect(call).toMatchObject({
      workspaceId: "ws-1",
      accessToken: SECRET_TOKEN,
    })
    await call.precheck("ws-1")
    expect(mocks.assertChannelCreatable).toHaveBeenCalledWith(
      "ws-1",
      "messenger",
    )
  })

  test("the connect gets the callback url and reads the follow-up context once for all Pages", async () => {
    await connectSystemUserPagesAsOwner({
      workspace,
      userId: "owner-1",
      actor: { actorTokenId: "token-1" },
      accessToken: SECRET_TOKEN,
      pageIds: ["1", "2"],
    })

    const call = mocks.connectSystemUserPages.mock.calls[0]?.[0]
    expect(call).toMatchObject({
      workspaceId: "ws-1",
      actor: { actorTokenId: "token-1" },
      pageIds: ["1", "2"],
      redirectUrl: "https://app.test/callback",
    })
    await call.runFollowUps({ id: "row-1" })
    await call.runFollowUps({ id: "row-2" })
    expect(mocks.resolveMessengerFollowUpContext).toHaveBeenCalledTimes(1)
    expect(mocks.runMessengerFollowUps).toHaveBeenCalledTimes(2)
  })

  test("the picker's session is started for the signed-in user with the picker's path", async () => {
    const result = await startSystemUserConnectSession({
      workspaceId: "ws-1",
      userId: "user-1",
      accessToken: SECRET_TOKEN,
    })

    expect(result).toEqual({
      selectPath: "/channels/messenger/select?session=session-1",
    })
    const call = mocks.startSystemUserPickerSession.mock.calls[0]?.[0]
    expect(call).toMatchObject({
      workspaceId: "ws-1",
      userId: "user-1",
      redirectUrl: "https://app.test/callback",
    })
    expect(call.selectPath("s-9")).toBe(
      "/channels/messenger/select?session=s-9",
    )
  })
})

describe("the owner bootstrap of the token check and the connect", () => {
  const preview = (userId: string | undefined | null = "owner-1") =>
    previewSystemUserPagesAsOwner({
      workspace,
      userId: userId ?? undefined,
      accessToken: SECRET_TOKEN,
    })
  const connect = (userId: string | undefined | null = "owner-1") =>
    connectSystemUserPagesAsOwner({
      workspace,
      userId: userId ?? undefined,
      actor: { actorUserId: "owner-1" },
      accessToken: SECRET_TOKEN,
      pageIds: ["1"],
    })

  test("a token of an app the account has not saved adds that app for its owner, by its id alone, and checks again", async () => {
    mocks.canManageOwnMetaApp.mockReturnValue(true)
    mocks.previewSystemUserPages
      .mockRejectedValueOnce(unknownApp())
      .mockResolvedValueOnce(previewResult)

    const result = await preview()

    expect(mocks.canManageOwnMetaApp).toHaveBeenCalledWith({
      workspace,
      userId: "owner-1",
    })
    expect(mocks.saveOwnMetaApp).toHaveBeenCalledWith({
      workspace,
      appId: "7654321",
    })
    expect(result).toBe(previewResult)
    expect(mocks.previewSystemUserPages).toHaveBeenCalledTimes(2)
  })

  test("the public connect adds the owner's app the same way, then connects", async () => {
    mocks.canManageOwnMetaApp.mockReturnValue(true)
    mocks.connectSystemUserPages
      .mockRejectedValueOnce(unknownApp())
      .mockResolvedValueOnce(connectResult)

    const result = await connect()

    expect(mocks.saveOwnMetaApp).toHaveBeenCalledWith({
      workspace,
      appId: "7654321",
    })
    expect(result).toBe(connectResult)
    expect(mocks.connectSystemUserPages).toHaveBeenCalledTimes(2)
  })

  test("an app ChatbotX already holds is not saved as an own app: the refusal stands", async () => {
    mocks.canManageOwnMetaApp.mockReturnValue(true)
    mocks.saveOwnMetaApp.mockResolvedValue(false)
    mocks.previewSystemUserPages.mockRejectedValue(unknownApp())

    await expect(preview()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
    expect(mocks.previewSystemUserPages).toHaveBeenCalledTimes(1)
  })

  test.each([
    {
      name: "a member who is not the owner, or a self-hosted install",
      can: false,
    },
  ])("$name gets the refusal naming the app, on the check and the connect", async ({
    can,
  }) => {
    mocks.canManageOwnMetaApp.mockReturnValue(can)
    mocks.previewSystemUserPages.mockRejectedValue(unknownApp())
    mocks.connectSystemUserPages.mockRejectedValue(unknownApp())

    await expect(preview()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
      data: { appId: "7654321", appName: "Acme Bot" },
    })
    await expect(connect()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
    expect(mocks.saveOwnMetaApp).not.toHaveBeenCalled()
  })

  test("a call that acts as no one (a workspace API token) never adds an app", async () => {
    mocks.canManageOwnMetaApp.mockReturnValue(true)
    mocks.previewSystemUserPages.mockRejectedValue(unknownApp())
    mocks.connectSystemUserPages.mockRejectedValue(unknownApp())

    await expect(preview(null)).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
    await expect(connect(null)).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
    expect(mocks.canManageOwnMetaApp).not.toHaveBeenCalled()
    expect(mocks.saveOwnMetaApp).not.toHaveBeenCalled()
  })

  test("a token Meta could not name an app for is still refused, even for the owner", async () => {
    mocks.canManageOwnMetaApp.mockReturnValue(true)
    mocks.previewSystemUserPages.mockRejectedValue(
      metaTokenForAnotherAppException(),
    )

    await expect(preview()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
    expect(mocks.saveOwnMetaApp).not.toHaveBeenCalled()
  })

  test("another refusal passes through untouched", async () => {
    mocks.canManageOwnMetaApp.mockReturnValue(true)
    mocks.previewSystemUserPages.mockRejectedValue(metaTokenInvalidException())

    await expect(preview()).rejects.toMatchObject({ code: "metaTokenInvalid" })
  })

  test("neither result carries the verify token or the pasted token", async () => {
    mocks.canManageOwnMetaApp.mockReturnValue(true)
    mocks.previewSystemUserPages
      .mockRejectedValueOnce(unknownApp())
      .mockResolvedValueOnce(previewResult)

    const result = await preview()

    expect(JSON.stringify(result)).not.toMatch(SECRET_FIELDS)
    expect(JSON.stringify(result)).not.toContain(SECRET_TOKEN)
  })
})
