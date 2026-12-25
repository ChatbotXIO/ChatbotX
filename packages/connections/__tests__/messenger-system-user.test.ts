// @vitest-environment node

import { channelLimitReachedException } from "@chatbotx.io/business/errors"
import { MessengerAPIException } from "@chatbotx.io/integration-messenger/exception"
import { oauth2AuthSchema } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveOwnerId: vi.fn(),
  resolveCredentialOwnerId: vi.fn(),
  findOwnerApp: vi.fn(),
  resolveForOwner: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  listBySystemUser: vi.fn(),
  replaceSystemUserAuth: vi.fn(),
  findGrantedScopesByInbox: vi.fn(),
  captureInboxScopes: vi.fn(),
  inspectAccessToken: vi.fn(),
  readTokenApp: vi.fn(),
  readTokenSubject: vi.fn(),
  listSystemUserPages: vi.fn(),
  subscribePageToAppWebhook: vi.fn(),
  getPageSubscribedFields: vi.fn(),
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  resolveOwnerId: mocks.resolveOwnerId,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {},
}))
vi.mock("@chatbotx.io/business/integration-messenger/service", () => ({
  messengerIntegrationService: {
    findByIdForWorkspace: mocks.findByIdForWorkspace,
    listBySystemUser: mocks.listBySystemUser,
    replaceSystemUserAuth: mocks.replaceSystemUserAuth,
  },
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  resolveCredentialOwnerIdForWorkspace: mocks.resolveCredentialOwnerId,
  platformCredentialService: {
    findOwnerApp: mocks.findOwnerApp,
    resolveForOwner: mocks.resolveForOwner,
  },
}))
vi.mock("@chatbotx.io/business/publish-destination/service", () => ({
  publishDestinationService: {
    captureInboxScopes: mocks.captureInboxScopes,
    findGrantedScopesByInbox: mocks.findGrantedScopesByInbox,
  },
}))
vi.mock("@chatbotx.io/integration-messenger", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-messenger")
  >()),
  inspectAccessToken: mocks.inspectAccessToken,
  readTokenApp: mocks.readTokenApp,
  readTokenSubject: mocks.readTokenSubject,
  listSystemUserPages: mocks.listSystemUserPages,
}))
vi.mock(
  "@chatbotx.io/integration-messenger/apis/page",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/integration-messenger/apis/page")
    >()),
    subscribePageToAppWebhook: mocks.subscribePageToAppWebhook,
    getPageSubscribedFields: mocks.getPageSubscribedFields,
  }),
)
const loggerMock = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }))
vi.mock("../src/logger", () => ({ logger: loggerMock }))

const { matchTokenApp, pagesOfMatch, replacePageToken } = await import(
  "../src/messenger-system-user"
)

const ownApp = {
  id: "cred-own",
  config: {
    clientId: "own-app",
    clientSecret: "own-secret",
    verifyToken: "v",
    version: "v23.0",
  },
}
const messengerApp = {
  id: "cred-messenger",
  config: {
    clientId: "platform-app",
    clientSecret: "platform-secret",
    verifyToken: "v",
    version: "v23.0",
  },
}

const ALL_SCOPES = [
  "pages_show_list",
  "pages_messaging",
  "pages_manage_metadata",
  "pages_read_engagement",
]

const inspected = (overrides: Record<string, unknown> = {}) => ({
  isValid: true,
  appId: "own-app",
  type: "SYSTEM_USER",
  userId: "su-1",
  expiresAt: 0,
  scopes: ALL_SCOPES,
  error: null,
  ...overrides,
})

const graphError = (httpStatus: number, code: number, message = "graph") =>
  new MessengerAPIException(message, httpStatus, code)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveOwnerId.mockResolvedValue("owner-1")
  mocks.resolveCredentialOwnerId.mockResolvedValue("owner-1")
  mocks.findOwnerApp.mockResolvedValue(ownApp)
  mocks.resolveForOwner.mockResolvedValue(messengerApp)
  mocks.inspectAccessToken.mockResolvedValue(inspected())
  mocks.readTokenApp.mockRejectedValue(new Error("not reachable"))
})

describe("matchTokenApp", () => {
  const match = () =>
    matchTokenApp({ workspaceId: "ws-1", accessToken: "pasted" })

  test("binds the token to the own app it was issued to, with the app token of that app", async () => {
    const matched = await match()

    expect(matched.binding).toEqual({
      type: "metaOwnApp",
      credentialId: "cred-own",
    })
    expect(matched.credential.clientId).toBe("own-app")
    expect(matched.systemUserId).toBe("su-1")
    expect(matched.grantedScopes).toEqual(ALL_SCOPES)
    expect(mocks.inspectAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({
        inputToken: "pasted",
        appAccessToken: "own-app|own-secret",
      }),
    )
  })

  test("under a reseller tenant the effective app is the reseller's and the own app is the workspace owner's", async () => {
    mocks.resolveCredentialOwnerId.mockResolvedValue("reseller-1")
    mocks.findOwnerApp.mockResolvedValue(undefined)
    mocks.resolveForOwner.mockResolvedValue({
      id: "cred-reseller",
      config: {
        clientId: "reseller-app",
        clientSecret: "reseller-secret",
        verifyToken: "v",
        version: "v23.0",
      },
    })
    mocks.inspectAccessToken.mockResolvedValue(
      inspected({ appId: "reseller-app" }),
    )

    const matched = await match()

    expect(matched.binding).toEqual({
      type: "messenger",
      credentialId: "cred-reseller",
    })
    expect(mocks.resolveForOwner).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "reseller-1", type: "messenger" }),
    )
    expect(mocks.findOwnerApp).toHaveBeenCalledWith({ ownerId: "owner-1" })
  })

  test("binds to the effective Messenger app when the token belongs to it", async () => {
    mocks.inspectAccessToken.mockImplementation(async ({ appAccessToken }) =>
      inspected({
        appId: appAccessToken.startsWith("platform-app")
          ? "platform-app"
          : "own-app",
      }),
    )
    mocks.findOwnerApp.mockResolvedValue(undefined)

    const matched = await match()

    expect(matched.binding).toEqual({
      type: "messenger",
      credentialId: "cred-messenger",
    })
  })

  test("with one app id in both credentials the own app wins, and the app is inspected once", async () => {
    mocks.resolveForOwner.mockResolvedValue({
      ...messengerApp,
      config: { ...messengerApp.config, clientId: "own-app" },
    })

    const matched = await match()

    expect(matched.binding.type).toBe("metaOwnApp")
    expect(mocks.inspectAccessToken).toHaveBeenCalledTimes(1)
  })

  test("a token issued to a third app is another app's token", async () => {
    mocks.inspectAccessToken.mockResolvedValue(
      inspected({ appId: "third-app" }),
    )

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
  })

  test("names the app of a token no held app matches, so its owner can add the secret", async () => {
    mocks.inspectAccessToken.mockResolvedValue(
      inspected({ appId: "third-app" }),
    )
    mocks.readTokenApp.mockResolvedValue({
      appId: "third-app",
      name: "Acme Bot",
    })

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
      data: { appId: "third-app", appName: "Acme Bot" },
    })
    expect(mocks.readTokenApp).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "pasted" }),
    )
  })

  test("an app that rejects the inspection (a 4xx) is not evidence of anything but a mismatch", async () => {
    mocks.inspectAccessToken.mockRejectedValue(graphError(400, 100))

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
  })

  describe("with no app at all (no platform Messenger credential, no own app)", () => {
    beforeEach(() => {
      mocks.findOwnerApp.mockResolvedValue(undefined)
      mocks.resolveForOwner.mockResolvedValue(undefined)
    })

    test("a readable token is refused naming its app, so the owner can add it", async () => {
      mocks.readTokenApp.mockResolvedValue({ appId: "third-app", name: "Acme" })

      await expect(match()).rejects.toMatchObject({
        code: "metaTokenForAnotherApp",
        data: { appId: "third-app", appName: "Acme" },
      })
      expect(mocks.inspectAccessToken).not.toHaveBeenCalled()
    })

    test("a token Meta refuses to read is invalid", async () => {
      mocks.readTokenApp.mockRejectedValue(graphError(400, 190))

      await expect(match()).rejects.toMatchObject({ code: "metaTokenInvalid" })
    })

    test("an outage while reading it is retryable, never a refusal", async () => {
      mocks.readTokenApp.mockRejectedValue(graphError(500, 2))

      await expect(match()).rejects.toMatchObject({
        code: "connectionProviderUnavailable",
      })
    })
  })

  test.each([
    { name: "a 5xx", error: graphError(500, 2) },
    { name: "a rate limit", error: graphError(400, 4) },
    {
      name: "an unexpected debug_token reply (502)",
      error: graphError(502, 0),
    },
    { name: "a network failure", error: new TypeError("fetch failed") },
  ])("Meta unavailable ($name) is retryable, never a mismatch", async ({
    error,
  }) => {
    mocks.inspectAccessToken.mockRejectedValue(error)

    await expect(match()).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
      httpStatusCode: 502,
    })
  })

  test("a timeout or failed fetch carries no Graph answer and is never a mismatch", async () => {
    mocks.inspectAccessToken.mockRejectedValue(new Error("Request timed out"))

    await expect(match()).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
    })
  })

  test("a wrong app secret names the app instead of blaming the token", async () => {
    mocks.inspectAccessToken.mockRejectedValue(
      graphError(400, 190, "(#190) Error validating client secret."),
    )

    await expect(match()).rejects.toMatchObject({
      code: "metaAppCredentialsInvalid",
      data: { appId: "own-app" },
    })
  })

  test("an app that no longer exists at Meta is named too, even when the other app is unreachable", async () => {
    mocks.inspectAccessToken.mockImplementation(({ appAccessToken }) =>
      appAccessToken.startsWith("own-app")
        ? Promise.reject(graphError(400, 190, "(#190) Invalid application ID."))
        : Promise.reject(graphError(503, 2)),
    )

    await expect(match()).rejects.toMatchObject({
      code: "metaAppCredentialsInvalid",
    })
  })

  test("one app unreachable and the other not matching stays retryable", async () => {
    mocks.inspectAccessToken.mockImplementation(({ appAccessToken }) =>
      appAccessToken.startsWith("own-app")
        ? Promise.reject(graphError(503, 2))
        : Promise.resolve(inspected({ appId: "third-app" })),
    )

    await expect(match()).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
    })
  })

  test("a matched app's invalid token reports Meta's reason", async () => {
    mocks.inspectAccessToken.mockResolvedValue(
      inspected({
        isValid: false,
        error: { code: 190, subcode: 463, message: "expired" },
      }),
    )

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenInvalid",
      data: { metaCode: 190, metaSubcode: 463 },
    })
  })

  test("a token Meta calls invalid and names no app for is invalid, not another app's", async () => {
    mocks.inspectAccessToken.mockResolvedValue(
      inspected({ isValid: false, appId: null, type: null, userId: null }),
    )

    await expect(match()).rejects.toMatchObject({ code: "metaTokenInvalid" })
  })

  test.each([
    "USER",
    "PAGE",
    null,
  ])("a %s token is not a System User token", async (type) => {
    mocks.inspectAccessToken.mockResolvedValue(inspected({ type }))

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenNotSystemUser",
    })
  })

  test("a System User token that names no user is rejected", async () => {
    mocks.inspectAccessToken.mockResolvedValue(inspected({ userId: null }))

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenNotSystemUser",
    })
  })

  test("known scopes missing a required one are reported by name", async () => {
    mocks.inspectAccessToken.mockResolvedValue(
      inspected({ scopes: ["pages_show_list", "pages_messaging"] }),
    )

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenMissingScopes",
      data: { missingScopes: "pages_manage_metadata,pages_read_engagement" },
    })
  })

  test("an empty scope list is known, and missing everything", async () => {
    mocks.inspectAccessToken.mockResolvedValue(inspected({ scopes: [] }))

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenMissingScopes",
    })
  })

  test("scopes Meta did not report are unknown, not missing", async () => {
    mocks.inspectAccessToken.mockResolvedValue(inspected({ scopes: null }))

    const matched = await match()

    expect(matched.grantedScopes).toBeNull()
  })
})

describe("matchTokenApp for an own app without an App Secret", () => {
  const match = () =>
    matchTokenApp({ workspaceId: "ws-1", accessToken: "pasted" })

  beforeEach(() => {
    mocks.findOwnerApp.mockResolvedValue({
      ...ownApp,
      config: { ...ownApp.config, clientSecret: "" },
    })
    mocks.resolveForOwner.mockResolvedValue(undefined)
    mocks.readTokenApp.mockResolvedValue({ appId: "own-app", name: "Own" })
    mocks.readTokenSubject.mockResolvedValue({ id: "su-1", type: "user" })
    mocks.listSystemUserPages.mockResolvedValue([{ id: "page-1" }])
  })

  test("matches by the app /app names and acts as the id /me names, without debug_token", async () => {
    const matched = await match()

    expect(matched.binding).toEqual({
      type: "metaOwnApp",
      credentialId: "cred-own",
    })
    expect(matched.systemUserId).toBe("su-1")
    expect(matched.grantedScopes).toBeNull()
    expect(mocks.inspectAccessToken).not.toHaveBeenCalled()
  })

  test("the Pages listed to check the token are reused, not listed again", async () => {
    const matched = await match()

    const pages = await pagesOfMatch(matched, "pasted")

    expect(pages).toEqual([{ id: "page-1" }])
    expect(mocks.listSystemUserPages).toHaveBeenCalledTimes(1)
  })

  test("a token Meta refuses to read is invalid, not another app's", async () => {
    mocks.readTokenApp.mockRejectedValue(graphError(400, 190))

    await expect(match()).rejects.toMatchObject({ code: "metaTokenInvalid" })
  })

  test("an outage is retryable (502), never a mismatch", async () => {
    mocks.readTokenSubject.mockRejectedValue(graphError(503, 2))

    await expect(match()).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
      httpStatusCode: 502,
    })
  })

  test("an outage on the Pages list is retryable too", async () => {
    mocks.listSystemUserPages.mockRejectedValue(graphError(500, 2))

    await expect(match()).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
    })
  })

  test("a token issued to another app is another app's token", async () => {
    mocks.readTokenApp.mockResolvedValue({ appId: "third-app", name: "Acme" })

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
    expect(mocks.readTokenSubject).not.toHaveBeenCalled()
    expect(mocks.listSystemUserPages).not.toHaveBeenCalled()
  })

  test("a Page token (/me is a page node; Meta refuses its /me/accounts) is not a System User token", async () => {
    mocks.readTokenSubject.mockResolvedValue({ id: "page-1", type: "page" })
    mocks.listSystemUserPages.mockRejectedValue(graphError(400, 100))

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenNotSystemUser",
    })
    expect(mocks.listSystemUserPages).not.toHaveBeenCalled()
  })

  test("a token whose /me/accounts is refused lacks pages_show_list", async () => {
    mocks.listSystemUserPages.mockRejectedValue(graphError(400, 100))

    await expect(match()).rejects.toMatchObject({
      code: "metaTokenMissingScopes",
      data: { missingScopes: "pages_show_list" },
    })
  })
})

describe("replacePageToken", () => {
  const NOW = new Date("2026-12-25T10:00:00.000Z")
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: "int-1",
    inboxId: "inbox-1",
    pageId: "page-1",
    name: "Page One",
    updatedAt: NOW,
    auth: {
      authType: "oauth2",
      clientId: "own-app",
      redirectUrl: "https://app.example.test/cb",
      tokens: { accessToken: "old" },
      metadata: { pageId: "page-1", pageName: "Page One", version: "v23.0" },
    },
    ...overrides,
  })
  const systemUserRow = (id: string, pageId: string) =>
    row({
      id,
      inboxId: `inbox-${id}`,
      pageId,
      auth: {
        authType: "oauth2",
        clientId: "own-app",
        redirectUrl: "https://app.example.test/cb",
        tokens: { accessToken: "old" },
        metadata: {
          pageId,
          pageName: pageId,
          version: "v23.0",
          loginType: "systemUser",
          systemUserId: "su-1",
        },
      },
    })
  const listed = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: `Listed ${id}`,
    access_token: `token-${id}`,
    tasks: ["MESSAGING"],
    isConnectable: true,
    ...extra,
  })
  const run = (
    overrides: Partial<Parameters<typeof replacePageToken>[0]> = {},
  ) =>
    replacePageToken({
      workspaceId: "ws-1",
      integrationId: "int-1",
      accessToken: "pasted",
      applyTo: "page",
      dryRun: false,
      redirectUrl: "https://app.example.test/integrations/messenger/callback",
      ...overrides,
    })

  beforeEach(() => {
    mocks.resolveOwnerId.mockResolvedValue("owner-1")
    mocks.findByIdForWorkspace.mockResolvedValue(row())
    mocks.listSystemUserPages.mockResolvedValue([listed("page-1")])
    mocks.findGrantedScopesByInbox.mockResolvedValue(new Map())
    mocks.listBySystemUser.mockResolvedValue([])
    mocks.replaceSystemUserAuth.mockResolvedValue({ replaced: true })
    mocks.subscribePageToAppWebhook.mockResolvedValue(undefined)
  })

  test("a Page connected with its webhook subscription failed recovers by repeating the update with the same token", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      systemUserRow("int-1", "page-1"),
    )
    mocks.subscribePageToAppWebhook
      .mockRejectedValueOnce(new Error("meta down"))
      .mockResolvedValueOnce(undefined)

    const first = await run()
    const second = await run()

    expect(first.pages.map((page) => page.outcome)).toEqual([
      "subscriptionFailed",
    ])
    expect(second.pages.map((page) => page.outcome)).toEqual(["updated"])
    // Both writes went through the reconnect transition, which restores a degraded Page.
    expect(mocks.replaceSystemUserAuth).toHaveBeenCalledTimes(2)
    expect(mocks.subscribePageToAppWebhook).toHaveBeenCalledTimes(2)
  })

  test("converts a Facebook Login Page of the same app: Page token only, System User identity, re-subscribed", async () => {
    const result = await run()

    expect(result).toMatchObject({
      app: { appId: "own-app", source: "ownApp" },
      systemUserId: "su-1",
      dryRun: false,
    })
    expect(result.pages).toEqual([
      expect.objectContaining({
        integrationId: "int-1",
        outcome: "updated",
        previouslyConnectedWith: "facebook_login",
      }),
    ])
    const write = mocks.replaceSystemUserAuth.mock.calls[0]?.[0]
    expect(write).toMatchObject({
      id: "int-1",
      workspaceId: "ws-1",
      pageName: "Listed page-1",
      expectedAccessToken: "old",
      ownAppCredentialId: "cred-own",
    })
    // The granted permissions are recorded in the replacement's own transaction.
    await write.inTransaction("tx")
    expect(mocks.captureInboxScopes).toHaveBeenCalledWith(
      {
        grantedScopes: ALL_SCOPES,
        inboxId: "inbox-1",
        publisherKey: "facebook",
        workspaceId: "ws-1",
      },
      "tx",
    )
    expect(write.auth.tokens).toEqual({ accessToken: "token-page-1" })
    expect(write.auth.metadata).toMatchObject({
      loginType: "systemUser",
      systemUserId: "su-1",
    })
    expect(mocks.subscribePageToAppWebhook).toHaveBeenCalledWith(
      expect.objectContaining({
        pageId: "page-1",
        accessToken: "token-page-1",
        includeMarketingMessages: true,
      }),
    )
  })

  describe("an own app without an App Secret (granted scopes unknown)", () => {
    beforeEach(() => {
      mocks.findOwnerApp.mockResolvedValue({
        ...ownApp,
        config: { ...ownApp.config, clientSecret: "" },
      })
      mocks.resolveForOwner.mockResolvedValue(undefined)
      mocks.readTokenApp.mockResolvedValue({ appId: "own-app", name: "Own" })
      mocks.readTokenSubject.mockResolvedValue({ id: "su-1", type: "user" })
      mocks.findByIdForWorkspace.mockResolvedValue(
        systemUserRow("int-1", "page-1"),
      )
    })

    test("a Page subscribed with leadgen keeps it after the token update", async () => {
      mocks.getPageSubscribedFields.mockResolvedValue(["messages", "leadgen"])

      await run()

      expect(mocks.getPageSubscribedFields).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: "token-page-1",
          appId: "own-app",
        }),
      )
      const fields = (
        mocks.subscribePageToAppWebhook.mock.calls[0]?.[0]
          .subscribedFields as string
      ).split(",")
      expect(fields).toContain("leadgen")
      expect(fields).toContain("messaging_handovers")
    })

    test("a failed read of the current fields still re-subscribes the base fields", async () => {
      mocks.getPageSubscribedFields.mockRejectedValue(graphError(500, 2))

      const result = await run()

      expect(result.pages.map((page) => page.outcome)).toEqual(["updated"])
      const fields = (
        mocks.subscribePageToAppWebhook.mock.calls[0]?.[0]
          .subscribedFields as string
      ).split(",")
      expect(fields).not.toContain("leadgen")
    })

    test("the Pages are listed once for the whole update", async () => {
      mocks.getPageSubscribedFields.mockResolvedValue([])

      await run()

      expect(mocks.listSystemUserPages).toHaveBeenCalledTimes(1)
    })
  })

  test("known scopes without leads_retrieval do not read the current fields", async () => {
    await run()

    expect(mocks.getPageSubscribedFields).not.toHaveBeenCalled()
  })

  test("converting a legacy row with an empty stored redirectUrl writes the caller's callback, so the auth passes the auth schema", async () => {
    const legacy = row()
    mocks.findByIdForWorkspace.mockResolvedValue({
      ...legacy,
      auth: { ...legacy.auth, redirectUrl: "" },
    })

    await run()

    const write = mocks.replaceSystemUserAuth.mock.calls[0]?.[0]
    expect(write.auth.redirectUrl).toBe(
      "https://app.example.test/integrations/messenger/callback",
    )
    expect(oauth2AuthSchema.safeParse(write.auth).success).toBe(true)
  })

  test("rotates a Page of the same System User", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      systemUserRow("int-1", "page-1"),
    )

    const result = await run()

    expect(result.pages[0]).toMatchObject({
      outcome: "updated",
      previouslyConnectedWith: "system_user",
    })
    expect(mocks.replaceSystemUserAuth.mock.calls[0]?.[0]).toMatchObject({
      expectedAccessToken: "old",
    })
  })

  test("a token of another app than the Page's is refused before anything is read from Meta", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      row({ auth: { ...row().auth, clientId: "platform-app" } }),
    )

    await expect(run()).rejects.toMatchObject({
      code: "metaTokenForAnotherApp",
    })
    expect(mocks.listSystemUserPages).not.toHaveBeenCalled()
    expect(mocks.replaceSystemUserAuth).not.toHaveBeenCalled()
  })

  test("a Page connected with one System User refuses the token of another", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      systemUserRow("int-1", "page-1"),
    )
    mocks.inspectAccessToken.mockResolvedValue(inspected({ userId: "su-2" }))

    await expect(run()).rejects.toMatchObject({
      code: "messengerSystemUserMismatch",
    })
    expect(mocks.replaceSystemUserAuth).not.toHaveBeenCalled()
  })

  test("an unknown integration is not found", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(undefined)

    await expect(run()).rejects.toMatchObject({ code: "notFound" })
  })

  test.each([
    {
      name: "a Page the token does not list",
      pages: [] as ReturnType<typeof listed>[],
      outcome: "notListed",
    },
    {
      name: "a listed Page without the MESSAGING task",
      pages: [
        listed("page-1", {
          isConnectable: false,
          unavailableReason: "insufficientPermissions",
        }),
      ],
      outcome: "missingTask",
    },
    {
      name: "a listed Page without a Page token",
      pages: [
        listed("page-1", {
          isConnectable: false,
          unavailableReason: "missingAccessToken",
        }),
      ],
      outcome: "missingPageToken",
    },
  ])("$name is reported and nothing is written", async ({ pages, outcome }) => {
    mocks.listSystemUserPages.mockResolvedValue(pages)

    const result = await run()

    expect(result.pages[0]?.outcome).toBe(outcome)
    expect(mocks.replaceSystemUserAuth).not.toHaveBeenCalled()
    expect(mocks.subscribePageToAppWebhook).not.toHaveBeenCalled()
  })

  test("a write that lost to a concurrent change is a conflict and does not subscribe", async () => {
    mocks.replaceSystemUserAuth.mockResolvedValue({
      replaced: false,
      reason: "modified",
    })

    const result = await run()

    expect(result.pages[0]).toMatchObject({
      outcome: "conflict",
      conflictReason: "modified",
    })
    expect(mocks.subscribePageToAppWebhook).not.toHaveBeenCalled()
  })

  test("a failed re-subscription keeps the saved token and reports it", async () => {
    mocks.subscribePageToAppWebhook.mockRejectedValue(graphError(400, 200))

    const result = await run()

    expect(result.pages[0]?.outcome).toBe("subscriptionFailed")
    expect(mocks.replaceSystemUserAuth).toHaveBeenCalledTimes(1)
  })

  test("a Page that hits the plan's channel limit is quotaExceeded; the Pages after it are still updated", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      systemUserRow("int-1", "page-1"),
    )
    mocks.listBySystemUser.mockResolvedValue([
      systemUserRow("int-1", "page-1"),
      systemUserRow("int-2", "page-2"),
      systemUserRow("int-3", "page-3"),
    ])
    mocks.listSystemUserPages.mockResolvedValue([
      listed("page-1"),
      listed("page-2"),
      listed("page-3"),
    ])
    mocks.replaceSystemUserAuth
      .mockResolvedValueOnce({ replaced: true })
      .mockRejectedValueOnce(channelLimitReachedException())
      .mockResolvedValueOnce({ replaced: true })

    const result = await run({ applyTo: "same_system_user" })

    expect(result.pages.map((page) => page.outcome)).toEqual([
      "updated",
      "quotaExceeded",
      "updated",
    ])
    expect(mocks.subscribePageToAppWebhook).toHaveBeenCalledTimes(2)
  })

  test("any other error on a Page is logged and reported as failed, without aborting the rest", async () => {
    const boom = new Error("db down")
    mocks.findByIdForWorkspace.mockResolvedValue(
      systemUserRow("int-1", "page-1"),
    )
    mocks.listBySystemUser.mockResolvedValue([
      systemUserRow("int-1", "page-1"),
      systemUserRow("int-2", "page-2"),
    ])
    mocks.listSystemUserPages.mockResolvedValue([
      listed("page-1"),
      listed("page-2"),
    ])
    mocks.replaceSystemUserAuth
      .mockRejectedValueOnce(boom)
      .mockResolvedValueOnce({ replaced: true })

    const result = await run({ applyTo: "same_system_user" })

    expect(result.pages.map((page) => page.outcome)).toEqual([
      "failed",
      "updated",
    ])
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: boom, integrationId: "int-1" }),
      expect.any(String),
    )
  })

  test("a Meta outage while listing the token's Pages is the retryable 502", async () => {
    mocks.listSystemUserPages.mockRejectedValue(graphError(503, 2))

    await expect(run()).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
      httpStatusCode: 502,
    })
    expect(mocks.replaceSystemUserAuth).not.toHaveBeenCalled()
  })

  test("a dry run reports the outcomes and the permission diff and writes nothing", async () => {
    mocks.findGrantedScopesByInbox.mockResolvedValue(
      new Map([["inbox-1", ["pages_messaging", "business_management"]]]),
    )

    const result = await run({ dryRun: true })

    expect(result.tokenExpiresAt).toBe(0)

    expect(result.dryRun).toBe(true)
    expect(result.pages[0]).toMatchObject({
      outcome: "updated",
      permissions: {
        previous: ["pages_messaging", "business_management"],
        granted: ALL_SCOPES,
        added: [
          "pages_show_list",
          "pages_manage_metadata",
          "pages_read_engagement",
        ],
        removed: ["business_management"],
      },
    })
    expect(mocks.replaceSystemUserAuth).not.toHaveBeenCalled()
    expect(mocks.subscribePageToAppWebhook).not.toHaveBeenCalled()
  })

  test("unknown previous permissions give no diff instead of an empty one", async () => {
    const result = await run({ dryRun: true })

    expect(result.pages[0]?.permissions).toEqual({
      previous: null,
      granted: ALL_SCOPES,
      added: null,
      removed: null,
    })
  })

  test("sameSystemUser also updates this workspace's other Pages of the System User, once each", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      systemUserRow("int-1", "page-1"),
    )
    mocks.listBySystemUser.mockResolvedValue([
      systemUserRow("int-1", "page-1"),
      systemUserRow("int-2", "page-2"),
    ])
    mocks.listSystemUserPages.mockResolvedValue([
      listed("page-1"),
      listed("page-2"),
      listed("page-3"),
    ])

    const result = await run({ applyTo: "same_system_user" })

    expect(mocks.listBySystemUser).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      appId: "own-app",
      systemUserId: "su-1",
    })
    expect(result.pages.map((page) => page.integrationId)).toEqual([
      "int-1",
      "int-2",
    ])
    expect(
      mocks.replaceSystemUserAuth.mock.calls.map(([call]) => call.workspaceId),
    ).toEqual(["ws-1", "ws-1"])
  })

  test("the write carries the token read before the remote calls and never the System User's token", async () => {
    await run()

    const write = mocks.replaceSystemUserAuth.mock.calls[0]?.[0]
    expect(write.expectedAccessToken).toBe("old")
    expect(JSON.stringify(write.auth)).not.toContain("pasted")
  })

  test("page scope touches only the selected Page", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      systemUserRow("int-1", "page-1"),
    )
    mocks.listSystemUserPages.mockResolvedValue([
      listed("page-1"),
      listed("page-2"),
    ])

    const result = await run({ applyTo: "page" })

    expect(mocks.listBySystemUser).not.toHaveBeenCalled()
    expect(result.pages).toHaveLength(1)
  })
})
