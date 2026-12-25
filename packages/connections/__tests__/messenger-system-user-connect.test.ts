// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const SECRET_TOKEN = "SYSTEM-USER-TOKEN-SECRET"

const mocks = vi.hoisted(() => ({
  findConnectedWhere: vi.fn(),
  findIdsByPageIds: vi.fn(),
  findByInboxId: vi.fn(),
  matchTokenApp: vi.fn(),
  listSystemUserPages: vi.fn(),
  buildSystemUserCandidates: vi.fn(),
  startSystemUserSession: vi.fn(),
  connectTargets: vi.fn(),
  precheck: vi.fn(),
  runFollowUps: vi.fn(),
  updateReturnUrl: vi.fn(),
  completeSelection: vi.fn(),
  cancel: vi.fn(),
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

vi.mock("@chatbotx.io/business/integration-messenger/service", () => ({
  messengerIntegrationService: {
    findByInboxId: mocks.findByInboxId,
    findIdsByPageIds: mocks.findIdsByPageIds,
  },
}))
vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    updateReturnUrl: mocks.updateReturnUrl,
    completeSelection: mocks.completeSelection,
    cancel: mocks.cancel,
  },
}))
vi.mock("../src/connected-where", () => ({
  findConnectedWhere: mocks.findConnectedWhere,
}))
vi.mock("../src/connect-targets", () => ({
  connectTargets: mocks.connectTargets,
}))
vi.mock("../src/messenger-system-user-session", () => ({
  startSystemUserSession: mocks.startSystemUserSession,
}))
vi.mock("../src/messenger-system-user", () => ({
  matchTokenApp: mocks.matchTokenApp,
  pagesOfMatch: (
    matched: { pages?: unknown[]; credential: { version?: string } },
    accessToken: string,
  ) =>
    matched.pages ??
    mocks.listSystemUserPages(accessToken, matched.credential.version),
  SYSTEM_USER_UNAVAILABLE_OUTCOME_BY_REASON: {
    missingAccessToken: "missingPageToken",
    insufficientPermissions: "missingTask",
  },
}))
vi.mock("../src/meta-token-match", () => ({
  describeTokenApp: (matched: {
    binding: { type: string }
    credential: { clientId: string }
  }) => ({
    appId: matched.credential.clientId,
    source: matched.binding.type === "metaOwnApp" ? "ownApp" : "platform",
  }),
}))
vi.mock("@chatbotx.io/integration-messenger", () => ({
  buildSystemUserCandidates: mocks.buildSystemUserCandidates,
}))
vi.mock("../src/logger", () => ({ logger: mocks.logger }))

const {
  connectSystemUserPages,
  previewSystemUserPages,
  startSystemUserPickerSession,
} = await import("../src/messenger-system-user-connect")

const REDIRECT_URL = "https://app.test/callback"
const selectPath = (sessionId: string) => `/select?session=${sessionId}`

const page = (
  id: string,
  extra: { unavailableReason?: string } = {},
): Record<string, unknown> => ({ id, name: `Page ${id}`, ...extra })

const match = (binding: "messenger" | "metaOwnApp" = "messenger") => ({
  binding: { type: binding, credentialId: "cred-1" },
  credential: { clientId: "app-1", clientSecret: "s", version: "v23.0" },
  token: { isValid: true, expiresAt: 0 },
  credentialOwnerId: "reseller-1",
  systemUserId: "su-1",
  grantedScopes: ["pages_show_list", "pages_messaging"],
})

const connection = (
  id: string,
  status: "connected" | "degraded" = "connected",
) => ({ id, status, inboxId: `inbox-${id}` })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.precheck.mockResolvedValue(undefined)
  mocks.matchTokenApp.mockResolvedValue(match())
  mocks.listSystemUserPages.mockResolvedValue([page("1"), page("2")])
  mocks.findConnectedWhere.mockResolvedValue(new Map())
  mocks.findIdsByPageIds.mockResolvedValue(new Map())
  mocks.buildSystemUserCandidates.mockImplementation(
    ({ pages }: { pages: { id: string }[] }) =>
      pages.map((candidate) => ({ sourceId: candidate.id })),
  )
  mocks.startSystemUserSession.mockResolvedValue({ id: "session-1" })
  mocks.completeSelection.mockResolvedValue(undefined)
  mocks.cancel.mockResolvedValue(undefined)
  mocks.runFollowUps.mockResolvedValue(undefined)
  mocks.findByInboxId.mockImplementation(async (inboxId: string) => ({
    id: `row-${inboxId}`,
  }))
})

describe("previewSystemUserPages", () => {
  test("lists the app, permissions and each page, and persists nothing", async () => {
    mocks.listSystemUserPages.mockResolvedValue([
      page("1"),
      page("2", { unavailableReason: "insufficientPermissions" }),
      page("3", { unavailableReason: "missingAccessToken" }),
      page("4"),
    ])
    mocks.findConnectedWhere.mockResolvedValue(
      new Map([
        ["1", "this_workspace"],
        ["4", "other_workspace"],
      ]),
    )
    mocks.findIdsByPageIds.mockResolvedValue(new Map([["1", "int-1"]]))

    const result = await previewSystemUserPages({
      precheck: mocks.precheck,
      workspaceId: "ws-1",
      accessToken: SECRET_TOKEN,
    })

    expect(result).toEqual({
      mode: "preview",
      app: { appId: "app-1", source: "platform" },
      systemUserId: "su-1",
      tokenExpiresAt: 0,
      grantedScopes: ["pages_show_list", "pages_messaging"],
      missingOptionalScopes: expect.arrayContaining([
        "pages_manage_posts",
        "leads_retrieval",
      ]),
      pages: [
        {
          pageId: "1",
          name: "Page 1",
          selectable: false,
          unavailableReason: null,
          connectedWhere: "this_workspace",
          integrationId: "int-1",
        },
        {
          pageId: "2",
          name: "Page 2",
          selectable: false,
          unavailableReason: "missingTask",
          connectedWhere: null,
          integrationId: null,
        },
        {
          pageId: "3",
          name: "Page 3",
          selectable: false,
          unavailableReason: "missingPageToken",
          connectedWhere: null,
          integrationId: null,
        },
        {
          pageId: "4",
          name: "Page 4",
          selectable: false,
          unavailableReason: null,
          connectedWhere: "other_workspace",
          integrationId: null,
        },
      ],
    })
    // One lookup for the Pages' channel ids, only for those connected here.
    expect(mocks.findIdsByPageIds).toHaveBeenCalledTimes(1)
    expect(mocks.findIdsByPageIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      pageIds: ["1"],
    })
    expect(mocks.startSystemUserSession).not.toHaveBeenCalled()
    expect(mocks.connectTargets).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain(SECRET_TOKEN)
  })

  test("a token's own Meta app is reported as ownApp, and unknown scopes stay unknown", async () => {
    mocks.matchTokenApp.mockResolvedValue({
      ...match("metaOwnApp"),
      grantedScopes: null,
    })

    const result = await previewSystemUserPages({
      precheck: mocks.precheck,
      workspaceId: "ws-1",
      accessToken: SECRET_TOKEN,
    })

    expect(result.app.source).toBe("ownApp")
    expect(result.grantedScopes).toBeNull()
    expect(result.missingOptionalScopes).toBeNull()
  })

  test("matches the token for the workspace, after the tenant's channel gate", async () => {
    await previewSystemUserPages({
      precheck: mocks.precheck,
      workspaceId: "ws-1",
      accessToken: SECRET_TOKEN,
    })

    expect(mocks.precheck).toHaveBeenCalledWith("ws-1")
    expect(mocks.matchTokenApp).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      accessToken: SECRET_TOKEN,
    })
  })

  test("a hidden channel stops it before any call to Meta", async () => {
    mocks.precheck.mockRejectedValue(new Error("channelHidden"))

    await expect(
      previewSystemUserPages({
        precheck: mocks.precheck,
        workspaceId: "ws-1",
        accessToken: SECRET_TOKEN,
      }),
    ).rejects.toThrow("channelHidden")
    expect(mocks.matchTokenApp).not.toHaveBeenCalled()
  })
})

describe("startSystemUserPickerSession", () => {
  test("starts the picker's session for the signed-in user, owned by the credential owner (a reseller's, like OAuth)", async () => {
    const result = await startSystemUserPickerSession({
      workspaceId: "ws-1",
      userId: "user-1",
      accessToken: SECRET_TOKEN,
      precheck: mocks.precheck,
      redirectUrl: REDIRECT_URL,
      selectPath,
    })

    expect(result).toEqual({ selectPath: "/select?session=session-1" })
    expect(mocks.buildSystemUserCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ redirectUrl: REDIRECT_URL }),
    )
    expect(mocks.startSystemUserSession).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      platformOwnerId: "reseller-1",
      candidates: [{ sourceId: "1" }, { sourceId: "2" }],
      actorUserId: "user-1",
    })
    expect(mocks.updateReturnUrl).toHaveBeenCalledWith({
      id: "session-1",
      returnUrl: "/select?session=session-1",
    })
    expect(
      JSON.stringify(mocks.startSystemUserSession.mock.calls),
    ).not.toContain(SECRET_TOKEN)
  })
})

describe("connectSystemUserPages", () => {
  const input = {
    workspaceId: "ws-1",
    actor: { actorTokenId: "token-1" },
    accessToken: SECRET_TOKEN,
    precheck: mocks.precheck,
    redirectUrl: REDIRECT_URL,
    runFollowUps: mocks.runFollowUps,
  }

  test("dedupes the page ids, offers only the usable ones to the session, and reports each page in request order", async () => {
    mocks.listSystemUserPages.mockResolvedValue([
      page("1"),
      page("2", { unavailableReason: "insufficientPermissions" }),
      page("3", { unavailableReason: "missingAccessToken" }),
      page("4"),
    ])
    mocks.connectTargets.mockResolvedValue({
      connections: [connection("c1"), connection("c4")],
      session: { targets: [] },
      outcomes: [
        { targetId: "1", status: "connected", connectionId: "c1" },
        { targetId: "4", status: "connected", connectionId: "c4" },
      ],
    })

    const result = await connectSystemUserPages({
      ...input,
      pageIds: ["4", "1", "4", "2", "3", "999"],
    })

    expect(result.pages.map((entry) => [entry.pageId, entry.outcome])).toEqual([
      ["4", "connected"],
      ["1", "connected"],
      ["2", "missingTask"],
      ["3", "missingPageToken"],
      ["999", "notListed"],
    ])
    expect(mocks.buildSystemUserCandidates).toHaveBeenCalledTimes(1)
    expect(
      mocks.buildSystemUserCandidates.mock.calls[0]?.[0].pages.map(
        (candidate: { id: string }) => candidate.id,
      ),
    ).toEqual(["4", "1"])
    expect(mocks.connectTargets).toHaveBeenCalledWith({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["4", "1"],
      actorUserId: undefined,
    })
    expect(mocks.startSystemUserSession).toHaveBeenCalledWith(
      expect.objectContaining({ actorTokenId: "token-1" }),
    )
  })

  test("runs Messenger's follow-ups for every connected page and ends the session", async () => {
    mocks.connectTargets.mockResolvedValue({
      connections: [connection("c1"), connection("c2")],
      session: { targets: [] },
      outcomes: [
        { targetId: "1", status: "connected", connectionId: "c1" },
        { targetId: "2", status: "connected", connectionId: "c2" },
      ],
    })

    const result = await connectSystemUserPages({
      ...input,
      pageIds: ["1", "2"],
    })

    expect(mocks.runFollowUps).toHaveBeenCalledTimes(2)
    expect(result.pages).toEqual([
      expect.objectContaining({
        pageId: "1",
        outcome: "connected",
        integrationId: "row-inbox-c1",
        warning: null,
      }),
      expect.objectContaining({
        pageId: "2",
        outcome: "connected",
        integrationId: "row-inbox-c2",
        warning: null,
      }),
    ])
    expect(mocks.completeSelection).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
    })
    expect(mocks.cancel).not.toHaveBeenCalled()
  })

  test("a partial success: duplicate, quota, another workspace and a failure are told apart, with no follow-ups for them", async () => {
    mocks.listSystemUserPages.mockResolvedValue([
      page("1"),
      page("2"),
      page("3"),
      page("4"),
      page("5"),
    ])
    mocks.findIdsByPageIds.mockResolvedValue(new Map([["2", "int-2"]]))
    mocks.connectTargets.mockResolvedValue({
      connections: [connection("c1")],
      session: {
        targets: [
          { id: "2", alreadyConnected: "this_workspace" },
          { id: "3", alreadyConnected: "other_workspace" },
        ],
      },
      outcomes: [
        { targetId: "1", status: "connected", connectionId: "c1" },
        { targetId: "2", status: "duplicated", reason: "alreadyConnected" },
        { targetId: "3", status: "duplicated", reason: "alreadyConnected" },
        { targetId: "4", status: "limitReached", reason: "workspaceLimit" },
        {
          targetId: "5",
          status: "failed",
          reason: "providerRejected",
          detail: "Meta said no",
        },
      ],
    })

    const result = await connectSystemUserPages({
      ...input,
      pageIds: ["1", "2", "3", "4", "5"],
    })

    expect(result.pages.map((entry) => [entry.pageId, entry.outcome])).toEqual([
      ["1", "connected"],
      ["2", "alreadyConnected"],
      ["3", "connectedInAnotherWorkspace"],
      ["4", "quotaExceeded"],
      ["5", "failed"],
    ])
    expect(result.pages[4]).toMatchObject({
      failureReason: "providerRejected",
      detail: "Meta said no",
    })
    expect(result.pages[1]?.integrationId).toBe("int-2")
    expect(result.pages[2]?.integrationId).toBeNull()
    // One lookup for the Pages already connected here, not one per Page.
    expect(mocks.findIdsByPageIds).toHaveBeenCalledTimes(1)
    expect(mocks.findIdsByPageIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      pageIds: ["2"],
    })
    expect(mocks.runFollowUps).toHaveBeenCalledTimes(1)
  })

  test("a connect whose webhook subscription failed, or whose follow-up failed, still reports connected with a warning", async () => {
    mocks.connectTargets.mockResolvedValue({
      connections: [connection("c1", "degraded"), connection("c2")],
      session: { targets: [] },
      outcomes: [
        { targetId: "1", status: "connected", connectionId: "c1" },
        { targetId: "2", status: "connected", connectionId: "c2" },
      ],
    })
    mocks.runFollowUps
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("branding failed"))

    const result = await connectSystemUserPages({
      ...input,
      pageIds: ["1", "2"],
    })

    expect(result.pages.map((entry) => [entry.outcome, entry.warning])).toEqual(
      [
        ["connected", "subscriptionFailed"],
        ["connected", "followUpFailed"],
      ],
    )
  })

  test("with nothing usable it starts no session at all", async () => {
    const result = await connectSystemUserPages({
      ...input,
      pageIds: ["999"],
    })

    expect(result.pages).toEqual([
      expect.objectContaining({ pageId: "999", outcome: "notListed" }),
    ])
    expect(mocks.startSystemUserSession).not.toHaveBeenCalled()
  })

  test("a connect that throws cancels the session so no candidate token lingers", async () => {
    mocks.connectTargets.mockRejectedValue(new Error("boom"))

    await expect(
      connectSystemUserPages({ ...input, pageIds: ["1"] }),
    ).rejects.toThrow("boom")

    expect(mocks.cancel).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
    })
    expect(mocks.completeSelection).not.toHaveBeenCalled()
  })

  test("a step that fails after the session started cancels it, not only a failed connect", async () => {
    mocks.connectTargets.mockResolvedValue({
      connections: [],
      session: { targets: [{ id: "1", alreadyConnected: "this_workspace" }] },
      outcomes: [{ targetId: "1", status: "duplicated" }],
    })
    mocks.findIdsByPageIds.mockRejectedValue(new Error("db down"))

    await expect(
      connectSystemUserPages({ ...input, pageIds: ["1"] }),
    ).rejects.toThrow("db down")

    expect(mocks.cancel).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
    })
  })

  test("the connect session records the credential owner, as an OAuth connect does", async () => {
    mocks.connectTargets.mockResolvedValue({
      connections: [connection("c1")],
      session: { targets: [] },
      outcomes: [{ targetId: "1", status: "connected", connectionId: "c1" }],
    })

    await connectSystemUserPages({ ...input, pageIds: ["1"] })

    expect(mocks.startSystemUserSession).toHaveBeenCalledWith(
      expect.objectContaining({ platformOwnerId: "reseller-1" }),
    )
  })

  test("a failure to close the session is logged, never the connect's outcome", async () => {
    mocks.connectTargets.mockResolvedValue({
      connections: [connection("c1")],
      session: { targets: [] },
      outcomes: [{ targetId: "1", status: "connected", connectionId: "c1" }],
    })
    mocks.completeSelection.mockRejectedValue(new Error("db down"))

    const result = await connectSystemUserPages({ ...input, pageIds: ["1"] })

    expect(result.pages[0]?.outcome).toBe("connected")
    expect(mocks.logger.error).toHaveBeenCalled()
  })

  test("neither the result nor any log line carries the pasted token", async () => {
    mocks.connectTargets.mockResolvedValue({
      connections: [connection("c1")],
      session: { targets: [] },
      outcomes: [{ targetId: "1", status: "connected", connectionId: "c1" }],
    })
    mocks.runFollowUps.mockRejectedValue(new Error("branding failed"))

    const result = await connectSystemUserPages({ ...input, pageIds: ["1"] })

    expect(JSON.stringify(result)).not.toContain(SECRET_TOKEN)
    expect(JSON.stringify(mocks.logger)).not.toContain(SECRET_TOKEN)
    expect(JSON.stringify(mocks.logger.error.mock.calls)).not.toContain(
      SECRET_TOKEN,
    )
  })
})
